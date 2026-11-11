import { main } from '../../pc-agent/index.mjs';
import { macCredential } from '../../pc-agent/platform.mjs';

await main({
  local: process.env.TAM_TEST_LOCAL,
  createMacCredential: target => macCredential(target, async () => ({ stdout: 'cd'.repeat(32) })),
});
