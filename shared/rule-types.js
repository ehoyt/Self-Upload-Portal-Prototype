export const ruleTypes = [
  { key: 'required', label: 'Required Field', input: null },
  { key: 'type', label: 'Value Type', input: 'type' },
  { key: 'max_length', label: 'Maximum Text Length', input: 'limit' },
  { key: 'choices', label: 'Allowed Values', input: 'choices' },
  { key: 'list_choices', label: 'Allowed Comma-Separated Values', input: 'choices' },
  { key: 'forbidden', label: 'Forbidden Text', input: 'text' },
  { key: 'minimum', label: 'Minimum Number', input: 'number' },
  { key: 'maximum', label: 'Maximum Number', input: 'number' },
];

export const systemChecks = [
  ['File And Archive Format', 'One Excel workbook or one ZIP containing the shapefile and its matching index and attribute table.'],
  ['Archive And Workbook Structure', 'Files must be readable and unencrypted, with unique field names and at least one data record.'],
  ['Shapefile Geometry', 'The shape and index records must agree. Each record needs the expected geometry, finite coordinates, and nonempty lines or closed polygon rings as applicable.'],
  ['Mapping Integrity', 'Each uploaded field and target field can be used once. Targets must belong to the selected layer.'],
  ['Upload Order And Schema Changes', 'Preserves comes first. A new or changed schema goes through mapping approval.'],
  ['Preserve Name References', 'Start trailheads need a Preserve Name. Parking, trailhead, and boardwalk names are checked against the applicable Preserves data when it is available to the portal.'],
  ['Trail Name Exceptions', 'Skip attribute rules for blank or unknown Trail Names. Translate legacy Trail Status values before applying its rules.'],
];
