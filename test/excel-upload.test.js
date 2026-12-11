import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import express from 'express';
import * as XLSX from 'xlsx/xlsx.mjs';
import { createExcelUploadRouter, MAX_EXCEL_UPLOAD_BYTES } from '../server/excel-upload-routes.js';
import { parseUploadWorkbook } from '../server/excel-upload-workbook.js';
import { generateUploadToken, hashUploadToken, uploadTokenPattern } from '../server/excel-upload-token.js';
import { buildAssetReview, sourceKey } from '../server/asset-import.js';
import { effectiveImportSelection, initialImportDecisions } from '../server/asset-import-selection.js';
import {
  claimExcelUpload, createExcelUploadToken, ExcelUploadMemberError, findExcelUploadAccount, listExcelUploadTokens, revokeExcelUploadToken,
  saveExcelUploadAssets, saveExcelUploadTransactions,
} from '../server/db.js';

const month = '2026-11';
const currentTime = new Date('2026-11-30T14:59:00Z');
const token = generateUploadToken();
const account = { id: 'test-a', username: 'upload-test' };

function sampleWorkbook(format = 'xlsx') {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['날짜', '타입', '대분류', '내용', '금액'],
    ['2026-11-01', '지출', '식비', '기존 거래', -1000],
    ['2026-11-02', '이체', '교통', '신규 거래', -2000],
    ['2026-11-03', '지출', '식비', '잘못된 금액', '1,2'],
    ['2026-10-01', '지출', '식비', '지난달 거래', -1000],
    ['2026-11-31', '지출', '식비', '잘못된 날짜', -500],
  ]), '가계부 내역');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['1. 재무현황'],
    ['분류', '상품명', '금액', '분류', '상품명', '금액'],
    ['현금', '연결된 통장', 123456],
    ['현금', '새 통장', 1234],
  ]), '뱅샐현황');
  return XLSX.write(workbook, { bookType: format, type: 'buffer', compression: true });
}

test('the Excel API uses the existing transaction classification and reports row errors for XLSX and XLS', () => {
  for (const format of ['xlsx', 'xls']) {
    const parsed = parseUploadWorkbook(sampleWorkbook(format), format, month);
    assert.deepEqual(parsed.transactions.map(tx => [tx.description, tx.type, tx.amount]),
      [['기존 거래', '지출', 1000], ['신규 거래', '계좌이체', 2000]]);
    assert.deepEqual(parsed.issues, {
      failedCount: 2, outOfMonthCount: 1,
      errors: [{ row: 4, code: 'INVALID_AMOUNT' }, { row: 6, code: 'INVALID_DATE' }],
    });
    assert.equal(parsed.assets.assets.length, 2);
  }
  assert.throws(() => parseUploadWorkbook(Buffer.from('날짜,내용,금액'), 'xlsx', month), /INVALID_WORKBOOK/);
  const bytes = sampleWorkbook();
  const end = bytes.lastIndexOf(Buffer.from('504b0506', 'hex'));
  bytes.writeUInt32LE(33 * 1024 * 1024, bytes.readUInt32LE(end + 16) + 24);
  assert.throws(() => parseUploadWorkbook(bytes, 'xlsx', month), /FILE_LIMIT_EXCEEDED/);
});

function upload(server, key, { memberName = '기석', memberField = 'memberName', targetMonth, credential = token, bytes = sampleWorkbook(), filename = 'sample.xlsx' } = {}) {
  const form = new FormData();
  form.append(memberField, memberName);
  form.append('file', new Blob([bytes]), filename);
  if (targetMonth !== undefined) form.append('month', targetMonth);
  const headers = { 'Idempotency-Key': key };
  if (credential) headers.Authorization = 'Bearer ' + credential;
  return fetch('http://127.0.0.1:' + server.address().port + '/api/imports/excel', { method: 'POST', headers, body: form });
}

test('HTTP upload validates input, pins the Korean month, and resumes only the incomplete phase', async t => {
  const app = express();
  const requests = new Map();
  const transactionReport = { status: 'completed', insertedCount: 2, duplicateCount: 0, failedCount: 2 };
  let transactionWrites = 0;
  let assetAttempts = 0;
  let time = currentTime;
  app.use('/api/imports/excel', createExcelUploadRouter({
    authenticate: async hash => hash === hashUploadToken(token) ? account : null,
    now: () => time,
    claim: async (userId, { key, fingerprint, month: selectedMonth }) => {
      assert.equal(userId, account.id);
      if (!requests.has(key)) requests.set(key, { import_id: 'sample-id', fingerprint, month: selectedMonth });
      return requests.get(key);
    },
    saveTransactions: async (user, { key, memberName, workbook }) => {
      assert.equal(user.id, account.id);
      if (memberName !== '기석') throw new ExcelUploadMemberError();
      transactionWrites++;
      assert.equal(workbook.transactions.length, 2);
      return requests.get(key).transaction_result = transactionReport;
    },
    saveAssets: async (userId, { key }) => {
      assert.equal(userId, account.id);
      if (++assetAttempts === 1) throw new Error('PRIVATE_DB_VALUE');
      return requests.get(key).asset_result = { status: 'skipped', updatedCount: 0, heldCount: 0, reason: 'NOT_CURRENT_MONTH' };
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');

  const key = 'external-import-request-001';
  assert.equal((await upload(server, key, { credential: generateUploadToken() })).status, 401);
  const invalidMonth = await upload(server, key, { targetMonth: '2026-13' });
  assert.equal(invalidMonth.status, 400);
  assert.equal((await invalidMonth.json()).code, 'INVALID_MONTH');
  assert.equal((await upload(server, key, { filename: 'sample.csv' })).status, 415);
  assert.equal((await upload(server, key, { bytes: Buffer.alloc(MAX_EXCEL_UPLOAD_BYTES + 65536) })).status, 413);
  const oldField = await upload(server, key, { memberField: 'memberId', memberName: 'm1' });
  assert.equal(oldField.status, 400);
  assert.equal((await oldField.json()).code, 'INVALID_REQUEST');
  const fullName = await upload(server, 'external-import-request-002', { memberName: '이기석' });
  assert.equal(fullName.status, 422);
  assert.equal((await fullName.json()).code, 'INVALID_MEMBER');

  const first = await upload(server, key, { targetMonth: '' });
  assert.equal(first.status, 503);
  const partial = await first.json();
  assert.deepEqual(partial.transactions, transactionReport);
  assert.equal(partial.assets.retryable, true);
  assert.equal(JSON.stringify(partial).includes('PRIVATE_DB_VALUE'), false);
  time = new Date('2026-11-30T15:01:00Z');
  const retry = await upload(server, key);
  assert.equal(retry.status, 200);
  const result = await retry.json();
  assert.equal(result.month, month);
  assert.equal(result.assets.reason, 'NOT_CURRENT_MONTH');
  assert.deepEqual(await (await upload(server, key)).json(), result);
  assert.equal((await upload(server, key, { memberName: '승주' })).status, 409);
  assert.equal(transactionWrites, 1);
  assert.equal(assetAttempts, 2);
});

const pgModule = process.env.TAM_TEST_PGLITE_MODULE;

test('isolated PostgreSQL executes the migration and commits transaction and asset phases once', { skip: !pgModule }, async t => {
  const { PGlite } = await import(pathToFileURL(pgModule).href);
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, params) => {
    if (!params) return db.exec(sql);
    const result = await db.query(sql, params);
    return { ...result, rowCount: result.affectedRows ?? result.rows.length };
  };
  let tail = Promise.resolve();
  const pool = {
    query,
    async connect() {
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      return { query, release };
    },
  };
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE users (id text PRIMARY KEY, username text);
    CREATE TABLE settings (user_id text, key text, value text, PRIMARY KEY (user_id, key));
    CREATE TABLE monthly_assets (user_id text, year_month text, asset_data text, updated_at text, PRIMARY KEY (user_id, year_month));
    CREATE TABLE transactions (id text, user_id text, date text, amount bigint CHECK (amount <> 9009), category text, category_id text,
       subcategory text, type text, description text, memo text, account text, payment_method text, asset_type text, owner text, created_at text,
       PRIMARY KEY (user_id, id));
    INSERT INTO users VALUES ('test-a','upload-test'), ('test-b','other-test');
    INSERT INTO transactions (id,user_id,date,amount,category,type,description) VALUES
       ('a','test-a','2026-11-01',1000,'식비','지출','기존 거래'),
       ('b','test-b','2026-11-02',2000,'교통','계좌이체','신규 거래');
  `);
  const migration = await readFile(new URL('../server/sql/001-excel-upload.sql', import.meta.url), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  const { rows: [permissions] } = await db.query("SELECT has_table_privilege('anon', 'public.excel_upload_tokens', 'SELECT') AS public_access");
  assert.equal(permissions.public_access, false);

  assert.ok(uploadTokenPattern.test(token));
  const hash = hashUploadToken(token);
  assert.equal(await createExcelUploadToken('missing-account', hash, pool), false);
  assert.equal(await createExcelUploadToken(account.id, hash, pool), true);
  assert.deepEqual(await findExcelUploadAccount(hash, pool), account);
  assert.deepEqual(await listExcelUploadTokens(account.id, pool), [{ token_hash: hash, is_active: true }]);
  assert.equal(await revokeExcelUploadToken('test-b', hash, pool), false);

  const linkedKey = sourceKey('m1', 'asset', '연결된 통장');
  const member = { id: 'm1', name: '기석' };
  const structure = { cashItems: [{ id: 'bank', name: '연결된 통장', owner: member.name }], investItems: [], debtItems: [] };
  const mappings = { version: 1, entries: { [linkedKey]: { group: 'cashItems', targetId: 'bank', memberId: 'm1' } } };
  for (const [name, value] of Object.entries({
    familyMembers: [member], assetStructure: structure, assetImportMappings: mappings,
    categories: [{ id: 'transport', name: '교통' }],
  })) {
    await db.query('INSERT INTO settings VALUES ($1,$2,$3)', [account.id, name, JSON.stringify(value)]);
  }
  await db.query("INSERT INTO settings VALUES ($1,'familyMembers',$2)", ['test-b', JSON.stringify([{ id: 'm1', name: '승주' }])]);
  const workbook = parseUploadWorkbook(sampleWorkbook(), 'xlsx', month);
  const review = buildAssetReview(workbook.assets, member, structure, mappings, month);
  const decisions = initialImportDecisions(review);
  assert.deepEqual(review.filter(row => effectiveImportSelection(row, decisions, review)).map(row => row.key), [linkedKey]);

  const key = 'db-test-excel-000001';
  const claims = await Promise.all([1, 2].map(() => claimExcelUpload(account.id, { key, month, fingerprint: hash }, pool)));
  assert.equal(claims[0].import_id, claims[1].import_id);
  const failedWorkbook = { ...workbook, transactions: [...workbook.transactions, { ...workbook.transactions[1], amount: 9009 }] };
  for (const memberName of ['이기석', '기석 ', '승주', 'm1']) {
    await assert.rejects(saveExcelUploadTransactions(account, { key, memberName, workbook }, pool), ExcelUploadMemberError);
  }
  const setMembers = members => db.query("UPDATE settings SET value=$2 WHERE user_id=$1 AND key='familyMembers'", [account.id, JSON.stringify(members)]);
  await setMembers([member, { id: 'm2', name: member.name }]);
  await assert.rejects(saveExcelUploadTransactions(account, { key, memberName: member.name, workbook }, pool), ExcelUploadMemberError);
  await setMembers([member]);
  await assert.rejects(saveExcelUploadTransactions(account, { key, memberName: member.name, workbook: failedWorkbook }, pool), { code: '23514' });
  assert.equal((await db.query("SELECT count(*)::int AS count FROM transactions WHERE user_id='test-a'")).rows[0].count, 1);

  const saved = await Promise.all([1, 2].map(() => saveExcelUploadTransactions(account, { key, memberName: member.name, workbook }, pool)));
  assert.deepEqual(saved[0], saved[1]);
  assert.equal(saved[0].insertedCount, 1);
  assert.equal(saved[0].duplicateCount, 1);
  const replayedClaim = await claimExcelUpload(account.id, { key, month, fingerprint: hash }, pool);
  assert.deepEqual(replayedClaim.transaction_result, saved[0]);
  const transactions = await db.query("SELECT owner, category_id FROM transactions WHERE user_id='test-a' AND description='신규 거래'");
  assert.deepEqual(transactions.rows, [{ owner: member.name, category_id: 'transport' }]);
  const anotherKey = 'db-test-excel-000002';
  await claimExcelUpload(account.id, { key: anotherKey, month, fingerprint: hash }, pool);
  const repeat = await saveExcelUploadTransactions(account, { key: anotherKey, memberName: member.name, workbook }, pool);
  assert.equal(repeat.insertedCount, 0);
  assert.equal(repeat.duplicateCount, 2);

  const renamed = { ...member, name: '변경된 이름' };
  await setMembers([renamed, { id: 'm2', name: member.name }]);
  structure.cashItems[0].owner = renamed.name;
  await db.query("UPDATE settings SET value=$2 WHERE user_id=$1 AND key='assetStructure'", [account.id, JSON.stringify(structure)]);
  const result = await saveExcelUploadAssets(account.id, { key, assets: workbook.assets, now: currentTime }, pool);
  assert.deepEqual(result, { status: 'completed', updatedCount: 1, heldCount: 1 });
  const replay = await saveExcelUploadAssets(account.id, { key, assets: null, now: new Date() }, pool);
  assert.deepEqual(replay, result);
  const { rows: [snapshot] } = await db.query('SELECT asset_data FROM monthly_assets WHERE user_id=$1', [account.id]);
  assert.deepEqual(JSON.parse(snapshot.asset_data).cash, { bank: 123456 });
  const pastMonth = await saveExcelUploadAssets(account.id, {
    key: anotherKey, assets: workbook.assets, now: new Date('2026-11-30T15:01:00Z'),
  }, pool);
  assert.equal(pastMonth.reason, 'NOT_CURRENT_MONTH');

  assert.equal(await revokeExcelUploadToken(account.id, hash, pool), true);
  assert.equal(await findExcelUploadAccount(hash, pool), null);
});
