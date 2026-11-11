import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { locateCodex, macCredential, workerPaths } from '../pc-agent/platform.mjs';
import { createRequest } from '../pc-agent/http.mjs';
import { runWorker } from '../pc-agent/worker.mjs';
import { runCodex } from '../pc-agent/codex-runner.mjs';
import { loadMacLogin, prepareCodexScope, recoverCodexAuth } from '../pc-agent/session-scope.mjs';
import { readProtected, writeProtected } from '../pc-agent/state.mjs';

const mac = process.platform === 'darwin';
const cli = fileURLToPath(new URL('./fixtures/worker-cli.mjs', import.meta.url));
const worker = fileURLToPath(new URL('./fixtures/worker-child.mjs', import.meta.url));
const launcher = fileURLToPath(new URL('../pc-agent/worker-mac.sh', import.meta.url));
const execute = promisify(execFile);
const secret = 'synthetic-secret-never-used-in-production';
const scope = { userId: 'fixture-user', conversationId: 'fixture-conversation' };
const job = { id: 'fixture-job', attempt: 'fixture-attempt', question: 'fixture-question' };
const context = { snapshot: { rules: { instructions: 'synthetic rules' } }, history: [], question: job.question };
const keychain = async () => ({ stdout: 'cd'.repeat(32) });

async function workspace(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tam-worker-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const authHome = path.join(home, 'login');
  await mkdir(authHome);
  await writeFile(path.join(authHome, 'auth.json'), 'synthetic login', { mode: 0o600 });
  return { home, authHome, credential: await macCredential('fixture', keychain) };
}

async function api(t, handler) {
  const server = createServer(async (req, res) => {
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      assert.equal(req.headers.authorization, 'Bearer ' + secret);
      const action = req.url.split('/').at(-1);
      const body = JSON.parse(Buffer.concat(parts));
      const json = value => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(value));
      };
      await handler(action, body, res, json);
    } catch (error) {
      t.diagnostic(error.message);
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('Windows executable selection retains exe, explicit path and npm shim handling', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tam-win-locator-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const shim = path.join(root, 'codex.cmd');
  const script = path.join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, '');
  const where = async (command, args) => {
    assert.equal(command, 'where.exe');
    assert.deepEqual(args, ['codex']);
    return { stdout: shim };
  };
  assert.deepEqual(await locateCodex({}, 'win32', where), { command: process.execPath, args: [script] });
  assert.deepEqual(await locateCodex({ AI_CODEX_EXECUTABLE: 'configured.exe' }, 'win32', where),
    { command: 'configured.exe' });
  assert.deepEqual(await locateCodex({}, 'win32', async () => ({ stdout: shim + '\r\nC:\\codex.exe' })),
    { command: 'C:\\codex.exe' });
});

test('macOS CLI discovery searches PATH and accepts explicit paths with spaces', { skip: !mac }, async t => {
  const { home } = await workspace(t);
  const bin = path.join(home, '한글 경로');
  await mkdir(bin);
  const command = path.join(bin, 'codex');
  await writeFile(command, '#!/bin/sh\n', { mode: 0o700 });
  assert.deepEqual(await locateCodex({ PATH: bin }), { command });
  assert.deepEqual(await locateCodex({ AI_CODEX_EXECUTABLE: command }), { command });
  await assert.rejects(locateCodex({ AI_CODEX_EXECUTABLE: './codex' }), /절대 경로/);
});

test('Keychain adapter uses authenticated encryption, purpose binding and temporary spool recovery', { skip: !mac }, async t => {
  const { home, credential } = await workspace(t);
  const file = path.join(home, 'pending-result.bin');
  const payload = { answer: '합성 분석 결과' };
  await writeProtected(file, payload, credential, 'pending-result');
  const encrypted = await readFile(file, 'utf8');
  assert.ok(!encrypted.includes(payload.answer));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.notEqual(credential('protect', JSON.stringify(payload), 'pending-result'), encrypted);
  assert.throws(() => credential('unprotect', encrypted, 'codex-auth'), /복호화/);
  const data = Buffer.from(encrypted.slice(3), 'base64');
  data[data.length - 1] ^= 1;
  assert.throws(() => credential('unprotect', 'v1:' + data.toString('base64'), 'pending-result'), /복호화/);
  await rename(file, file + '.tmp');
  assert.deepEqual(await readProtected(file, credential, 'pending-result'), payload);
  assert.equal(await readFile(file, 'utf8'), encrypted);
  await assert.rejects(macCredential('fixture', async () => { throw new Error('keychain locked'); }), /Keychain/);
});

test('dedicated login is encrypted before removing plaintext and is reused on restart', { skip: !mac }, async t => {
  const config = await workspace(t);
  const original = path.join(config.authHome, 'auth.json');
  await assert.rejects(loadMacLogin({ ...config, credential: () => { throw new Error('write failed'); } }));
  assert.equal(await readFile(original, 'utf8'), 'synthetic login');
  assert.equal(await loadMacLogin(config), 'synthetic login');
  await assert.rejects(stat(original), { code: 'ENOENT' });
  assert.match(await readFile(path.join(config.home, 'login-auth.bin'), 'utf8'), /^v1:/);
  const loginSource = await loadMacLogin(config);
  const execution = await prepareCodexScope({ ...config, scope, loginSource });
  assert.equal(await readFile(path.join(execution.env.CODEX_HOME, 'auth.json'), 'utf8'), loginSource);
  await execution.finish();
});

test('authentication recovery preserves refreshed login after interruption and isolates sessions', { skip: !mac }, async t => {
  const config = await workspace(t);
  const first = await prepareCodexScope({ ...config, scope });
  const auth = path.join(first.env.CODEX_HOME, 'auth.json');
  await writeFile(auth, 'rotated login');
  await writeFile(path.join(first.env.CODEX_HOME, 'session'), 'first conversation only');
  await assert.rejects(recoverCodexAuth({ ...config, credential: () => { throw new Error('storage unavailable'); } }));
  assert.equal(await readFile(auth, 'utf8'), 'rotated login');
  await recoverCodexAuth(config);
  await assert.rejects(stat(auth), { code: 'ENOENT' });
  const other = await prepareCodexScope({ ...config, scope: { ...scope, userId: 'another-user' } });
  assert.notEqual(first.cwd, other.cwd);
  assert.notEqual(first.env.TMPDIR, other.env.TMPDIR);
  assert.equal(await readFile(path.join(other.env.CODEX_HOME, 'auth.json'), 'utf8'), 'rotated login');
  await assert.rejects(stat(path.join(other.env.CODEX_HOME, 'session')), { code: 'ENOENT' });
  await other.finish();
});

test('healthy idle polling remains 3 seconds then 10 seconds at one minute', { skip: !mac }, async t => {
  const config = await workspace(t);
  const controller = new AbortController();
  const waits = [];
  let clock = 0;
  await runWorker({
    ...config, signal: controller.signal, log: () => {}, now: () => clock,
    request: async action => { assert.equal(action, 'claim'); return { job: null }; },
    pause: async ms => {
      waits.push(ms);
      clock += ms;
      if (waits.length === 21) controller.abort();
    },
  });
  assert.deepEqual(waits, [...Array(20).fill(3000), 10000]);
});

test('mock AP retries HTML 503, 429, socket failure and lost complete response without a second analysis', {
  skip: !mac, timeout: 10000,
}, async t => {
  const config = await workspace(t);
  const controller = new AbortController();
  const events = [];
  const waits = [];
  let claims = 0;
  let completes = 0;
  let stored;
  const base = await api(t, async (action, body, res, json) => {
    events.push(action);
    if (action === 'claim') {
      if (++claims === 1) return res.writeHead(503).end('<html>unavailable</html>');
      if (claims === 2) return res.writeHead(429, { 'Retry-After': '9' }).end('limited');
      if (claims === 3) return res.destroy();
      if (claims === 4) return res.writeHead(502).end();
      if (claims === 5) return json({ job, scope });
      return json({ job: null });
    }
    if (action === 'context') return json(context);
    if (action === 'complete') {
      if (++completes === 1) {
        stored = body;
        return res.destroy(); // Commit succeeded but the response did not reach the worker.
      }
      assert.deepEqual(body, stored);
    }
    json({ success: true });
  });
  const testEnv = { ...process.env, OPENAI_API_KEY: 'synthetic', PERSONAL_ASSISTANT_KEY: 'synthetic' };
  // The real worker inherits these through the parent, then removes them before the CLI.
  const originals = [process.env.OPENAI_API_KEY, process.env.PERSONAL_ASSISTANT_KEY];
  process.env.OPENAI_API_KEY = testEnv.OPENAI_API_KEY;
  process.env.PERSONAL_ASSISTANT_KEY = testEnv.PERSONAL_ASSISTANT_KEY;
  t.after(() => {
    for (const [i, name] of ['OPENAI_API_KEY', 'PERSONAL_ASSISTANT_KEY'].entries()) {
      if (originals[i] === undefined) delete process.env[name];
      else process.env[name] = originals[i];
    }
  });
  await runWorker({
    ...config, signal: controller.signal, log: () => {},
    request: createRequest(base, secret),
    executable: { command: process.execPath, args: [cli] },
    heartbeatInterval: 30, leaseBudget: 1000,
    pause: async ms => { waits.push(ms); await delay(85); },
    onState: async phase => {
      if (phase === '대기 중') controller.abort();
    },
  });
  assert.deepEqual(waits.slice(0, 5), [3000, 9000, 12000, 24000, 3000]);
  assert.equal(events.filter(action => action === 'context').length, 1);
  assert.ok(events.slice(events.indexOf('complete') + 1, events.lastIndexOf('complete')).includes('heartbeat'));
  const [dir] = await readdir(path.join(config.home, 'scopes'));
  assert.equal(await readFile(path.join(config.home, 'scopes', dir, 'codex', 'calls'), 'utf8'), 'run\n');
  await assert.rejects(stat(path.join(config.home, 'pending-result.bin')), { code: 'ENOENT' });
});

test('a heartbeat 409 revokes the attempt without submitting or repeating the analysis', {
  skip: !mac, timeout: 8000,
}, async t => {
  const config = await workspace(t);
  const controller = new AbortController();
  const events = [];
  let firstClaim = true;
  let started = false;
  const base = await api(t, (action, body, res, json) => {
    events.push(action);
    if (action === 'claim') {
      const jobToSend = firstClaim ? job : null;
      firstClaim = false;
      return json({ job: jobToSend, scope });
    }
    if (action === 'context') return json(context);
    if (action === 'session') started = true;
    if (action === 'heartbeat' && started) return res.writeHead(409).end();
    json({ success: true });
  });
  await runWorker({
    ...config, signal: controller.signal, log: () => {},
    request: createRequest(base, secret),
    executable: { command: process.execPath, args: [cli] },
    heartbeatInterval: 25, leaseBudget: 2000,
    pause: async () => controller.abort(),
  });
  assert.ok(started);
  assert.equal(events.filter(event => event === 'claim').length, 2);
  assert.ok(!events.includes('complete'));
  assert.ok(!events.includes('fail'));
  await assert.rejects(stat(path.join(config.home, 'pending-result.bin')), { code: 'ENOENT' });
});

function childExit(child, t) {
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  });
  return closed;
}

test('SIGKILL retains encrypted output and the next process sends it before claiming; stop is graceful', {
  skip: !mac, timeout: 10000,
}, async t => {
  const root = await workspace(t);
  const local = path.join(root.home, 'worker.local');
  const env = { ...process.env, TAM_TEST_LOCAL: local };
  const options = { env, stdio: 'ignore', cwd: os.tmpdir() };
  let releaseFirst;
  let completeCount = 0;
  let claims = 0;
  let delivered;
  const firstComplete = new Promise(resolve => { releaseFirst = resolve; });
  const base = await api(t, (action, body, res, json) => {
    if (action === 'claim') return json(++claims === 1 ? { job, scope } : { job: null });
    if (action === 'context') return json(context);
    if (action === 'complete') {
      if (++completeCount === 1) {
        delivered = body;
        releaseFirst();
        return; // Hold the response while the worker is killed.
      }
      assert.deepEqual(body, delivered);
      assert.equal(claims, 1);
    }
    json({ success: true });
  });
  const { home } = workerPaths(base, env, local);
  const settings = path.join(local, 'worker.env');
  await mkdir(home, { recursive: true, mode: 0o700 });
  const workerConfig = `AI_SERVER_URL=${base}\nAI_WORKER_SECRET=${secret}\nAI_CODEX_EXECUTABLE="${path.relative(path.dirname(local), cli)}"\n`;
  await writeFile(settings, workerConfig, { mode: 0o600 });
  await rename(root.authHome, path.join(home, 'login'));
  const start = () => spawn(process.execPath, [worker, 'run'], options);
  const first = start();
  const firstExit = childExit(first, t);
  await firstComplete;
  // Even a changed AP address cannot select a second lock.
  await writeFile(settings, workerConfig.replace(base, 'http://127.0.0.1:1'));
  const duplicate = start();
  assert.equal((await childExit(duplicate, t))[0], 1);
  assert.match((await execute(process.execPath, [worker, 'status'], { env })).stdout, /실행 중/);
  await writeFile(settings, workerConfig);
  first.kill('SIGKILL');
  assert.deepEqual(await firstExit, [null, 'SIGKILL']);
  assert.match((await execute(process.execPath, [worker, 'status'], { env })).stdout, /비정상 종료 후 남은 잠금/);
  await assert.rejects(execute(process.execPath, [worker, 'restart'], { env }), /워커 잠금이 사용 중이거나 남아 있습니다/);
  assert.match(await readFile(path.join(home, 'pending-result.bin'), 'utf8'), /^v1:/);
  await rename(path.join(local, 'instance.lock'), path.join(local, 'verified-stale-lock'));
  const second = start();
  const secondExit = childExit(second, t);
  for (let i = 0; claims < 2 && i < 150; i++) await delay(20);
  assert.equal(claims, 2);
  await unlink(settings);
  assert.match((await execute(process.execPath, [worker, 'status'], { env })).stdout, /실행 중/);
  assert.match((await execute(process.execPath, [worker, 'logs'], { env })).stdout, /답변 저장 완료/);
  assert.match((await execute(process.execPath, [worker, 'stop'], { env })).stdout, /정상 종료를 요청/);
  assert.deepEqual(await secondExit, [0, null]);
  assert.equal(completeCount, 2);
  assert.match(await readFile(path.join(home, 'worker.log'), 'utf8'), /답변 저장 완료/);
  assert.doesNotMatch(await readFile(path.join(home, 'worker.log'), 'utf8'), /synthetic financial answer/);
  await assert.rejects(stat(path.join(local, 'instance.lock')), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(home, 'active-auth.json')), { code: 'ENOENT' });
});

test('aborting Codex terminates its macOS child process group', { skip: !mac, timeout: 8000 }, async t => {
  const { home } = await workspace(t);
  const script = path.join(home, 'linger.mjs');
  await writeFile(script, `
    import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
    spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-group' }));
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
  `);
  const controller = new AbortController();
  let group;
  await assert.rejects(runCodex({
    command: process.execPath, args: [script], cwd: home, env: {},
    prompt: 'fixture', signal: controller.signal,
    onChild: async pid => { group = pid; },
    onSession: async () => controller.abort(),
  }));
  assert.ok(group > 0);
  await assert.rejects(async () => {
    for (let i = 0; i < 50; i++) {
      process.kill(-group, 0);
      await delay(20);
    }
  }, { code: 'ESRCH' });
});

test('first paths and local commands work without creating state or consulting credentials', { skip: !mac }, async t => {
  const { home } = await workspace(t);
  const local = path.join(home, 'worker.local');
  const env = { ...process.env, TAM_TEST_LOCAL: local };
  const invoke = command => execute(process.execPath, [worker, command], { env, cwd: os.tmpdir() });
  assert.match((await invoke('paths')).stdout, /worker\.local\/worker\.env/);
  assert.match((await invoke('status')).stdout, /실행 정보가 없습니다/);
  assert.match((await invoke('logs')).stdout, /아직 워커 로그가 없습니다/);
  await assert.rejects(invoke('stop'), /실행 중인 워커를 확인하지 못했습니다/);
  await assert.rejects(invoke('run'), /설정 파일이 없습니다.*AI_SERVER_URL.*AI_WORKER_SECRET/);
  await assert.rejects(stat(local), { code: 'ENOENT' });
});

test('stop rejects a reused PID without sending a signal or creating a stop marker', { skip: !mac }, async t => {
  const { home } = await workspace(t);
  const local = path.join(home, 'worker.local');
  const lock = path.join(local, 'instance.lock');
  await mkdir(lock, { recursive: true, mode: 0o700 });
  await writeFile(path.join(lock, 'owner.json'), JSON.stringify({
    pid: process.pid, started: 'different process start time', group: process.pid,
    id: '00000000-0000-0000-0000-000000000000', key: 'a'.repeat(24),
  }));
  const env = { ...process.env, TAM_TEST_LOCAL: local };
  assert.match((await execute(process.execPath, [worker, 'status'], { env })).stdout, /실행을 확인할 수 없습니다/);
  await assert.rejects(execute(process.execPath, [worker, 'stop'], { env }), /실행 중인 워커를 확인하지 못했습니다/);
  assert.deepEqual(await readdir(lock), ['owner.json']);
});

test('manual background lifecycle shares the foreground lock and preserves encrypted state on restart', {
  skip: !mac, timeout: 20000,
}, async t => {
  let stopFixture;
  t.after(() => stopFixture?.());
  const root = await workspace(t);
  const local = path.join(root.home, 'worker.local');
  const mockNode = path.join(root.home, 'mock-node');
  await writeFile(mockNode, '#!/bin/sh\nshift\nexec "$TAM_TEST_NODE" "$TAM_TEST_ENTRY" "$@"\n', { mode: 0o700 });
  const env = {
    ...process.env, TAM_TEST_LOCAL: local, AI_WORKER_NODE: mockNode,
    TAM_TEST_NODE: process.execPath, TAM_TEST_ENTRY: worker,
  };
  const invoke = command => execute(launcher, [command], { env, cwd: os.tmpdir() });
  stopFixture = () => invoke('stop').catch(() => {});
  const events = [];
  let claims = 0;
  const base = await api(t, (action, body, _res, json) => {
    events.push([action, body]);
    if (action === 'claim') return json(++claims === 1 ? { job, scope } : { job: null });
    if (action === 'context') return json(context);
    json({ success: true });
  });
  const { home, target } = workerPaths(base, env, local);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await rename(root.authHome, path.join(home, 'login'));
  await writeFile(path.join(local, 'worker.env'),
    `AI_SERVER_URL=${base}\nAI_WORKER_SECRET=${secret}\nAI_CODEX_EXECUTABLE="${cli}"\n`, { mode: 0o600 });

  const foreground = spawn(process.execPath, [worker, 'run'], { env, stdio: 'ignore' });
  const foregroundExit = childExit(foreground, t);
  for (let i = 0; claims < 2 && i < 100; i++) await delay(50);
  assert.equal(claims, 2);
  assert.match((await invoke('start')).stdout, new RegExp(`이미 실행 중.*${foreground.pid}`));
  assert.match((await invoke('status')).stdout, /실행 방식: 포그라운드/);
  await invoke('stop');
  assert.deepEqual(await foregroundExit, [0, null]);

  const background = (await invoke('start')).stdout;
  assert.match(background, /백그라운드 시작 완료/);
  const pid = Number(background.match(/PID (\d+)/)[1]);
  const { stdout: tty } = await execute('/bin/ps', ['-p', String(pid), '-o', 'tty=']);
  assert.equal(tty.trim(), '??');
  assert.match((await invoke('status')).stdout, new RegExp(`실행 중 \\(PID ${pid}\\)[\\s\\S]*백그라운드`));
  assert.match((await invoke('start')).stdout, new RegExp(`이미 실행 중.*${pid}`));
  await assert.rejects(invoke('run'), /이미 실행 중/);

  const scopeDir = path.join(home, 'scopes', (await readdir(path.join(home, 'scopes')))[0], 'codex');
  const session = path.join(scopeDir, 'calls');
  const auth = path.join(home, 'codex-auth.bin');
  const authBefore = await readFile(auth, 'utf8');
  assert.match(authBefore, /^v1:/);
  const spool = path.join(home, 'pending-result.bin');
  const pending = { jobId: 'queued-fixture', attempt: 'fixture-attempt', answer: 'queued synthetic answer' };
  await writeProtected(spool, pending, await macCredential(target, keychain), 'pending-result');
  const eventIndex = events.length;
  const restarted = (await invoke('restart')).stdout;
  assert.match(restarted, new RegExp(`정상 종료를 확인했습니다 \\(PID ${pid}\\)`));
  const newPid = Number(restarted.match(/재시작 완료 \(PID (\d+)/)[1]);
  assert.notEqual(newPid, pid);
  assert.deepEqual(events.slice(eventIndex).find(([action]) => action === 'complete'), ['complete', pending]);
  assert.ok(events.slice(eventIndex).findIndex(([action]) => action === 'complete') <
    events.slice(eventIndex).findLastIndex(([action]) => action === 'claim'));
  await assert.rejects(stat(spool), { code: 'ENOENT' });
  assert.equal(await readFile(auth, 'utf8'), authBefore);
  assert.equal(await readFile(session, 'utf8'), 'run\n');

  assert.match((await invoke('stop')).stdout, new RegExp(`정상 종료를 확인했습니다.*${newPid}`));
  const stoppedClaims = claims;
  await delay(700);
  assert.equal(claims, stoppedClaims);
  assert.throws(() => process.kill(newPid, 0), { code: 'ESRCH' });
  assert.match((await invoke('status')).stdout, /정지됨/);
  assert.match((await invoke('logs')).stdout, /답변 저장 완료/);
});

test('background startup reports missing configuration and AP authentication failure', {
  skip: !mac, timeout: 10000,
}, async t => {
  const root = await workspace(t);
  const local = path.join(root.home, 'worker.local');
  const env = { ...process.env, TAM_TEST_LOCAL: local };
  const invoke = command => execute(process.execPath, [worker, command], { env });
  await assert.rejects(invoke('start'), /확인 전에 워커가 종료/);
  assert.match((await invoke('status')).stdout, /설정 파일이 없습니다/);
  assert.match((await invoke('logs')).stdout, /설정 파일이 없습니다/);
  const base = await api(t, (_action, _body, res) => res.writeHead(401).end());
  const { home } = workerPaths(base, env, local);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await rename(root.authHome, path.join(home, 'login'));
  await writeFile(path.join(local, 'worker.env'),
    `AI_SERVER_URL=${base}\nAI_WORKER_SECRET=${secret}\nAI_CODEX_EXECUTABLE="${cli}"\n`, { mode: 0o600 });
  await assert.rejects(invoke('restart'), /재시작 확인 전에 워커가 종료/);
  for (const command of ['status', 'logs']) {
    const { stdout } = await invoke(command);
    assert.match(stdout, /AP 인증 또는 작업 권한 오류/);
    assert.doesNotMatch(stdout, new RegExp(secret));
  }
});

test('log failure is contained, log rotation is bounded and state writes are throttled', { skip: !mac }, async t => {
  const { home } = await workspace(t);
  const { createTelemetry } = await import('../pc-agent/telemetry.mjs');
  const errors = [];
  const states = [];
  let clock = 100000;
  const telemetry = createTelemetry(home, {
    maxLogBytes: 75, now: () => clock,
    stdout: () => {}, stderr: line => errors.push(line),
    writeState: async (_file, body) => {
      states.push(JSON.parse(body));
      if (states.length === 1) throw Object.assign(new Error(), { code: 'ENOSPC' });
    },
  });
  const log = path.join(home, 'worker.log');
  await mkdir(log); // Opening this path as a log fails.
  assert.doesNotThrow(() => telemetry.log('heartbeat failure'));
  await telemetry.phase('idle');
  await telemetry.request(async () => ({ success: true }), 'heartbeat');
  await telemetry.phase('idle');
  assert.equal(states.length, 1);
  assert.ok(errors.some(error => error.includes('로그 기록 실패')));
  assert.ok(errors.some(error => error.includes('ENOSPC')));
  clock += 31000;
  await telemetry.phase('idle');
  assert.ok(states.at(-1).lastApiSuccess);
  await rename(log, log + '.blocked');
  telemetry.log('first line');
  telemetry.log('second line');
  telemetry.log('third line');
  assert.match(await readFile(log, 'utf8'), /third line/);
  assert.ok((await stat(log + '.1')).size <= 75);
});

test('result stays in memory through ENOSPC and EACCES and sends once when storage recovers', {
  skip: !mac, timeout: 8000,
}, async t => {
  const config = await workspace(t);
  const controller = new AbortController();
  let claims = 0;
  let writes = 0;
  let complete = 0;
  let heartbeats = 0;
  const logs = [];
  const base = await api(t, (action, body, res, json) => {
    if (action === 'claim') return json(++claims === 1 ? { job, scope } : { job: null });
    if (action === 'context') return json(context);
    if (action === 'heartbeat') heartbeats++;
    if (action === 'complete') {
      complete++;
      assert.equal(body.answer, 'synthetic financial answer');
      assert.equal(writes, 3);
    }
    json({ success: true });
  });
  await runWorker({
    ...config, signal: controller.signal, request: createRequest(base, secret),
    executable: { command: process.execPath, args: [cli] },
    log: line => logs.push(line), heartbeatInterval: 25, leaseBudget: 2000,
    pause: async () => {
      if (claims > 1) controller.abort();
      else await delay(55);
    },
    storeResult: async (...args) => {
      assert.equal(claims, 1);
      if (++writes < 3) throw Object.assign(new Error(), { code: writes === 1 ? 'ENOSPC' : 'EACCES' });
      await writeProtected(...args);
    },
  });
  assert.equal(complete, 1);
  assert.ok(heartbeats > 0);
  assert.ok(logs.some(line => line.includes('강제 종료하면 결과를 복구할 수 없습니다')));
});

test('only a known expired attempt deletes the spool and replay precedes CLI preparation', { skip: !mac }, async t => {
  for (const response of [
    { error: '다른 대화의 AI 세션은 사용할 수 없습니다.', retain: true, reason: /세션 충돌/ },
    { error: 'unrecognized upstream conflict', retain: true, reason: /분류할 수 없는/ },
    { error: '이 실행의 처리 권한이 만료되거나 변경되었습니다.', retain: false, reason: /CLI missing/ },
  ]) {
    const config = await workspace(t);
    const file = path.join(config.home, 'pending-result.bin');
    const payload = { jobId: job.id, attempt: job.attempt, answer: 'synthetic' };
    await writeProtected(file, payload, config.credential, 'pending-result');
    let attempts = 0;
    const base = await api(t, (action, body, res, json) => {
      assert.equal(action, 'complete');
      assert.deepEqual(body, payload);
      attempts++;
      res.statusCode = 409;
      json({ error: response.error });
    });
    await assert.rejects(runWorker({
      ...config, signal: new AbortController().signal, log: () => {},
      request: createRequest(base, secret),
      prepareExecutable: async () => { throw new Error('CLI missing'); },
    }), response.reason);
    assert.equal(attempts, 1);
    if (response.retain) assert.deepEqual(await readProtected(file, config.credential, 'pending-result'), payload);
    else await assert.rejects(stat(file), { code: 'ENOENT' });
  }
});

test('a normal stop makes one final write and preserves the spool without contacting complete', {
  skip: !mac, timeout: 8000,
}, async t => {
  const config = await workspace(t);
  const controller = new AbortController();
  let writes = 0;
  let claims = 0;
  const base = await api(t, (action, _body, res, json) => {
    if (action === 'claim') {
      claims++;
      return json({ job, scope });
    }
    if (action === 'context') return json(context);
    assert.notEqual(action, 'complete');
    json({ success: true });
  });
  await runWorker({
    ...config, signal: controller.signal, request: createRequest(base, secret),
    executable: { command: process.execPath, args: [cli] },
    log: () => {}, pause: async () => controller.abort(),
    storeResult: async (...args) => {
      if (++writes === 1) throw Object.assign(new Error(), { code: 'ENOSPC' });
      await writeProtected(...args);
    },
  });
  assert.equal(claims, 1);
  assert.equal(writes, 2);
  const pending = await readProtected(path.join(config.home, 'pending-result.bin'), config.credential, 'pending-result');
  assert.equal(pending.answer, 'synthetic financial answer');
});

test('a legacy AP state is preserved and an unprepared migration is refused before network access', { skip: !mac }, async t => {
  const { home } = await workspace(t);
  const local = path.join(home, 'worker.local');
  const simulatedHome = path.join(home, 'mac-home');
  const base = 'http://127.0.0.1:1';
  const { key } = workerPaths(base, {}, local);
  const legacy = path.join(simulatedHome, 'Library', 'Application Support', 'FamilyFinanceAI', key);
  await mkdir(legacy, { recursive: true });
  await mkdir(local);
  const original = path.join(legacy, 'pending-result.bin');
  await writeFile(original, 'legacy synthetic spool');
  await writeFile(path.join(local, 'worker.env'), `AI_SERVER_URL=${base}\nAI_WORKER_SECRET=${secret}\n`, { mode: 0o600 });
  const env = { ...process.env, HOME: simulatedHome, TAM_TEST_LOCAL: local };
  await assert.rejects(execute(process.execPath, [worker, 'run'], { env }), /이전 macOS 상태가 있습니다/);
  assert.equal(await readFile(original, 'utf8'), 'legacy synthetic spool');
  await assert.rejects(stat(path.join(local, 'state', key)), { code: 'ENOENT' });
});
