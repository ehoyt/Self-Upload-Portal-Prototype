import { RequestError, json } from './http.js';
import fieldsByLayer from '../shared/layerFields.json';
import template from '../shared/templateValidation.json';
import { ruleTypes, systemChecks } from '../shared/rule-types.js';

const idFor = ({ field, kind }) => field + ':' + kind;
const typeFor = new Map(ruleTypes.map((entry) => [entry.key, entry]));
const configuredNames = {
  preserves: 'preserve_name', parking_lots: 'preserve_name', trailheads: 'preserve_name',
  trails: 'trail_name', POIs: 'POI_name', boardwalks: 'boardwalk_name',
};

export function knownLayer(layer) {
  return typeof layer === 'string' && Object.hasOwn(fieldsByLayer, layer);
}

function defaults(layer, legacy) {
  const rules = [];
  for (const field of template[layer]) {
    const make = (kind, value, severity = 'error', enabled = true) => rules.push({
      layer, field: field.field, kind, value, severity, enabled, standard: true,
    });
    make('type', field.type, field.required ? 'error' : 'warning');
    if (field.required) make('required', null);
    if (field.maxLength) make('max_length',
      legacy?.maxNameLength && configuredNames[layer] === field.field ? legacy.maxNameLength : field.maxLength);
    if (field.choices?.length) {
      const list = layer === 'trails' && ['allowed_acts', 'prohibited_acts'].includes(field.field);
      const legacyPolicy = legacy?.optionalChoicePolicy;
      const severity = field.required || legacyPolicy === 'error' ? 'error' : 'warning';
      make(list ? 'list_choices' : 'choices', field.choices, severity);
    }
  }
  if (layer === 'trails') rules.push({
    layer, field: 'trail_name', kind: 'forbidden', value: '|', severity: 'error', enabled: true, standard: true,
  });
  return rules;
}

export async function rulesByLayer(db) {
  const [saved, previous] = await Promise.all([
    db.prepare('SELECT layer, field, kind, enabled, severity, config FROM validation_rules ORDER BY layer, field, kind').all(),
    db.prepare("SELECT layer, content FROM settings WHERE section = 'validation'").all(),
  ]);
  const older = new Map(previous.results.map(({ layer, content }) => [layer, JSON.parse(content)]));
  const rules = Object.fromEntries(Object.keys(template).map((layer) => [
    layer, new Map(defaults(layer, older.get(layer)).map((rule) => [idFor(rule), rule])),
  ]));
  for (const row of saved.results) {
    if (!knownLayer(row.layer)) continue;
    const key = idFor(row);
    rules[row.layer].set(key, {
      layer: row.layer, field: row.field, kind: row.kind, enabled: Boolean(row.enabled),
      severity: row.severity, value: JSON.parse(row.config), standard: rules[row.layer].has(key),
    });
  }
  return Object.fromEntries(Object.entries(rules).map(([layer, items]) => [layer, [...items.values()]]));
}

export async function validationCatalog(db) {
  return json({ rules: await rulesByLayer(db), types: ruleTypes, system: systemChecks });
}

function checkedInput(kind, value) {
  const input = typeFor.get(kind).input;
  if (!input) return null;
  if (input === 'type' && ['text', 'number', 'boolean'].includes(value)) return value;
  if (input === 'limit' && Number.isInteger(value) && value >= 1 && value <= 10000) return value;
  if (input === 'number' && typeof value === 'number' && Number.isFinite(value)) return value;
  if (input === 'text' && typeof value === 'string' && value.length >= 1 && value.length <= 64 && value.trim()) return value;
  if (input === 'choices' && Array.isArray(value) && value.length >= 1 && value.length <= 100 &&
      value.every((item) => typeof item === 'string' && item.trim() && item.length <= 160)) {
    const options = [...new Set(value.map((item) => item.trim()))];
    return options;
  }
  throw new RequestError(400, 'Enter a valid value for this rule.');
}

export async function saveRule(db, user, body) {
  const { layer, field, kind, enabled, severity, value } = body;
  if (!knownLayer(layer) || !fieldsByLayer[layer].some((entry) => entry.key === field) || !typeFor.has(kind) ||
      typeof enabled !== 'boolean' || !['error', 'warning'].includes(severity)) {
    throw new RequestError(400, 'Choose a layer, target field, rule type, and severity.');
  }
  const input = checkedInput(kind, value);
  if (body.create === true && (await rulesByLayer(db))[layer].some((rule) => rule.field === field && rule.kind === kind)) {
    throw new RequestError(409, 'This rule already exists. Edit it in the list.');
  }
  await db.prepare(`INSERT INTO validation_rules (layer, field, kind, enabled, severity, config, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (layer, field, kind) DO UPDATE SET enabled = excluded.enabled, severity = excluded.severity,
      config = excluded.config, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
    .bind(layer, field, kind, Number(enabled), severity, JSON.stringify(input), user.id).run();
  return json({ message: 'Validation rule saved.' });
}
