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

async function showLogs(home) {
  const unavailable = '아직 워커 로그가 없습니다.';
  if (!home) return console.log(unavailable);
  const logPath = path.join(home, 'worker.log');
  let file;
  for (const candidate of [logPath, logPath + '.1']) {
    file = await open(candidate, 'r').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (file) break;
  }
  if (!file) return console.log(unavailable);
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(size, 65536));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    process.stdout.write(buffer.subarray(0, bytesRead));
  } finally { await file.close(); }
}

export async function main({ createMacCredential = macCredential, local = macRoot } = {}) {
  const [command = 'run', address] = process.argv.slice(2);
  if (!(mac ? ['run', 'stop', 'status', 'logs', 'paths'] : ['run']).includes(command)) {
    throw new Error('run 명령만 사용합니다. macOS 관리 명령은 stop, status, logs, paths입니다. pair는 지원하지 않습니다.');
  }
  if (!mac && process.platform !== 'win32') throw new Error('Windows와 macOS에서 실행할 수 있습니다.');

  if (mac && ['status', 'stop', 'logs'].includes(command)) {
    const home = await manageInstance(local, command);
    if (command === 'logs') await showLogs(home);
    return;
  }
  const configFile = path.join(local, 'worker.env');
  if (command === 'paths') {
    console.log(`설정: ${configFile}\n로컬 관리 정보: ${path.join(local, 'current-instance.json')}\n상태 루트: ${path.join(local, 'state')}`);
    const settings = await macConfig(configFile, false);
    const rawUrl = address || settings.AI_SERVER_URL;
    if (!rawUrl) return console.log('worker.env에 AI_SERVER_URL을 설정하면 AP별 경로와 Keychain 항목을 확인할 수 있습니다.');
    const { home, authHome, target, legacyHome } = workerPaths(serverOrigin(rawUrl), {}, local);
    console.log(`상태: ${home}\n전용 Codex 로그인: ${authHome}\n로그: ${path.join(home, 'worker.log')}\nKeychain 서비스: ${target}\nKeychain 계정: ${process.getuid()}\n이전 상태 경로: ${legacyHome}`);
    return;
  }

  const env = { ...process.env };
  if (mac) {
    const settings = await macConfig(configFile, true);
    env.AI_WORKER_SECRET = settings.AI_WORKER_SECRET;
    env.AI_SERVER_URL = settings.AI_SERVER_URL;
    env.AI_CODEX_EXECUTABLE = settings.AI_CODEX_EXECUTABLE
      ? path.resolve(path.dirname(local), settings.AI_CODEX_EXECUTABLE)
      : undefined;
    if (address) throw new Error('macOS run의 AP 주소는 worker.env에서 설정하세요.');
  } else {
    const { config } = await import('dotenv');
    config({ processEnv: env });
  }
  const token = requireWorkerSecret(env.AI_WORKER_SECRET);
  const base = serverOrigin(address || env.AI_SERVER_URL);
  const { key, home, authHome, target, legacyHome } = workerPaths(base, env, local);
  if (mac) {
    await privateDirectory(local);
    await privateDirectory(path.dirname(home));
    if (await fileInfo(path.join(legacyHome, 'instance.lock'))) {
      throw new Error('이전 macOS 워커 잠금이 남아 있습니다. 기존 워커를 확인하고 운영 문서의 이전 절차를 따르세요.');
    }
    if (!await fileInfo(home) && await fileInfo(legacyHome)) {
      throw new Error('이전 macOS 상태가 있습니다. 운영 문서의 안전한 이전 절차를 따르세요.');
    }
    if (await fileInfo(path.join(home, 'instance.lock'))) {
      throw new Error('AP 상태 폴더에 이전 형식 잠금이 남아 있습니다. 운영 문서의 복구 절차를 확인하세요.');
    }
  }
  await privateDirectory(home);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort(new Error('정상 종료 요청'));
  const instance = await lockInstance(mac ? local : home, stop, mac ? key : null);
  const telemetry = createTelemetry(home, { fileLog: mac });
  const request = createRequest(base, token);
  let finalState = '종료됨';
  let codexGroup;
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    await telemetry.phase('시작 중');
    const credential = mac ? await createMacCredential(target) : windowsCredential(target);
    telemetry.log('AI 분석 프로세스 실행 중. 종료: Ctrl+C');
    await runWorker({
      home, authHome, credential, signal: shutdown.signal,
      prepareExecutable: () => locateCodex(env),
      request: (...args) => telemetry.request(request, ...args),
      onChild: async group => {
        codexGroup = group;
        await instance.child(group);
      },
      onChildExit: async () => {
        if (!mac || !codexGroup) return;
        for (let attempt = 0; attempt < 10 && groupExists(codexGroup); attempt++) await delay(20);
        if (groupExists(codexGroup)) {
          throw Object.assign(new Error('Codex 그룹이 남아 있습니다. 운영 문서의 잠금 복구 절차를 확인하세요.'), { code: 'WORKER_CHILD_REMAINS' });
        }
        codexGroup = null;
        await instance.child(null).catch(error => {
          telemetry.log(`종료된 Codex 그룹 기록을 갱신하지 못했습니다 (${error.code || 'IO_ERROR'}).`);
        });
      },
      onState: telemetry.phase, log: telemetry.log,
      preflight: mac ? () => loadMacLogin({ home, authHome, credential }) : undefined,
    });
  } catch (error) {
    if (!shutdown.signal.aborted || error.code === 'WORKER_CHILD_REMAINS') {
      finalState = '오류로 종료됨';
      telemetry.log([401, 403].includes(error.status)
        ? 'AP 인증 또는 작업 권한 오류입니다. AI_WORKER_SECRET과 작업 권한을 확인하세요.'
        : error instanceof SyntaxError || error instanceof TypeError
          ? '워커 설정 또는 상태 파일 형식을 확인하세요.'
          : error.message);
      process.exitCode = 1;
    }
  } finally {
    try { await telemetry.phase(finalState); } finally {
      try { await instance.release(); } finally {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      }
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof TypeError ? '워커 설정 또는 파일 경로를 확인하세요.' : error.message);
    process.exitCode = 1;
  });
}
