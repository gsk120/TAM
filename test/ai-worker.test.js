import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {requireWorkerSecret,workerSecretMatches} from '../server/worker-auth.js';
import { windowsCredential } from '../pc-agent/platform.mjs';
const entry=fileURLToPath(new URL('../pc-agent/index.mjs',import.meta.url));
const macEntry = fileURLToPath(new URL('./fixtures/worker-child.mjs', import.meta.url));
const secret='synthetic-process-key-0123456789abcdef';
const mac = process.platform === 'darwin';
const startupSupported = mac || process.platform === 'win32';
const testAddress = 'http://127.0.0.1:1';

test('worker secret validation and constant-length digest comparison',()=>{
  for(const key of [undefined,'','x'.repeat(31),'x'.repeat(32)+' '])assert.throws(()=>requireWorkerSecret(key));
  assert.equal(requireWorkerSecret(secret),secret);
  assert.equal(workerSecretMatches(secret,secret),true);
  for(const candidate of [undefined,'',secret+'x','x'.repeat(secret.length)])assert.equal(workerSecretMatches(candidate,secret),false);
});

async function runConfigCheck(t, { args, settings = {}, useMacConfig = mac }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-process-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(AI_WORKER_SECRET|AI_SERVER_URL|LOCALAPPDATA|TAM_TEST_LOCAL)$/i.test(name)));
  env.LOCALAPPDATA = root;

  const local = path.join(root, 'worker.local');
  if (useMacConfig) {
    await mkdir(local, { mode: 0o700 });
    const contents = Object.entries(settings).map(([name, value]) => `${name}=${value}\n`).join('');
    await writeFile(path.join(local, 'worker.env'), contents, { mode: 0o600 });
    env.TAM_TEST_LOCAL = local;
  } else {
    Object.assign(env, settings);
  }

  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [useMacConfig ? macEntry : entry, ...args], {
      cwd: root, env, windowsHide: true, timeout: 5000,
    });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
  assert.equal(result.code, 1, result.output);
  assert.deepEqual(await readdir(root), useMacConfig ? ['worker.local'] : []);
  if (useMacConfig) assert.deepEqual(await readdir(local), ['worker.env']);
  return result.output;
}

test('process rejects a missing worker secret before setup', { skip: !startupSupported }, async t => {
  const output = await runConfigCheck(t, {
    args: mac ? ['run'] : ['run', testAddress],
    settings: mac ? { AI_SERVER_URL: testAddress } : { AI_WORKER_SECRET: '' },
  });
  assert.match(output, /AI_WORKER_SECRET에 공백 없는 32자 이상의 무작위 비밀값을 설정하세요/);
});

test('process rejects a missing API address before setup', { skip: !startupSupported }, async t => {
  const output = await runConfigCheck(t, {
    args: ['run'],
    settings: { AI_WORKER_SECRET: secret },
  });
  assert.match(output, /AI_SERVER_URL에 서버 기본 주소를 설정하세요/);
});

test('process rejects the old pair command before setup', async t => {
  const output = await runConfigCheck(t, { args: ['pair', testAddress], useMacConfig: false });
  assert.match(output, /pair는 지원하지 않습니다/);
});

test('Windows process starts polling with configured key without login or pairing', {skip:process.platform!=='win32'}, async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'ai-process-start-'));
  let child,received;
  const requestSeen=new Promise(resolve=>{received=resolve;});
  const server=createServer((req,res)=>{
    received({url:req.url,authorization:req.headers.authorization});
    req.resume();res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({job:null}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const base='http://127.0.0.1:'+server.address().port;
    child=spawn(process.execPath,[entry,'run',base],{cwd:root,env:{...process.env,AI_WORKER_SECRET:secret,AI_CODEX_EXECUTABLE:process.execPath,LOCALAPPDATA:root},windowsHide:true});
    let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
    const authenticated=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Process startup timed out')),15000);
      child.stdout.on('data',()=>{if(output.includes('AP 인증 완료')){clearTimeout(timer);resolve();}});
      child.on('error',error=>{clearTimeout(timer);reject(error);});
      child.on('close',code=>{clearTimeout(timer);reject(new Error('Unexpected process exit '+code));});
    });
    await authenticated;
    const request=await requestSeen;
    assert.equal(request.url,'/api/ai/pc/claim');assert.equal(request.authorization,'Bearer '+secret);
    assert.equal(output.includes(secret),false);assert.equal(output.includes('연결 코드:'),false);
  }finally{
    if(child&&child.exitCode===null){const stopped=new Promise(r=>child.once('close',r));child.kill();await stopped;}
    await new Promise(r=>server.close(r));
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await rm(root,{recursive:true,force:true});
  }
});

test('Windows DPAPI retains the encrypted string format and decrypts after restarting the adapter', {
  skip: process.platform !== 'win32',
}, async () => {
  const target = 'FamilyFinanceAI:synthetic-dpapi-test';
  const input = JSON.stringify({ answer: 'synthetic answer', attempt: 'fixture' });
  const encrypted = await windowsCredential(target)('protect', input);
  assert.match(encrypted, /^[A-Za-z0-9+/]+=*$/);
  assert.notEqual(encrypted, Buffer.from(input).toString('base64'));
  assert.equal(await windowsCredential(target)('unprotect', encrypted), input);
});
