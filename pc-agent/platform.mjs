import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const credentialScript = fileURLToPath(new URL('./credential.ps1', import.meta.url));

const inheritedVariables = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP',
  'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMDATA',
  'PATHEXT', 'COMSPEC', 'SYSTEMDRIVE', 'HOMEDRIVE', 'HOMEPATH',
]);

export function childEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => inheritedVariables.has(key.toUpperCase())));
}

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export const macRoot = path.join(projectRoot, 'worker.local');

export function workerPaths(base, env = process.env, local = macRoot) {
  const key = createHash('sha256').update(base).digest('hex').slice(0, 24);
  const mac = process.platform === 'darwin';
  const root = mac
    ? path.join(local, 'state')
    : path.join(env.LOCALAPPDATA || os.homedir(), 'FamilyFinanceAI');
  const home = path.join(root, key);
  return {
    key, home,
    target: 'FamilyFinanceAI:' + key,
    authHome: mac ? path.join(home, 'login') : env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    legacyHome: mac ? path.join(os.homedir(), 'Library', 'Application Support', 'FamilyFinanceAI', key) : null,
  };
}

export async function locateCodex(env = process.env, platform = process.platform, execute = exec) {
  if (platform === 'win32') {
    const { stdout = '' } = await execute('where.exe', ['codex'], { windowsHide: true, env: childEnvironment(env) }).catch(() => ({}));
    const matches = stdout.trim().split(/\r?\n/);
    const command = env.AI_CODEX_EXECUTABLE || matches.find(file => /\.exe$/i.test(file));
    if (command) return { command };
    const shim = matches.find(file => /\.cmd$/i.test(file));
    const script = env.AI_CODEX_JS || (shim && path.join(path.dirname(shim), 'node_modules', '@openai', 'codex', 'bin', 'codex.js'));
    if (script) {
      await access(script);
      return { command: process.execPath, args: [script] };
    }
  } else {
    if (env.AI_CODEX_EXECUTABLE && !path.isAbsolute(env.AI_CODEX_EXECUTABLE)) {
      throw new Error('AI_CODEX_EXECUTABLE에 절대 경로를 지정하세요.');
    }
    const candidates = env.AI_CODEX_EXECUTABLE
      ? [env.AI_CODEX_EXECUTABLE]
      : (env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, 'codex'));
    for (const command of candidates) {
      if (await stat(command).then(info => info.isFile(), () => false) &&
          await access(command, constants.X_OK).then(() => true, () => false)) return { command };
    }
  }
  throw new Error('Codex CLI를 찾을 수 없습니다. 설치 및 AI_CODEX_EXECUTABLE 경로를 확인하세요.');
}

export function windowsCredential(target) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return (action, input) => new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', credentialScript, action, target], {
      windowsHide: true, env: childEnvironment(), stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(output);
      else reject(new Error('Windows 자격 증명 처리 실패. PowerShell 실행 정책과 로그인 사용자를 확인하세요.'));
    });
    child.stdin.end(input);
  });
}

export async function macCredential(target, execute = exec) {
  let stdout;
  try {
    ({ stdout } = await execute('/usr/bin/security', [
      'find-generic-password', '-a', String(process.getuid()), '-s', target, '-w',
    ], { timeout: 10000, env: childEnvironment() }));
  } catch {
    throw new Error('Keychain 키에 접근할 수 없습니다. 로그인 Keychain 잠금과 워커 전용 항목을 확인하세요.');
  }
  const hex = stdout.trim();
  if (!/^[a-f\d]{64}$/i.test(hex)) throw new Error('Keychain 워커 키는 64자리 16진수여야 합니다.');
  const key = Buffer.from(hex, 'hex');
  return (action, input, purpose) => {
    const aad = Buffer.from(JSON.stringify(['FamilyFinanceAI', 1, target, purpose]));
    if (action === 'protect') {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const data = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]);
      return 'v1:' + Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
    }
    try {
      if (!input.startsWith('v1:')) throw new Error();
      const bytes = Buffer.from(input.slice(3), 'base64');
      if (bytes.length < 28) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAAD(aad);
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('워커 파일의 복호화에 실패했습니다. Keychain 키와 상태 파일을 확인하세요.');
    }
  };
}
