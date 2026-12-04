import { appendFileSync, closeSync, constants, fchmodSync, fstatSync, openSync, renameSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './state.mjs';

export function createTelemetry(home, {
  fileLog = true, maxLogBytes = 1024 * 1024, now = Date.now, writeState = atomicWrite,
  stdout = console.log, stderr = console.error,
} = {}) {
  const file = path.join(home, 'worker.log');
  let logFailure;
  let stateFailure;
  let status = {};
  let lastWrite = -Infinity;
  let queue = Promise.resolve();

  function report(error, previous, type) {
    const code = error.code || 'IO_ERROR';
    if (code !== previous) stderr(`${type} 기록 실패 (${code}). 콘솔에서 상태를 확인하세요.`);
    return code;
  }

  function log(message) {
    const line = `[${new Date(now()).toISOString()}] ${message}\n`;
    stdout(line.trimEnd());
    if (!fileLog) return;
    let fd;
    try {
      const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;
      fd = openSync(file, flags, 0o600);
      fchmodSync(fd, 0o600);
      const { size } = fstatSync(fd);
      if (size > 0 && size + Buffer.byteLength(line) > maxLogBytes) {
        closeSync(fd);
        fd = undefined;
        renameSync(file, file + '.1');
        fd = openSync(file, flags, 0o600);
      }
      appendFileSync(fd, line);
      logFailure = undefined;
    } catch (error) {
      logFailure = report(error, logFailure, '로그');
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch (error) { logFailure = report(error, logFailure, '로그'); }
      }
    }
  }

  function update(fields, immediate = false) {
    status = { ...status, ...fields };
    if (!immediate && now() - lastWrite < 30000) return queue;
    lastWrite = now();
    const snapshot = JSON.stringify({ ...status, at: new Date(lastWrite).toISOString() });
    queue = queue.then(async () => {
      try {
        await writeState(path.join(home, 'status.json'), snapshot);
        stateFailure = undefined;
      } catch (error) {
        stateFailure = report(error, stateFailure, '상태');
      }
    });
    return queue;
  }

  return {
    log,
    phase(phase) {
      return update({ phase }, phase !== status.phase);
    },
    webPhase(webPhase) {
      return update({ webPhase }, webPhase !== status.webPhase);
    },
    failure(recentError) {
      return update({ recentError, recentErrorAt: new Date(now()).toISOString() }, true);
    },
    async request(request, ...args) {
      try {
        const data = await request(...args);
        void update({ lastApiSuccess: new Date(now()).toISOString() });
        return data;
      } catch (error) {
        if (!args[2]?.aborted) {
          const recentError = error.message;
          void update({ recentError, recentErrorAt: new Date(now()).toISOString() }, recentError !== status.recentError);
        }
        throw error;
      }
    },
  };
}
