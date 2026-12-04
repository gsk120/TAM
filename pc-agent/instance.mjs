import { execFile } from 'node:child_process';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite, readOptional } from './state.mjs';

const exec = promisify(execFile);
const lockPath = root => path.join(root, 'instance.lock');
const validPid = pid => Number.isSafeInteger(pid) && pid > 1;
const groups = owner => [owner.group, ...Object.values(owner.groups || {})].filter(validPid);

function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export function groupExists(group) {
  if (!validPid(group)) return false;
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export async function processStart(pid) {
  if (!validPid(pid)) return null;
  try {
    const { stdout } = await exec('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      timeout: 2000, env: { LC_ALL: 'C', TZ: 'UTC' },
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function lockInstance(root, shutdown, key = null, mode = 'foreground') {
  const dir = lockPath(root);
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Object.assign(new Error('이미 실행 중이거나 잠금이 남아 있습니다. status 및 운영 문서의 복구 절차를 확인하세요.'), { code: 'WORKER_LOCKED' });
  }
  const owner = { pid: process.pid, id: randomUUID(), group: null, key };
  const save = () => atomicWrite(path.join(dir, 'owner.json'), JSON.stringify(owner));
  let updates = Promise.resolve();
  const remember = result => atomicWrite(path.join(root, 'current-instance.json'),
    JSON.stringify({ key, mode, id: owner.id, result }));
  try {
    if (key !== null) {
      owner.mode = mode;
      owner.started = await processStart(process.pid);
      if (!owner.started) throw new Error('워커 프로세스 시작 시각을 확인하지 못했습니다.');
    }
    await save();
    if (key !== null) await remember();
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  const timer = setInterval(() => {
    void readOptional(path.join(dir, 'stop-' + owner.id)).then(value => {
      if (value !== null) shutdown();
    }).catch(() => {
      // A control-file I/O error is not a stop request.
    });
  }, 500);
  timer.unref();
  return {
    child(group, channel) {
      if (channel) {
        owner.groups ??= {};
        owner.groups[channel] = group;
      } else {
        owner.group = group;
      }
      const update = updates.then(save);
      updates = update.catch(() => {});
      return update;
    },
    async release(result) {
      clearInterval(timer);
      await updates;
      if (!groups(owner).some(groupExists)) {
        if (key !== null) await remember(result);
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

const currentInstance = async root =>
  JSON.parse(await readOptional(path.join(root, 'current-instance.json')) ?? 'null');

async function inspectInstance(root) {
  const dir = lockPath(root);
  const raw = await readOptional(path.join(dir, 'owner.json'));
  const owner = raw === null ? null : JSON.parse(raw);
  const locked = Boolean(owner) || await lstat(dir).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  const previous = owner ?? await currentInstance(root);
  const key = previous?.key;
  if (previous && !/^[a-f0-9]{24}$/.test(key)) throw new Error('로컬 인스턴스 기록이 올바르지 않습니다.');
  const home = key ? path.join(root, 'state', key) : null;

  if (owner && !/^[\da-f-]{36}$/.test(owner.id)) throw new Error('잠금 기록이 올바르지 않습니다.');
  const running = Boolean(owner?.started && owner.started === await processStart(owner.pid));
  return { dir, owner, locked, previous, home, running };
}

async function stopInstance(root, { dir, owner, running, home }) {
  if (!running) throw new Error('실행 중인 워커를 확인하지 못했습니다. 남은 잠금은 복구 절차를 확인하세요.');
  await writeFile(path.join(dir, 'stop-' + owner.id), '', { mode: 0o600, flag: 'wx' }).catch(error => {
    if (!['EEXIST', 'ENOENT'].includes(error.code)) throw error;
  });
  console.log('정상 종료를 요청했습니다. 워커가 종료될 때까지 기다립니다.');
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) {
    if (!groups(owner).some(groupExists) && await processStart(owner.pid) !== owner.started) {
      // A failed ps lookup alone is insufficient evidence that the PID exited.
      if (!pidExists(owner.pid) || await processStart(owner.pid)) {
        const after = await inspectInstance(root);
        if (after.owner?.id === owner.id || (after.locked && !after.owner)) break;
        const record = await currentInstance(root);
        const clean = owner.mode
          ? record?.id === owner.id && record.result === '종료됨'
          : !after.locked && JSON.parse(await readOptional(path.join(home, 'status.json')) ?? 'null')?.phase === '종료됨';
        if (!clean) throw new Error('워커가 종료됐지만 정상 종료 결과를 확인하지 못했습니다. status와 logs를 확인하세요.');
        console.log(`정상 종료를 확인했습니다 (PID ${owner.pid}).`);
        return;
      }
    }
    await delay(200);
  }
  throw new Error('정상 종료를 확인하지 못했습니다. status와 logs를 확인하세요.');
}

async function recoverStoppedInstance(root, { dir, owner, running }, key) {
  if (!key || running || owner?.key !== key || !owner.started || !validPid(owner.pid) ||
      pidExists(owner.pid) || groups(owner).some(groupExists)) return false;
  // Only one concurrent start may move the lock for this specific dead owner.
  const guard = path.join(dir, 'recover-' + owner.id);
  try {
    await mkdir(guard, { mode: 0o700 });
  } catch (error) {
    if (['EEXIST', 'ENOENT'].includes(error.code)) return false;
    throw error;
  }
  let moved = false;
  try {
    const current = JSON.parse(await readOptional(path.join(dir, 'owner.json')) ?? 'null');
    if (current?.id !== owner.id) return false;
    const stale = path.join(root, 'stale-' + owner.id);
    await rename(dir, stale);
    moved = true;
    await rm(stale, { recursive: true, force: true });
    return true;
  } finally {
    if (!moved) await rm(guard, { recursive: true, force: true });
  }
}

export async function manageInstance(root, command, start, recoverKey) {
  const state = await inspectInstance(root);
  const { owner, locked, previous, home, running } = state;
  if (command === 'logs') return home;
  if (command === 'stop') return stopInstance(root, state);
  if (command === 'start' || command === 'restart') {
    if (command === 'start' && running) {
      console.log(`이미 실행 중입니다 (PID ${owner.pid}).`);
      return;
    }
    if (command === 'restart' && running) await stopInstance(root, state);
    const available = await inspectInstance(root);
    if (available.locked && !await recoverStoppedInstance(root, available, recoverKey)) {
      throw new Error('워커 잠금이 사용 중이거나 남아 있습니다. status를 확인하세요.');
    }
    await start(command);
    return;
  }
  if (running) console.log(`실행 중 (PID ${owner.pid})`);
  else if (locked) console.log(`워커 실행을 확인할 수 없습니다 (초기화 중이거나 비정상 종료 후 남은 잠금${owner ? `, 기록된 PID ${owner.pid}` : ''}).`);
  else if (previous) console.log('정지됨 (실행 중인 PID 없음).');
  else console.log('실행 정보가 없습니다. 잠금 폴더가 남아 있으면 운영 문서를 확인하세요.');
  if (previous) {
    const mode = { foreground: '포그라운드', background: '백그라운드' }[previous.mode];
    console.log(`${locked ? '실행 방식' : '마지막 실행 방식'}: ${mode ?? '기록 없음'}`);
  }
  if (owner && groups(owner).length) console.log(`마지막 Codex 그룹 번호: ${groups(owner).join(', ')} (잔존 프로세스는 수동 확인)`);
  if (home) {
    const state = await readOptional(path.join(home, 'status.json'));
    if (state) console.log(state);
    console.log(`상태 경로: ${home}`);
  }
}
