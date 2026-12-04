import express from 'express';
import { effectiveCategoryBudgets, problem } from './ai-core.js';
import { getFullDatabase } from './db.js';
import { calculateMonthlyMetrics, isFixedCat, isVariableCat } from './finance.js';
import { workerSecretMatches } from './worker-auth.js';

export function parseTpaDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    throw problem(400, '날짜를 YYYY-MM-DD 형식으로 입력하세요.');
  }
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
    throw problem(400, '유효한 날짜를 입력하세요.');
  }
  return date;
}

export function calculateTpaBudget(db, referenceDate) {
  const date = parseTpaDate(referenceDate);
  const month = referenceDate.slice(0, 7);
  const transactions = (db.transactions || []).filter(transaction => transaction.date <= referenceDate);
  const { categoryDetails } = calculateMonthlyMetrics(
    transactions, month, effectiveCategoryBudgets(db, month), db.categories, db.incomeCategories
  );
  const totalBudget = categoryDetails.reduce((total, category) => total + (Number(category.budget) || 0), 0);
  const spent = categoryDetails
    .filter(category => isFixedCat(category) || isVariableCat(category))
    .reduce((total, category) => total + category.spent, 0);
  const remaining = totalBudget - spent;
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  const remainingDays = lastDay - date.getUTCDate() + 1;
  return {
    referenceDate, totalBudget, spent, remaining,
    usagePercent: totalBudget > 0 ? spent / totalBudget * 100 : null,
    remainingDays,
    dailyAllowance: totalBudget > 0 ? Math.floor(Math.max(0, remaining) / remainingDays) : null,
  };
}

export function createTpaFinanceRouter({
  load = getFullDatabase,
  config = () => ({
    userId: process.env.TPA_FINANCE_USER_ID,
    secret: process.env.TPA_FINANCE_SECRET,
    workerSecret: process.env.AI_WORKER_SECRET,
    webSecret: process.env.JWT_SECRET,
  }),
} = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { userId, secret, workerSecret, webSecret } = config();
    if (!userId?.trim() || !secret || secret.length < 32 || /\s/.test(secret)
      || secret === workerSecret || secret === webSecret) {
      return res.status(404).json({ error: 'TPA 가계부 연동을 사용할 수 없습니다.' });
    }
    const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!token || !workerSecretMatches(token, secret)) {
      return res.status(401).json({ error: 'TPA 서비스 인증에 실패했습니다.' });
    }
    res.locals.tpaUserId = userId;
    next();
  });

  router.get('/budget', async (req, res) => {
    const { date } = req.query;
    parseTpaDate(date);
    const database = await load(res.locals.tpaUserId);
    if (database.userInfo?.id !== res.locals.tpaUserId) throw problem(403, '연결된 계정을 확인할 수 없습니다.');
    res.json(calculateTpaBudget(database, date));
  });

  router.use((_req, res) => res.sendStatus(404));
  router.use((error, _req, res, _next) => {
    if (!error.status || error.status >= 500) {
      return res.status(500).json({ error: 'TPA 가계부 요청을 처리하지 못했습니다.' });
    }
    res.status(error.status).json({ error: error.message });
  });
  return router;
}
