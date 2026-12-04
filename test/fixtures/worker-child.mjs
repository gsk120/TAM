import { main } from '../../pc-agent/index.mjs';
import { macCredential } from '../../pc-agent/platform.mjs';

if (process.env.TAM_TEST_TPA_FIXTURE === '1') {
  const { default: pg } = await import('pg');
  pg.Pool.prototype.query = async (sql, args) => {
    if (args?.[0] !== process.env.TAM_TEST_FINANCE_USER_ID) throw new Error('Unexpected fixture account');
    return { rows: sql.includes('FROM users') ? [{ id: args[0] }] : [] };
  };
}

await main({
  local: process.env.TAM_TEST_LOCAL,
  createMacCredential: target => macCredential(target, async () => ({ stdout: 'cd'.repeat(32) })),
});
