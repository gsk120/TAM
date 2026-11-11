import { setTimeout as delay } from 'node:timers/promises';

export class RequestError extends Error {
  constructor(message, { status, retryable = false, retryAfter = 0, conflict } = {}) {
    super(message);
    Object.assign(this, { status, retryable, retryAfter, conflict });
  }
}

function retryAfterMs(value) {
  if (!value) return 0;
  return /^\d+$/.test(value) ? Number(value) * 1000 : Math.max(0, Date.parse(value) - Date.now()) || 0;
}

async function conflictKind(response) {
  if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel().catch(() => {});
    return 'unknown';
  }
  try {
    const { error } = await response.json();
    if (error === '이 실행의 처리 권한이 만료되거나 변경되었습니다.') return 'expired-attempt';
    if (error === '다른 대화의 AI 세션은 사용할 수 없습니다.') return 'session-conflict';
  } catch {
    // Unknown or unreadable responses must never authorize deletion.
  }
  return 'unknown';
}

export function createRequest(base, token, timeout = 20000) {
  return async (action, body = {}, signal, requestTimeout = timeout) => {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(requestTimeout);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const res = await fetch(base + '/api/ai/pc/' + action, {
        method: 'POST', redirect: 'manual', signal: combined,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const retryable = [408, 429, 500, 502, 503, 504].includes(res.status);
        const conflict = res.status === 409 ? await conflictKind(res) : undefined;
        if (res.status !== 409) await res.body?.cancel().catch(() => {});
        throw new RequestError(`${action}: HTTP ${res.status}`, {
          status: res.status, retryable, conflict, retryAfter: retryAfterMs(res.headers.get('retry-after')),
        });
      }
      const data = await res.json();
      if (action === 'claim' ? !data || !Object.hasOwn(data, 'job')
        : action === 'context' ? !data?.snapshot : data?.success !== true) {
        throw new RequestError(`${action}: AP 응답 형식을 확인하세요.`);
      }
      return data;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error instanceof RequestError) throw error;
      if (error instanceof SyntaxError) throw new RequestError(`${action}: AP 응답이 JSON이 아닙니다.`);
      throw new RequestError(`${action}: 네트워크 오류 또는 응답 시간 초과`, { retryable: true });
    }
  };
}

export async function retry(operation, { signal, pause = delay, log = console.error } = {}) {
  for (let failures = 0; ; failures++) {
    signal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      signal?.throwIfAborted();
      if (!error.retryable) throw error;
      const wait = Math.min(60000, Math.max(error.retryAfter || 0, 3000 * 2 ** Math.min(failures, 5)));
      log(`${error.message}. ${wait / 1000}초 후 재시도합니다.`);
      await pause(wait, undefined, { signal });
    }
  }
}
