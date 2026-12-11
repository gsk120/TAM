import { inflateRawSync } from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx/xlsx.mjs';
import { parseAssetWorkbook } from './asset-import.js';
import { parseTransactionWorkbook } from './transaction-workbook.js';

const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 256;
const MAX_SHEETS = 20;
const MAX_DATA_ROWS = 10_000;
const MAX_COLUMNS = 100;
const MAX_RANGE_CELLS = 1_000_000;

export class ExcelFileError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function validateXlsxArchive(bytes) {
  // Only accept single-disk, non-ZIP64 workbooks with bounded member sizes.
  const invalid = () => { throw new ExcelFileError('INVALID_WORKBOOK'); };
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) invalid();
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557)) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
    end -= 1;
  }
  if (end < Math.max(0, bytes.length - 65557) || end !== bytes.lastIndexOf(Buffer.from('504b0506', 'hex')) ||
      bytes.readUInt32LE(end + 4) !== 0) invalid();
  const entryCount = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  let entry = bytes.readUInt32LE(end + 16);
  const directoryStart = entry;
  if (entryCount !== bytes.readUInt16LE(end + 8) || entry + directorySize !== end) invalid();
  if (entryCount > MAX_ENTRIES) throw new ExcelFileError('FILE_LIMIT_EXCEEDED');

  let totalSize = 0;
  const names = new Set();
  for (let index = 0; index < entryCount; index++) {
    if (entry + 46 > end || bytes.readUInt32LE(entry) !== 0x02014b50) invalid();
    const flags = bytes.readUInt16LE(entry + 8);
    const method = bytes.readUInt16LE(entry + 10);
    const length = bytes.readUInt32LE(entry + 20);
    const expanded = bytes.readUInt32LE(entry + 24);
    const nameLength = bytes.readUInt16LE(entry + 28);
    const nameEnd = entry + 46 + nameLength;
    const local = bytes.readUInt32LE(entry + 42);
    const next = nameEnd + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32);
    if (next > end || !nameLength || bytes.readUInt16LE(entry + 34) !== 0 || (flags & 1) || ![0, 8].includes(method)) invalid();
    if (expanded > MAX_EXPANDED_BYTES - totalSize) throw new ExcelFileError('FILE_LIMIT_EXCEEDED');
    totalSize += expanded;
    const name = bytes.toString('utf8', entry + 46, nameEnd).toLowerCase();
    if (names.has(name)) invalid();
    names.add(name);
    if (local + 30 > directoryStart || bytes.readUInt32LE(local) !== 0x04034b50) invalid();
    const localNameLength = bytes.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
    if (start + length > directoryStart || bytes.readUInt16LE(local + 8) !== method ||
        bytes.readUInt16LE(local + 6) !== flags || localNameLength !== nameLength ||
        !bytes.subarray(local + 30, local + 30 + nameLength).equals(bytes.subarray(entry + 46, nameEnd))) invalid();
    const localLength = bytes.readUInt32LE(local + 18);
    const localExpanded = bytes.readUInt32LE(local + 22);
    if (flags & 8) {
      const descriptor = start + length;
      if (descriptor + 12 > directoryStart) invalid();
      const dataOffset = bytes.readUInt32LE(descriptor) === 0x08074b50 ? descriptor + 4 : descriptor;
      if (dataOffset + 12 > directoryStart || bytes.readUInt32LE(dataOffset + 4) !== length ||
          bytes.readUInt32LE(dataOffset + 8) !== expanded ||
          (localLength !== 0 && localLength !== length) || (localExpanded !== 0 && localExpanded !== expanded)) invalid();
    } else if (localLength !== length || localExpanded !== expanded) invalid();
    if (method === 0 && (length !== expanded || localLength !== length)) invalid();
    if (method === 8) {
      const { buffer, engine } = inflateRawSync(bytes.subarray(start, start + length), {
        maxOutputLength: Math.max(expanded, 1), info: true,
      });
      if (buffer.length !== expanded || engine.bytesWritten !== length) invalid();
    }
    entry = next;
  }
  if (entry !== end || !names.has('[content_types].xml') || !names.has('xl/workbook.xml') ||
      names.has('xl/vbaproject.bin')) invalid();
}

function validateRanges(workbook) {
  if (workbook.SheetNames.length > MAX_SHEETS) throw new ExcelFileError('FILE_LIMIT_EXCEEDED');
  let totalCells = 0;
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const reference = sheet['!fullref'] || sheet['!ref'];
    if (!reference) continue;
    const { s, e } = XLSX.utils.decode_range(reference);
    if (![s.r, s.c, e.r, e.c].every(Number.isSafeInteger) || s.r < 0 || s.c < 0 || s.r > e.r || s.c > e.c) {
      throw new ExcelFileError('INVALID_WORKBOOK');
    }
    totalCells += (e.r - s.r + 1) * (e.c - s.c + 1);
    if (e.r >= MAX_DATA_ROWS + 10 || e.c >= MAX_COLUMNS || totalCells > MAX_RANGE_CELLS) {
      throw new ExcelFileError('FILE_LIMIT_EXCEEDED');
    }
  }
}

export function parseUploadWorkbook(file, format, month) {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (format === 'xlsx') {
    validateXlsxArchive(bytes);
  } else {
    const compoundFile = Buffer.from('d0cf11e0a1b11ae1', 'hex');
    if (!bytes.subarray(0, 8).equals(compoundFile)) throw new ExcelFileError('INVALID_WORKBOOK');
    const container = XLSX.CFB.read(bytes, { type: 'buffer' });
    if (!XLSX.CFB.find(container, 'Workbook') && !XLSX.CFB.find(container, 'Book')) {
      throw new ExcelFileError('INVALID_WORKBOOK');
    }
  }

  const workbook = XLSX.read(bytes, { type: 'buffer', cellDates: false, sheetRows: MAX_DATA_ROWS + 11 });
  validateRanges(workbook);
  const issues = { failedCount: 0, outOfMonthCount: 0, errors: [] };
  const transactions = parseTransactionWorkbook(workbook, '', month, {
    reject(row, code) {
      issues.failedCount++;
      if (issues.errors.length < 50) issues.errors.push({ row, code });
    },
    outsideMonth() { issues.outOfMonthCount++; },
  });
  if (transactions.length + issues.failedCount + issues.outOfMonthCount > MAX_DATA_ROWS) {
    throw new ExcelFileError('FILE_LIMIT_EXCEEDED');
  }

  try {
    return { transactions, issues, assets: parseAssetWorkbook(workbook, month) };
  } catch {
    return { transactions, issues, assets: null };
  }
}

if (parentPort && workerData) {
  try {
    parentPort.postMessage({ result: parseUploadWorkbook(workerData.file, workerData.format, workerData.month) });
  } catch (error) {
    parentPort.postMessage({ code: error instanceof ExcelFileError ? error.code : 'INVALID_WORKBOOK' });
  }
}
