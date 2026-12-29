import { inspectEntry, validationMessages, usesPreserveName } from './mapping-validation.js';
import { rulesByLayer } from './validation-rules.js';
import { RequestError, json } from './http.js';
import { activeDraft, draftSummary, maxUpload } from './staged-uploads.js';
import { uploadMapping } from './upload-mapping.js';
import { uploadLayers } from '../src/components/SelfServiceUpload/uploadReview.js';

const layerByKey = new Map(uploadLayers.map((layer) => [layer.key, layer]));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function approvedPreserveNames(db, bucket, organizationKey, rules) {
  const { results } = await db.prepare(`SELECT operation, file.value AS entry
    FROM upload_submissions AS submission, json_each(submission.layers) AS file
    WHERE organization_key = ? AND status IN ('ready_to_publish', 'published')
      AND json_extract(file.value, '$.layer') = 'preserves'
    ORDER BY submission.submitted_at DESC, submission.rowid DESC`).bind(organizationKey).all();
  const names = new Set();
  for (const { operation, entry } of results) {
    const preserve = JSON.parse(entry);
    const list = preserve.preserveNames ?? (await inspectEntry(bucket, preserve, preserve.mapping, rules)).preserveNames;
    if (!list) return null;
    for (const name of list) names.add(name);
    if (operation !== 'append') break;
  }
  return results.length ? names : null;
}

export async function submissionStatus(db, organizationKey, user) {
  const [submissions, initial, drafts, history] = await Promise.all([
    db.prepare(`SELECT id, status, operation, correction_note, submitted_at
      FROM upload_submissions WHERE organization_key = ? AND (submitted_by = ? OR operation = 'initial')
      ORDER BY submitted_at DESC, rowid DESC LIMIT 15`).bind(organizationKey, user.id).all(),
    db.prepare("SELECT status FROM upload_submissions WHERE organization_key = ? AND operation = 'initial' AND status <> 'changes_requested'")
      .bind(organizationKey).first(),
    db.prepare(`SELECT id, layer, filename, schema_json, expires_at FROM staged_uploads
      WHERE organization_key = ? AND staged_by = ? AND ${activeDraft}`).bind(organizationKey, user.id).all(),
    db.prepare(`WITH layer_uploads AS (
      SELECT json_extract(file.value, '$.layer') AS layer, submission.submitted_at, submission.status,
        ROW_NUMBER() OVER (PARTITION BY json_extract(file.value, '$.layer')
          ORDER BY submission.submitted_at DESC, submission.rowid DESC) AS position
      FROM upload_submissions AS submission, json_each(submission.layers) AS file
      WHERE submission.organization_key = ?
    ) SELECT layer, submitted_at, status FROM layer_uploads WHERE position = 1`).bind(organizationKey).all(),
  ]);
  return json({
    drafts: drafts.results.map(draftSummary),
    stage: initial && initial.status !== 'pending_review' ? 'updates' : initial ? 'pending' : 'preserves',
    submissions: submissions.results,
    history: history.results,
  });
}

export async function submitUpload({ db, bucket, organizationKey, user, submission, recipient }) {
  const { id, operation, layers: references } = submission;
  if (!uuid.test(id) || !['initial', 'append', 'overwrite'].includes(operation) ||
      submission.confirmed !== true || !Array.isArray(references) || !references.length || references.length > layerByKey.size ||
      references.some((ref) => !ref || !layerByKey.has(ref.layer) || !uuid.test(ref.id)) ||
      new Set(references.map(({ layer }) => layer)).size !== references.length ||
      new Set(references.map((ref) => ref.id)).size !== references.length) {
    throw new RequestError(400, 'Confirm a batch with one validated file per selected layer.');
  }
  const existing = await db.prepare('SELECT organization_key, submitted_by FROM upload_submissions WHERE id = ?')
    .bind(id).first();
  if (existing) {
    if (existing.organization_key !== organizationKey || existing.submitted_by !== user.id) throw new RequestError(409, 'This submission already exists.');
    return submissionStatus(db, organizationKey, user);
  }

  const initial = await db.prepare("SELECT status FROM upload_submissions WHERE organization_key = ? AND operation = 'initial' AND status <> 'changes_requested'")
    .bind(organizationKey).first();
  if (operation === 'initial' ? initial || !references.some(({ layer }) => layer === 'preserves') : !initial || initial.status === 'pending_review') {
    throw new RequestError(409, operation === 'initial'
      ? 'The first upload must include Preserves and may only be submitted once.'
      : 'Complete approval of the first upload before submitting an update.');
  }

  const ids = references.map((ref) => ref.id);
  const placeholders = ids.map(() => '?').join(', ');
  const draftCondition = `organization_key = ? AND staged_by = ? AND id IN (${placeholders}) AND ${activeDraft}`;
  const draftArgs = [organizationKey, user.id, ...ids];
  const drafts = await db.prepare(`SELECT * FROM staged_uploads WHERE ${draftCondition}`).bind(...draftArgs).all();
  const byId = new Map(drafts.results.map((draft) => [draft.id, draft]));
  const missing = references.filter(({ layer, id: draftId }) => byId.get(draftId)?.layer !== layer);
  if (missing.length) throw new RequestError(422, 'Validate the missing or expired files before submitting.', {
    fileErrors: Object.fromEntries(missing.map(({ layer }) => [layer, 'This staged file is unavailable. Choose it again to validate.'])),
  });
  if (drafts.results.reduce((sum, draft) => sum + draft.byte_length, 0) > maxUpload) {
    throw new RequestError(413, 'The combined upload limit is 24 MB.');
  }
  const layers = drafts.results.map((draft) => ({
    layer: draft.layer, filename: draft.filename, objectKey: draft.object_key, ...JSON.parse(draft.schema_json),
  })).sort((a, b) => Number(b.layer === 'preserves') - Number(a.layer === 'preserves'));
  const [destination, prior, options, contact] = await Promise.all([
    db.prepare('SELECT mapping_revision FROM dataset_destinations WHERE organization_key = ?').bind(organizationKey).first(),
    db.prepare('SELECT layer, signature, mapping FROM approved_layer_schemas WHERE organization_key = ?').bind(organizationKey).all(),
    db.prepare("SELECT layer, content FROM settings WHERE section = 'mapping'").all(),
    db.prepare('SELECT notification_email FROM client_contacts WHERE user_id = ?').bind(user.id).first(),
  ]);
  const schemas = new Map(prior.results.map((row) => [row.layer, row]));
  const settings = new Map(options.results.map((row) => [row.layer, JSON.parse(row.content)]));
  const changed = layers.filter(({ layer, signature }) => schemas.get(layer)?.signature !== signature);
  const status = operation === 'initial' || changed.length ? 'pending_review' : 'ready_to_publish';
  const reason = operation === 'initial' ? 'First upload'
    : changed.length ? 'New or changed schema in ' + changed.map(({ layer }) => layerByKey.get(layer).label).join(', ') : null;
  const rules = await rulesByLayer(db);
  const containsPreserves = layers.some(({ layer }) => layer === 'preserves');
  let knownPreserves = null;
  if (operation !== 'initial' && !(operation === 'overwrite' && containsPreserves) && layers.some(({ layer }) => usesPreserveName(layer))) {
    knownPreserves = await approvedPreserveNames(db, bucket, organizationKey, rules.preserves);
  }
  const fileValidation = {};
  for (const entry of layers) {
    entry.mapping = uploadMapping(entry, schemas.get(entry.layer), settings.get(entry.layer));
    const report = await inspectEntry(bucket, entry, entry.mapping, rules[entry.layer], knownPreserves);
    if (entry.layer === 'preserves' && report.preserveNames) {
      entry.preserveNames = report.preserveNames;
      knownPreserves ??= new Set();
      for (const name of report.preserveNames) knownPreserves.add(name);
    }
    const reference = references.find(({ layer }) => layer === entry.layer);
    if (report.errors.length || (report.warningKey && reference.acceptedWarnings !== report.warningKey)) {
      fileValidation[entry.layer] = validationMessages(report);
    }
  }
  if (Object.keys(fileValidation).length) {
    throw new RequestError(422, 'Review the latest validation results before submitting.', { fileValidation });
  }

  const [insert] = await db.batch([
    db.prepare(`INSERT INTO upload_submissions
      (id, organization_key, submitted_by, notification_email, operation, status, review_reason, layers)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS
        (SELECT 1 FROM dataset_destinations WHERE organization_key = ? AND mapping_revision = ?)
      AND (SELECT count(*) FROM staged_uploads WHERE ${draftCondition}) = ? ON CONFLICT DO NOTHING`)
      .bind(id, organizationKey, user.id, contact?.notification_email ?? user.email, operation, status, reason,
        JSON.stringify(layers), organizationKey, destination.mapping_revision, ...draftArgs, ids.length),
    db.prepare(`UPDATE staged_uploads SET submission_id = ? WHERE submission_id IS NULL
      AND organization_key = ? AND staged_by = ? AND EXISTS (
        SELECT 1 FROM upload_submissions AS submission, json_each(submission.layers) AS file
        WHERE submission.id = ? AND submission.organization_key = staged_uploads.organization_key
        AND submission.submitted_by = staged_uploads.staged_by
        AND json_extract(file.value, '$.objectKey') = staged_uploads.object_key)`)
      .bind(id, organizationKey, user.id, id),
    db.prepare(`INSERT INTO admin_upload_alerts (submission_id, recipient)
      SELECT ?, ? WHERE ? <> '' AND EXISTS (SELECT 1 FROM upload_submissions WHERE id = ? AND organization_key = ? AND submitted_by = ?)
      ON CONFLICT DO NOTHING`).bind(id, recipient, recipient, id, organizationKey, user.id),
    db.prepare(`INSERT INTO dropbox_upload_archives (submission_id)
      SELECT id FROM upload_submissions WHERE id = ? AND organization_key = ? AND submitted_by = ?
      ON CONFLICT DO NOTHING`).bind(id, organizationKey, user.id),
  ]);
  if (!insert.meta.changes) {
    const retry = await db.prepare('SELECT organization_key, submitted_by FROM upload_submissions WHERE id = ?').bind(id).first();
    if (retry?.organization_key !== organizationKey || retry.submitted_by !== user.id) {
      throw new RequestError(409, 'Upload or mapping status changed. Refresh the form and try again.');
    }
  }
  return submissionStatus(db, organizationKey, user);
}

export async function listSubmissions(db, requiresDropboxCopy) {
  const { results } = await db.prepare(`SELECT upload_submissions.*, organization_name,
    COALESCE(org.name, organization_name) AS organization_display_name,
    portal_url, arcgis_org_id, folder_id, service_item_id,
    CASE WHEN admin_upload_alerts.sent_at IS NOT NULL THEN 'sent'
      WHEN admin_upload_alerts.submission_id IS NOT NULL THEN 'pending' END AS admin_alert_status,
    archive.completed_at, archive.files_json, archive.last_error, archive.submission_id AS archive_id
    FROM upload_submissions JOIN dataset_destinations USING (organization_key)
    LEFT JOIN organizations AS org ON ('client:' || org.id) = dataset_destinations.organization_key
    LEFT JOIN admin_upload_alerts ON admin_upload_alerts.submission_id = upload_submissions.id
    LEFT JOIN dropbox_upload_archives AS archive ON archive.submission_id = upload_submissions.id
    ORDER BY (status = 'pending_review') DESC, submitted_at DESC, upload_submissions.rowid DESC LIMIT 100`).all();
  return json({ requiresDropboxCopy, submissions: results.map(({
    layers, submitted_by, approved_by, completed_at, files_json, last_error, archive_id, ...row
  }) => {
    const links = new Map(JSON.parse(files_json ?? '[]').map(({ layer, url }) => [layer, url]));
    return {
      ...row,
      dropbox_status: completed_at ? 'complete' : last_error ? 'failed' : archive_id ? 'pending' : null,
      dropbox_error: last_error,
      layers: JSON.parse(layers).map(({ objectKey, signature, preserveNames, ...layer }) =>
        ({ ...layer, dropbox_url: links.get(layer.layer) ?? null })),
    };
  }) });
}

export async function approveSubmission(db, bucket, user, body, requiresDropboxCopy) {
  const record = await db.prepare('SELECT organization_key, layers FROM upload_submissions WHERE id = ? AND status = ?')
    .bind(typeof body.id === 'string' ? body.id : '', 'pending_review').first();
  if (!record) throw new RequestError(409, 'This submission is no longer pending.');
  const archive = await db.prepare('SELECT completed_at FROM dropbox_upload_archives WHERE submission_id = ?')
    .bind(body.id).first();
  if (requiresDropboxCopy && !archive?.completed_at) throw new RequestError(409, 'Complete the Dropbox copy before approving this submission.');
  const layers = JSON.parse(record.layers);
  const rules = await rulesByLayer(db);
  const validationReports = {};
  for (const layer of layers) {
    const selected = body.mappings?.[layer.layer];
    const result = await inspectEntry(bucket, layer, selected, rules[layer.layer]);
    if (result.errors.length || (result.warningKey && body.acceptedWarnings?.[layer.layer] !== result.warningKey)) {
      validationReports[layer.layer] = result;
    }
    layer.mapping = selected;
    if (result.preserveNames) layer.preserveNames = result.preserveNames;
  }
  if (Object.keys(validationReports).length) {
    throw new RequestError(400, 'Review the latest errors and warnings before approving.', { validationReports });
  }

  const pending = "EXISTS (SELECT 1 FROM upload_submissions WHERE id = ? AND status = 'pending_review')";
  const results = await db.batch([
    ...layers.map((layer) => db.prepare(`INSERT INTO approved_layer_schemas (organization_key, layer, signature, mapping)
      SELECT ?, ?, ?, ? WHERE ${pending} ON CONFLICT (organization_key, layer)
      DO UPDATE SET signature = excluded.signature, mapping = excluded.mapping`)
      .bind(record.organization_key, layer.layer, layer.signature, JSON.stringify(layer.mapping), body.id)),
    db.prepare(`UPDATE dataset_destinations SET mapping_revision = mapping_revision + 1 WHERE organization_key = ? AND ${pending}`)
      .bind(record.organization_key, body.id),
    db.prepare(`UPDATE upload_submissions SET status = 'ready_to_publish', layers = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending_review'`).bind(JSON.stringify(layers), user.id, body.id),
  ]);
  if (!results.at(-1).meta.changes) throw new RequestError(409, 'This submission has already been reviewed.');
  return json({ message: 'Upload approved.', dropboxArchived: Boolean(archive?.completed_at) });
}

export async function requestCorrections(db, user, body) {
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!note || note.length > 1000) throw new RequestError(400, 'Provide a correction note of 1 to 1,000 characters.');
  const result = await db.prepare(`UPDATE upload_submissions SET status = 'changes_requested', correction_note = ?,
    approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending_review'`)
    .bind(note, user.id, typeof body.id === 'string' ? body.id : '').run();
  if (!result.meta.changes) throw new RequestError(409, 'This submission is no longer pending.');
  return json({ message: 'The client can see your correction note and submit revised files.' });
}
