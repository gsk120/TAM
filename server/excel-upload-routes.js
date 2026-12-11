import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import express from 'express';
import { currentKstMonth } from './asset-import.js';
import { hashUploadToken, uploadTokenPattern } from './excel-upload-token.js';
import {
  claimExcelUpload, ExcelUploadMemberError, findExcelUploadAccount,
  saveExcelUploadAssets, saveExcelUploadTransactions,
} from './db.js';

export const MAX_EXCEL_UPLOAD_BYTES = 6 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_EXCEL_UPLOAD_BYTES + 32 * 1024;
const PARSE_TIMEOUT_MS = 10_000;
const MAX_CONCURRENT_UPLOADS = 2;

const messages = {
  UNAUTHORIZED: '유효한 엑셀 업로드 토큰이 필요합니다.',
  INVALID_REQUEST: '구성원과 엑셀 파일을 확인하세요.',
  INVALID_MONTH: '대상 월을 YYYY-MM 형식으로 입력하세요.',
  INVALID_IDEMPOTENCY_KEY: '유효한 Idempotency-Key 헤더가 필요합니다.',
  INVALID_MEMBER: 'TAM에 등록된 구성원 이름과 정확히 일치하는 이름을 입력하세요.',
  INVALID_WORKBOOK: '거래 시트가 있는 유효한 엑셀 파일이 필요합니다.',
  UNSUPPORTED_FILE_TYPE: 'multipart/form-data로 .xlsx 또는 .xls 파일을 전송하세요.',
  FILE_LIMIT_EXCEEDED: '엑셀 파일의 크기 또는 워크시트 범위가 지원 한도를 초과했습니다.',
  FILE_PARSE_TIMEOUT: '엑셀 분석 시간 제한을 초과했습니다.',
  IDEMPOTENCY_KEY_CONFLICT: '같은 키로 다른 업로드 요청이 접수되었습니다.',
  IMPORT_TEMPORARILY_UNAVAILABLE: '엑셀 업로드를 처리하지 못했습니다. 같은 키로 다시 시도하세요.',
  RATE_LIMITED: '현재 엑셀을 처리하고 있습니다. 잠시 후 같은 키로 다시 시도하세요.',
};

class UploadError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function sendError(res, status, code, details) {
  if (status === 429 || status === 503) res.set('Retry-After', '3');
  return res.status(status).json({ code, message: messages[code], ...details });
}

async function readUpload(req) {
  let form;
  try {
    form = await new Response(req.body, {
      headers: { 'Content-Type': req.get('content-type') },
    }).formData();
  } catch {
    throw new UploadError(400, 'INVALID_REQUEST');
  }
  const fields = [...form.keys()];
  if (fields.some(key => !['file', 'memberName', 'month'].includes(key)) || new Set(fields).size !== fields.length) {
    throw new UploadError(400, 'INVALID_REQUEST');
  }
  const file = form.get('file');
  const memberName = form.get('memberName');
  const month = form.get('month') ?? '';
  if (typeof memberName !== 'string' || !memberName.trim() || memberName.length > 200 || memberName.includes('\0') ||
      !file || typeof file === 'string' || !file.size) {
    throw new UploadError(400, 'INVALID_REQUEST');
  }
  if (typeof month !== 'string' || (month !== '' && !/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(month))) {
    throw new UploadError(400, 'INVALID_MONTH');
  }
  if (file.size > MAX_EXCEL_UPLOAD_BYTES) throw new UploadError(413, 'FILE_LIMIT_EXCEEDED');
  const format = extname(file.name).toLowerCase().slice(1);
  if (!['xlsx', 'xls'].includes(format)) throw new UploadError(415, 'UNSUPPORTED_FILE_TYPE');
  return { file: Buffer.from(await file.arrayBuffer()), memberName, month, format };
}

function parseInWorker(file, format, month) {
  const worker = new Worker(new URL('./excel-upload-workbook.js', import.meta.url), {
    workerData: { file, format, month },
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 24 },
  });
  // Discard output from the workbook reader to keep input-derived text out of server logs.
  worker.stdout.resume();
  worker.stderr.resume();
  let timeout;
  return new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new UploadError(422, 'FILE_PARSE_TIMEOUT')), PARSE_TIMEOUT_MS);
    worker.once('message', ({ result, code }) => {
      if (result) resolve(result);
      else reject(new UploadError(code === 'FILE_LIMIT_EXCEEDED' ? 413 : 422, code));
    });
    worker.once('error', () => reject(new UploadError(422, 'INVALID_WORKBOOK')));
    worker.once('exit', () => reject(new UploadError(422, 'INVALID_WORKBOOK')));
  }).finally(async () => {
    clearTimeout(timeout);
    await worker.terminate();
  });
}

export function createExcelUploadRouter({
  authenticate = findExcelUploadAccount, claim = claimExcelUpload,
  parseWorkbook = parseInWorker, saveTransactions = saveExcelUploadTransactions,
  saveAssets = saveExcelUploadAssets, now = () => new Date(),
} = {}) {
  const router = express.Router();
  let activeUploads = 0;

  router.post('/', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') || '')?.[1];
    if (!token || !uploadTokenPattern.test(token)) return sendError(res, 401, 'UNAUTHORIZED');
    const account = await authenticate(hashUploadToken(token));
    if (!account) return sendError(res, 401, 'UNAUTHORIZED');
    res.locals.uploadAccount = account;
    const key = req.get('idempotency-key');
    if (!key || !/^[A-Za-z0-9_-]{16,100}$/.test(key)) return sendError(res, 400, 'INVALID_IDEMPOTENCY_KEY');
    res.locals.uploadKey = key;
    res.locals.receivedAt = now();
    if (!req.is('multipart/form-data')) return sendError(res, 415, 'UNSUPPORTED_FILE_TYPE');
    if (activeUploads >= MAX_CONCURRENT_UPLOADS) return sendError(res, 429, 'RATE_LIMITED');
    activeUploads++;
    const release = () => { activeUploads--; };
    // While the body is arriving a socket disconnect must release the slot.
    // After parsing begins, the handler owns the slot until processing finishes.
    res.locals.releaseUpload = release;
    res.once('close', release);
    next();
  }, express.raw({ type: 'multipart/form-data', limit: MAX_MULTIPART_BYTES, inflate: false }), async (req, res) => {
    const { uploadAccount: account, uploadKey: key, receivedAt, releaseUpload } = res.locals;
    if (res.destroyed) return;
    res.off('close', releaseUpload);
    try {
      const input = await readUpload(req);
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(['memberName', input.memberName, input.month, input.format]))
        .update(input.file)
        .digest('hex');
      const request = await claim(account.id, {
        key, fingerprint, month: input.month || currentKstMonth(receivedAt),
      });
      if (request.fingerprint !== fingerprint) return sendError(res, 409, 'IDEMPOTENCY_KEY_CONFLICT');

      const report = { importId: request.import_id, month: request.month };
      if (request.transaction_result && request.asset_result) {
        return res.json({ ...report, transactions: request.transaction_result, assets: request.asset_result });
      }
      const workbook = await parseWorkbook(input.file, input.format, request.month);
      report.transactions = request.transaction_result ||
        await saveTransactions(account, { key, memberName: input.memberName, workbook });
      try {
        report.assets = request.asset_result ||
          await saveAssets(account.id, { key, assets: workbook.assets, now: now() });
      } catch {
        report.assets = { status: 'failed', updatedCount: 0, heldCount: 0, reason: 'ASSET_SAVE_FAILED', retryable: true };
        return sendError(res, 503, 'IMPORT_TEMPORARILY_UNAVAILABLE', report);
      }
      return res.json(report);
    } finally {
      releaseUpload();
    }
  });

  router.use((error, _req, res, _next) => {
    if (res.destroyed) return;
    if (error instanceof UploadError) return sendError(res, error.status, error.code);
    if (error instanceof ExcelUploadMemberError) return sendError(res, 422, 'INVALID_MEMBER');
    if (error.type === 'entity.too.large') return sendError(res, 413, 'FILE_LIMIT_EXCEEDED');
    if (error.type === 'encoding.unsupported') return sendError(res, 415, 'UNSUPPORTED_FILE_TYPE');
    if (error.status === 400) return sendError(res, 400, 'INVALID_REQUEST');
    return sendError(res, 503, 'IMPORT_TEMPORARILY_UNAVAILABLE');
  });
  return router;
}
