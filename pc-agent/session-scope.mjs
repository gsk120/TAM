import { chmod, lstat, readFile, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { childEnvironment } from './platform.mjs';
import { atomicWrite, privateDirectory, readOptional, readProtected, writeProtected } from './state.mjs';

const authPurpose = 'codex-auth';
const journalPath = home => path.join(home, 'active-auth.json');

function scopePaths(home, key) {
  const root = path.join(home, 'scopes', key);
  const codexHome = path.join(root, 'codex');
  return { root, codexHome, cwd: path.join(root, 'work'), authFile: path.join(codexHome, 'auth.json') };
}

export async function recoverCodexAuth({ home, credential }) {
  const journal = journalPath(home);
  const raw = await readOptional(journal);
  if (raw === null) return;
  const { key, sourceVersion } = JSON.parse(raw);
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(sourceVersion)) {
    throw new Error('인증 복구 기록이 올바르지 않습니다. 워커 상태 파일을 확인하세요.');
  }
  const { authFile } = scopePaths(home, key);
  const auth = await readOptional(authFile);
  if (auth !== null) {
    // If storage fails, retain the journal and the only copy of the refreshed login.
    await writeProtected(path.join(home, 'codex-auth.bin'), { sourceVersion, auth }, credential, authPurpose);
    await unlink(authFile);
  }
  await unlink(authFile + '.tmp').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  await unlink(journal);
}

// Import only the dedicated macOS login. Keep the plaintext if encryption fails.
export async function loadMacLogin({ home, authHome, credential }) {
  await privateDirectory(authHome);
  const login = path.join(authHome, 'auth.json');
  const encrypted = path.join(home, 'login-auth.bin');
  const info = await lstat(login).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info === null) {
    const stored = await readProtected(encrypted, credential, 'login-auth');
    if (typeof stored?.auth !== 'string' || !stored.auth) {
      throw new Error('워커 전용 Codex 로그인이 없습니다. paths 및 운영 문서를 확인하세요.');
    }
    return stored.auth;
  }
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1) {
    throw new Error('워커 전용 auth.json은 본인 소유의 독립된 일반 파일이어야 합니다.');
  }
  await chmod(login, 0o600);
  const auth = await readFile(login, 'utf8');
  if (!auth.trim()) throw new Error('워커 전용 auth.json이 비어 있습니다.');
  await writeProtected(encrypted, { auth }, credential, 'login-auth');
  await unlink(login);
  return auth;
}

export async function prepareCodexScope({ home, scope, authHome, credential, loginSource }) {
  if (!scope || typeof scope.userId !== 'string' || !scope.userId ||
      typeof scope.conversationId !== 'string' || !scope.conversationId) {
    throw new Error('서버의 계정·대화 식별자가 없습니다. AP와 PC 프로그램 버전을 확인하세요.');
  }
  await recoverCodexAuth({ home, credential });
  const key = createHash('sha256').update(JSON.stringify([scope.userId, scope.conversationId])).digest('hex');
  const { root, cwd, codexHome, authFile } = scopePaths(home, key);
  const temp = path.join(root, 'tmp');
  for (const dir of [home, path.join(home, 'scopes'), root, cwd, codexHome, temp]) await privateDirectory(dir);
  const source = loginSource ?? await readFile(path.join(authHome, 'auth.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('Codex 로그인 파일이 없습니다. 워커 전용 로그인 디렉터리를 설정하세요.');
  });
  const sourceVersion = createHash('sha256').update(source).digest('hex');
  const saved = await readProtected(path.join(home, 'codex-auth.bin'), credential, authPurpose);
  if (await readOptional(authFile) !== null) {
    throw new Error('복구 기록이 없는 인증 파일이 있습니다. 기존 파일을 보호한 후 수동으로 정리하세요.');
  }
  await atomicWrite(journalPath(home), JSON.stringify({ key, sourceVersion }));
  await atomicWrite(authFile, saved?.sourceVersion === sourceVersion ? saved.auth : source);
  return {
    cwd,
    env: cliEnvironment(codexHome, temp),
    finish: () => recoverCodexAuth({ home, credential }),
  };
}

function cliEnvironment(codexHome, temp) {
  return {
    ...childEnvironment(),
    CODEX_HOME: codexHome,
    ...(process.platform === 'darwin' ? { TMPDIR: temp, TMP: temp, TEMP: temp } : {}),
  };
}
