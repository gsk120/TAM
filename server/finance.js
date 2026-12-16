// 카테고리 정의 및 기본 예산 (PRD 8.2 & 엑셀 기준)
export const DEFAULT_CATEGORIES = [
  { id: 'cat_loan', name: '대출', defaultBudget: 2900000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_ins', name: '보험', defaultBudget: 550000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_comm', name: '통신비', defaultBudget: 140000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_house', name: '주거비', defaultBudget: 210000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_fixed_life', name: '생활고정비', defaultBudget: 260000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_fixed_fin', name: '금융고정비', defaultBudget: 420000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_trans', name: '교통', defaultBudget: 150000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_food', name: '식비', defaultBudget: 800000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_child', name: '육아', defaultBudget: 500000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_med', name: '의료비', defaultBudget: 150000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_edu', name: '교육비', defaultBudget: 0, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_etc_life', name: '기타생활비', defaultBudget: 300000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_event', name: '이벤트', defaultBudget: 100000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_tax', name: '세금', defaultBudget: 0, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_allow_1', name: '남편용돈', defaultBudget: 200000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_allow_2', name: '아내용돈', defaultBudget: 200000, isFixed: false, costType: 'variable', type: '지출' },
];

export const isFixedCat = (c) => Boolean(c?.costType === 'fixed' || (!c?.costType && (c?.isFixed === true || String(c?.isFixed) === 'true' || c?.isFixed === 1)));
export const isOneOffCat = (c) => Boolean(c?.costType === 'one_off' || c?.costType === 'one-off' || c?.costType === 'special' || c?.isOneOff === true || String(c?.isOneOff) === 'true');
export const isVariableCat = (c) => Boolean(c?.costType === 'variable' || (!c?.costType && !isFixedCat(c) && !isOneOffCat(c)));

export const INCOME_CATEGORIES = [
  { id: 'inc_sal_1', name: '남편월급', owner: '남편' },
  { id: 'inc_bon_1', name: '남편상여', owner: '남편' },
  { id: 'inc_sal_2', name: '아내월급', owner: '아내' },
  { id: 'inc_bon_2', name: '아내상여', owner: '아내' },
  { id: 'inc_med_ref', name: '실비', owner: '가족공동' },
  { id: 'inc_etc', name: '기타수입', owner: '가족공동' },
];

export const DEFAULT_INCOME_CATEGORIES = INCOME_CATEGORIES;

export const CASH_ASSET_ITEMS = [
  { id: 'acc_main_1', name: '급여통장(남편)', owner: '남편', defaultBalance: 0 },
  { id: 'acc_main_2', name: '급여통장(아내)', owner: '아내', defaultBalance: 0 },
  { id: 'acc_emg', name: '비상금통장(CMA)', owner: '가족공동', defaultBalance: 0 },
  { id: 'acc_saving_1', name: '적금통장', owner: '남편', defaultBalance: 0 },
  { id: 'acc_saving_2', name: '정기예금', owner: '아내', defaultBalance: 0 },
  { id: 'acc_house_1', name: '주택청약', owner: '남편', defaultBalance: 0 },
];

export const INVEST_ASSET_ITEMS = [
  { id: 'inv_stock_1', name: '국내주식/ETF', owner: '남편', defaultBalance: 0 },
  { id: 'inv_stock_2', name: '해외주식', owner: '아내', defaultBalance: 0 },
  { id: 'inv_pension_1', name: '퇴직연금(IRP)', owner: '남편', defaultBalance: 0 },
  { id: 'inv_pension_2', name: '연금저축', owner: '아내', defaultBalance: 0 },
  { id: 'inv_realestate', name: '부동산(주택/아파트)', owner: '가족공동', defaultBalance: 0, isRealEstate: true },
];

export const DEBT_ITEMS = [
  { id: 'debt_mortgage', name: '주택담보대출', owner: '가족공동', defaultBalance: 0 },
  { id: 'debt_minus', name: '신용대출(마이너스통장)', owner: '가족공동', defaultBalance: 0 },
];

export const DEFAULT_ASSET_STRUCTURE = {
  cashItems: CASH_ASSET_ITEMS,
  investItems: INVEST_ASSET_ITEMS,
  debtItems: DEBT_ITEMS,
};

export const EMPTY_ASSET_STRUCTURE = {
  cashItems: [],
  investItems: [],
  debtItems: [],
};

export const STANDARD_TEMPLATE_CATEGORIES = [
  { id: 'cat_loan', name: '대출', defaultBudget: 1000000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_ins', name: '보험', defaultBudget: 300000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_house', name: '주거비', defaultBudget: 200000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_comm', name: '통신비', defaultBudget: 150000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_fixed_life', name: '생활고정비', defaultBudget: 200000, isFixed: true, costType: 'fixed', type: '지출' },
  { id: 'cat_trans', name: '교통', defaultBudget: 150000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_food', name: '식비', defaultBudget: 600000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_child', name: '육아', defaultBudget: 300000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_med', name: '의료비', defaultBudget: 100000, isFixed: false, costType: 'variable', type: '지출' },
  { id: 'cat_etc_life', name: '기타생활비', defaultBudget: 200000, isFixed: false, costType: 'variable', type: '지출' },
];

export const STANDARD_TEMPLATE_INCOME = [
  { id: 'inc_sal_1', name: '월급', owner: '남편' },
  { id: 'inc_sal_2', name: '월급', owner: '아내' },
  { id: 'inc_bonus', name: '상여', owner: '남편' },
  { id: 'inc_etc', name: '기타수입', owner: '가족공동' },
];

export function getInitialAssetSnapshot(assetStructure = EMPTY_ASSET_STRUCTURE) {
  const cashList = assetStructure?.cashItems || [];
  const investList = assetStructure?.investItems || [];
  const debtList = assetStructure?.debtItems || [];

  const cashMap = {};
  cashList.forEach(item => { cashMap[item.id] = 0; });

  const investMap = {};
  investList.forEach(item => { investMap[item.id] = 0; });

  const debtMap = {};
  debtList.forEach(item => { debtMap[item.id] = 0; });

  return { cash: cashMap, invest: investMap, debt: debtMap };
}

export const DEFAULT_ACCOUNTS = CASH_ASSET_ITEMS.map(item => ({
  id: item.id,
  name: item.name,
  type: '입출금',
  owner: item.owner,
  balance: item.defaultBalance,
  isAsset: true,
}));

export const BUDGET_SCENARIOS = {
  basic: { name: '기본안', loanBudget: 2900000, eduBudget: 0 },
};

// 원 단위 수치를 예산 사용률 및 상태로 변환
// 표시용 복사본만 정렬하여 저장 순서와 같은 유형 내 순서를 보존한다.
export function sortCategoriesByCostType(categories) {
  const priority = category => isFixedCat(category) ? 0 : isOneOffCat(category) ? 2 : 1;
  return [...categories].sort((a, b) => priority(a) - priority(b));
}

export function getCategoryBudgetStatus(categoryName, spentAmount, budgetAmount) {
  if (categoryName === '세금' || budgetAmount === 0) {
    return {
      usageRate: budgetAmount > 0 ? (spentAmount / budgetAmount) * 100 : 0,
      status: '안정',
      badgeClass: 'badge-stable',
      barClass: 'bar-stable',
    };
  }

  const usageRate = (spentAmount / budgetAmount) * 100;
  if (usageRate >= 100) {
    return {
      usageRate,
      status: '초과',
      badgeClass: 'badge-danger',
      barClass: 'bar-danger',
    };
  } else if (usageRate >= 80) {
    return {
      usageRate,
      status: '주의',
      badgeClass: 'badge-warning',
      barClass: 'bar-warning',
    };
  }
  return {
    usageRate,
    status: '안정',
    badgeClass: 'badge-stable',
    barClass: 'bar-stable',
  };
}

// 월간 재무 종합 집계 함수 (3가지 관점 회계 처리)
export function calculateMonthlyMetrics(transactions, yearMonth, categoryBudgets = {}, categoriesList = null, incomeCategoriesList = null) {
  const activeCategories = Array.isArray(categoriesList) ? categoriesList : DEFAULT_CATEGORIES;
  const activeIncomeCategories = Array.isArray(incomeCategoriesList) ? incomeCategoriesList : INCOME_CATEGORIES;

  // 해당 월 거래 필터링 (YYYY-MM)
  const monthTxs = transactions.filter(t => t.date.startsWith(yearMonth));

  let totalIncome = 0;
  let totalCashOutflow = 0;
  let realConsumption = 0;
  let assetIncrease = 0;
  let debtReduction = 0;
  let totalMedicalExpense = 0;
  let medicalRefund = 0;

  const categorySpentMap = {};
  activeCategories.forEach(cat => {
    categorySpentMap[cat.name] = 0;
    if (cat.id) categorySpentMap[cat.id] = 0;
  });

  const incomeMap = {};
  activeIncomeCategories.forEach(inc => {
    incomeMap[inc.name] = 0;
    if (inc.id) incomeMap[inc.id] = 0;
  });

  monthTxs.forEach(tx => {
    const rawAmt = Number(tx.amount) || 0;
    const absAmt = Math.abs(rawAmt);
    const type = tx.type; // '수입', '지출', '계좌이체', '자산증가', '부채상환'
    const category = tx.category;
    const categoryId = tx.category_id;

    if (type === '수입') {
      totalIncome += absAmt;

      // 수입 항목 매핑 (ID 기반 우선, 폴백 이름)
      const matchedInc = activeIncomeCategories.find(i => (categoryId && i.id === categoryId) || i.name === category);
      if (matchedInc) {
        incomeMap[matchedInc.name] = (incomeMap[matchedInc.name] || 0) + absAmt;
        if (matchedInc.id) incomeMap[matchedInc.id] = (incomeMap[matchedInc.id] || 0) + absAmt;
      } else {
        incomeMap['기타수입'] = (incomeMap['기타수입'] || 0) + absAmt;
        incomeMap[category] = (incomeMap[category] || 0) + absAmt;
      }

      // 실비 환급 매핑 (ID: inc_med_ref 또는 카테고리명: '실비')
      if (categoryId === 'inc_med_ref' || category === '실비' || (matchedInc && matchedInc.id === 'inc_med_ref')) {
        medicalRefund += absAmt;
      }
    } else if (type === '지출') {
      // 결제 취소건(rawAmt < 0 또는 tx.isCancel)은 부호를 유지하여 카테고리 지출에서 차감/상쇄 (-1000)
      realConsumption += rawAmt;
      totalCashOutflow += rawAmt;

      const matchedCat = activeCategories.find(c => (categoryId && c.id === categoryId) || c.name === category);
      const targetKey = matchedCat ? matchedCat.name : category;

      if (categorySpentMap[targetKey] !== undefined) {
        categorySpentMap[targetKey] += rawAmt;
      } else {
        categorySpentMap[targetKey] = rawAmt;
      }

      if (matchedCat && matchedCat.id) {
        categorySpentMap[matchedCat.id] = (categorySpentMap[matchedCat.id] || 0) + rawAmt;
      }

      // 의료비 지출 매핑 (ID: cat_med 또는 카테고리명: '의료비')
      if (categoryId === 'cat_med' || category === '의료비' || (matchedCat && matchedCat.id === 'cat_med')) {
        totalMedicalExpense += rawAmt;
      }
    } else if (type === '자산증가') {
      totalCashOutflow += rawAmt;
      assetIncrease += rawAmt;
      const matchedCat = activeCategories.find(c => (categoryId && c.id === categoryId) || c.name === category);
      const targetKey = matchedCat ? matchedCat.name : category;
      if (categorySpentMap[targetKey] !== undefined) {
        categorySpentMap[targetKey] += rawAmt;
      }
    } else if (type === '부채상환') {
      totalCashOutflow += rawAmt;
      debtReduction += rawAmt;
      const matchedCat = activeCategories.find(c => (categoryId && c.id === categoryId) || c.name === category);
      const targetKey = matchedCat ? matchedCat.name : category;
      if (categorySpentMap[targetKey] !== undefined) {
        categorySpentMap[targetKey] += rawAmt;
      }
    } else if (type === '계좌이체') {
      // 내계좌이체 / 카드대금결제는 총수입, 실제소비에서 모두 제외
    }
  });

  // 순의료비 = MAX(0, 해당월 의료비 총지출 - 해당월 실비 수입)
  const netMedicalExpense = Math.max(0, totalMedicalExpense - medicalRefund);

  // 카테고리별 예산 및 위험 TOP3 집계
  const categoryDetails = activeCategories.map(cat => {
    const budget = categoryBudgets[cat.name] ?? (Number(cat.defaultBudget) || 0);
    let spent = categorySpentMap[cat.name] ?? (cat.id ? categorySpentMap[cat.id] : 0);

    // PRD 9.10: 의료비 예산 사용액은 순의료비 = MAX(0, 의료비 총지출 - 실비 수입) 기준 적용
    if (cat.name === '의료비' || cat.id === 'cat_med') {
      spent = netMedicalExpense;
    }

    const remaining = budget - spent;
    const statusInfo = getCategoryBudgetStatus(cat.name, spent, budget);

    return {
      ...cat,
      budget,
      spent,
      grossMedicalSpent: (cat.name === '의료비' || cat.id === 'cat_med') ? totalMedicalExpense : undefined,
      medicalRefund: (cat.name === '의료비' || cat.id === 'cat_med') ? medicalRefund : undefined,
      remaining,
      ...statusInfo,
    };
  });

  // 위험 TOP 3 (세금 제외, 사용률 높은 순 정렬)
  const riskTop3 = [...categoryDetails]
    .filter(c => c.name !== '세금' && c.id !== 'cat_tax' && c.budget > 0)
    .sort((a, b) => b.usageRate - a.usageRate)
    .slice(0, 3);

  // 총 지출 = 내역에서 지출 합계
  const totalExpense = realConsumption;

  // 실 지출 = 카테고리별 사용합계금 (또는 총지출 - 실비수입)
  const categoryTotalSpent = categoryDetails.reduce((acc, cat) => acc + cat.spent, 0);

  // 5번 고정비 항목 합계 (isFixedCat)
  const fixedCostsTotal = categoryDetails
    .filter(isFixedCat)
    .reduce((acc, c) => acc + c.spent, 0);

  // 6번 실소비 항목 합계 (isVariableCat: 1회성 제외)
  const realConsumptionTotal = categoryDetails
    .filter(isVariableCat)
    .reduce((acc, c) => acc + c.spent, 0);

  const realConsumptionBudget = categoryDetails
    .filter(isVariableCat)
    .reduce((acc, c) => acc + c.budget, 0);

  // 1회성 지출 항목 합계 (isOneOffCat)
  const oneOffCostsTotal = categoryDetails
    .filter(isOneOffCat)
    .reduce((acc, c) => acc + c.spent, 0);

  // 실수입은 실비 환급을 제외하되 총수입과 현금흐름 계산은 유지
  const netIncome = totalIncome - medicalRefund;

  // 월 잉여자금 = 총수입 - 총지출
  const monthlySurplus = totalIncome - totalExpense;

  // 저축률
  const cashflowSavingsRate = totalIncome > 0 ? ((totalIncome - totalCashOutflow) / totalIncome) * 100 : 0;
  const assetSavingsRate = totalIncome > 0 ? ((assetIncrease + debtReduction + Math.max(0, monthlySurplus)) / totalIncome) * 100 : 0;

  return {
    yearMonth,
    totalIncome,
    netIncome,
    totalExpense,
    categoryTotalSpent,
    totalCashOutflow,
    realConsumption,
    fixedCostsTotal,
    realConsumptionTotal,
    realConsumptionBudget,
    oneOffCostsTotal,
    assetIncrease,
    debtReduction,
    totalMedicalExpense,
    medicalRefund,
    netMedicalExpense,
    monthlySurplus,
    cashflowSavingsRate,
    assetSavingsRate,
    categoryDetails,
    riskTop3,
    incomeMap,
  };
}

export function calculateRealConsumptionDailyRecommendation(remainingBudget, referenceDate) {
  const [year, month, day] = referenceDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const remainingDays = lastDay - day;
  return {
    remainingDays,
    dailyAllowance: remainingDays > 0 ? Math.round(Math.max(0, remainingBudget) / remainingDays) : null,
  };
}

export function formatKRW(val) {
  const num = Math.round(Number(val) || 0);
  return num.toLocaleString('ko-KR') + '원';
}

export function formatManWon(val) {
  const num = Math.round((Number(val) || 0) / 10000);
  return num.toLocaleString('ko-KR') + '만원';
}

// 인풋 박스용 1,000원 단위 콤마 포맷팅 헬퍼 함수
export function formatInputNumber(val) {
  if (val === undefined || val === null || val === '') return '';
  // 음수 지원
  const str = String(val);
  const isNegative = str.startsWith('-');
  const cleanStr = str.replace(/[^0-9]/g, '');
  if (!cleanStr) return isNegative ? '-' : '';
  const formatted = Number(cleanStr).toLocaleString('ko-KR');
  return isNegative ? `-${formatted}` : formatted;
}

export function parseInputNumber(str) {
  if (str === undefined || str === null || str === '') return 0;
  const clean = String(str).replace(/,/g, '');
  const num = Number(clean);
  return isNaN(num) ? 0 : num;
}
