export const uploadLayers = [
  { key: 'parking_lots', label: 'Parking', geometry: 'Point' },
  { key: 'POIs', label: 'POIs', geometry: 'Point' },
  { key: 'preserves', label: 'Preserves', geometry: 'Polygon' },
  { key: 'trailheads', label: 'Trailheads', geometry: 'Point' },
  { key: 'trails', label: 'Trails', geometry: 'Line' },
  { key: 'boardwalks', label: 'Boardwalks', geometry: 'Line' },
];

export const uploadFormats = {
  shapefile: { label: 'Zipped Shapefile', extension: '.zip', invalid: 'Choose one ZIP folder (.zip) containing a shapefile.' },
  spreadsheet: { label: 'Excel Spreadsheet', extension: '.xlsx', invalid: 'Choose one Excel workbook (.xlsx).' },
};

export function checkSelectedFile(file, format) {
  const { extension, invalid } = uploadFormats[format];
  if (!file.name.toLowerCase().endsWith(extension)) return invalid;
  if (!file.size) return 'Choose a file that contains data.';
  return null;
}

export function reviewReady(selection) {
  return Boolean(selection.draft) && selection.status === 'reviewed' &&
    selection.errors.length === 0 &&
    (selection.warnings.length === 0 || selection.accepted);
}
