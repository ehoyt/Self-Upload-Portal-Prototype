function checkParts(record, polygon, addIssue) {
  if (record.byteLength < 44) {
    addIssue('has incomplete geometry');
    return;
  }
  const parts = record.getInt32(36, true);
  const count = record.getInt32(40, true);
  const start = 44 + parts * 4;
  if (parts < 1 || count < 1 || start + count * 16 > record.byteLength) {
    addIssue('has incomplete geometry');
    return;
  }
  const minimum = polygon ? 4 : 2;
  for (let part = 0; part < parts; part++) {
    const first = record.getInt32(44 + part * 4, true);
    const after = part + 1 === parts ? count : record.getInt32(48 + part * 4, true);
    if (first < 0 || (part === 0 && first !== 0) || after > count || after - first < minimum) {
      addIssue('has a line or boundary with too few vertices');
      continue;
    }
    const originX = record.getFloat64(start + first * 16, true);
    const originY = record.getFloat64(start + first * 16 + 8, true);
    let lastX = 0;
    let lastY = 0;
    let area = 0;
    let hasLength = false;
    let coordinatesValid = true;
    for (let point = first; point < after; point++) {
      const x = record.getFloat64(start + point * 16, true) - originX;
      const y = record.getFloat64(start + point * 16 + 8, true) - originY;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        addIssue('has invalid coordinates');
        coordinatesValid = false;
        break;
      }
      area += lastX * y - lastY * x;
      hasLength ||= x !== lastX || y !== lastY;
      lastX = x;
      lastY = y;
    }
    if (!coordinatesValid) continue;
    if (!hasLength) addIssue('has a line or boundary with zero length');
    if (polygon && (lastX !== 0 || lastY !== 0 || area === 0)) addIssue('has an open or zero-area boundary');
  }
}

export function checkShapeRecords(header, shapeType, geometry, index) {
  const bytes = header.byteLength;
  if (header.getUint32(24) * 2 !== bytes || index.byteLength < 100 || (index.byteLength - 100) % 8 ||
      index.getUint32(0) !== 9994 || index.getInt32(32, true) !== shapeType || index.getUint32(24) * 2 !== index.byteLength) {
    throw new Error('The shapefile geometry and index are incomplete or do not match.');
  }
  let number = 0;
  const issues = new Map();
  for (let offset = 100; offset < bytes;) {
    number++;
    const addIssue = (reason) => {
      const existing = issues.get(reason);
      if (existing && existing.lastRow !== number) {
        existing.count++;
        existing.lastRow = number;
      }
      if (!existing) issues.set(reason, { message: `Shapefile record ${number} ${reason}.`, row: number, count: 1, lastRow: number });
    };
    if (offset + 12 > bytes) {
      addIssue('has incomplete geometry');
      break;
    }
    const length = header.getUint32(offset + 4) * 2;
    const begin = offset + 8;
    if (length < 4 || begin + length > bytes) {
      addIssue('has incomplete geometry');
      break;
    }
    const pointer = 100 + (number - 1) * 8;
    if (pointer + 8 > index.byteLength || index.getUint32(pointer) * 2 !== offset || index.getUint32(pointer + 4) * 2 !== length) {
      addIssue('does not match the shapefile index');
    }
    const record = new DataView(header.buffer, header.byteOffset + begin, length);
    if (record.getInt32(0, true) !== shapeType) {
      addIssue('has missing or incorrect geometry');
    } else if (geometry === 'Point') {
      if (length < 20 || !Number.isFinite(record.getFloat64(4, true)) || !Number.isFinite(record.getFloat64(12, true))) {
        addIssue('has invalid point coordinates');
      }
    } else {
      checkParts(record, geometry === 'Polygon', addIssue);
    }
    offset = begin + length;
  }
  const errors = [...issues.values()].map(({ lastRow, ...issue }) => issue);
  if (index.byteLength > 100 + number * 8) errors.push({ message: 'The shapefile index contains extra records.' });
  return { records: number, errors };
}
