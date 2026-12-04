import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireWorkerSecret } from '../server/worker-auth.js';
import { createRequest } from './http.mjs';
import { groupExists, lockInstance, manageInstance } from './instance.mjs';
import { locateCodex, macCredential, macRoot, windowsCredential, workerPaths } from './platform.mjs';
import { loadMacLogin } from './session-scope.mjs';
import { privateDirectory } from './state.mjs';
import { createTelemetry } from './telemetry.mjs';
import { runWorker } from './worker.mjs';

const mac = process.platform === 'darwin';
const unifiedKey = createHash('sha256').update('tam-unified-worker').digest('hex').slice(0, 24);
const fileInfo = file => lstat(file).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});

async function macConfig(file, required) {
  const info = await fileInfo(file);
  if (!info) {
    if (required) throw new Error(`설정 파일이 없습니다. ${file}에 AI_SERVER_URL과 AI_WORKER_SECRET을 설정하세요 (권한 0600).`);
    return {};
  }
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077)) {
    throw new Error('worker.env는 본인 소유의 일반 파일이어야 하며 그룹 및 다른 사용자 권한이 없어야 합니다 (chmod 600).');
  }
  return parseEnv(await readFile(file, 'utf8'));
}

function serverOrigin(raw) {
  if (!raw) throw new Error('AI_SERVER_URL에 서버 기본 주소를 설정하세요.');
  let url;
  try { url = new URL(raw); } catch { throw new Error('AI_SERVER_URL 형식이 올바르지 않습니다.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('HTTPS 서버 주소가 필요합니다.');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('경로 없는 서버 기본 주소를 입력하세요.');
  }
  return url.origin;
}

async function recentLog(home) {
  if (!home) return '';
  const logPath = path.join(home, 'worker.log');
  let file;
  for (const candidate of [logPath, logPath + '.1']) {
    file = await open(candidate, 'r').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (file) break;
  }
  if (!file) return '';
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(size, 65536));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await file.close(); }
}

function startBackground(command, unified) {
  const args = unified ? ['--unified', 'background-run'] : ['background-run'];
  const child = fork(process.argv[1], args, {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
  });
  const action = command === 'restart' ? '재시작' : '시작';
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(
      new Error(`${action} 확인 시간이 지났습니다. 워커가 초기화 또는 AP 재시도 중일 수 있습니다. status와 logs를 확인하세요.`),
    ), 30000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.connected) child.disconnect();
      child.unref();
      if (error) reject(error);
      else {
        console.log(`백그라운드 ${action} 완료 (PID ${child.pid}, ${unified ? 'Telegram 소켓 준비' : 'AP 인증 확인'}).`);
        resolve();
      }
    }
    child.on('error', () => finish(new Error(`백그라운드 ${action} 프로세스를 실행하지 못했습니다.`)));
    child.once('exit', (code, signal) => finish(
      new Error(`백그라운드 ${action} 확인 전에 워커가 종료됐습니다 (${signal ?? code}). status와 logs를 확인하세요.`),
    ));
    child.once('message', message => {
      if (message === 'ready') finish();
    });
  });
}

export async function main({ createMacCredential = macCredential, local = macRoot } = {}) {
  const unified = process.argv[2] === '--unified';
  const [command = 'run', address] = process.argv.slice(unified ? 3 : 2);
  const background = mac && command === 'background-run' && typeof process.send === 'function';
  if (!background && !(mac ? ['run', 'start', 'stop', 'restart', 'status', 'logs', 'paths'] : ['run']).includes(command)) {
    throw new Error(mac
      ? 'macOS 명령은 run, start, stop, restart, status, logs, paths입니다. pair는 지원하지 않습니다.'
      : 'run 명령만 사용합니다. macOS 관리 명령은 stop, status, logs, paths입니다. pair는 지원하지 않습니다.');
  }
  if (!mac && process.platform !== 'win32') throw new Error('Windows와 macOS에서 실행할 수 있습니다.');

  if (mac && ['start', 'restart', 'status', 'stop', 'logs'].includes(command)) {
    if (address) throw new Error(`${command}에는 인수를 지정하지 않습니다.`);
    const home = await manageInstance(local, command, action => startBackground(action, unified), unified ? unifiedKey : undefined);
    if (command === 'logs') {
      const workerLog = await recentLog(home);
      const startupLog = await recentLog(local);
      if (workerLog) process.stdout.write(workerLog);
      if (startupLog) console.log('백그라운드 초기화 오류 기록\n' + startupLog.trimEnd());
      if (!workerLog && !startupLog) console.log('아직 워커 로그가 없습니다.');
    }
    if (command === 'status') {
      const startupLog = await recentLog(local);
      if (startupLog) console.log('마지막 백그라운드 초기화 오류\n' + startupLog.trimEnd().split('\n').at(-1));
    }
    return;
  }
  const configFile = path.join(local, 'worker.env');
  if (command === 'paths') {
    if (unified) {
      console.log(`Telegram 및 AI_ENABLED 설정: ${path.join(path.dirname(local), '.env')}`);
      console.log(`통합 Worker 관리 상태: ${path.join(local, 'state', unifiedKey)}`);
    }
    console.log(`설정: ${configFile}\n로컬 관리 정보: ${path.join(local, 'current-instance.json')}\n상태 루트: ${path.join(local, 'state')}\n백그라운드 초기화 오류 로그: ${path.join(local, 'worker.log')}`);
    const settings = await macConfig(configFile, false);
    const rawUrl = address || settings.AI_SERVER_URL;
    if (!rawUrl) return console.log('worker.env에 AI_SERVER_URL을 설정하면 AP별 경로와 Keychain 항목을 확인할 수 있습니다.');
    const { home, authHome, target, legacyHome } = workerPaths(serverOrigin(rawUrl), {}, local);
    console.log(`상태: ${home}\n전용 Codex 로그인: ${authHome}\n로그: ${path.join(home, 'worker.log')}\nKeychain 서비스: ${target}\nKeychain 계정: ${process.getuid()}\n이전 상태 경로: ${legacyHome}`);
    return;
  }

  try {
    const options = { local, configFile, createMacCredential, address, background };
    if (unified) await runUnified(options);
    else await runLegacy(options);
  } catch (error) {
    if (background && error.code !== 'WORKER_LOCKED') {
      await privateDirectory(local);
      createTelemetry(local).log(error instanceof TypeError
        ? '워커 설정 또는 파일 경로를 확인하세요.' : error.message);
    }
    throw error;
  }
}

async function readEnvironment(projectEnv) {
  const env = { ...process.env };
  const { config } = await import('dotenv');
  const { error } = config({ processEnv: env, ...(projectEnv && { path: projectEnv }) });
  if (error && error.code !== 'ENOENT') throw error;
  return env;
}

async function webConfiguration({ local, configFile, env, address, unified = false }) {
  if (mac) {
    const settings = await macConfig(configFile, !unified);
    const configuredExecutable = settings.AI_CODEX_EXECUTABLE
      ? path.resolve(path.dirname(local), settings.AI_CODEX_EXECUTABLE)
      : undefined;
    env = {
      ...env,
      AI_WORKER_SECRET: (unified ? env.AI_WORKER_SECRET : undefined) ?? settings.AI_WORKER_SECRET,
      AI_SERVER_URL: (unified ? env.AI_SERVER_URL : undefined) ?? settings.AI_SERVER_URL,
      AI_CODEX_EXECUTABLE: (unified ? env.AI_CODEX_EXECUTABLE : undefined) ?? configuredExecutable,
    };
  }
  const token = requireWorkerSecret(env.AI_WORKER_SECRET);
  const base = serverOrigin(address || env.AI_SERVER_URL);
  const location = workerPaths(base, env, local);
  if (mac) {
    const { legacyHome, home } = location;
    if (await fileInfo(path.join(legacyHome, 'instance.lock'))) {
      throw new Error('이전 macOS 워커 잠금이 남아 있습니다. 기존 워커를 확인하고 운영 문서의 이전 절차를 따르세요.');
    }
    if (!await fileInfo(home) && await fileInfo(legacyHome)) {
      throw new Error('이전 macOS 상태가 있습니다. 운영 문서의 안전한 이전 절차를 따르세요.');
    }
    if (await fileInfo(path.join(home, 'instance.lock'))) {
      throw new Error('AP 상태 폴더에 이전 형식 잠금이 남아 있습니다. 운영 문서의 복구 절차를 확인하세요.');
    }
    await privateDirectory(path.dirname(home));
  }
  await privateDirectory(location.home);
  return { ...location, env, request: createRequest(base, token) };
}

function describeError(error) {
  if ([401, 403].includes(error.status)) {
    return 'AP 인증 또는 작업 권한 오류입니다. AI_WORKER_SECRET과 작업 권한을 확인하세요.';
  }
  if (error instanceof SyntaxError || error instanceof TypeError) {
    return '워커 설정 또는 상태 파일 형식을 확인하세요.';
  }
  return error.message;
}

function trackCodex(instance, telemetry, channel) {
  let codexGroup;
  return {
    async onChild(group) {
      if (groupExists(codexGroup)) {
        throw Object.assign(new Error('이전 Codex 그룹이 남아 있습니다.'), { code: 'WORKER_CHILD_REMAINS' });
      }
      codexGroup = group;
      await instance.child(group, channel);
    },
    async onChildExit() {
      if (!mac || !codexGroup) return;
      for (let attempt = 0; attempt < 10 && groupExists(codexGroup); attempt++) await delay(20);
      if (groupExists(codexGroup)) {
        throw Object.assign(new Error('Codex 그룹이 남아 있습니다. 운영 문서의 잠금 복구 절차를 확인하세요.'), { code: 'WORKER_CHILD_REMAINS' });
      }
      codexGroup = null;
      await instance.child(null, channel).catch(error => {
        telemetry.log(`종료된 Codex 그룹 기록을 갱신하지 못했습니다 (${error.code || 'IO_ERROR'}).`);
      });
    },
  };
}

async function runWeb(config, { createMacCredential, signal, telemetry, child, onReady, onState, onShutdownStorageFailure }) {
  const { home, authHome, target, request, env } = config;
  const credential = mac ? await createMacCredential(target) : windowsCredential(target);
  await runWorker({
    home, authHome, credential, signal, ...child,
    prepareExecutable: () => locateCodex(env),
    request: (...args) => telemetry.request(request, ...args),
    onReady, onState, onShutdownStorageFailure, log: telemetry.log,
    preflight: mac ? () => loadMacLogin({ home, authHome, credential }) : undefined,
  });
}

async function runManaged({ local, key, home, background }, run) {
  const shutdown = new AbortController();
  const signal = shutdown.signal;
  const stop = () => shutdown.abort(new Error('정상 종료 요청'));
  if (mac) await privateDirectory(local);
  const instance = await lockInstance(mac ? local : home, stop, mac ? key : null,
    background ? 'background' : 'foreground');
  const telemetry = createTelemetry(home, { fileLog: mac });
  let finalState = '종료됨';
  const onReady = () => {
    if (background && !signal.aborted && process.connected) process.send('ready', () => {});
  };
  async function fail(message) {
    finalState = '오류로 종료됨';
    process.exitCode = 1;
    telemetry.log(message);
    if (mac) await telemetry.failure(message);
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    await telemetry.phase('시작 중');
    await run({ instance, signal, telemetry, onReady, fail });
  } catch (error) {
    const expectedAbort = signal.aborted && (error === signal.reason || error.cause === signal.reason);
    if (!expectedAbort) await fail(describeError(error));
  } finally {
    try { await telemetry.phase(finalState); } finally {
      try { await instance.release(finalState); } finally {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      }
    }
  }
}

async function runLegacy({ local, configFile, createMacCredential, address, background }) {
  if (mac && address) throw new Error('macOS run의 AP 주소는 worker.env에서 설정하세요.');
  const env = mac ? { ...process.env } : await readEnvironment();
  const web = await webConfiguration({ local, configFile, env, address });
  await runManaged({ local, key: web.key, home: web.home, background }, async ({
    instance, signal, telemetry, onReady, fail,
  }) => {
    telemetry.log(background ? 'AI 분석 프로세스 실행 중. 종료: worker-mac.sh stop' : 'AI 분석 프로세스 실행 중. 종료: Ctrl+C');
    await runWeb(web, {
      createMacCredential, signal, telemetry, child: trackCodex(instance, telemetry),
      onReady, onState: telemetry.phase,
      onShutdownStorageFailure: () => fail('정상 종료 전 결과를 디스크에 저장하지 못했습니다.'),
    });
  });
}

async function runUnified({ local, configFile, createMacCredential, address, background }) {
  if (address) throw new Error('Worker 설정은 TAM 프로젝트의 .env에서 지정하세요.');
  const env = await readEnvironment(path.join(path.dirname(local), '.env'));
  const webEnabled = (env.AI_ENABLED ?? env.AI_ENABLE) === 'true';
  const home = path.join(local, 'state', unifiedKey);
  await privateDirectory(local);
  await privateDirectory(path.dirname(home));
  await privateDirectory(home);
  const { startConfiguredTpaWorker } = await import('./tpa-worker.mjs');
  await runManaged({ local, key: unifiedKey, home, background }, async ({
    instance, signal, telemetry, onReady, fail,
  }) => {
    const telegram = await startConfiguredTpaWorker({ env, log: telemetry.log, ...trackCodex(instance, telemetry, 'telegram') });
    let webTask;
    try {
      telemetry.log('Telegram 소켓 준비 완료.');
      await telemetry.phase('실행 중');
      await telemetry.webPhase(webEnabled ? '시작 중' : '비활성');
      if (webEnabled && !signal.aborted) {
        webTask = (async () => {
          const config = await webConfiguration({ local, configFile, env, unified: true });
          signal.throwIfAborted();
          await runWeb(config, {
            createMacCredential, signal, telemetry, child: trackCodex(instance, telemetry, 'web'),
            onState: telemetry.webPhase,
            onShutdownStorageFailure: () => fail('정상 종료 전 웹 분석 결과를 디스크에 저장하지 못했습니다.'),
          });
        })().catch(async error => {
          if (signal.aborted && (error === signal.reason || error.cause === signal.reason)) return;
          const message = `웹 분석 중지: ${describeError(error)}`;
          telemetry.log(message);
          await telemetry.webPhase('오류로 중지됨');
          await telemetry.failure(message);
        });
      }
      onReady();
      if (!signal.aborted) await once(signal, 'abort');
    } finally {
      const [telegramResult, webResult] = await Promise.allSettled([telegram.close(), webTask]);
      if (telegramResult.status === 'rejected') throw telegramResult.reason;
      if (webResult.status === 'rejected') throw webResult.reason;
    }
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof TypeError ? '워커 설정 또는 파일 경로를 확인하세요.' : error.message);
    process.exitCode = 1;
  });
}
