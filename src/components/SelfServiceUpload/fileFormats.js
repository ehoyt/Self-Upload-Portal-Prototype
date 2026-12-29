import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';

const xlsxContentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';

async function checkWorkbook(files) {
  const manifest = files.find((entry) => entry.filename === '[Content_Types].xml');
  const workbook = files.find((entry) => entry.filename === 'xl/workbook.xml');
  if (workbook && manifest && manifest.uncompressedSize <= 2 * 1024 * 1024) {
    const contentTypes = await manifest.getData(new TextWriter());
    if (contentTypes.includes(xlsxContentType)) return null;
  }
  return 'Choose one Excel .xlsx workbook. ZIP folders and renamed files cannot be used.';
}

export async function checkFileContents(file, format) {
  const archive = new ZipReader(new BlobReader(file));
  try {
    const entries = await archive.getEntries();
    const files = entries.filter((entry) => {
      const name = entry.filename.replaceAll('\\', '/');
      return !entry.directory && !name.startsWith('__MACOSX/') && !name.split('/').at(-1).startsWith('._');
    });
    if (format === 'spreadsheet' && files.some((entry) => entry.encrypted)) return 'Choose a file without password protection.';
    return format === 'spreadsheet' ? await checkWorkbook(files) : null;
  } catch {
    return format === 'spreadsheet'
      ? 'Open the file in Excel and save it as an unencrypted .xlsx workbook.'
      : 'Choose a readable ZIP folder containing the shapefile.';
  } finally {
    await archive.close();
  }
}
