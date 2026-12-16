import React, { useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { calculateMonthlyMetrics, calculateRealConsumptionDailyRecommendation, formatKRW, sortCategoriesByCostType, isFixedCat, isOneOffCat, isVariableCat } from '../utils/finance';
import { TrendingUp, AlertTriangle, DollarSign, HeartPulse, PiggyBank, CreditCard, ShoppingBag, Calendar, Landmark } from 'lucide-react';

export default function Dashboard() {
  const { db, currentMetrics, effectiveCategoryBudgets, yearlyMetrics, selectedMonth } = useApp();

  const annualTotals = yearlyMetrics.reduce((totals, month) => ({
    totalIncome: totals.totalIncome + month.totalIncome,
    totalExpense: totals.totalExpense + month.totalExpense,
    netIncome: totals.netIncome + month.netIncome,
    categoryTotalSpent: totals.categoryTotalSpent + month.categoryTotalSpent,
    monthlySurplus: totals.monthlySurplus + month.monthlySurplus,
  }), { totalIncome: 0, totalExpense: 0, netIncome: 0, categoryTotalSpent: 0, monthlySurplus: 0 });

  const totalBudget = currentMetrics.categoryDetails.reduce((acc, curr) => acc + curr.budget, 0);
  const totalSpent = currentMetrics.categoryDetails.reduce((acc, curr) => acc + curr.spent, 0);

  // 5번 고정비 항목 (isFixedCat인 카테고리)
  const fixedCostsTotal = currentMetrics.categoryDetails
    .filter(isFixedCat)
    .reduce((acc, c) => acc + c.spent, 0);

  // 6번 실소비 항목 (isVariableCat인 카테고리 - 1회성 제외)
  const realConsumptionTotal = currentMetrics.categoryDetails
    .filter(isVariableCat)
    .reduce((acc, c) => acc + c.spent, 0);

  // 정기 예산 관리 대상 사용액 (고정비 + 실소비, 1회성 제외)
  const regularSpent = fixedCostsTotal + realConsumptionTotal;
  const remainingBudget = totalBudget - regularSpent;
  const overallUsageRate = totalBudget > 0 ? (regularSpent / totalBudget) * 100 : 0;

  const realConsumptionBudget = currentMetrics.categoryDetails
    .filter(isVariableCat)
    .reduce((acc, c) => acc + c.budget, 0);

  const fixedCostCatNames = currentMetrics.categoryDetails
    .filter(isFixedCat)
    .map(c => c.name)
    .join(', ');

  const realConsumptionCatNames = currentMetrics.categoryDetails
    .filter(isVariableCat)
    .map(c => c.name)
    .join(', ');

  // 7번 실소비 일일 현황 계산
  const [yearStr, monthStr] = selectedMonth.split('-');
  const year = parseInt(yearStr);
  const month = parseInt(monthStr);

  const totalDaysInMonth = new Date(year, month, 0).getDate();
  const now = new Date();
  const isCurrentMonth = now.getFullYear() === year && (now.getMonth() + 1) === month;

  const elapsedDays = isCurrentMonth ? Math.min(now.getDate(), totalDaysInMonth) : totalDaysInMonth;
  const dailyAverageSpent = elapsedDays > 0 ? realConsumptionTotal / elapsedDays : 0;
  const referenceDate = isCurrentMonth ? `${selectedMonth}-${String(elapsedDays).padStart(2, '0')}` : null;
  const dailyRecommendation = useMemo(() => {
    if (!referenceDate) return null;
    const hasFutureTransactions = db.transactions.some(transaction =>
      transaction.date.startsWith(selectedMonth) && transaction.date > referenceDate);
    const metrics = hasFutureTransactions
      ? calculateMonthlyMetrics(db.transactions.filter(transaction => transaction.date <= referenceDate),
        selectedMonth, effectiveCategoryBudgets, db.categories, db.incomeCategories)
      : currentMetrics;
    return calculateRealConsumptionDailyRecommendation(
      metrics.realConsumptionBudget - metrics.realConsumptionTotal, referenceDate);
  }, [currentMetrics, db.transactions, db.categories, db.incomeCategories,
    effectiveCategoryBudgets, referenceDate, selectedMonth]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* 대시보드 헤더 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '1.5rem', fontWeight: '700', color: 'var(--text-main)' }}>
            {yearStr}년 {month}월 재무 대시보드
          </h2>
          <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>
            현금유출, 실제소비, 고정비/실소비 구분 및 예산 위험 카테고리 실시간 요약
          </p>
        </div>
      </div>

      {/* 8개 주요 KPI 카드 Max 4컬럼 제한 반응형 Media Query Grid */}
      <div className="kpi-grid-container">
        {/* 1번 카드: 당월 실수입 */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>당월 실수입</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <TrendingUp size={20} color="var(--accent-emerald)" />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: 'var(--accent-emerald)' }}>
              {formatKRW(currentMetrics.netIncome)}
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px', wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>
            <div style={{ marginBottom: '4px' }}>
              실비 포함 총수입 {formatKRW(currentMetrics.totalIncome)} · 실비 환급 {formatKRW(currentMetrics.medicalRefund)}
            </div>
            월급, 상여, 기타수입 포함 · 실비 환급 제외
          </div>
        </div>

        {/* 2번 카드: 목표 지출 (월예산) */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>목표 지출 (월예산)</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(59, 130, 246, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <DollarSign size={20} color="var(--accent-primary)" />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: 'var(--accent-cyan)' }}>
              {formatKRW(totalBudget)}
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px' }}>
            {currentMetrics.categoryDetails.length}개 카테고리 설정 예산 합계
          </div>
        </div>

        {/* 3번 카드: 당월 총지출 */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>당월 총지출</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(244, 63, 94, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <HeartPulse size={20} color="var(--accent-rose)" />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: 'var(--accent-rose)' }}>
              {formatKRW(totalSpent)}
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px' }}>
            카테고리별 사용합계 (순의료비 반영)
          </div>
        </div>

        {/* 4번 카드: 잔여 예산 [수정 - 총 사용률 % 강조] */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>잔여 예산</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(6, 182, 212, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <PiggyBank size={20} color="var(--accent-cyan)" />
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.5rem', fontWeight: '700', color: remainingBudget < 0 ? 'var(--accent-rose)' : 'var(--accent-emerald)' }}>
                {formatKRW(remainingBudget)}
              </span>
              <span style={{
                fontSize: '0.8rem',
                fontWeight: '800',
                padding: '2px 8px',
                borderRadius: '6px',
                background: overallUsageRate > 100 ? 'rgba(244, 63, 94, 0.2)' : (overallUsageRate > 80 ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)'),
                color: overallUsageRate > 100 ? '#f43f5e' : (overallUsageRate > 80 ? '#f59e0b' : '#10b981'),
                border: `1px solid ${overallUsageRate > 100 ? 'rgba(244, 63, 94, 0.4)' : (overallUsageRate > 80 ? 'rgba(245, 158, 11, 0.4)' : 'rgba(16, 185, 129, 0.4)')}`
              }}>
                사용률 {overallUsageRate.toFixed(1)}%
              </span>
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px' }}>
            사용액: {formatKRW(regularSpent)} (정기예산 대비)
          </div>
        </div>

        {/* 5번 카드: 고정비 합계 [개편] */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>고정비 합계</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(59, 130, 246, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <CreditCard size={20} color="#3b82f6" />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: '#60a5fa' }}>
              {formatKRW(fixedCostsTotal)}
            </div>
          </div>
          <div style={{
            fontSize: '0.75rem',
            color: 'var(--text-dim)',
            marginTop: 'auto',
            paddingTop: '6px',
            wordBreak: 'keep-all',
            overflowWrap: 'break-word',
            lineHeight: '1.4'
          }} title={fixedCostCatNames}>
            {fixedCostCatNames || '설정된 고정비 항목 없음'}
          </div>
        </div>

        {/* 6번 카드: 실소비 합계 [위치 변경/개편] */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>실소비 합계</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(56, 189, 248, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <ShoppingBag size={20} color="#38bdf8" />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: '#38bdf8' }}>
              {formatKRW(realConsumptionTotal)}
            </div>
          </div>
          <div style={{
            fontSize: '0.75rem',
            color: 'var(--text-dim)',
            marginTop: 'auto',
            paddingTop: '6px',
            wordBreak: 'keep-all',
            overflowWrap: 'break-word',
            lineHeight: '1.4'
          }} title={realConsumptionCatNames}>
            {realConsumptionCatNames || '설정된 실소비 항목 없음'}
          </div>
        </div>

        {/* 7번 카드: 실소비 일일 현황 [신규 추가] */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>실소비 일일 현황</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(192, 132, 252, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Calendar size={20} color="#c084fc" />
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
              <span style={{ fontSize: '1.5rem', fontWeight: '700', color: '#c084fc' }}>
                {formatKRW(dailyAverageSpent)}
              </span>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>/일 (경과 {elapsedDays}일)</span>
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px' }}>
            {dailyRecommendation ? (
              <>
                <div>실소비 일 권장액 {dailyRecommendation.dailyAllowance === null ? '—' : formatKRW(dailyRecommendation.dailyAllowance)}</div>
                <div>{dailyRecommendation.remainingDays > 0
                  ? `내일부터 월말까지 ${dailyRecommendation.remainingDays}일 기준`
                  : '오늘 이후 이번 달에 남은 날짜가 없어요.'}</div>
              </>
            ) : `당월 완료 (${totalDaysInMonth}일 경과)`}
          </div>
        </div>

        {/* 8번 카드: 월 잉여자금 [유지] */}
        <div className="glass-card" style={{ padding: '20px' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>월 잉여자금</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Landmark size={20} color={currentMetrics.monthlySurplus >= 0 ? 'var(--accent-emerald)' : 'var(--accent-rose)'} />
              </div>
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: '700', color: currentMetrics.monthlySurplus >= 0 ? 'var(--accent-emerald)' : 'var(--accent-rose)' }}>
              {formatKRW(currentMetrics.monthlySurplus)}
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'auto', paddingTop: '6px' }}>
            총수입 - 통장 실 현금유출 (마통 상환 여력)
          </div>
        </div>
      </div>

      {/* 위험 TOP 3 지출 하이라이트 박스 (엑셀 템플릿 호환) */}
      <div className="glass-card" style={{ padding: '20px', borderLeft: '4px solid var(--accent-amber)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
          <AlertTriangle color="var(--accent-amber)" size={22} />
          <h3 style={{ fontSize: '1.1rem', fontWeight: '700', color: '#fff' }}>
            ⚠️ 이번 달 예산 위험 TOP 3 카테고리
          </h3>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>(다음 주 소비 조절 권장)</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
          {currentMetrics.riskTop3.map((cat, idx) => (
            <div key={cat.id} style={{ background: 'rgba(15, 23, 42, 0.6)', padding: '12px 16px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <span style={{ fontSize: '0.8rem', color: 'var(--accent-amber)', fontWeight: '700', marginRight: '6px' }}>
                  TOP {idx + 1}
                </span>
                <span style={{ fontWeight: '600', color: '#fff' }}>{cat.name}</span>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: '2px' }}>
                  {formatKRW(cat.spent)} / {formatKRW(cat.budget)}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span className={`badge ${cat.badgeClass}`}>
                  {cat.usageRate.toFixed(1)}%
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 16개 카테고리 예산 사용률 진행 상태 (메인 그리드) */}
      <div className="glass-card" style={{ padding: '24px' }}>
        <h3 style={{ fontSize: '1.15rem', fontWeight: '700', marginBottom: '16px', color: '#fff' }}>
          📊 카테고리별 예산 현황 ({currentMetrics.categoryDetails.length}개 항목)
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '16px' }}>
          {sortCategoriesByCostType(currentMetrics.categoryDetails).map(cat => {
            const isMedical = cat.name === '의료비';
            const isFixed = isFixedCat(cat);
            const isOneOff = isOneOffCat(cat);
            const hasBudget = cat.budget > 0;

            return (
              <div key={cat.id} style={{ background: 'rgba(15, 23, 42, 0.5)', padding: '14px 16px', borderRadius: '10px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {isFixed && (
                        <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: '4px', background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.3)', fontWeight: '600' }}>고정비</span>
                      )}
                      {isOneOff && (
                        <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: '4px', background: 'rgba(234, 179, 8, 0.15)', color: '#facc15', border: '1px solid rgba(234, 179, 8, 0.3)', fontWeight: '600' }}>1회성</span>
                      )}
                      {!isFixed && !isOneOff && (
                        <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: '4px', background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)', fontWeight: '600' }}>실소비</span>
                      )}
                      <span style={{ fontWeight: '600', fontSize: '0.95rem', color: '#fff' }}>{cat.name}</span>
                    </div>
                    {hasBudget ? (
                      <span className={`badge ${cat.badgeClass}`}>{cat.status} ({cat.usageRate.toFixed(0)}%)</span>
                    ) : (
                      <span className="badge badge-info" style={{ background: 'rgba(148, 163, 184, 0.15)', color: '#94a3b8', border: '1px solid rgba(148, 163, 184, 0.3)' }}>예산외</span>
                    )}
                  </div>

                  {/* 금액 레전드 */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    <span>사용: <strong style={{ color: '#fff' }}>{formatKRW(cat.spent)}</strong> {isMedical && <span style={{ color: 'var(--accent-cyan)', fontSize: '0.7rem' }}>(순의료비)</span>}</span>
                    <span>{hasBudget ? `예산: ${formatKRW(cat.budget)}` : '예산: 미설정'}</span>
                  </div>

                  {/* 의료비 전용 총지출 & 실비환급 서브 설명 */}
                  {isMedical && (cat.grossMedicalSpent > 0 || cat.medicalRefund > 0) && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginBottom: '6px' }}>
                      * 지출 {formatKRW(cat.grossMedicalSpent)} - 실비 {formatKRW(cat.medicalRefund)}
                    </div>
                  )}
                </div>

                {/* 프로그래스 바 또는 예산 외 지출 라인 */}
                <div style={{ marginTop: 'auto', paddingTop: '4px' }}>
                  {hasBudget ? (
                    <>
                      <div className="progress-bg">
                        <div
                          className={`progress-fill ${cat.barClass}`}
                          style={{ width: `${Math.min(100, cat.usageRate)}%` }}
                        />
                      </div>
                      <div style={{ fontSize: '0.75rem', color: cat.remaining < 0 ? 'var(--accent-rose)' : 'var(--text-dim)', marginTop: '6px', textAlign: 'right' }}>
                        {cat.remaining < 0 ? `초과액: ${formatKRW(Math.abs(cat.remaining))}` : `남은금액: ${formatKRW(cat.remaining)}`}
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ height: '4px', background: 'rgba(255, 255, 255, 0.06)', borderRadius: '2px', margin: '6px 0' }} />
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: '6px', textAlign: 'right' }}>
                        {isOneOff ? '비정기 1회성 지출' : '예산 미설정 항목'}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 1월 ~ 12월 연간 수입/지출 추이 요약 표 */}
      <div className="glass-card" style={{ padding: '24px' }}>
        <h3 style={{ fontSize: '1.15rem', fontWeight: '700', marginBottom: '16px', color: '#fff' }}>
          🗓️ 연간 월별 수입 / 지출 / 잉여자금 흐름
        </h3>
        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>조회월</th>
                <th>총 수입</th>
                <th>총 지출</th>
                <th>실수입(실비차감)</th>
                <th>실 지출(실비 차감)</th>
                <th>월 잉여자금</th>
                <th>상태</th>
              </tr>
            </thead>
            <tbody>
              {yearlyMetrics.map(m => {
                const isSelected = m.yearMonth === selectedMonth;
                return (
                  <tr key={m.yearMonth} style={{ background: isSelected ? 'rgba(59, 130, 246, 0.12)' : 'transparent', fontWeight: isSelected ? '600' : 'normal' }}>
                    <td>{m.month} {isSelected && '👈'}</td>
                    <td style={{ color: 'var(--accent-emerald)' }}>{formatKRW(m.totalIncome)}</td>
                    <td style={{ color: '#fff' }}>{formatKRW(m.totalExpense)}</td>
                    <td style={{ color: 'var(--accent-emerald)' }}>{formatKRW(m.netIncome)}</td>
                    <td style={{ color: 'var(--accent-cyan)' }}>{formatKRW(m.categoryTotalSpent)}</td>
                    <td style={{ color: m.monthlySurplus >= 0 ? 'var(--accent-emerald)' : 'var(--accent-rose)' }}>
                      {formatKRW(m.monthlySurplus)}
                    </td>
                    <td>
                      {m.monthlySurplus >= 0 ? (
                        <span className="badge badge-stable">흑자</span>
                      ) : (
                        <span className="badge badge-danger">적자</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: '700', background: 'rgba(59, 130, 246, 0.08)' }}>
                <th scope="row">연간 합계</th>
                <td style={{ color: 'var(--accent-emerald)' }}>{formatKRW(annualTotals.totalIncome)}</td>
                <td style={{ color: '#fff' }}>{formatKRW(annualTotals.totalExpense)}</td>
                <td style={{ color: 'var(--accent-emerald)' }}>{formatKRW(annualTotals.netIncome)}</td>
                <td style={{ color: 'var(--accent-cyan)' }}>{formatKRW(annualTotals.categoryTotalSpent)}</td>
                <td style={{ color: annualTotals.monthlySurplus >= 0 ? 'var(--accent-emerald)' : 'var(--accent-rose)' }}>
                  {formatKRW(annualTotals.monthlySurplus)}
                </td>
                <td>
                  {annualTotals.monthlySurplus >= 0 ? (
                    <span className="badge badge-stable">흑자</span>
                  ) : (
                    <span className="badge badge-danger">적자</span>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}
