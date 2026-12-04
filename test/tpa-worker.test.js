import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createConnection } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { createWorkerDatabase } from '../server/db.js';
import { workerPaths } from '../pc-agent/platform.mjs';
import { createAnalysis, startTpaWorker } from '../pc-agent/tpa-worker.mjs';

const unix = process.platform !== 'win32';
const job = (key, text = '지난달 식비를 알려줘') => ({
  requestId: key.repeat(64), text, referenceDate: '2026-10-15',
});

async function fixture(t) {
  const socketDir = await mkdtemp('/tmp/tam-tpa-');
  const stateDir = path.join(socketDir, 'state');
  const cleanup = [];
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      await rm(socketDir, { recursive: true, force: true });
    }
  });
  return {
    cleanup,
    socketDir, stateDir, userId: 'fixture-owner',
    workerSocket: path.join(socketDir, 'worker.sock'),
    resultsSocket: path.join(socketDir, 'tpa-results.sock'),
    retryMs: 25,
    log: console.warn,
    async record(id) {
      try {
        return JSON.parse(await readFile(path.join(stateDir, 'jobs', id + '.json'), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    },
  };
}

async function until(read) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < deadline, 'expected Worker state was not reached');
    await delay(20);
  }
}

function post(socketPath, body) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, path: '/jobs', method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' }, agent: false,
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function mockTpa(socketPath, callback) {
  const server = createServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/finance/results');
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) body += chunk;
    callback(JSON.parse(body), res);
  });
  server.listen(socketPath);
  await once(server, 'listening');
  return () => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

test('local Worker durably deduplicates submissions and delivers completed/failed results', { skip: !unix }, async t => {
  const f = await fixture(t);
  const calls = [];
  const results = new Map();
  const worker = await startTpaWorker({
    ...f,
    analyze: async input => {
      calls.push(input);
      if (input.text === '실패') throw new Error('synthetic error');
      if (input.text === '초과') return '😀'.repeat(100001);
      return '😀'.repeat(100000);
    },
  });
  f.cleanup.push(() => worker.close());
  const stopTpa = await mockTpa(f.resultsSocket, (result, res) => {
    results.set(result.requestId, result);
    res.writeHead(204).end();
  });
  f.cleanup.push(stopTpa);
  await assert.rejects(startTpaWorker({ ...f, analyze: () => {} }), { code: 'EADDRINUSE' });

  const first = job('a');
  assert.equal((await stat(f.workerSocket)).mode & 0o777, 0o600);
  assert.deepEqual(await Promise.all([
    post(f.workerSocket, { ...first, userId: 'ignored' }), post(f.workerSocket, first),
  ]), [202, 202]);
  assert.equal((await f.record(first.requestId))?.fingerprint.length, 64);
  assert.equal(await post(f.workerSocket, { ...first, text: first.text + ' ' }), 409);
  assert.equal(await post(f.workerSocket, { ...first, referenceDate: '2026-10-16' }), 409);
  assert.equal(await post(f.workerSocket, { ...first, referenceDate: '2026-02-29' }), 400);
  assert.equal(await post(f.workerSocket, { ...first, requestId: 'A'.repeat(64) }), 400);

  const lost = job('b');
  const body = JSON.stringify(lost);
  const client = createConnection({ path: f.workerSocket });
  await once(client, 'connect');
  // Send a complete request while discarding its acceptance response.
  client.write('POST /jobs HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  try { await until(() => f.record(lost.requestId)); } finally { client.destroy(); }
  assert.equal(await post(f.workerSocket, lost), 202);

  assert.equal(await post(f.workerSocket, job('c', '실패')), 202);
  assert.equal(await post(f.workerSocket, job('d', '초과')), 202);
  await until(() => results.size === 4);
  assert.deepEqual(calls, [first, lost, job('c', '실패'), job('d', '초과')]);
  assert.equal(results.get(first.requestId).status, 'completed');
  assert.equal(results.get(first.requestId).answer.length, 200000);
  for (const key of ['c', 'd']) {
    const { requestId } = job(key);
    assert.deepEqual(results.get(requestId), { requestId, status: 'failed' });
  }
  await until(async () => !(await f.record(first.requestId)).result);
  assert.equal(await post(f.workerSocket, first), 202);
  assert.equal(calls.length, 4);
});

async function bootTestWorker(f, hold) {
  const source = `
    import { startTpaWorker } from ${JSON.stringify(new URL('../pc-agent/tpa-worker.mjs', import.meta.url).href)};
    const worker = await startTpaWorker({
      ...JSON.parse(process.env.FIXTURE), retryMs: 25,
      analyze: async ({ requestId }) => {
        process.send(requestId);
        if (requestId === ${JSON.stringify(hold)}) await new Promise(() => {});
        return '복구 답변 ' + requestId;
      },
    });
    process.once('SIGTERM', async () => { await worker.close(); process.disconnect(); });
    process.once('disconnect', () => process.exit());
    process.send('ready');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, FIXTURE: JSON.stringify(f) }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const calls = [];
  const ready = new Promise(resolve => child.on('message', value => {
    if (value === 'ready') resolve(value);
    else calls.push(value);
  }));
  const closed = once(child, 'exit');
  const handle = {
    calls,
    async stop(signal = 'SIGTERM') {
      child.kill(signal);
      return closed;
    },
  };
  f.cleanup.push(() => handle.stop('SIGKILL'));
  assert.equal(await Promise.race([ready, closed]), 'ready');
  return handle;
}

test('SIGKILL recovery replays the durable result through TPA downtime and lost 204', { skip: !unix }, async t => {
  const f = await fixture(t);
  const completed = job('e');
  const pending = job('f');
  const first = await bootTestWorker(f, pending.requestId);
  assert.equal(await post(f.workerSocket, completed), 202);
  const ready = await until(async () => (await f.record(completed.requestId))?.result);
  assert.equal(await post(f.workerSocket, pending), 202);
  await until(() => first.calls.includes(pending.requestId));
  assert.deepEqual((await f.record(pending.requestId)).job, pending);
  const [, signal] = await first.stop('SIGKILL');
  assert.equal(signal, 'SIGKILL');

  const second = await bootTestWorker(f, null);
  assert.equal(await post(f.workerSocket, completed), 202);
  assert.equal(await post(f.workerSocket, pending), 202);
  const attempts = [];
  const stored = new Map();
  const stopTpa = await mockTpa(f.resultsSocket, (result, res) => {
    attempts.push(result);
    if (!stored.has(result.requestId)) {
      stored.set(result.requestId, result);
      res.destroy(); // Lost response after the result was committed at TPA.
      return;
    }
    assert.deepEqual(result, stored.get(result.requestId));
    res.writeHead(204).end();
  });
  f.cleanup.push(stopTpa);
  for (const id of [completed.requestId, pending.requestId]) {
    await until(async () => Object.keys(await f.record(id)).length === 1);
    assert.equal(attempts.filter(result => result.requestId === id).length, 2);
  }
  assert.deepEqual(stored.get(completed.requestId), ready);
  assert.deepEqual(first.calls, [completed.requestId, pending.requestId]);
  assert.deepEqual(second.calls, [pending.requestId]);
  assert.deepEqual(await second.stop(), [0, null]);

  const third = await bootTestWorker(f, null);
  assert.equal(await post(f.workerSocket, completed), 202);
  assert.equal(await post(f.workerSocket, { ...completed, text: '다른 질문' }), 409);
  assert.deepEqual(await third.stop(), [0, null]);
  assert.deepEqual(third.calls, []);
  assert.equal(attempts.length, 4);
});

test('Worker analysis reads only the configured PostgreSQL account with web AI disabled', async t => {
  const oldEnabled = process.env.AI_ENABLED;
  process.env.AI_ENABLED = 'false';
  t.after(() => {
    if (oldEnabled === undefined) delete process.env.AI_ENABLED;
    else process.env.AI_ENABLED = oldEnabled;
  });
  const calls = [];
  let abortAfterQuery;
  t.mock.method(pg.Pool.prototype, 'query', async (sql, args) => {
    calls.push({ sql, args });
    abortAfterQuery?.abort();
    const rows = sql.includes('FROM users') ? [{ id: 'fixture-owner' }]
      : sql.includes('FROM transactions') ? [{ date: '2026-09-07', amount: '800', category: '식비', type: '지출' }]
      : [];
    return { rows };
  });
  const db = createWorkerDatabase({ connectionString: 'postgres://test@127.0.0.1/fixture', userId: 'fixture-owner' });
  t.after(db.close);
  const analyze = createAnalysis({
    load: db.load,
    run: async prompt => {
      const context = JSON.parse(prompt);
      assert.equal(context.questionReferenceDate, '2026-10-15');
      assert.equal(context.defaultQuestionMonth, '2026-10');
      assert.equal(context.snapshot.rules.version, 'finance-v1');
      assert.equal(context.snapshot.data.transactions[0].amount, 800);
      assert.deepEqual(context.previousConversation, []);
      return '합성 테스트 답변';
    },
  });
  assert.equal(await analyze({ ...job('a'), userId: 'untrusted' }, new AbortController().signal), '합성 테스트 답변');
  assert.equal(calls.length, 6);
  for (const { sql, args } of calls) {
    assert.match(sql, /^SELECT .* WHERE (?:user_)?id = \$1/);
    assert.deepEqual(args, ['fixture-owner']);
  }
  abortAfterQuery = new AbortController();
  await assert.rejects(analyze(job('a'), abortAfterQuery.signal), { name: 'AbortError' });
  assert.equal(calls.length, 7);
});

test('production Worker entry is idle with AI disabled and never connects to the old AP or DB', { skip: !unix }, async t => {
  const f = await fixture(t);
  let connections = 0;
  const trap = createServer();
  trap.on('connection', socket => { connections++; socket.destroy(); });
  trap.listen(0, '127.0.0.1');
  await once(trap, 'listening');
  f.cleanup.push(() => trap.close());
  const port = trap.address().port;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../pc-agent/tpa-worker.mjs', import.meta.url))], {
    cwd: f.socketDir, stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, AI_ENABLED: 'false', AI_ENABLE: 'false',
      AI_SERVER_URL: `http://127.0.0.1:${port}`, AI_WORKER_SECRET: 'synthetic-legacy-token-0123456789',
      DATABASE_URL: `postgresql://test@127.0.0.1:${port}/test`,
      TPA_FINANCE_USER_ID: f.userId, TPA_FINANCE_SOCKET_DIR: f.socketDir, TPA_FINANCE_STATE_DIR: f.stateDir,
    },
  });
  const closed = once(child, 'exit');
  f.cleanup.push(() => { child.kill('SIGKILL'); return closed; });
  const ready = once(child.stdout, 'data').then(([data]) => data.toString());
  assert.match((await Promise.race([ready, closed])).toString(), /Unix 소켓/);
  await delay(3300);
  assert.equal(connections, 0);
  child.kill('SIGTERM');
  assert.deepEqual(await closed, [0, null]);
});

test('./tam uses one managed Worker for web and Telegram and isolates web authentication failure', {
  skip: process.platform !== 'darwin', timeout: 20000,
}, async t => {
  const f = await fixture(t);
  const launcher = fileURLToPath(new URL('../tam', import.meta.url));
  const testEntry = fileURLToPath(new URL('./fixtures/worker-child.mjs', import.meta.url));
  const cli = fileURLToPath(new URL('./fixtures/worker-cli.mjs', import.meta.url));
  const local = path.join(f.socketDir, 'worker.local');
  const mockNode = path.join(f.socketDir, 'mock-node');
  await writeFile(mockNode, '#!/bin/sh\nshift\nexec "$TAM_TEST_NODE" "$TAM_TEST_ENTRY" "$@"\n', { mode: 0o700 });
  const env = { ...process.env };
  for (const name of ['AI_ENABLED', 'AI_ENABLE', 'AI_WORKER_SECRET', 'AI_SERVER_URL', 'AI_CODEX_EXECUTABLE',
    'DATABASE_URL', 'TPA_FINANCE_USER_ID', 'TPA_FINANCE_SOCKET_DIR', 'TPA_FINANCE_STATE_DIR', 'CODEX_HOME']) delete env[name];
  Object.assign(env, {
    AI_WORKER_NODE: mockNode, TAM_TEST_NODE: process.execPath, TAM_TEST_ENTRY: testEntry,
    TAM_TEST_LOCAL: local, TAM_TEST_TPA_FIXTURE: '1', TAM_TEST_FINANCE_USER_ID: f.userId,
  });
  const execute = promisify(execFile);
  const invoke = command => execute(launcher, [command], { env, cwd: '/tmp' });
  const secret = 'synthetic-unified-worker-token-0123456789';
  const requests = [];
  const webJob = { id: 'fixture-web-job', attempt: 'fixture-attempt', question: '웹 분석' };
  let claims = 0;
  const ap = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + secret);
    let input = '';
    for await (const chunk of req) input += chunk;
    const action = req.url.split('/').at(-1);
    requests.push([action, JSON.parse(input)]);
    if (action === 'claim' && ++claims > 1) return res.writeHead(claims === 2 ? 503 : 401).end();
    res.setHeader('Content-Type', 'application/json');
    const response = action === 'claim' ? {
      job: webJob, scope: { userId: 'web-owner', conversationId: 'fixture-conversation' },
    } : action === 'context' ? {
      snapshot: { rules: { instructions: 'fixture rules' } }, history: [], question: webJob.question,
    } : { success: true };
    res.end(JSON.stringify(response));
  });
  ap.listen(0, '127.0.0.1');
  await once(ap, 'listening');
  f.cleanup.push(() => new Promise(resolve => { ap.close(resolve); ap.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + ap.address().port;
  const { authHome } = workerPaths(base, env, local);
  await mkdir(authHome, { recursive: true, mode: 0o700 });
  await writeFile(path.join(authHome, 'auth.json'), 'synthetic login', { mode: 0o600 });
  await writeFile(path.join(local, 'worker.env'),
    `AI_SERVER_URL=${base}\nAI_WORKER_SECRET=${secret}\nAI_CODEX_EXECUTABLE="${cli}"\n`, { mode: 0o600 });
  const configure = enabled => writeFile(path.join(f.socketDir, '.env'), [
    `AI_ENABLED=${enabled}`, `TPA_FINANCE_USER_ID=${f.userId}`,
    `TPA_FINANCE_SOCKET_DIR=${f.socketDir}`, `TPA_FINANCE_STATE_DIR=${f.stateDir}`,
    `AI_CODEX_EXECUTABLE="${cli}"`, 'DATABASE_URL=postgresql://fixture@127.0.0.1:1/fixture',
  ].join('\n'));
  const results = new Map();
  const pending = job('e');
  let acknowledgePending = false;
  f.cleanup.push(await mockTpa(f.resultsSocket, (result, res) => {
    results.set(result.requestId, result);
    if (result.requestId === pending.requestId && !acknowledgePending) return res.writeHead(503).end();
    res.writeHead(204).end();
  }));
  f.cleanup.push(() => invoke('stop').catch(() => {}));

  await configure(true);
  const { stdout } = await invoke('start');
  const [, pid] = stdout.match(/PID (\d+), Telegram 소켓 준비/);
  const ask = async key => {
    const first = job(key);
    assert.equal(await post(f.workerSocket, first), 202);
    assert.deepEqual(await until(() => results.get(first.requestId)), {
      requestId: first.requestId, status: 'completed', answer: 'synthetic financial answer',
    });
  };
  await ask('a');
  const [, completion] = await until(() => requests.find(([action]) => action === 'complete'));
  assert.equal(completion.jobId, webJob.id);
  assert.equal(completion.answer, 'synthetic financial answer');
  assert.match((await invoke('start')).stdout, new RegExp(`이미 실행 중.*${pid}`));
  await until(() => claims === 2);
  await ask('b');
  assert.equal(claims, 2);
  await until(async () => /웹 분석 중지: AP 인증/.test((await invoke('logs')).stdout));
  assert.match((await invoke('status')).stdout, new RegExp(`실행 중 \\(PID ${pid}\\)`));
  await ask('c');

  await configure(false);
  const before = requests.length;
  const restarted = (await invoke('restart')).stdout;
  assert.match(restarted, new RegExp(`정상 종료를 확인했습니다 \\(PID ${pid}\\)`));
  assert.match((await invoke('status')).stdout, /"webPhase":"비활성"/);
  await ask('d');
  await delay(3200);
  assert.equal(requests.length, before);

  await ask('e');
  const persisted = (await f.record(pending.requestId)).result;
  const callsFile = path.join(f.stateDir, 'codex', 'calls');
  const analyses = await readFile(callsFile, 'utf8');
  const [, restartedPid] = restarted.match(/재시작 완료 \(PID (\d+),/);
  process.kill(Number(restartedPid), 'SIGKILL');
  await until(() => {
    try { process.kill(Number(restartedPid), 0); } catch (error) {
      if (error.code === 'ESRCH') return true;
      throw error;
    }
  });
  acknowledgePending = true;
  assert.match((await invoke('start')).stdout, /백그라운드 시작 완료/);
  await until(async () => !(await f.record(pending.requestId)).result);
  assert.deepEqual(results.get(pending.requestId), persisted);
  assert.equal(await readFile(callsFile, 'utf8'), analyses);
  await invoke('stop');
  await assert.rejects(stat(f.workerSocket), { code: 'ENOENT' });
});
