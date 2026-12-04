import { realpathSync, lstatSync, unlinkSync } from 'node:fs';
import { chmod, lstat, realpath } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createConnection } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { makeSnapshot } from '../server/ai-core.js';
import { createWorkerDatabase } from '../server/db.js';
import { runCodex } from './codex-runner.mjs';
import { childEnvironment, locateCodex } from './platform.mjs';
import { privateDirectory } from './state.mjs';
import { openQueue } from './tpa-queue.mjs';

const socketInfo = file => lstat(file).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
const ownedSocket = info => info?.isSocket() && info.uid === process.getuid();

function probeSocket(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', error => {
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
    socket.setTimeout(1000, () => {
      socket.destroy(new Error('기존 worker.sock의 상태를 확인할 수 없습니다.'));
    });
  });
}

async function bind(server, socketPath) {
  const listen = () => new Promise((resolve, reject) => {
    const failed = error => {
      server.off('listening', listening);
      reject(error);
    };
    const listening = () => {
      server.off('error', failed);
      resolve();
    };
    server.once('error', failed);
    server.once('listening', listening);
    server.listen(socketPath);
  });

  try {
    await listen();
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const stale = await socketInfo(socketPath);
    if (!ownedSocket(stale) || await probeSocket(socketPath)) throw error;
    // Recheck the inode so a replacement observed during the probe stays intact.
    const current = lstatSync(socketPath, { throwIfNoEntry: false });
    if (current?.ino !== stale.ino || current.dev !== stale.dev) throw error;
    unlinkSync(socketPath);
    await listen();
  }
}

async function sendResult(socketPath, result, signal) {
  try {
    if (!ownedSocket(await socketInfo(socketPath))) throw new Error('TPA socket unavailable');
    const body = Buffer.from(JSON.stringify(result));
    await new Promise((resolve, reject) => {
      const req = request({
        socketPath, path: '/finance/results', method: 'POST', agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: {
          'Content-Type': 'application/json', 'Content-Length': body.length, Connection: 'keep-alive',
        },
      }, res => {
        if (res.statusCode === 204) resolve();
        else reject(Object.assign(new Error('TPA result not acknowledged'), { code: `HTTP_${res.statusCode}` }));
        res.destroy();
      });
      req.on('error', reject);
      req.end(body);
    });
  } catch (cause) {
    throw Object.assign(new Error('TPA 결과 확인 응답을 받지 못했습니다.', { cause }), { code: 'TPA_UNAVAILABLE' });
  }
}

export function createAnalysis({ load, run }) {
  return async ({ text, referenceDate }, signal) => {
    const database = await load(signal);
    signal.throwIfAborted();
    const snapshot = makeSnapshot(database);
    return run(JSON.stringify({
      instructions: snapshot.rules.instructions,
      question: text,
      defaultQuestionMonth: referenceDate.slice(0, 7),
      questionReferenceDate: referenceDate,
      snapshot,
      previousConversation: [],
    }), signal);
  };
}

export async function startTpaWorker({ socketDir, stateDir, userId, analyze, retryMs = 3000, log = console.warn }) {
  if (!process.getuid || !socketDir || !stateDir || !path.isAbsolute(socketDir) || !path.isAbsolute(stateDir)) {
    throw new Error('Unix 환경에서 TPA_FINANCE_SOCKET_DIR와 TPA_FINANCE_STATE_DIR에 절대 경로를 지정하세요.');
  }
  const info = await lstat(socketDir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) {
    throw new Error('TPA 소켓 디렉터리는 실행 사용자 소유이며 권한이 0700이어야 합니다.');
  }
  if (!userId?.trim()) throw new Error('TPA_FINANCE_USER_ID에 TAM 계정을 설정하세요.');
  const scope = JSON.stringify([await realpath(socketDir), userId]);
  const socketPath = path.join(socketDir, 'worker.sock');
  const resultsPath = path.join(socketDir, 'tpa-results.sock');
  const stop = new AbortController();
  let queue;
  const app = express();
  app.disable('x-powered-by');
  app.post('/jobs', express.json({ limit: '1mb' }), async (req, res) => {
    if (!queue || stop.signal.aborted) return res.sendStatus(503);
    await queue.accept(req.body);
    // An ended client can retry the same request ID, including after restart.
    if (!res.destroyed) res.status(202).end();
  });
  app.use((_req, res) => res.sendStatus(404));
  app.use((error, _req, res, _next) => {
    if (res.destroyed) return;
    const status = [400, 409, 413, 415].includes(error.status) ? error.status : 503;
    if (status === 503) log('Worker 작업 접수 저장 실패.');
    if (status === 409) return res.status(409).json({ error: error.message });
    res.sendStatus(status);
  });
  const server = createServer(app);
  const closeServer = () => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });

  await bind(server, socketPath);
  try {
    await chmod(socketPath, 0o600);
    queue = await openQueue({
      stateDir, scope, analyze,
      deliver: (result, signal) => sendResult(resultsPath, result, signal),
      signal: stop.signal, retryMs, log,
    });
  } catch (error) {
    await closeServer();
    throw error;
  }

  const handleStop = error => {
    if (stop.signal.aborted && error.code === 'ABORT_ERR') return;
    log('Worker 작업 큐 처리 오류.');
    throw error;
  };
  const processors = Promise.allSettled([
    queue.analyzeJobs().catch(handleStop),
    queue.deliverResults().catch(handleStop),
  ]);
  let closing;
  return {
    close() {
      stop.abort();
      closing ??= (async () => {
        await queue.drainSubmissions();
        const results = await processors;
        await closeServer();
        for (const result of results) if (result.status === 'rejected') throw result.reason;
      })();
      return closing;
    },
  };
}

export async function startConfiguredTpaWorker({ env, log, onChild, onChildExit }) {
  const stateDir = env.TPA_FINANCE_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'tam-finance');
  const userId = env.TPA_FINANCE_USER_ID;
  const database = createWorkerDatabase({ connectionString: env.DATABASE_URL, userId });
  const codexHome = env.CODEX_HOME || path.join(stateDir, 'codex');
  const cwd = path.join(stateDir, 'work');
  const analyze = createAnalysis({
    load: database.load,
    async run(prompt, signal) {
      if (!path.isAbsolute(codexHome)) throw new Error('CODEX_HOME에 절대 경로를 지정하세요.');
      const command = await locateCodex(env);
      await privateDirectory(codexHome);
      await privateDirectory(cwd);
      const result = await runCodex({
        ...command, cwd, prompt, onChild, onChildExit,
        env: { ...childEnvironment(env), CODEX_HOME: codexHome },
        signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
      });
      return result.answer;
    },
  });

  try {
    const worker = await startTpaWorker({ socketDir: env.TPA_FINANCE_SOCKET_DIR, stateDir, userId, analyze, log });
    return {
      async close() {
        try { await worker.close(); } finally { await database.close(); }
      },
    };
  } catch (error) {
    await database.close();
    throw error;
  }
}

export async function runTpaWorker() {
  dotenv.config();
  const worker = await startConfiguredTpaWorker({ env: process.env });
  try {
    console.log('TAM 로컬 Worker가 Unix 소켓에서 요청을 기다립니다.');
    await new Promise(resolve => {
      const stop = () => {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
        resolve();
      };
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    });
  } finally {
    await worker.close();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runTpaWorker().catch(error => {
    console.error(error.code ? `TAM 로컬 Worker 오류 (${error.code}).` : error.message);
    process.exitCode = 1;
  });
}
