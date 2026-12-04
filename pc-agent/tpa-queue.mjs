import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { problem } from '../server/ai-core.js';
import { parseTpaDate } from '../server/tpa-finance.js';
import { atomicWrite, privateDirectory, readOptional } from './state.mjs';

const requestIdPattern = /^[0-9a-f]{64}$/;
const jobFilePattern = /^[0-9a-f]{64}\.json$/;
const answerLimit = 200000;

function parseJob(body) {
  const { requestId, text, referenceDate } = body || {};
  if (typeof requestId !== 'string' || !requestIdPattern.test(requestId)) {
    throw problem(400, '요청 ID는 64자리 소문자 16진수여야 합니다.');
  }
  if (typeof text !== 'string' || !text.trim()) throw problem(400, '질문을 입력하세요.');
  parseTpaDate(referenceDate);
  return { requestId, text, referenceDate };
}

function answerFor(requestId, answer) {
  if (typeof answer !== 'string' || !answer.trim() || answer.length > answerLimit) {
    throw new Error('유효한 분석 답변을 생성하지 못했습니다.');
  }
  return { requestId, status: 'completed', answer };
}

export async function openQueue({ stateDir, scope, analyze, deliver, signal, retryMs, log }) {
  await privateDirectory(stateDir);
  const jobsDir = path.join(stateDir, 'jobs');
  await privateDirectory(jobsDir);
  const scopeFile = path.join(stateDir, 'scope.json');
  const savedScope = await readOptional(scopeFile);
  if (savedScope !== null && savedScope !== scope) {
    throw new Error('Worker 상태 경로에 다른 TAM 계정 또는 소켓 경로가 설정되어 있습니다.');
  }
  if (savedScope === null) await atomicWrite(scopeFile, scope);

  const events = new EventEmitter();
  const records = new Map();
  const pending = new Map();
  const outbox = new Map();
  const jobFile = id => path.join(jobsDir, id + '.json');
  const write = (id, record) => atomicWrite(jobFile(id), JSON.stringify(record));
  function remember(id, record) {
    records.set(id, record.fingerprint);
    if (record.job) {
      pending.set(id, record);
      events.emit('queued');
    }
    if (record.result) {
      outbox.set(id, record);
      events.emit('ready');
    }
  }
  for (const file of await readdir(jobsDir)) {
    if (!jobFilePattern.test(file)) continue;
    const id = file.slice(0, 64);
    remember(id, JSON.parse(await readOptional(jobFile(id))));
  }

  let submissions = Promise.resolve();
  function accept(body) {
    const job = parseJob(body);
    const { requestId: id, text, referenceDate } = job;
    const fingerprint = createHash('sha256').update(JSON.stringify([text, referenceDate])).digest('hex');
    const submission = submissions.then(async () => {
      let existing = records.get(id);
      if (!existing) {
        // A previous write can have renamed its file before a directory sync failed.
        const saved = await readOptional(jobFile(id));
        const record = saved === null ? { fingerprint, job } : JSON.parse(saved);
        await write(id, record);
        remember(id, record);
        existing = record.fingerprint;
      }
      if (existing !== fingerprint) throw problem(409, '요청 ID가 다른 질문 또는 기준일에 사용되었습니다.');
    });
    submissions = submission.catch(() => {});
    return submission;
  }

  async function analyzeJobs() {
    while (!signal.aborted) {
      const record = pending.values().next().value;
      if (!record) {
        await once(events, 'queued', { signal });
        continue;
      }
      const { job, fingerprint } = record;
      const id = job.requestId;
      let result;
      try {
        result = answerFor(id, await analyze(job, signal));
      } catch {
        if (signal.aborted) return;
        log('Worker 분석 실패. TPA에 failed 결과를 전달합니다.');
        result = { requestId: id, status: 'failed' };
      }

      const ready = { fingerprint, result };
      for (;;) {
        try {
          await write(id, ready);
          break;
        } catch (error) {
          if (signal.aborted) throw error;
          log('Worker 결과 저장 실패. 같은 결과를 다시 저장합니다.');
          // Give shutdown one last chance to flush the result.
          await delay(retryMs, undefined, { signal }).catch(waitError => {
            if (!signal.aborted) throw waitError;
          });
        }
      }
      pending.delete(id);
      remember(id, ready);
    }
  }

  async function deliverResults() {
    const reported = new Set();
    while (!signal.aborted) {
      if (!outbox.size) {
        await once(events, 'ready', { signal });
        continue;
      }
      // An unavailable TPA does not hold up analysis or starve later results.
      for (const [id, { result, fingerprint }] of [...outbox]) {
        if (signal.aborted) return;
        try {
          await deliver(result, signal);
          await write(id, { fingerprint });
          outbox.delete(id);
          reported.delete(id);
        } catch (error) {
          if (!signal.aborted && !reported.has(id)) {
            reported.add(id);
            if (error.code === 'TPA_UNAVAILABLE') {
              log(`TPA 결과 전달 확인 실패 (${error.cause?.code || 'TPA_UNAVAILABLE'}). 같은 결과를 다시 전달합니다.`);
            } else {
              log(`Worker 전달 확인 저장 실패 (${error.code || 'IO_ERROR'}). TPA에 같은 결과를 다시 전달합니다.`);
            }
          }
        }
      }
      if (outbox.size) await delay(retryMs, undefined, { signal });
    }
  }

  return { accept, drainSubmissions: () => submissions, analyzeJobs, deliverResults };
}
