import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { atomicWrite, readOptional } from './state.mjs';

const exec = promisify(execFile);
const lockPath = root => path.join(root, 'instance.lock');
const validPid = pid => Number.isSafeInteger(pid) && pid > 1;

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

export async function lockInstance(root, shutdown, key = null) {
  const dir = lockPath(root);
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('이미 실행 중이거나 잠금이 남아 있습니다. status 및 운영 문서의 복구 절차를 확인하세요.');
  }
  const owner = { pid: process.pid, id: randomUUID(), group: null, key };
  const save = () => atomicWrite(path.join(dir, 'owner.json'), JSON.stringify(owner));
  try {
    if (key !== null) {
      owner.started = await processStart(process.pid);
      if (!owner.started) throw new Error('워커 프로세스 시작 시각을 확인하지 못했습니다.');
    }
    await save();
    if (key !== null) await atomicWrite(path.join(root, 'current-instance.json'), JSON.stringify({ key }));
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
    async child(group) {
      owner.group = group;
      await save();
    },
    async release() {
      clearInterval(timer);
      if (!groupExists(owner.group)) await rm(dir, { recursive: true, force: true });
    },
  };
}

export async function manageInstance(root, command) {
  const dir = lockPath(root);
  const raw = await readOptional(path.join(dir, 'owner.json'));
  const owner = raw === null ? null : JSON.parse(raw);
  const previous = owner ?? JSON.parse(await readOptional(path.join(root, 'current-instance.json')) ?? 'null');
  const key = previous?.key;
  if (previous && !/^[a-f0-9]{24}$/.test(key)) throw new Error('로컬 인스턴스 기록이 올바르지 않습니다.');
  const home = key ? path.join(root, 'state', key) : null;

  if (command === 'logs') return home;
  if (owner && !/^[\da-f-]{36}$/.test(owner.id)) throw new Error('잠금 기록이 올바르지 않습니다.');
  const running = owner?.started && owner.started === await processStart(owner.pid);
  if (command === 'stop') {
    if (!running) throw new Error('실행 중인 워커를 확인하지 못했습니다. 남은 잠금은 복구 절차를 확인하세요.');
    await writeFile(path.join(dir, 'stop-' + owner.id), '', { mode: 0o600, flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    console.log('정상 종료를 요청했습니다. status로 종료를 확인하세요.');
    return;
  }

  if (running) console.log(`실행 중 (PID ${owner.pid})`);
  else if (owner) console.log(`워커 실행을 확인할 수 없습니다 (남은 잠금, 기록된 PID ${owner.pid}).`);
  else console.log('실행 정보가 없습니다. 잠금 폴더가 남아 있으면 운영 문서를 확인하세요.');
  if (owner?.group) console.log(`마지막 Codex 그룹 번호: ${owner.group} (잔존 프로세스는 수동 확인)`);
  if (home) {
    const state = await readOptional(path.join(home, 'status.json'));
    if (state) console.log(state);
    console.log(`상태 경로: ${home}`);
  }
}
