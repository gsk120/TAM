import { chmod, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

export async function privateDirectory(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) {
    throw new Error('워커 상태 경로의 소유자 또는 디렉터리 형식을 확인하세요.');
  }
  if (process.platform !== 'win32') await chmod(dir, 0o700);
}

export async function atomicWrite(file, value) {
  const temporary = file + '.tmp';
  // Only the worker holding the instance lock writes these files.
  await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(value, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  if (process.platform !== 'win32') {
    const dir = await open(path.dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  }
}

export async function readOptional(file) {
  return readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

export async function writeProtected(file, value, credential, purpose) {
  const encrypted = await credential('protect', JSON.stringify(value), purpose);
  await atomicWrite(file, encrypted);
}

export async function readProtected(file, credential, purpose) {
  const primary = await readOptional(file);
  const encrypted = primary ?? await readOptional(file + '.tmp');
  if (encrypted === null) return null;
  const value = JSON.parse(await credential('unprotect', encrypted, purpose));
  if (primary === null) await rename(file + '.tmp', file);
  return value;
}
