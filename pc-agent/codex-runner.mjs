import { spawn, execFile } from 'node:child_process';
import { childEnvironment } from './platform.mjs';

export class CodexFailure extends Error {
  constructor(message, missingSession=false) {super(message);this.missingSession=missingSession;}
}
export function runCodex({command,args=[],cwd,env,prompt,sessionId,signal,onSession=async()=>{},onChild=async()=>{},onChildExit=async()=>{},spawnProcess=spawn}) {
  return new Promise((resolve,reject)=>{
    const flags=['exec','--json','--ignore-user-config','--ignore-rules','--skip-git-repo-check','--sandbox','read-only','-c','approval_policy="never"','-c','cli_auth_credentials_store="file"'];
    if(sessionId)flags.push('resume',sessionId);
    flags.push('-');
    // No shell interpolation. The prompt travels only through stdin.
    if (signal?.aborted) return reject(signal.reason);
    const group = process.platform === 'darwin';
    const child = spawnProcess(command, [...args, ...flags], {
      cwd, env, windowsHide: true, detached: group, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let killTimer;
    const exited = () => child.exitCode != null || child.signalCode != null;
    const signalGroup = name => {
      // Once the leader has exited, this numeric PGID is no longer ours to signal.
      if (exited()) return;
      try { process.kill(-child.pid, name); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const stop = () => {
      if (group && child.pid) {
        signalGroup('SIGTERM');
        killTimer ??= setTimeout(() => {
          if (!exited()) signalGroup('SIGKILL');
          else {
            // An orphan can keep the pipes open. Stop waiting without signaling a stale PGID.
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin.destroy();
          }
        }, 3000);
      } else if (process.platform === 'win32' && child.pid && !exited()) {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, env: childEnvironment() }, () => {});
      } else child.kill?.();
    };
    signal?.addEventListener('abort', stop, { once: true });
    let buffer='',errors='',answer='',thread=sessionId,started=false,usage=null,failed=false;
    let checkpoint=Promise.resolve();let checkpointError;
    const consume=line=>{
      let event;try{event=JSON.parse(line);}catch{return;}
      if (event.type === 'thread.started') {
        const id = event.thread_id;
        thread = id;
        checkpoint = checkpoint.then(() => onSession(id)).catch(error => {
          checkpointError = error;
          if (child.exitCode === null && child.signalCode === null) stop();
        });
      }
      if(event.type==='turn.started')started=true;
      if(event.type==='item.completed'&&event.item?.type==='agent_message')answer=event.item.text||answer;
      if(event.type==='turn.completed')usage=event.usage;
      if(event.type==='error'||event.type==='turn.failed'){failed=true;errors+='\n'+(event.message||event.error?.message||'Codex 실행 실패');}
    };
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',data=>{buffer+=data.toString();let i;while((i=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,i));buffer=buffer.slice(i+1);}});
    child.stderr.on('data',data=>{errors=(errors+data.toString()).slice(-12000);});
    let spawnError;
    child.on('error', error => { spawnError = error; });
    child.stdin.on('error',()=>{});
    const ready = Promise.resolve().then(() => onChild(group ? child.pid : null));
    ready.then(() => {
      if (!signal?.aborted) child.stdin.end(prompt);
    }, stop);
    child.on('close',async code=>{
      signal?.removeEventListener('abort',stop);
      try{
        clearTimeout(killTimer);
        await ready.catch(() => {}); // Wait for any outstanding owner record write.
        await onChildExit();
        await ready;
        if (spawnError) throw spawnError;
        if(buffer.trim())consume(buffer);
        await checkpoint;
        if(checkpointError)throw checkpointError;
        if(code!==0||failed||!answer||!thread){
          const missing=!!sessionId&&!started&&/session.*(not found|does not exist)|no.*(session|rollout).*found|failed to (find|load).*session/i.test(errors);
          reject(new CodexFailure(missing?'저장된 AI 세션을 찾지 못했습니다.':'Codex 실행 실패. PC의 로그인·사용 한도·CLI 버전을 확인하세요.',missing));
        }else resolve({answer,sessionId:thread,usage});
      }catch(e){reject(e);}
    });
  });
}
