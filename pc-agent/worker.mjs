import path from 'node:path';
import { unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { retry } from './http.mjs';
import { readProtected, writeProtected } from './state.mjs';
import { runCodex } from './codex-runner.mjs';
import { prepareCodexScope, recoverCodexAuth } from './session-scope.mjs';

const resultPurpose = 'pending-result';
const staleAttempt = () => new Error('heartbeat 확인 기한을 넘겼습니다. 웹에서 연결 상태를 확인하세요.');

function keepLease({ identity, request, signal, interval, leaseBudget, log }) {
  const lost = new AbortController();
  const active = AbortSignal.any([signal, lost.signal]);
  let watchdog;
  let busy = false;
  const arm = (remaining = leaseBudget) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => lost.abort(staleAttempt()), remaining);
  };
  arm();
  const beat = async () => {
    if (busy || active.aborted) return;
    busy = true;
    const started = Date.now();
    try {
      await request('heartbeat', identity, active, interval);
      if (!active.aborted) arm(Math.max(0, leaseBudget - (Date.now() - started)));
    } catch (error) {
      if (!active.aborted) {
        log(error.message);
        if (!error.retryable) lost.abort(error);
      }
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void beat(), interval);
  return {
    signal: active,
    close() {
      clearTimeout(watchdog);
      clearInterval(timer);
      lost.abort();
    },
  };
}

export async function runWorker({
  home, authHome, credential, request, executable, signal, onChild = async () => {},
  onChildExit, prepareExecutable = async () => executable, storeResult = writeProtected,
  preflight = async () => {}, onState = async () => {}, onReady = () => {}, log = console.log,
  onShutdownStorageFailure = async () => {},
  pause = delay, now = Date.now, heartbeatInterval = 10000, leaseBudget = 45000,
}) {
  const spool = path.join(home, 'pending-result.bin');
  const send = (action, payload, active = signal) => retry(() => request(action, payload, active), {
    signal: active, pause, log,
  });
  const startLease = identity => keepLease({
    identity, request, signal, interval: heartbeatInterval, leaseBudget, log,
  });

  async function deliver(payload) {
    await onState('결과 전송 대기');
    try {
      // Even if heartbeat returns 409, complete can confirm a previous commit.
      await send('complete', payload);
      log('답변 저장 완료.');
    } catch (error) {
      if (error.status !== 409) throw error;
      if (error.conflict !== 'expired-attempt') {
        const reason = error.conflict === 'session-conflict' ? 'Codex 세션 충돌' : '분류할 수 없는 HTTP 409';
        throw new Error(`${reason}로 결과를 보존했습니다. 상태 폴더와 AP 작업을 확인한 뒤 재시작하세요.`);
      }
      log('이전 실행의 만료 또는 대체가 확인되어 결과를 정리합니다. 웹에서 재시도하세요.');
    }
    await unlink(spool);
  }

  async function persist(payload) {
    let failures = 0;
    for (;;) {
      try {
        await storeResult(spool, payload, credential, resultPurpose);
        return true;
      } catch (error) {
        if (failures === 0 || signal.aborted) {
          log(`결과 저장 실패 (${error.code || 'IO_ERROR'}). 메모리에 결과를 보존합니다. 디스크 공간과 권한을 확인하세요. 디스크 저장 전 강제 종료하면 결과를 복구할 수 없습니다.`);
        }
        if (signal.aborted) {
          log('정상 종료 전 마지막 저장 시도도 실패했습니다. 메모리 결과는 재시작으로 복구할 수 없습니다.');
          await onShutdownStorageFailure();
          return false;
        }
        await onState('결과 저장 실패 · 디스크 확인 필요');
        const wait = [1000, 3000, 10000][failures++] ?? 60000;
        if (failures === 4) log('빠른 저장 재시도를 마쳤습니다. 저장될 때까지 최대 분당 한 번 확인합니다.');
        try {
          await pause(wait, undefined, { signal });
        } catch (pauseError) {
          if (!signal.aborted) throw pauseError;
          // A normal stop wakes the wait for one final persistence attempt.
        }
      }
    }
  }

  const pending = await readProtected(spool, credential, resultPurpose);
  if (pending) {
    const lease = startLease({ jobId: pending.jobId, attempt: pending.attempt });
    try { await deliver(pending); } finally { lease.close(); }
  }
  if (signal.aborted) return;
  await recoverCodexAuth({ home, credential });
  const command = await prepareExecutable();
  const loginSource = await preflight();

  await onState('AP 작업 조회');
  let idleAt = now();
  let authenticated = false;
  while (!signal.aborted) {
    const claimStarted = now();
    const claimed = await send('claim');
    if (!authenticated) {
      log('AP 인증 완료. 대기 중인 질문을 조회합니다.');
      authenticated = true;
      onReady();
    }
    if (!claimed.job) {
      await onState('대기 중');
      await pause(now() - idleAt >= 60000 ? 10000 : 3000, undefined, { signal });
      continue;
    }

    const { job, sessionId, month, scope, resetSession } = claimed;
    const identity = { jobId: job.id, attempt: job.attempt };
    const lease = startLease(identity);
    let execution;
    let result;
    let recovered = Boolean(resetSession);
    try {
      try {
        await onState('분석 중');
        log('분석을 시작합니다.');
        // A slow claim may have spent part of its lease before its response arrived.
        if (now() - claimStarted >= heartbeatInterval) await send('heartbeat', identity, lease.signal);
        execution = await prepareCodexScope({ home, scope, authHome, credential, loginSource });
        const run = (prompt, resume) => runCodex({
          ...command, ...execution, prompt, sessionId: resume, signal: lease.signal, onChild, onChildExit,
          onSession: id => send('session', { ...identity, sessionId: id }, lease.signal),
        });
        const fromContext = async () => {
          const context = await send('context', identity, lease.signal);
          return run(JSON.stringify({
            instructions: context.snapshot.rules.instructions, question: context.question,
            defaultQuestionMonth: context.month, questionReferenceDate: context.referenceDate,
            snapshot: context.snapshot, previousConversation: context.history,
          }));
        };
        if (sessionId) {
          try {
            result = await run(JSON.stringify({ question: job.question, defaultQuestionMonth: month }), sessionId);
          } catch (error) {
            if (!error.missingSession) throw error;
            recovered = true;
            result = await fromContext();
          }
        } else result = await fromContext();
      } catch (error) {
        if (error.code === 'WORKER_CHILD_REMAINS') throw error;
        if (signal.aborted) {
          log('분석 중 종료했습니다. 연결 이상으로 표시되면 웹에서 재시도하세요.');
        } else if (lease.signal.aborted || error.status === 409) {
          log('분석을 중단했습니다. 작업 처리 권한과 웹의 연결 상태를 확인하세요.');
          if ([401, 403].includes(error.status ?? lease.signal.reason?.status)) throw error;
        } else if ([401, 403].includes(error.status)) {
          throw error;
        } else {
          log('분석을 완료하지 못했습니다. 전용 로그인 파일·CLI 상태를 확인하세요.');
          await send('fail', { ...identity, error: 'AI 워커 실행 실패' }, lease.signal).catch(failure => {
            if (!signal.aborted && failure.status !== 409) log(failure.message);
          });
          // Local storage errors require operator intervention before another claim.
          if (!execution) throw error;
        }
      }
      if (result) {
        const payload = { ...identity, ...result, recovered };
        if (await persist(payload) && !signal.aborted) await deliver(payload);
      }
    } finally {
      lease.close();
      await execution?.finish();
    }
    idleAt = now();
    if (!signal.aborted) await onState('AP 작업 조회');
  }
}
