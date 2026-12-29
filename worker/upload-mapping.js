import fieldsByLayer from '../shared/layerFields.json';

const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const fieldKey = (value) => value.toLowerCase();

export function uploadMapping({ layer, fields, signature }, approved, settings) {
  const known = approved ? JSON.parse(approved.mapping) : [];
  if (approved?.signature === signature) return known;
  const targets = fieldsByLayer[layer];
  const claimed = new Set();
  const configured = new Map([...(settings?.fields ?? []), ...known].map(([source, target]) => [fieldKey(source), target]));
  return fields.flatMap(({ name }) => {
    const previous = configured.get(fieldKey(name));
    const candidates = targets.filter(({ key, label }) => {
      const source = normalize(name);
      return source && (source === normalize(key) || source === normalize(label) ||
        source === normalize(key.slice(0, 10)) || source === normalize(label.replaceAll(' ', '_').slice(0, 10)) ||
        (key === 'road_segm' && source === 'roadsegment'));
    });
    const target = targets.some(({ key }) => key === previous) ? previous : candidates.length === 1 ? candidates[0].key : null;
    if (!target || claimed.has(target)) return [];
    claimed.add(target);
    return [[name, target]];
  });
}
