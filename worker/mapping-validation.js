import { RequestError, json } from './http.js';
import { readSchema } from './read-schema.js';
import { rulesByLayer } from './validation-rules.js';
import { uploadLayers } from '../src/components/SelfServiceUpload/uploadReview.js';
import fieldsByLayer from '../shared/layerFields.json';

const layers = new Map(uploadLayers.map((layer) => [layer.key, layer]));
const blank = (value) => value == null || (typeof value === 'string' && !value.trim());
const normalizeChoice = (value) => String(value).toLowerCase().replace(/\s+/g, '');
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

export function validationMessages({ errors, warnings, warningKey }) {
  const describe = ({ message, unmapped, row, count }) => {
    if (unmapped) return `File is missing a recognized column for ${unmapped}. Use the field name from the template.`;
    return row ? `${message} ${count} affected. First issue at row or record ${row}.` : message;
  };
  return { errors: errors.map(describe), warnings: warnings.map(describe), warningKey };
}

function issueFor(rule, value, expected) {
  if (rule.kind === 'required') return blank(value) ? 'is required' : null;
  if (blank(value)) return null;
  switch (rule.kind) {
    case 'type':
      return (expected === 'text' ? typeof value === 'string'
        : expected === 'number' ? isNumber(value) : typeof value === 'boolean') ? null : `must be ${expected}`;
    case 'max_length': return typeof value === 'string' && value.length > expected ? `exceeds ${expected} characters` : null;
    case 'forbidden': return typeof value === 'string' && value.includes(expected) ? `contains forbidden text “${expected}”` : null;
    case 'minimum': return !isNumber(value) ? 'must be a number to check this limit' : value < expected ? `must be at least ${expected}` : null;
    case 'maximum': return !isNumber(value) ? 'must be a number to check this limit' : value > expected ? `must be at most ${expected}` : null;
    case 'choices': return expected.has(normalizeChoice(value)) ? null : 'must be one of: ' + rule.value.join(', ');
    case 'list_choices': {
      let choices = typeof value === 'string' ? value.split(',') : [];
      if (typeof value === 'string' && value.trimStart().startsWith('[')) {
        try { choices = JSON.parse(value); } catch { choices = []; }
      }
      return Array.isArray(choices) && choices.every((token) => typeof token === 'string' && expected.has(normalizeChoice(token))) &&
        (choices.length || String(value).trim() === '[]') ? null : 'contains a choice outside the allowed list: ' + rule.value.join(', ');
    }
    default: return null;
  }
}

function statusValue(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['1', 'yes', 'true'].includes(text)) return 'Planned';
  if (['0', 'no', 'false'].includes(text)) return 'Active';
  return value;
}

function validatePairs(entry, selected) {
  const sources = new Set(entry.fields.map(({ name }) => name));
  const targets = new Map(fieldsByLayer[entry.layer].map(({ key, label }) => [key, label]));
  const valid = Array.isArray(selected) && selected.every((pair) => Array.isArray(pair) && pair.length === 2 &&
    sources.has(pair[0]) && targets.has(pair[1]));
  if (!valid) throw new RequestError(400, 'Map uploaded fields to available target fields.');
  const from = new Set(selected.map(([source]) => source));
  const mapped = new Map(selected.map(([source, target]) => [target, source]));
  if (from.size !== selected.length || mapped.size !== selected.length) {
    throw new RequestError(400, 'Use each source and target field once.');
  }
  return { mapped, targets };
}

export const usesPreserveName = (layer) => ['parking_lots', 'trailheads', 'boardwalks'].includes(layer);
const preserveKey = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';

export async function validateMappedFile(file, entry, selected, rules, knownPreserves) {
  const { mapped, targets } = validatePairs(entry, selected);
  const result = { rows: 0, errors: [], warnings: [] };
  const defects = new Map();
  const checks = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const source = mapped.get(rule.field);
    const title = targets.get(rule.field);
    const list = rule.severity === 'error' ? result.errors : result.warnings;
    if (source) checks.push({ rule, source, title, list,
      expected: Array.isArray(rule.value) ? new Set(rule.value.map(normalizeChoice)) : rule.value });
    else if (rule.kind === 'required') list.push({ message: `Map ${title} to an uploaded field.`, unmapped: title });
  }

  const trailKey = entry.layer === 'trails' ? mapped.get('trail_name') : null;
  const preserveField = mapped.get('preserve_name');
  const categoryField = mapped.get('category');
  const preserveNames = new Set();
  const addIssue = (key, list, message, row) => {
    const existing = defects.get(key);
    if (existing) existing.count += 1;
    else {
      const defect = { message, row, count: 1 };
      defects.set(key, defect);
      list.push(defect);
    }
  };
  try {
    const schema = await readSchema(file, layers.get(entry.layer).geometry, (values, row) => {
      const name = preserveKey(values[preserveField]);
      if (entry.layer === 'preserves' && name) preserveNames.add(name);
      if (entry.layer === 'trailheads' && normalizeChoice(values[categoryField]) === 'start' && blank(values[preserveField])) {
        addIssue('start_preserve', result.errors, 'Start trailheads need a Preserve Name.', row);
      }
      if (knownPreserves && usesPreserveName(entry.layer) && name && !knownPreserves.has(name)) {
        addIssue('preserve_lookup', result.errors, 'Preserve Name must match a name in your Preserves data.', row);
      }
      if (trailKey && (blank(values[trailKey]) || String(values[trailKey]).trim().toLowerCase() === 'unknown')) return;
      for (const { rule, source, title, list, expected } of checks) {
        const value = entry.layer === 'trails' && rule.field === 'status' ? statusValue(values[source]) : values[source];
        const issue = issueFor(rule, value, expected);
        if (!issue) continue;
        addIssue(rule.field + ':' + rule.kind, list, title + ' ' + issue + '.', row);
      }
    });
    result.rows = schema.records;
    result.errors.push(...schema.errors);
    if (entry.layer === 'preserves') result.preserveNames = [...preserveNames];
    if (schema.signature !== entry.signature) result.errors.push({ message: 'This file no longer matches the submitted schema.' });
  } catch {
    result.errors.push({ message: 'The staged file could not be read. Ask for a replacement file.' });
  }
  if (result.warnings.length) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(result.warnings)));
    result.warningKey = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return result;
}

export async function inspectEntry(bucket, entry, mapping, rules, knownPreserves) {
  const source = await bucket.get(entry.objectKey);
  if (!source) return { rows: 0, errors: [{ message: 'The staged file is unavailable.' }], warnings: [] };
  const bytes = await source.arrayBuffer();
  return validateMappedFile(new File([bytes], entry.filename), entry, mapping, rules, knownPreserves);
}

export async function validateSubmissionLayer(env, body) {
  const row = await env.DB.prepare("SELECT layers FROM upload_submissions WHERE id = ?")
    .bind(typeof body.id === 'string' ? body.id : '').first();
  if (!row) throw new RequestError(404, 'This submission is unavailable.');
  const entry = JSON.parse(row.layers).find((layer) => layer.layer === body.layer);
  if (!entry) throw new RequestError(404, 'This layer is unavailable in the submission.');
  const rules = await rulesByLayer(env.DB);
  return json(await inspectEntry(env.BUCKET, entry, body.mapping, rules[entry.layer]));
}
