#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

for await (const _chunk of process.stdin) {
  // Wait for the worker to send the complete prompt.
}
const scope = process.env.CODEX_HOME;
if (process.env.OPENAI_API_KEY || process.env.AI_WORKER_SECRET || process.env.PERSONAL_ASSISTANT_KEY) {
  process.exit(2);
}
appendFileSync(path.join(scope, 'calls'), 'run\n');
writeFileSync(path.join(scope, 'auth.json'), 'synthetic refreshed login');
const emit = event => console.log(JSON.stringify(event));
emit({ type: 'thread.started', thread_id: 'fixture-thread' });
emit({ type: 'turn.started' });
await new Promise(resolve => setTimeout(resolve, 100));
emit({ type: 'item.completed', item: { type: 'agent_message', text: 'synthetic financial answer' } });
emit({ type: 'turn.completed', usage: {} });
