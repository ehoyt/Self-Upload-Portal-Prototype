import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js/index-native.js';
import { XMLParser } from 'fast-xml-parser';
import { checkShapeRecords } from './shapefile-geometry.js';

const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: false, parseTagValue: false, trimValues: false, processEntities: false });
const array = (value) => value === undefined ? [] : Array.isArray(value) ? value : [value];
const normalizePath = (name) => name.replaceAll('\\', '/');
const maxPart = 12 * 1024 * 1024;
const getBytes = (entry) => readPart(entry, new Uint8ArrayWriter());
const getText = (entry) => readPart(entry, new TextWriter());

async function readPart(entry, writer) {
  if (!entry || entry.encrypted || entry.uncompressedSize > maxPart) {
    throw new Error('A required file entry is missing, encrypted, or too large to inspect.');
  }
  return entry.getData(writer, { useWebWorkers: false, checkSignature: true });
}

function dbfValue(bytes, type, decoder) {
  const raw = decoder.decode(bytes).trim();
  if (type === 'I' && bytes.length === 4) return new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true);
  if (type === 'B' && bytes.length === 8) return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
  if (!raw) return '';
  if ((type === 'N' || type === 'F') && Number.isFinite(Number(raw))) return Number(raw);
  if (type === 'L' && /^[TYFN]$/i.test(raw)) return /^[TY]$/i.test(raw);
  return raw;
}

function readDbf(bytes, visitRecord, decoder) {
  if (bytes.length < 33) throw new Error('The shapefile attribute table is incomplete.');
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = header.getUint16(8, true);
  const recordCount = header.getUint32(4, true);
  const width = header.getUint16(10, true);
  if (length < 33 || length > bytes.length || bytes[length - 1] !== 13) throw new Error('The shapefile attribute header is invalid.');
  if (!recordCount) throw new Error('Add at least one record to the shapefile.');
  if (width < 2 || length + recordCount * width > bytes.length) throw new Error('The shapefile attribute records are incomplete.');
  const fields = [];
  const columns = [];
  let position = 1;
  for (let offset = 32; offset + 32 < length; offset += 32) {
    const name = decoder.decode(bytes.subarray(offset, offset + 11)).split('\0')[0].trim();
    const type = String.fromCharCode(bytes[offset + 11]);
    const size = bytes[offset + 16];
    fields.push({ name, type: `DBF ${type}(${size},${bytes[offset + 17]})` });
    columns.push({ name, type, position, size });
    position += size;
  }
  if (position > width) throw new Error('The shapefile attribute columns exceed the record width.');
  let records = 0;
  for (let index = 0; index < recordCount; index += 1) {
    const rowStart = length + index * width;
    if (bytes[rowStart] === 42) continue;
    records += 1;
    if (visitRecord) visitRecord(Object.fromEntries(columns.map(({ name, type, position: at, size }) =>
      [name, dbfValue(bytes.subarray(rowStart + at, rowStart + at + size), type, decoder)])), index + 1);
  }
  if (!records) throw new Error('Add at least one active record to the shapefile.');
  return { fields, records, recordCount };
}

async function shapefileDecoder(entry) {
  if (!entry || entry.uncompressedSize > 64) return new TextDecoder('windows-1252');
  const label = (await getText(entry)).trim();
  try {
    return new TextDecoder(label === '65001' ? 'utf-8' : /^125[0-8]$/.test(label) ? 'windows-' + label : label);
  } catch {
    return new TextDecoder('windows-1252');
  }
}

async function readShape(entries, geometry, visitRecord) {
  const files = new Map(entries.map((entry) => [normalizePath(entry.filename).toLowerCase(), entry]));
  const shapes = [...files.keys()].filter((name) => name.endsWith('.shp'));
  if (shapes.length !== 1) throw new Error('Include exactly one shapefile in the ZIP.');
  const base = shapes[0].slice(0, -4);
  const errors = [];
  let shapeType = null;
  let geometryCount;
  let attributes = { fields: [], records: 0 };
  const missingIndex = !files.has(base + '.shx');
  if (missingIndex) errors.push({ message: 'Include the matching .shx index file.' });

  try {
    const shape = await getBytes(files.get(shapes[0]));
    if (shape.length < 100) throw new Error('The shapefile geometry header is incomplete.');
    const header = new DataView(shape.buffer, shape.byteOffset, shape.byteLength);
    shapeType = header.getInt32(32, true);
    const compatible = { Point: [1, 11, 21], Line: [3, 13, 23], Polygon: [5, 15, 25] };
    if (header.getInt32(0, false) !== 9994 || !compatible[geometry]?.includes(shapeType)) {
      throw new Error(`This layer requires ${geometry.toLowerCase()} geometry.`);
    }
    if (!missingIndex) {
      const index = await getBytes(files.get(base + '.shx'));
      const result = checkShapeRecords(header, shapeType, geometry, new DataView(index.buffer, index.byteOffset, index.byteLength));
      errors.push(...result.errors);
      geometryCount = result.records;
    }
  } catch (error) {
    errors.push({ message: error.message });
  }

  if (files.has(base + '.dbf')) {
    try {
      const decoder = await shapefileDecoder(files.get(base + '.cpg'));
      attributes = readDbf(await getBytes(files.get(base + '.dbf')), visitRecord, decoder);
    } catch (error) {
      errors.push({ message: error.message });
    }
  } else {
    errors.push({ message: 'Include the matching .dbf attribute table.' });
  }
  if (attributes.recordCount !== undefined && geometryCount !== undefined && attributes.recordCount !== geometryCount) {
    errors.push({ message: 'The shapefile has different numbers of shapes and attribute records.' });
  }
  return { ...attributes, geometry: shapeType, errors };
}

function textNode(value) {
  if (typeof value === 'string') return value;
  return value?.['#text'] ?? '';
}

function stringItem(item) {
  return textNode(item?.t) || array(item?.r).map((run) => textNode(run.t)).join('');
}

function cellValue(cell, strings) {
  if (cell['@_t'] === 's') return strings[Number(textNode(cell.v))] ?? '';
  if (cell['@_t'] === 'inlineStr') return stringItem(cell.is);
  return textNode(cell.v);
}

function columnKey(cell) {
  return String(cell['@_r'] ?? '').match(/^[A-Z]+/)?.[0];
}

async function readWorkbook(entries, visitRecord) {
  const files = new Map(entries.map((entry) => [entry.filename, entry]));
  const manifest = await getText(files.get('[Content_Types].xml'));
  if (!manifest.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')) {
    throw new Error('Save the spreadsheet as an Excel .xlsx workbook.');
  }
  const workbook = xml.parse(await getText(files.get('xl/workbook.xml'))).workbook;
  const sheets = array(workbook?.sheets?.sheet);
  const sheet = sheets.find((entry) => entry['@_name'] === 'Attributes') ?? sheets[0];
  const relationships = xml.parse(await getText(files.get('xl/_rels/workbook.xml.rels'))).Relationships;
  const target = array(relationships?.Relationship).find((entry) => entry['@_Id'] === sheet?.['@_r:id'])?.['@_Target'] ?? '';
  const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  if (!path.startsWith('xl/worksheets/') || path.includes('..')) throw new Error('The workbook has no readable data worksheet.');
  const strings = files.has('xl/sharedStrings.xml') ?
    array(xml.parse(await getText(files.get('xl/sharedStrings.xml'))).sst?.si).map(stringItem) : [];
  const rows = array(xml.parse(await getText(files.get(path))).worksheet?.sheetData?.row);
  const header = array(rows[0]?.c).map((cell) => ({ column: columnKey(cell), name: String(cellValue(cell, strings)).trim() }))
    .filter((cell) => cell.column && cell.name);
  const headerColumns = new Map(header.map(({ column, name }) => [column, name]));
  const types = new Map(header.map(({ column }) => [column, new Set()]));
  const issues = new Map();
  const addIssue = (message, row) => {
    const existing = issues.get(message);
    if (existing) existing.count++;
    else issues.set(message, { message, row, count: 1 });
  };
  let records = 0;
  for (const row of rows.slice(1)) {
    let populated = false;
    const values = visitRecord ? new Map() : null;
    const rowNumber = Number(row['@_r']) || records + 2;
    for (const cell of array(row.c)) {
      const value = cellValue(cell, strings);
      if (value.trim() === '') continue;
      const column = columnKey(cell);
      const type = cell['@_t'];
      populated = true;
      if (type === 'e') addIssue(`Fix the Excel cell errors in column ${column ?? '(unknown)'}.`, rowNumber);
      if (!headerColumns.has(column)) {
        addIssue(`Add a header in the first row for column ${column ?? '(unknown)'}.`, rowNumber);
        continue;
      }
      if (type === 'e') continue;
      types.get(column).add(type === 'n' || !type ? 'Number' : type === 'b' ? 'Boolean' : type === 'd' ? 'Date' : 'Text');
      if (values) {
        const actual = (type === 'n' || !type) && Number.isFinite(Number(value)) ? Number(value)
          : type === 'b' ? value === '1' : type === 'd' ? new Date(value) : value;
        values.set(headerColumns.get(column), actual);
      }
    }
    if (populated) {
      records += 1;
      if (values) visitRecord(Object.fromEntries(values), rowNumber);
    }
  }
  if (!records) addIssue('Add at least one data row below the spreadsheet header.');
  return {
    geometry: null, records, errors: [...issues.values()],
    fields: header.map(({ column, name }) => ({ name, type: [...types.get(column)].sort().join('/') || 'Empty' })),
  };
}

export async function readSchema(file, geometry, visitRecord) {
  const format = file.name.toLowerCase().split('.').at(-1);
  if (format !== 'zip' && format !== 'xlsx') throw new Error('Choose one .zip shapefile or .xlsx workbook.');
  const archive = new ZipReader(new BlobReader(file));
  try {
    const entries = (await archive.getEntries()).filter((entry) => !entry.directory &&
      !entry.filename.startsWith('__MACOSX/') && !entry.filename.split('/').at(-1).startsWith('._'));
    const { fields, geometry: shapeType, records, errors } = format === 'zip' ? await readShape(entries, geometry, visitRecord) : await readWorkbook(entries, visitRecord);
    if (entries.some((entry) => entry.encrypted)) errors.push({ message: 'Choose a file without password protection.' });
    const keys = fields.map((field) => field.name.toLowerCase());
    if (!keys.length || keys.length > 128 || keys.some((key) => !key || key.length > 128) || new Set(keys).size !== keys.length) {
      errors.push({ message: 'Provide 1 to 128 unique, nonblank field names of up to 128 characters.' });
    }
    return {
      format,
      fields,
      records,
      errors,
      signature: JSON.stringify([format, shapeType, fields.map(({ name, type }) => [name, type])
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)]),
    };
  } finally {
    await archive.close();
  }
}
