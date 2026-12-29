import { uploadMapping } from './upload-mapping.js';
import { validateMappedFile, validationMessages, usesPreserveName } from './mapping-validation.js';
import { rulesByLayer } from './validation-rules.js';
import { RequestError, json } from './http.js';
import { readSchema } from './read-schema.js';
import { uploadLayers } from '../src/components/SelfServiceUpload/uploadReview.js';

const layerByKey = new Map(uploadLayers.map((layer) => [layer.key, layer]));
export const maxUpload = 24 * 1024 * 1024;
export const activeDraft = "submission_id IS NULL AND discarded = 0 AND expires_at > CURRENT_TIMESTAMP";

export function draftSummary(row) {
  const { format, warnings = [], warningKey = null } = JSON.parse(row.schema_json);
  return { id: row.id, layer: row.layer, filename: row.filename, format, expiresAt: row.expires_at, warnings, warningKey };
}

export async function parseStage(request) {
  const mime = request.headers.get('content-type');
  if (request.headers.get('origin') !== new URL(request.url).origin || !mime?.startsWith('multipart/form-data;')) {
    throw new RequestError(403, 'Use the upload form on this site.');
  }
  if (!request.body || Number(request.headers.get('content-length')) > maxUpload + 65536) {
    throw new RequestError(413, 'Choose a file of 24 MB or less.');
  }
  let received = 0;
  const bounded = request.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxUpload + 65536) throw new RequestError(413, 'Choose a file of 24 MB or less.');
      controller.enqueue(chunk);
    },
  }));
  let form;
  let input;
  try {
    form = await new Response(bounded, { headers: { 'Content-Type': mime } }).formData();
    input = JSON.parse(form.get('input'));
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'The file could not be read.');
  }

  const files = form.getAll('file');
  const file = files[0];
  if (!input || !layerByKey.has(input.layer) || files.length !== 1 || typeof file !== 'object' || !file.size) {
    throw new RequestError(400, 'Choose a single file for this layer.');
  }
  if (file.size > maxUpload) throw new RequestError(413, 'Choose a file of 24 MB or less.');
  return { input, file };
}

export async function stageUpload(db, bucket, key, organizationName, user, layer, file) {
  const initial = await db.prepare("SELECT status FROM upload_submissions WHERE organization_key = ? AND operation = 'initial' AND status <> 'changes_requested'")
    .bind(key).first();
  if (initial?.status === 'pending_review') throw new RequestError(409, 'The first upload is still pending review.');
  let knownPreserves;
  if (!initial && layer !== 'preserves') {
    const preserves = await db.prepare(`SELECT schema_json FROM staged_uploads WHERE organization_key = ? AND staged_by = ?
      AND layer = 'preserves' AND ${activeDraft}`).bind(key, user.id).first();
    if (!preserves) throw new RequestError(409, 'Validate Preserves before staging other layers.');
    const names = JSON.parse(preserves.schema_json).preserveNames;
    if (usesPreserveName(layer) && names) knownPreserves = new Set(names);
  }

  let schema;
  try {
    schema = await readSchema(file, layerByKey.get(layer).geometry);
  } catch (error) {
    const message = error instanceof Error && !/offset|out of bounds|unexpected|invalid signature/i.test(error.message)
      ? error.message : 'The file could not be read. Save it again and retry.';
    throw new RequestError(422, message);
  }

  const [approved, settings, rules] = await Promise.all([
    db.prepare('SELECT signature, mapping FROM approved_layer_schemas WHERE organization_key = ? AND layer = ?')
      .bind(key, layer).first(),
    db.prepare("SELECT content FROM settings WHERE section = 'mapping' AND layer = ?").bind(layer).first(),
    rulesByLayer(db),
  ]);
  const entry = { ...schema, layer };
  if (schema.errors.length && !schema.fields.length) {
    const report = validationMessages({ errors: schema.errors, warnings: [] });
    throw new RequestError(422, 'Fix the validation errors in this file.', report);
  }
  const mapping = uploadMapping(entry, approved, settings && JSON.parse(settings.content));
  const validation = await validateMappedFile(file, entry, mapping, rules[layer], knownPreserves);
  const report = validationMessages(validation);
  if (report.errors.length) throw new RequestError(422, 'Fix the validation errors in this file.', report);
  delete schema.errors;
  schema.warnings = report.warnings;
  schema.warningKey = report.warningKey;
  schema.preserveNames = validation.preserveNames;

  const id = crypto.randomUUID();
  const objectKey = 'uploads/' + id;
  try {
    // The hosted bucket crosses a Worker RPC boundary. Pass the file bytes as
    // an ArrayBuffer so the binding can serialize them.
    await bucket.put(objectKey, await file.arrayBuffer());
  } catch (cause) {
    throw new Error('Could not write the staged upload to temporary storage.', { cause });
  }
  try {
    await db.batch([
      db.prepare('INSERT INTO dataset_destinations (organization_key, organization_name) VALUES (?, ?) ON CONFLICT DO NOTHING')
        .bind(key, organizationName),
      db.prepare(`UPDATE staged_uploads SET discarded = 1 WHERE organization_key = ? AND staged_by = ?
        AND layer = ? AND submission_id IS NULL AND discarded = 0`).bind(key, user.id, layer),
      db.prepare(`INSERT INTO staged_uploads (id, organization_key, staged_by, layer, filename, byte_length, schema_json, object_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, key, user.id, layer, file.name, file.size, JSON.stringify(schema), objectKey),
    ]);
  } catch (error) {
    // On ambiguous database completion, retain the object for a possible committed row.
    try {
      if (!await db.prepare('SELECT id FROM staged_uploads WHERE id = ?').bind(id).first()) await bucket.delete(objectKey);
    } catch (cleanupError) {
      console.error(cleanupError);
    }
    throw new Error('Could not register the staged upload.', { cause: error });
  }
  const row = await db.prepare('SELECT id, layer, filename, schema_json, expires_at FROM staged_uploads WHERE id = ?').bind(id).first();
  return json({ draft: draftSummary(row) }, 201);
}

export async function discardDraft(db, key, user, id) {
  if (typeof id !== 'string' || id.length > 36) throw new RequestError(400, 'Choose a staged file.');
  await db.prepare(`UPDATE staged_uploads SET discarded = 1 WHERE organization_key = ? AND staged_by = ?
    AND id = ? AND submission_id IS NULL`).bind(key, user.id, id).run();
  return json({ removed: true });
}

export function cleanDrafts(env, ctx) {
  if (!ctx?.waitUntil) return;
  ctx.waitUntil(removeExpiredDrafts(env).catch((error) => console.error(error)));
}

async function removeExpiredDrafts({ DB: db, BUCKET: bucket }) {
  const { results } = await db.prepare(`SELECT id, object_key FROM staged_uploads WHERE submission_id IS NULL
    AND (discarded = 1 OR expires_at <= CURRENT_TIMESTAMP) LIMIT 25`).all();
  if (!results.length) return;
  const ids = results.map(({ id }) => id);
  // Mark expired rows before touching their objects so submission cannot claim them.
  await db.prepare(`UPDATE staged_uploads SET discarded = 1 WHERE submission_id IS NULL
    AND id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).run();
  await bucket.delete(results.map(({ object_key }) => object_key));
  await db.prepare(`DELETE FROM staged_uploads WHERE submission_id IS NULL AND discarded = 1
    AND id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).run();
}
