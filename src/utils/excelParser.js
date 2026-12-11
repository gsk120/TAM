import * as XLSX from 'xlsx/xlsx.mjs';
import { parseTransactionWorkbook } from '../../server/transaction-workbook.js';

export { parseTransactionWorkbook, detectDuplicates } from '../../server/transaction-workbook.js';

export async function parseExcelOrCsvFile(file, targetMonth) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const workbook = XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false });
        resolve(parseTransactionWorkbook(workbook, file.name, targetMonth));
      } catch (err) { reject(err); }
    };
    reader.onerror = (err) => reject(err);
    reader.readAsArrayBuffer(file);
  });
}
