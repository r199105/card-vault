/* ============================================================================
 * wealth.js (v8) — 完整個人財務引擎：
 *   • 台銀即期買入 (spot_buy) 匯率換算
 *   • 總覽：資產負債 Summary（信貸獨立、計入本月＋次月近兩月帳單）＋ 信用卡＆貸款帳單提醒
 *   • 資產：持股逐筆明細編輯＆XIRR、美債定期配息＋跨桶轉出、分組可收合帳戶、全部定存＆儲蓄險解約表
 *   • 月損益：全動態連鎖重算引擎（比照原版81欄）、年度損益與 VOO/QQQM/SOXQ/0050 基準對比、
 *             完整收支記帳、跨資產現金流入／流出調度、歷年月份即時編輯
 * ============================================================================ */
(() => {
  "use strict";
  const CV = window.__CV;
  if (!CV) return;

  const W_STORE_KEY = "wealth_vault_db_v1";
  const BACKUP_CFG_KEY = "wealth_backup_cfg_v1";

  const ACCT_TYPES = {
    cash: "💵 台幣活存",
    twd_cd: "🏦 台幣定存",
    fx_cd: "💱 外幣定存",
    insurance: "🛡️ 儲蓄險",
    pension: "🏢 福儲／退休金",
    property: "🏠 不動產",
    other_asset: "📊 其他資產／保證金",
    mortgage: "🏡 房貸",
    loan: "💳 信貸",
    tax_installment: "🧾 稅務分期",
    other_debt: "📉 其他負債"
  };
  const DEBT_TYPES = new Set(["mortgage", "loan", "tax_installment", "other_debt"]);
  const MARKET_LABELS = {
    US: "🇺🇸 美股＆ETF",
    UK_ETF: "🇬🇧 愛爾蘭ETF",
    TW: "🇹🇼 台股",
    FUTURES: "📉 台指期貨",
    BOND: "🏦 美債"
  };
  const TX_LABELS = {
    us_stock: "🇺🇸 美股",
    us_etf: "🌐 美股ETF",
    rsu: "🎁 RSU",
    tw_stock: "🇹🇼 台股",
    tw_futures: "📉 期貨",
    bond: "🏦 美債",
    twd_cd: "🏦 台幣定存",
    fx_cd: "💱 外幣定存",
    insurance: "🛡️ 儲蓄險",
    ipo: "🎟️ 抽籤",
    option: "⚡ 選擇權",
    dividend: "💰 配息",
    cashflow: "💸 現金流",
    income: "💵 收入",
    expense: "🧾 支出"
  };
  const CF_BUCKETS = {
    us_stock: { label: "🇺🇸 美股", ccy: "USD" },
    us_bond: { label: "🏦 美債", ccy: "USD" },
    rsu: { label: "🎁 美股 RSU", ccy: "USD" },
    tw_stock: { label: "🇹🇼 台股", ccy: "TWD" },
    tw_futures: { label: "📉 台期貨", ccy: "TWD" },
    pension: { label: "🏢 福儲帳戶", ccy: "TWD" }
  };
  const INC_CATS = [
    { key: "salary", label: "💼 稅前薪資", group: "salary" },
    { key: "pension_match", label: "🏢 福儲提撥", group: "salary" },
    { key: "rsu", label: "🎁 RSU 歸屬", group: "salary" },
    { key: "int_cash", label: "💵 台幣活存息", group: "interest" },
    { key: "int_twd_cd", label: "🏦 台幣定存息", group: "interest" },
    { key: "int_fx_cd", label: "💱 外幣定存息", group: "interest" },
    { key: "int_twd_ins", label: "🛡️ 台幣儲蓄險息", group: "interest" },
    { key: "int_fx_ins", label: "🛡️ 外幣儲蓄險息", group: "interest" },
    { key: "int_card", label: "💳 信用卡回饋／發票", group: "interest" }
  ];
  const EXP_CATS = [
    { key: "living", label: "🛒 月花費（生活）" },
    { key: "travel", label: "✈️ 旅遊支出" },
    { key: "tax", label: "🧾 稅費" },
    { key: "insurance", label: "🛡️ 保險費" },
    { key: "withholding", label: "🏛️ 薪資預扣" },
    { key: "mortgage_int", label: "🏡 房貸利息" },
    { key: "mortgage_prin", label: "🏡 房貸本金（計入儲蓄）" },
    { key: "loan_int", label: "💳 信貸利息" },
    { key: "loan_prin", label: "💳 信貸本金（計入儲蓄）" }
  ];
  const ACCT_GROUPS = [
    { id: "cash", icon: "💵", title: "台幣活存", types: ["cash"], isDebt: false },
    { id: "twd_cd", icon: "🏦", title: "台幣定存（未到期）", types: ["twd_cd"], isDebt: false, txLink: "twd_cd" },
    { id: "fx_cd", icon: "💱", title: "外幣定存（未到期）", types: ["fx_cd"], isDebt: false, txLink: "fx_cd" },
    { id: "insurance", icon: "🛡️", title: "儲蓄險（台幣＆外幣）", types: ["insurance"], isDebt: false, txLink: "insurance" },
    { id: "property", icon: "🏠", title: "不動產", types: ["property"], isDebt: false },
    { id: "debt", icon: "📉", title: "負債（房貸・信貸・分期・近兩月帳單）", types: ["mortgage", "loan", "tax_installment", "other_debt"], isDebt: true }
  ];

  function emptyWealth() {
    return {
      accounts: [],
      positions: [],
      transactions: [],
      snapshots: [],
      bills: [],
      quotes_updated_at: ""
    };
  }
  function loadW() {
    try {
      const p = JSON.parse(localStorage.getItem(W_STORE_KEY) || "null");
      if (p && Array.isArray(p.accounts)) return Object.assign(emptyWealth(), p);
    } catch (e) {}
    return emptyWealth();
  }
  let W = loadW();
  function saveW() {
    try { localStorage.setItem(W_STORE_KEY, JSON.stringify(W)); }
    catch (e) {}
  }

  function loadBackupCfg() {
    try { return JSON.parse(localStorage.getItem(BACKUP_CFG_KEY) || '{"url":"","pin":""}'); }
    catch (e) { return { url: "", pin: "" }; }
  }
  let backupCfg = loadBackupCfg();
  function saveBackupCfg(url, pin) {
    backupCfg = { url: (url || "").trim(), pin: (pin || "").trim() };
    try { localStorage.setItem(BACKUP_CFG_KEY, JSON.stringify(backupCfg)); } catch (e) {}
  }

  // UI sub-states
  let assetsSub = "positions"; // positions | accounts | tx
  let posMarketFilter = "all";
  let posHideZero = true;
  let posHideThirdParty = false;
  let expandedPosIds = new Set();
  let expandedPosClosedIds = new Set();
  let acctHideZeroCash = true;
  let acctGroupOpen = {
    cash: false, twd_cd: false, fx_cd: false, insurance: false,
    property: false, debt: false
  };
  const FOLD_KEY = "wealth_fold_pref_v1";
  function loadFoldPref() {
    try { return Object.assign({ ovBills: false, ovBreakdown: false, posInv: false, posFut: false }, JSON.parse(localStorage.getItem(FOLD_KEY) || "null") || {}); }
    catch { return { ovBills: false, ovBreakdown: false, posInv: false, posFut: false }; }
  }
  let foldPref = loadFoldPref();
  function saveFoldPref() { try { localStorage.setItem(FOLD_KEY, JSON.stringify(foldPref)); } catch {} }
  let txStatusFilter = "open"; // open | closed | all
  let txTypeFilter = "all";
  let txSearchQ = "";
  let txShowLimit = 80;

  let pnlSub = "summary"; // summary | incexp | cashflow
  let pnlChartMode = "invest"; // invest | pnl | networth
  let pnlYearFilter = "all";
  let annualViewYear = "2026";
  let cfBucketFilter = "all";
  let cfMode = "transfer"; // transfer | single
  let ieMode = "expense"; // expense | income

  let editingPosId = null;
  let editingAcctId = null;
  let editingBillId = null;

  // ---- Helpers: Date, Symbol Normalization, XIRR ----
  function normSym(s) {
    return String(s || "").replace(/^[A-Z]+:/i, "").toUpperCase().trim();
  }
  function nextYmOf(ym) {
    const [y, m] = String(ym || CV.localYm()).split("-").map(Number);
    const d = new Date(y, m, 1); // m is 1-based, so (y, m, 1) is next month!
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  function parseYmdMs(s) {
    if (!s || typeof s !== "string" || s.length < 10) return NaN;
    const [y, m, d] = s.slice(0, 10).split("-").map(Number);
    if (!y || !m || !d) return NaN;
    return Date.UTC(y, m - 1, d);
  }
  function daysBetween(d1, d2) {
    const a = parseYmdMs(d1), b = parseYmdMs(d2);
    if (isNaN(a) || isNaN(b)) return 0;
    return Math.round((b - a) / 86400000);
  }
  function addYearsYmd(ymd, years) {
    if (!ymd || ymd.length < 10) return ymd;
    return `${Number(ymd.slice(0, 4)) + years}${ymd.slice(4, 10)}`;
  }
  function fmtPct(r, digits = 2) {
    if (r === null || r === undefined || isNaN(r) || !isFinite(r)) return "—";
    const v = r * 100;
    return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
  }
  function fmtWan(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}萬`;
    return CV.fmt(v);
  }

  // ---- US Treasury Bond Live Accrued Interest (內含／隱含利息) & Third-Party Filter ----
  function isThirdPartyPos(p) {
    if (!p) return false;
    return !!(p.meta && p.meta.exclude_from_net_worth) || /媽媽/.test(p.broker || "") || /媽媽/.test(p.name || "");
  }
  function isThirdPartyTx(tx) {
    if (!tx) return false;
    return !!(tx.meta && tx.meta.is_third_party) || /媽媽/.test(tx.broker || "") || /媽媽/.test(tx.name || "");
  }
  function isLastDayOfMonth(y, m, d) {
    return d === new Date(y, m, 0).getDate();
  }
  function shiftMonthsYmd(y, m, d, deltaMonths, stickMonthEnd) {
    const dt = new Date(y, m - 1 + deltaMonths, 1);
    const ty = dt.getFullYear(), tm = dt.getMonth() + 1;
    const maxD = new Date(ty, tm, 0).getDate();
    const td = stickMonthEnd ? maxD : Math.min(d, maxD);
    return `${ty}-${String(tm).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
  }
  function lastBondCouponDate(maturityDate, asOfDate) {
    if (!maturityDate || maturityDate.length < 10) return null;
    const [my, mm, md] = maturityDate.slice(0, 10).split("-").map(Number);
    if (!my || !mm || !md) return null;
    const stickEnd = isLastDayOfMonth(my, mm, md);
    const asOf = (asOfDate || CV.localToday()).slice(0, 10);
    // Start from maturity year or current year + 1 and step back by 6 months until <= asOf
    let step = 0;
    let cur = shiftMonthsYmd(my, mm, md, 0, stickEnd);
    while (cur > asOf && step < 120) {
      step++;
      cur = shiftMonthsYmd(my, mm, md, -6 * step, stickEnd);
    }
    return cur <= asOf ? cur : null;
  }
  function calcBondAccrued(shares, couponRate, maturityDate, asOfDate) {
    const face = Number(shares) || 0;
    const cpn = Number(couponRate) || 0;
    if (face <= 0 || cpn <= 0 || !maturityDate) return null;
    const asOf = (asOfDate || CV.localToday()).slice(0, 10);
    const lastCpn = lastBondCouponDate(maturityDate, asOf);
    if (!lastCpn) return null;
    const accruedDays = Math.max(0, daysBetween(lastCpn, asOf));
    const accruedUsd = Number((face * cpn * (accruedDays / 365)).toFixed(2));
    return { lastCouponDate: lastCpn, accruedDays, accruedUsd };
  }

  function computeXirr(cashflows) {
    if (!cashflows || cashflows.length < 2) return null;
    const pts = cashflows
      .map(c => ({ t: parseYmdMs(c.date), a: Number(c.amount) || 0 }))
      .filter(c => !isNaN(c.t) && Math.abs(c.a) > 1e-6);
    if (pts.length < 2) return null;
    if (!pts.some(p => p.a < 0) || !pts.some(p => p.a > 0)) return null;
    pts.sort((a, b) => a.t - b.t);
    const t0 = pts[0].t;
    if ((pts[pts.length - 1].t - t0) / 86400000 < 1) return null;

    const ys = pts.map(p => ({ y: (p.t - t0) / (365.0 * 86400000), a: p.a }));
    const npv = r => {
      let s = 0, base = 1 + r;
      if (base <= 0) return NaN;
      for (let i = 0; i < ys.length; i++) s += ys[i].a / Math.pow(base, ys[i].y);
      return s;
    };
    const dnpv = r => {
      let s = 0, base = 1 + r;
      if (base <= 0) return NaN;
      for (let i = 0; i < ys.length; i++) {
        if (ys[i].y !== 0) s -= (ys[i].y * ys[i].a) / Math.pow(base, ys[i].y + 1);
      }
      return s;
    };
    for (const guess of [0.1, 0.03, -0.1, 0.5]) {
      let r = guess, ok = true;
      for (let it = 0; it < 40; it++) {
        const f = npv(r);
        if (isNaN(f) || !isFinite(f)) { ok = false; break; }
        if (Math.abs(f) < 1e-5) { if (r > -0.999 && r < 50) return r; ok = false; break; }
        const df = dnpv(r);
        if (isNaN(df) || Math.abs(df) < 1e-12) { ok = false; break; }
        let next = r - f / df;
        if (next <= -0.9999) next = (r - 0.9999) / 2;
        if (next > 50) next = 50;
        if (Math.abs(next - r) < 1e-7) { r = next; break; }
        r = next;
      }
      if (ok && Math.abs(npv(r)) < 1e-2 && r > -0.999 && r < 50) return r;
    }
    const grid = [-0.99, -0.8, -0.5, -0.2, -0.05, 0, 0.05, 0.15, 0.4, 1.0, 3.0, 10.0, 30.0];
    for (let i = 0; i < grid.length - 1; i++) {
      let lo = grid[i], hi = grid[i + 1], flo = npv(lo), fhi = npv(hi);
      if (isNaN(flo) || isNaN(fhi)) continue;
      if (flo * fhi <= 0) {
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2, fm = npv(mid);
          if (Math.abs(fm) < 1e-5 || (hi - lo) < 1e-7) return mid;
          if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
        }
        return (lo + hi) / 2;
      }
    }
    return null;
  }

  function calcInsuranceCashflows(meta, ccy, targetDate, targetVal, inTwd) {
    const m = meta || {};
    const buyDate = m.buy_date || "";
    if (!buyDate) return [];
    const cfs = [];
    const paidYears = Number(m.paid_years) || 1;
    const annPrem = Number(m.annual_premium) || 0;
    const rebate = Number(m.cc_rebate) || 0;
    const initFx = Number(m.init_fx) || fxRate(ccy);
    const outFx = inTwd ? (ccy === "TWD" ? 1 : initFx) : 1;
    const inFx = inTwd ? fxRate(ccy) : 1;

    if (paidYears > 1 && annPrem > 0) {
      for (let y = 0; y < paidYears; y++) {
        const dt = addYearsYmd(buyDate, y);
        if (dt <= targetDate) cfs.push({ date: dt, amount: -(annPrem * (1 - rebate)) * outFx });
      }
    } else {
      const paid = Number(m.total_paid) || Number(m.principal) || 0;
      if (paid > 0) cfs.push({ date: buyDate, amount: -paid * outFx });
    }
    if (Number(targetVal) > 0) cfs.push({ date: targetDate, amount: Number(targetVal) * inFx });
    return cfs;
  }

  // ---- Dynamic Monthly Snapshot Chain Recalculation Engine (Excel 月損益表 Parity!) ----
  function ensureSnapDetails(s) {
    const d = s.details && typeof s.details === "object" ? s.details : {};
    if (!d.cf) d.cf = { us_stock_usd: 0, us_stock_twd: 0, us_bond_usd: 0, rsu_usd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0 };
    if (!d.pnl) d.pnl = { us_stock_twd: 0, us_bond_usd: 0, us_bond_twd: 0, rsu_usd: 0, rsu_twd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0 };
    if (!d.bench) d.bench = {};
    if (!d.inc) d.inc = { salary: 0, pension_match: 0, rsu: 0, int_cash: 0, int_twd_cd: 0, int_fx_cd: 0, int_twd_ins: 0, int_fx_ins: 0, int_card: 0 };
    if (!d.exp) d.exp = { withholding: 0, living: 0, travel: 0, tax: 0, insurance: 0, mortgage_int: 0, mortgage_prin: 0, loan_int: 0, loan_prin: 0 };
    s.details = d;
    return d;
  }

  /**
   * Dynamically recalculates EVERY snapshot month in chronological order (just like Excel formulas!).
   * Changing ANY past month's asset balance, FX, cashflow, income, or expense cascades cleanly
   * to both that month and the next month, updating per-bucket PnLs, totals, and Annual Summaries!
   */
  async function recalcAllSnapshots(syncChanged = false, changedYms = null) {
    const sorted = [...W.snapshots].sort((a, b) => a.ym.localeCompare(b.ym));
    const dirty = [];
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      if (s.is_forecast) continue;
      const d = ensureSnapDetails(s);
      if (i === 0) continue; // baseline month (2020-12)
      const prev = sorted[i - 1];
      if (!prev || prev.is_forecast) continue;

      const fx = Number(s.fx_usd) || fxRate("USD");
      const prevFx = Number(prev.fx_usd) || fx;
      const C = Number(s.us_stock_usd) || 0;
      const prevC = Number(prev.us_stock_usd) || 0;
      const P = Number(s.us_bond_usd) || 0;
      const prevP = Number(prev.us_bond_usd) || 0;
      const U = Number(s.rsu_usd) || 0;
      const prevU = Number(prev.rsu_usd) || 0;
      const AA = Number(s.tw_stock_twd) || 0;
      const prevAA = Number(prev.tw_stock_twd) || 0;
      const AG = Number(s.tw_futures_twd) || 0;
      const prevAG = Number(prev.tw_futures_twd) || 0;
      const AL = Number(s.pension_twd) || 0;
      const prevAL = Number(prev.pension_twd) || 0;

      const cf = d.cf;
      const Q = Number(cf.us_bond_usd) || 0;
      const W_rsu = Number(cf.rsu_usd) || 0;
      const E_twd = Number(cf.us_stock_twd) || ((Number(cf.us_stock_usd) || 0) * fx);
      const AB = Number(cf.tw_stock_twd) || 0;
      const AH = Number(cf.tw_futures_twd) || 0;
      const AM = Number(cf.pension_twd) || 0;

      // Per-bucket exact Excel formulas (月損益表 R75/R76)
      const bondPnlUsd = P - Q - prevP;
      const bondPnlTwd = (P - Q) * fx - prevP * prevFx;
      const rsuPnlUsd = U - W_rsu - prevU;
      const rsuPnlTwd = (U - W_rsu) * fx - prevU * prevFx;
      const usIncl = d.us_includes_bond_rsu !== false;
      const usPnlTwd = usIncl
        ? (C * fx - prevC * prevFx - E_twd - bondPnlTwd - rsuPnlTwd)
        : (C * fx - prevC * prevFx - E_twd);
      const twPnlTwd = AA - prevAA - AB;
      const futPnlTwd = AG - prevAG - AH;
      const penPnlTwd = AL - prevAL - AM;
      const invTotal = Math.round(usPnlTwd + bondPnlTwd + rsuPnlTwd + twPnlTwd + futPnlTwd + penPnlTwd);

      d.pnl = {
        us_stock_twd: Math.round(usPnlTwd),
        us_bond_usd: Number(bondPnlUsd.toFixed(2)),
        us_bond_twd: Math.round(bondPnlTwd),
        rsu_usd: Number(rsuPnlUsd.toFixed(2)),
        rsu_twd: Math.round(rsuPnlTwd),
        tw_stock_twd: Math.round(twPnlTwd),
        tw_futures_twd: Math.round(futPnlTwd),
        pension_twd: Math.round(penPnlTwd)
      };

      const inc = d.inc;
      const exp = d.exp;
      const salSum = (Number(inc.salary) || 0) + (Number(inc.pension_match) || 0) + (Number(inc.rsu) || 0);
      const intSum = (Number(inc.int_cash) || 0) + (Number(inc.int_twd_cd) || 0) + (Number(inc.int_fx_cd) || 0) +
                     (Number(inc.int_twd_ins) || 0) + (Number(inc.int_fx_ins) || 0) + (Number(inc.int_card) || 0);
      const expSum = (Number(exp.withholding) || 0) + (Number(exp.living) || 0) + (Number(exp.travel) || 0) +
                     (Number(exp.tax) || 0) + (Number(exp.insurance) || 0) + (Number(exp.mortgage_int) || 0) +
                     (Number(exp.mortgage_prin) || 0) + (Number(exp.loan_int) || 0) + (Number(exp.loan_prin) || 0);

      // Only overwrite if changed (preserves exact historical numbers unless edited or repaired)
      const shouldUpdate = !changedYms || changedYms.has(s.ym);
      if (shouldUpdate) {
        s.invest_pnl_twd = invTotal;
        s.income_twd = Math.round(invTotal + salSum + intSum);
        if (expSum > 0 || (changedYms && changedYms.has(s.ym))) {
          s.expense_twd = Math.round(expSum);
        }
        s.savings_twd = Math.round(s.income_twd - (Number(s.expense_twd) || 0) + (Number(exp.mortgage_prin) || 0) + (Number(exp.loan_prin) || 0));
        dirty.push(s);
      }
    }
    saveW();
    if (syncChanged && CV.isCloud() && dirty.length) {
      await batchUpsert("fin_monthly_snapshots", dirty, "owner_id,ym");
    }
    return dirty.length;
  }

  // Apply incremental cashflow delta to matching month snapshot and cascade recalc!
  function sumMonthCashflows(ym) {
    const out = { us_stock_usd: 0, us_stock_twd: 0, us_bond_usd: 0, rsu_usd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0, count: 0 };
    W.transactions.forEach(tx => {
      if (tx.tx_type !== "cashflow" || !(tx.tx_date || "").startsWith(ym)) return;
      const b = (tx.meta && tx.meta.bucket) || tx.symbol;
      const amt = Number(tx.amount) || 0;
      const twd = Number((tx.meta && tx.meta.twd_amount) || 0);
      out.count++;
      if (b === "us_stock") { out.us_stock_usd += amt; out.us_stock_twd += twd || (amt * fxRate("USD")); }
      else if (b === "us_bond") out.us_bond_usd += amt;
      else if (b === "rsu") out.rsu_usd += amt;
      else if (b === "tw_stock") out.tw_stock_twd += amt;
      else if (b === "tw_futures") out.tw_futures_twd += amt;
      else if (b === "pension") out.pension_twd += amt;
    });
    out.us_stock_usd = Number(out.us_stock_usd.toFixed(2));
    out.us_stock_twd = Math.round(out.us_stock_twd);
    out.us_bond_usd = Number(out.us_bond_usd.toFixed(2));
    out.rsu_usd = Number(out.rsu_usd.toFixed(2));
    out.tw_stock_twd = Math.round(out.tw_stock_twd);
    out.tw_futures_twd = Math.round(out.tw_futures_twd);
    out.pension_twd = Math.round(out.pension_twd);
    return out;
  }

  async function applyCashflowToSnapshot(ym, bucket, deltaAmt, deltaTwd) {
    const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
    if (!snap) return;
    const d = ensureSnapDetails(snap);
    const fx = Number(snap.fx_usd) || fxRate("USD");
    if (bucket === "us_stock") {
      d.cf.us_stock_usd = Number(((Number(d.cf.us_stock_usd) || 0) + deltaAmt).toFixed(2));
      d.cf.us_stock_twd = Number(((Number(d.cf.us_stock_twd) || 0) + (deltaTwd || deltaAmt * fx)).toFixed(2));
    } else if (bucket === "us_bond") {
      d.cf.us_bond_usd = Number(((Number(d.cf.us_bond_usd) || 0) + deltaAmt).toFixed(2));
    } else if (bucket === "rsu") {
      d.cf.rsu_usd = Number(((Number(d.cf.rsu_usd) || 0) + deltaAmt).toFixed(2));
    } else if (bucket === "tw_stock") {
      d.cf.tw_stock_twd = Math.round((Number(d.cf.tw_stock_twd) || 0) + deltaAmt);
    } else if (bucket === "tw_futures") {
      d.cf.tw_futures_twd = Math.round((Number(d.cf.tw_futures_twd) || 0) + deltaAmt);
    } else if (bucket === "pension") {
      d.cf.pension_twd = Math.round((Number(d.cf.pension_twd) || 0) + deltaAmt);
    }
    await recalcAllSnapshots(true, new Set([ym, nextYmOf(ym)]));
  }

  // ---- Supabase Paginated Load & Batched Upsert ----
  async function fetchAllTable(table, orderCol, asc = true) {
    const sb = CV.getSb();
    if (!sb) return [];
    const out = [];
    let from = 0;
    const step = 1000;
    while (true) {
      const { data, error } = await sb.from(table).select("*").order(orderCol, { ascending: asc }).range(from, from + step - 1);
      if (error) {
        if (/does not exist|schema cache/i.test(error.message || "")) return [];
        throw error;
      }
      if (!data || !data.length) break;
      out.push(...data);
      if (data.length < step) break;
      from += step;
    }
    return out;
  }

  async function batchUpsert(table, rows, onConflict) {
    const sb = CV.getSb();
    if (!sb || !CV.isCloud() || !rows.length) return;
    const chunk = 200;
    for (let i = 0; i < rows.length; i += chunk) {
      const part = rows.slice(i, i + chunk);
      const q = onConflict ? sb.from(table).upsert(part, { onConflict }) : sb.from(table).upsert(part);
      const { error } = await q;
      if (error) throw error;
    }
  }

  async function cloudLoad() {
    if (!CV.isCloud()) return;
    try {
      const [accounts, positions, transactions, snapshots, bills, quotes] = await Promise.all([
        fetchAllTable("fin_accounts", "sort_order", true),
        fetchAllTable("fin_positions", "sort_order", true),
        fetchAllTable("fin_transactions", "tx_date", false),
        fetchAllTable("fin_monthly_snapshots", "ym", true),
        fetchAllTable("fin_monthly_bills", "sort_order", true),
        fetchAllTable("fin_quotes_cache", "symbol", true)
      ]);
      const fxPatch = {};
      const esunSheetRaw = {};
      let esunSheetTs = "";
      quotes.forEach(q => {
        const sym = String(q.symbol || "");
        if (sym.startsWith("FX:ESUN:") && Number(q.price) > 0) {
          esunSheetRaw[sym.slice(8)] = Number(q.price);
          if (q.updated_at && (!esunSheetTs || q.updated_at > esunSheetTs)) esunSheetTs = q.updated_at;
        } else if (sym.startsWith("FX:") && !sym.includes(":", 3) && Number(q.price) > 0) {
          fxPatch[sym.slice(3)] = Number(q.price);
        }
      });
      const pref = loadFxPref();
      if (pref.bank !== "bot" && Object.keys(esunSheetRaw).length) {
        const sheetPatch = {};
        Object.entries(esunSheetRaw).forEach(([ccy, base]) => {
          const b = Number((pref.bonus && pref.bonus[ccy]) || 0);
          sheetPatch[ccy] = Number((base + b).toFixed(4));
        });
        CV.setFx(sheetPatch);
        pref.raw = Object.assign({}, pref.raw || {}, esunSheetRaw);
        pref.source = "esun_sheet";
        pref.fallback = false;
        pref.note = "";
        if (esunSheetTs) pref.updated_at = esunSheetTs;
        saveFxPref(pref);
      } else if (Object.keys(fxPatch).length) {
        CV.setFx(fxPatch);
      }
      if (accounts.length || positions.length || snapshots.length || bills.length || transactions.length) {
        // Also apply live WMT& futures price from fin_quotes_cache (e.g. synced by Google Sheets IMPORTXML!)
        const wmtQuote = quotes.find(q => String(q.symbol || "").toUpperCase() === "WMT&" && Number(q.price) > 5000);
        if (wmtQuote) {
          positions.forEach(p => {
            if (!p.manual_price && p.market === "FUTURES" && String(p.quote_symbol || p.symbol || "").toUpperCase().includes("WMT")) {
              p.last_price = Number(wmtQuote.price);
              p.meta = Object.assign({}, p.meta, { quote_source: wmtQuote.source || "yahoo_tw_sheet" });
            }
          });
        }
        W.accounts = accounts;
        W.positions = positions;
        W.transactions = transactions;
        W.snapshots = snapshots;
        W.bills = bills;
        saveW();
      }
    } catch (e) {
      console.warn("wealth cloudLoad:", e);
    }
  }

  async function upsertRow(table, listKey, row, onConflict) {
    const u = CV.getUser();
    row.owner_id = u ? u.id : "local";
    if (!row.id) row.id = CV.uuid();
    const arr = W[listKey];
    const idx = onConflict === "owner_id,ym"
      ? arr.findIndex(x => x.ym === row.ym)
      : arr.findIndex(x => x.id === row.id);
    if (idx >= 0) { row.id = arr[idx].id; arr[idx] = row; }
    else arr.push(row);
    saveW();
    if (CV.isCloud()) {
      const sb = CV.getSb();
      const q = onConflict ? sb.from(table).upsert(row, { onConflict }) : sb.from(table).upsert(row);
      const { error } = await q;
      if (error) throw error;
    }
  }

  async function deleteRow(table, listKey, id) {
    W[listKey] = W[listKey].filter(x => x.id !== id);
    saveW();
    if (CV.isCloud()) {
      const { error } = await CV.getSb().from(table).delete().eq("id", id);
      if (error) throw error;
    }
  }

  // ---- Currency (玉山／台銀即期買入 spot_buy + 讓分優惠) & Valuation Math ----
  const FX_PREF_KEY = "wealth_fx_pref_v1";
  const DEFAULT_FX_BONUS = { USD: 0.031, AUD: 0.05, JPY: 0 };
  function loadFxPref() {
    try {
      const p = JSON.parse(localStorage.getItem(FX_PREF_KEY) || "null") || {};
      return {
        bank: p.bank || "esun",
        bonus: Object.assign({}, DEFAULT_FX_BONUS, p.bonus || {}),
        raw: p.raw || {},
        source: p.source || "",
        fallback: Boolean(p.fallback),
        note: p.note || "",
        updated_at: p.updated_at || ""
      };
    } catch {
      return { bank: "esun", bonus: Object.assign({}, DEFAULT_FX_BONUS), raw: {}, source: "", fallback: false, note: "", updated_at: "" };
    }
  }
  function saveFxPref(pref) {
    try { localStorage.setItem(FX_PREF_KEY, JSON.stringify(pref)); } catch {}
  }
  function fxSourceLabel() {
    const p = loadFxPref();
    const hasBonus = (Number(p.bonus.USD) || 0) !== 0 || (Number(p.bonus.AUD) || 0) !== 0;
    const tag = p.source === "esun_sheet" ? "玉山試算表買入" : (p.source === "esun" ? "玉山即期買入" : (p.source === "bot" ? (p.fallback ? "台銀買入(備援)" : "台銀即期買入") : (p.source === "manual" ? "手動匯率" : "即期買入")));
    return hasBonus && p.source !== "manual" ? `${tag}+讓分` : tag;
  }
  function fxRate(ccy) {
    const c = String(ccy || "TWD").toUpperCase();
    if (c === "TWD") return 1;
    const fx = CV.getFx();
    if (fx[c]) return Number(fx[c]);
    const defaults = { USD: 31.5, AUD: 20.6, JPY: 0.212, EUR: 34.2, KRW: 0.022, HKD: 4.05, GBP: 40.1 };
    return defaults[c] || 1;
  }

  // US Treasury Bond quote helpers: normalize per-$100 quote (e.g. 98.41) & legacy decimal (0.9841) seamlessly!
  function bondQuoteFactor(px) {
    const n = Number(px) || 0;
    if (n <= 0) return 0;
    return n > 2 ? n / 100 : n;
  }
  function bondDisplayQuote(px) {
    const n = Number(px) || 0;
    if (n <= 0) return 0;
    return Number((n <= 2 ? n * 100 : n).toFixed(4));
  }

  function calcFuturesFloatBreakdown(p) {
    const mult = Number(p.multiplier) || 50;
    const curPx = Number(p.last_price) || 0;
    const ns = normSym(p.symbol);
    const openLots = W.transactions.filter(tx => tx.tx_type === "tw_futures" && isTxOpen(tx) && normSym(tx.symbol) === ns);
    const lotShares = openLots.reduce((s, x) => s + (Number(x.shares) || 0), 0);
    // 若未平倉逐筆明細口數與倉位口數一致，直接逐筆計算 Σ (現價 − 買入價) × 口數 × 50！
    if (openLots.length > 0 && Math.abs(lotShares - Number(p.shares || 0)) < 0.01) {
      const floatTwd = openLots.reduce((s, x) => s + (curPx - Number(x.price || 0)) * Number(x.shares || 0) * mult, 0);
      return { floatTwd, mode: "lots", lots: openLots, lotShares, mult };
    }
    const floatTwd = (curPx - Number(p.avg_cost || 0)) * Number(p.shares || 0) * mult;
    return { floatTwd, mode: "avg", lots: openLots, lotShares, mult };
  }

  function posValueNative(p) {
    if (p.market === "FUTURES") {
      return calcFuturesFloatBreakdown(p).floatTwd;
    }
    if (p.market === "BOND") {
      const cleanVal = Number(p.shares) * bondQuoteFactor(p.last_price) * (Number(p.multiplier) || 1);
      const m = p.meta || {};
      const acc = calcBondAccrued(p.shares, m.coupon, m.maturity_date, CV.localToday());
      return cleanVal + (acc ? acc.accruedUsd : (Number(m.accrued_interest) || 0));
    }
    return Number(p.shares) * Number(p.last_price) * (Number(p.multiplier) || 1);
  }
  function posValueTwd(p) { return posValueNative(p) * fxRate(p.currency); }

  function findMatchingPosition(tx) {
    const ns = normSym(tx.symbol);
    if (!ns) return null;
    return W.positions.find(p => normSym(p.symbol) === ns) || null;
  }

  function isTxOpen(tx) {
    if (["dividend", "ipo", "cashflow", "income", "expense"].includes(tx.tx_type)) return false;
    return !tx.sell_date;
  }

  function calcTxMetrics(tx) {
    const today = CV.localToday();
    const open = isTxOpen(tx);
    const endDate = open ? today : (tx.sell_date || tx.tx_date || today);
    const days = Math.max(0, daysBetween(tx.tx_date, endDate));
    const ccy = tx.currency || "TWD";
    const fx = fxRate(ccy);
    const meta = tx.meta || {};
    const div = Number(tx.dividend) || 0;
    const shares = Number(tx.shares) || 0;
    const price = Number(tx.price) || 0;
    let costNative = Number(tx.amount) || (shares * price);
    let valNative = costNative;
    let pnlNative = Number(tx.realized_pnl) || 0;
    let costTwd = costNative * fx;
    let pnlTwd = pnlNative * fx;
    let irr = null;
    let irrLabel = "XIRR";
    let simpleRet = null;
    let cfsTwd = [];

    if (tx.tx_type === "twd_cd") {
      const matDate = meta.maturity_date || tx.sell_date || endDate;
      valNative = costNative + div;
      pnlNative = div;
      costTwd = costNative;
      pnlTwd = div;
      irr = Number(meta.rate) > 0 ? Number(meta.rate) : computeXirr([
        { date: tx.tx_date, amount: -costNative },
        { date: matDate, amount: valNative }
      ]);
      irrLabel = open ? "年利率" : "IRR";
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      cfsTwd = [{ date: tx.tx_date, amount: -costTwd }, { date: matDate, amount: costTwd + pnlTwd }];
    } else if (tx.tx_type === "fx_cd") {
      const matDate = meta.maturity_date || tx.sell_date || endDate;
      const origTwd = Number(meta.orig_cost_twd) || (costNative * (Number(meta.fx_rate) || fx));
      costTwd = origTwd;
      if (open) {
        valNative = costNative + div;
        const curTwd = valNative * fx;
        pnlTwd = curTwd - origTwd;
        pnlNative = div;
        irr = computeXirr([{ date: tx.tx_date, amount: -origTwd }, { date: today, amount: curTwd }]);
        irrLabel = "台幣XIRR";
        cfsTwd = [{ date: tx.tx_date, amount: -origTwd }, { date: today, amount: curTwd }];
      } else {
        pnlTwd = Number(meta.pnl_twd ?? tx.realized_pnl) || 0;
        valNative = Number(tx.sell_price) || (costNative + div);
        pnlNative = div;
        irr = computeXirr([{ date: tx.tx_date, amount: -origTwd }, { date: matDate, amount: origTwd + pnlTwd }]);
        irrLabel = "台幣IRR";
        cfsTwd = [{ date: tx.tx_date, amount: -origTwd }, { date: matDate, amount: origTwd + pnlTwd }];
      }
      simpleRet = origTwd > 0 ? pnlTwd / origTwd : null;
    } else if (tx.tx_type === "insurance") {
      const acct = W.accounts.find(a => a.acct_type === "insurance" && a.name.startsWith(tx.name.slice(0, 8)));
      const curVal = acct ? Number(acct.balance) : (Number(tx.sell_price) || costNative);
      const m = Object.assign({}, meta, acct ? acct.meta : {}, { buy_date: tx.tx_date });
      valNative = curVal;
      pnlNative = curVal - costNative;
      const cfsNat = calcInsuranceCashflows(m, ccy, endDate, curVal, false);
      const cfsT = calcInsuranceCashflows(m, ccy, endDate, curVal, true);
      const natIrr = computeXirr(cfsNat);
      const twdIrr = computeXirr(cfsT);
      if (ccy === "TWD") {
        costTwd = costNative; pnlTwd = pnlNative;
        irr = natIrr ?? (Number(m.latest_irr) || null); irrLabel = "IRR";
      } else {
        const initFx = Number(m.init_fx) || fx;
        costTwd = costNative * initFx; pnlTwd = curVal * fx - costTwd;
        irr = twdIrr ?? natIrr; irrLabel = "台幣IRR";
      }
      simpleRet = costTwd > 0 ? pnlTwd / costTwd : null;
      cfsTwd = cfsT;
    } else if (tx.tx_type === "bond") {
      const couponLogs = Array.isArray(meta.coupon_logs) ? meta.coupon_logs : [];
      const buyAccrued = Number(meta.buy_accrued) || 0;
      const buyFee = Number(meta.buy_fee) || 0;
      const cleanCost = shares > 0 && price > 0 ? shares * bondQuoteFactor(price) : 0;
      costNative = Number(tx.amount) || (cleanCost + buyAccrued + buyFee);
      costTwd = costNative * fx;
      if (open) {
        const matchPos = W.positions.find(p => p.market === "BOND" && p.name === tx.name && p.broker === tx.broker && Math.abs(Number(p.shares) - shares) < 1);
        const rawPx = matchPos && Number(matchPos.last_price) > 0
          ? Number(matchPos.last_price)
          : (Number(meta.clean_price) > 0 ? Number(meta.clean_price) : price);
        const cleanVal = shares > 0 ? shares * bondQuoteFactor(rawPx) : costNative;
        const acc = calcBondAccrued(shares, meta.coupon, meta.maturity_date, today);
        const accruedUsd = acc ? acc.accruedUsd : (Number(meta.accrued_interest) || 0);
        valNative = cleanVal + accruedUsd + div;
        pnlNative = valNative - costNative;
        pnlTwd = pnlNative * fx;
        // Build exact multi-cashflow XIRR with live clean price + accrued interest + received coupons!
        const bCfs = [{ date: tx.tx_date, amount: -costNative }];
        let loggedSum = 0;
        couponLogs.forEach(cl => {
          if (cl.date && Number(cl.amount) > 0) {
            bCfs.push({ date: cl.date, amount: Number(cl.amount) });
            loggedSum += Number(cl.amount);
          }
        });
        const remDiv = Math.max(0, div - loggedSum);
        bCfs.push({ date: today, amount: cleanVal + accruedUsd + remDiv });
        const realIrr = days >= 14 ? computeXirr(bCfs) : null;
        irr = realIrr !== null ? realIrr : (Number(meta.ytm) > 0 ? Number(meta.ytm) : null);
        irrLabel = realIrr !== null ? "含息XIRR" : (Number(meta.ytm) > 0 ? "YTM" : "XIRR");
        cfsTwd = bCfs.map(x => ({ date: x.date, amount: x.amount * fx }));
        return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr, irrLabel, simpleRet: costNative > 0 ? pnlNative / costNative : null, cfsTwd, accruedInfo: acc };
      } else {
        valNative = costNative + pnlNative;
        pnlTwd = pnlNative * fx;
        if (days >= 7 && valNative > 0 && costNative > 0) {
          irr = computeXirr([{ date: tx.tx_date, amount: -costNative }, { date: endDate, amount: valNative }]);
        }
        cfsTwd = valNative > 0 ? [{ date: tx.tx_date, amount: -costTwd }, { date: endDate, amount: valNative * fx }] : [];
      }
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
    } else if (tx.tx_type === "tw_futures") {
      const pos = findMatchingPosition(tx);
      const mult = (pos && Number(pos.multiplier)) || 50;
      if (open && pos && Number(pos.last_price) > 0) {
        pnlNative = (Number(pos.last_price) - price) * shares * mult + div;
        valNative = costNative + pnlNative;
      } else {
        pnlNative = Number(tx.realized_pnl) || 0;
        valNative = costNative + pnlNative;
      }
      costTwd = costNative; pnlTwd = pnlNative;
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      if (days >= 7 && costNative > 0 && valNative > 0) {
        irr = computeXirr([{ date: tx.tx_date, amount: -costNative }, { date: endDate, amount: valNative }]);
      }
      cfsTwd = (costNative > 0 && valNative > 0) ? [{ date: tx.tx_date, amount: -costTwd }, { date: endDate, amount: costTwd + pnlTwd }] : [];
    } else if (["dividend", "ipo", "cashflow", "income", "expense"].includes(tx.tx_type)) {
      pnlNative = tx.tx_type === "dividend" ? (div || costNative) : (tx.tx_type === "ipo" ? (Number(tx.realized_pnl) || 0) : 0);
      pnlTwd = pnlNative * fx;
      valNative = costNative;
      simpleRet = null; irr = null;
    } else {
      const pos = findMatchingPosition(tx);
      if (open) {
        const curPx = pos && Number(pos.last_price) > 0 ? Number(pos.last_price) : price;
        valNative = shares * curPx + div;
        pnlNative = valNative - costNative;
        pnlTwd = pnlNative * fx;
      } else {
        pnlNative = Number(tx.realized_pnl) || ((shares * (Number(tx.sell_price) || 0) + div) - costNative);
        valNative = costNative + pnlNative;
        pnlTwd = pnlNative * fx;
      }
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      if (days >= 7 && costNative > 0 && valNative > 0) {
        irr = computeXirr([{ date: tx.tx_date, amount: -costNative }, { date: endDate, amount: valNative }]);
      }
      if (costTwd > 0 && (costTwd + pnlTwd) > 0) {
        cfsTwd = [{ date: tx.tx_date, amount: -costTwd }, { date: endDate, amount: costTwd + pnlTwd }];
      }
    }

    return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr, irrLabel, simpleRet, cfsTwd };
  }

  function getPositionLots(pos) {
    const ns = normSym(pos.symbol);
    const matching = W.transactions.filter(tx => {
      if (["dividend", "ipo", "cashflow", "income", "expense"].includes(tx.tx_type)) return false;
      if (pos.market === "BOND") {
        if (tx.tx_type !== "bond") return false;
        if (tx.name !== pos.name || tx.broker !== pos.broker) return false;
        if (pos.meta && pos.meta.buy_date && !tx.sell_date) return tx.tx_date === pos.meta.buy_date;
        return true;
      }
      if (pos.market === "FUTURES") return tx.tx_type === "tw_futures" && normSym(tx.symbol) === ns;
      return normSym(tx.symbol) === ns;
    });
    const openLots = matching.filter(isTxOpen).sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
    const closedLots = matching.filter(tx => !isTxOpen(tx)).sort((a, b) => (b.sell_date || b.tx_date || "").localeCompare(a.sell_date || a.tx_date || ""));
    return { openLots, closedLots };
  }

  // ---- Smart CD Reconciliation (Syncs Closed CDs in fin_transactions with fin_accounts!) ----
  function cdMatchKey(type, ccy, matDate, amt) {
    return `${type}|${String(ccy || "TWD").toUpperCase()}|${String(matDate || "").slice(0, 10)}|${Math.round(Number(amt || 0) * 100)}`;
  }

  function findStaleCdAccountIds() {
    const staleIds = new Set();
    const cdAccts = W.accounts.filter(a => a.acct_type === "twd_cd" || a.acct_type === "fx_cd");
    if (!cdAccts.length) return staleIds;
    const cdTxs = W.transactions.filter(tx => tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd");
    const closedByDedup = new Set(cdTxs.filter(tx => !isTxOpen(tx) && tx.dedup_key).map(tx => tx.dedup_key));
    const closedByLot = new Set(cdTxs.filter(tx => !isTxOpen(tx) && tx.meta && tx.meta.lot_idx != null).map(tx => `${tx.tx_type}|${tx.meta.lot_idx}`));

    // Count how many OPEN transactions exist per (type, ccy, maturity_date, amount)
    const openCounts = new Map();
    const totalCounts = new Map();
    cdTxs.forEach(tx => {
      const m = tx.meta || {};
      const k = cdMatchKey(tx.tx_type, tx.currency, m.maturity_date || tx.sell_date, tx.amount);
      totalCounts.set(k, (totalCounts.get(k) || 0) + 1);
      if (isTxOpen(tx)) openCounts.set(k, (openCounts.get(k) || 0) + 1);
    });

    const keptByKey = new Map();
    cdAccts.forEach(a => {
      const m = a.meta || {};
      if (m.tx_dedup_key && closedByDedup.has(m.tx_dedup_key)) { staleIds.add(a.id); return; }
      if (m.lot_idx != null && closedByLot.has(`${a.acct_type}|${m.lot_idx}`)) { staleIds.add(a.id); return; }
      const k = cdMatchKey(a.acct_type, a.currency, m.maturity_date, a.balance);
      if (totalCounts.has(k)) {
        const allowOpen = openCounts.get(k) || 0;
        const used = keptByKey.get(k) || 0;
        if (used >= allowOpen) {
          staleIds.add(a.id);
        } else {
          keptByKey.set(k, used + 1);
        }
      }
    });
    return staleIds;
  }

  function findMatchingCdAccountForTx(tx) {
    if (!tx || (tx.tx_type !== "twd_cd" && tx.tx_type !== "fx_cd")) return null;
    const tm = tx.meta || {};
    const cdAccts = W.accounts.filter(a => a.acct_type === tx.tx_type && a.currency === tx.currency);
    let hit = cdAccts.find(a => a.meta && ((tx.dedup_key && a.meta.tx_dedup_key === tx.dedup_key) || (tm.lot_idx != null && a.meta.lot_idx === tm.lot_idx)));
    if (hit) return hit;
    const mat = String(tm.maturity_date || tx.sell_date || "").slice(0, 10);
    hit = cdAccts.find(a => Math.abs(Number(a.balance || 0) - Number(tx.amount || 0)) < 0.05 && (!mat || String((a.meta && a.meta.maturity_date) || "").slice(0, 10) === mat));
    if (hit) return hit;
    return cdAccts.find(a => Math.abs(Number(a.balance || 0) - Number(tx.amount || 0)) < 0.05) || null;
  }

  function findMatchingCdTxForAccount(acct) {
    if (!acct || (acct.acct_type !== "twd_cd" && acct.acct_type !== "fx_cd")) return null;
    const m = acct.meta || {};
    const openTxs = W.transactions.filter(tx => tx.tx_type === acct.acct_type && tx.currency === acct.currency && isTxOpen(tx));
    let hit = openTxs.find(tx => (m.tx_dedup_key && tx.dedup_key === m.tx_dedup_key) || (m.lot_idx != null && tx.meta && tx.meta.lot_idx === m.lot_idx));
    if (hit) return hit;
    const mat = String(m.maturity_date || "").slice(0, 10);
    return openTxs.find(tx => Math.abs(Number(tx.amount || 0) - Number(acct.balance || 0)) < 0.05 && (!mat || String((tx.meta && tx.meta.maturity_date) || "").slice(0, 10) === mat)) || null;
  }

  // ---- Mortgage & Loan Amortization Schedule Helper (Auto-fills Monthly Principal & Interest!) ----
  function getLoanScheduleForMonth(ym) {
    const out = { ym, items: [], mortgage_prin: 0, mortgage_int: 0, loan_prin: 0, loan_int: 0, total_payment: 0 };
    W.accounts.forEach(a => {
      if (a.acct_type !== "mortgage" && a.acct_type !== "loan") return;
      const m = a.meta || {};
      const sched = Array.isArray(m.amortization_schedule) ? m.amortization_schedule : [];
      let entry = sched.find(r => r.ym === ym);
      let isEstimated = false;
      // Fallback: calculate single-month interest/principal from balance, rate, monthly_payment if no schedule
      if (!entry && Number(a.balance) > 0 && Number(m.monthly_payment) > 0) {
        const intr = Math.round(Number(a.balance) * (Number(a.rate) || 0) / 12);
        const prin = Math.max(0, Math.round(Number(m.monthly_payment) - intr));
        entry = { period: 0, date: `${ym}-${String(m.due_day || 15).padStart(2, "0")}`, ym, rate: Number(a.rate) || 0, principal: prin, interest: intr, payment: prin + intr, remaining: Math.max(0, Math.round(Number(a.balance) - prin)) };
        isEstimated = true;
      }
      if (!entry) return;
      out.items.push({ acct: a, entry, isEstimated });
      if (a.acct_type === "mortgage") {
        out.mortgage_prin += Math.round(Number(entry.principal) || 0);
        out.mortgage_int += Math.round(Number(entry.interest) || 0);
      } else {
        out.loan_prin += Math.round(Number(entry.principal) || 0);
        out.loan_int += Math.round(Number(entry.interest) || 0);
      }
      out.total_payment += Math.round(Number(entry.payment) || 0);
    });
    return out;
  }

  // ---- Smart Effective Loan Balance (Prevents double-counting next-month principal already included in 2-month bills!) ----
  function hasUnpaidLoanBillInMonth(ym, acctType) {
    const kw = acctType === "mortgage" ? /房貸/ : /信貸/;
    return W.bills.some(b => b.ym === ym && Number(b.unpaid_amount) > 0 && kw.test(`${b.bank || ""} ${b.card_name || ""}`));
  }

  function getEffectiveLoanInfo(acct, ym, nextYm) {
    const rawBal = Number(acct.balance || 0);
    if (acct.acct_type !== "mortgage" && acct.acct_type !== "loan") {
      return { effectiveBal: rawBal, deductedPrin: 0, targetYm: ym, note: "" };
    }
    const sched = Array.isArray(acct.meta && acct.meta.amortization_schedule) ? acct.meta.amortization_schedule : [];
    const curRow = sched.find(r => r.ym === ym);
    const nextRow = sched.find(r => r.ym === nextYm);
    const nextBilled = hasUnpaidLoanBillInMonth(nextYm, acct.acct_type);

    if (nextBilled && nextRow) {
      const nextRem = Number(nextRow.remaining) || 0;
      const nextPrin = Number(nextRow.principal) || 0;
      // 若帳面餘額仍停在「本月(ym)還完後」而尚未扣除已計入帳單的「次月(nextYm)本金」，自動扣除次月本金防重複計負債！
      if (rawBal > nextRem + Math.max(50, nextPrin * 0.5)) {
        const ded = Math.min(nextPrin, Math.max(0, rawBal - nextRem));
        return {
          effectiveBal: Math.max(0, rawBal - ded),
          deductedPrin: Math.round(ded),
          targetYm: nextYm,
          note: `已自動扣除已計入 ${nextYm} 帳單之本金 NT$${CV.fmt(ded)}（防重複計負債）`
        };
      }
      return {
        effectiveBal: rawBal,
        deductedPrin: 0,
        targetYm: nextYm,
        note: `已反映扣除 ${nextYm} 帳單本金後餘額`
      };
    }
    return { effectiveBal: rawBal, deductedPrin: 0, targetYm: ym, note: "" };
  }

  // ---- Balance Sheet Totals (Matches 綜覽: Current + Next Month Bills & Standalone 信貸!) ----
  function computeTotals() {
    const ym = CV.getUi().ym;
    const nextYm = nextYmOf(ym);
    const staleCdIds = findStaleCdAccountIds();
    let cashTwd = 0, twdCdTwd = 0, fxCdTwd = 0, insTwd = 0;
    let fixedAssets = 0, pensionTwd = 0, futuresMargin = 0;
    let fixedDebt = 0, loanDebt = 0, otherDebt = 0;
    W.accounts.forEach(a => {
      if (staleCdIds.has(a.id)) return; // Auto-exclude CDs already closed in 交易配息!
      if (DEBT_TYPES.has(a.acct_type)) {
        const effBal = (a.acct_type === "mortgage" || a.acct_type === "loan")
          ? getEffectiveLoanInfo(a, ym, nextYm).effectiveBal
          : Number(a.balance || 0);
        const twd = effBal * fxRate(a.currency);
        if (a.acct_type === "mortgage") fixedDebt += twd;
        else if (a.acct_type === "loan") loanDebt += twd;
        else otherDebt += twd;
      } else {
        const twd = Number(a.balance || 0) * fxRate(a.currency);
        if (a.acct_type === "property") fixedAssets += twd;
        else if (a.acct_type === "pension") pensionTwd += twd;
        else if (a.meta && a.meta.is_futures_margin) futuresMargin += twd;
        else if (a.acct_type === "twd_cd") twdCdTwd += twd;
        else if (a.acct_type === "fx_cd") fxCdTwd += twd;
        else if (a.acct_type === "insurance") insTwd += twd;
        else cashTwd += twd;
      }
    });
    const safeCashTotal = cashTwd + twdCdTwd + fxCdTwd + insTwd;

    let usStockUsd = 0, usBondUsd = 0, twStockTwd = 0, futFloatTwd = 0, investTotalTwd = 0;
    let usBondTwd = 0, usSchwabStockTwd = 0, usSchwabEtfTwd = 0, ibkrEtfTwd = 0, hsbcEtfTwd = 0, otherInvTwd = 0;
    W.positions.forEach(p => {
      if (isThirdPartyPos(p)) return; // Strictly exclude 媽媽代買 bonds from personal net worth!
      const nat = posValueNative(p);
      const twd = nat * fxRate(p.currency);
      const brk = String(p.broker || "");
      if (p.market === "FUTURES") {
        futFloatTwd += twd;
      } else if (p.market === "BOND") {
        usBondUsd += nat;
        usBondTwd += twd;
      } else if (p.market === "TW") {
        twStockTwd += twd;
      } else {
        usStockUsd += nat;
        if (p.market === "UK_ETF" || /盈透|IBKR|IB/i.test(brk)) ibkrEtfTwd += twd;
        else if (/匯豐|滙豐|HSBC/i.test(brk)) hsbcEtfTwd += twd;
        else if (/ETF/i.test(brk)) usSchwabEtfTwd += twd;
        else if (/嘉信|Schwab/i.test(brk) || p.market === "US") usSchwabStockTwd += twd;
        else otherInvTwd += twd;
      }
      investTotalTwd += twd;
    });

    // Exact 13-item Asset Breakdown matching 綜覽!
    const assetRows = [
      { key: "cash",      icon: "💵", label: "活存",           twd: cashTwd,                    jump: "assets:accounts" },
      { key: "twd_cd",    icon: "🏦", label: "台幣定存",       twd: twdCdTwd,                   jump: "assets:accounts" },
      { key: "fx_cd",     icon: "💱", label: "外幣定存",       twd: fxCdTwd,                    jump: "assets:accounts" },
      { key: "insurance", icon: "🛡️", label: "外幣儲蓄險",     twd: insTwd,                     jump: "assets:accounts" },
      { key: "bond",      icon: "🇺🇸", label: "債券(嘉信)",     twd: usBondTwd,                  jump: "assets:positions" },
      { key: "pension",   icon: "🏢", label: "Google福儲帳戶", twd: pensionTwd,                 jump: "assets:accounts" },
      { key: "tw_stock",  icon: "🇹🇼", label: "股票(TPE)",      twd: twStockTwd,                 jump: "assets:positions" },
      { key: "futures",   icon: "📉", label: "期貨(TPE)",      twd: futuresMargin + futFloatTwd, jump: "assets:positions" },
      { key: "us_stock",  icon: "🇺🇸", label: "股票(嘉信)",     twd: usSchwabStockTwd,           jump: "assets:positions" },
      { key: "us_etf",    icon: "📈", label: "ETF(嘉信)",      twd: usSchwabEtfTwd,             jump: "assets:positions" },
      { key: "ibkr_etf",  icon: "🌍", label: "ETF(盈透)",      twd: ibkrEtfTwd,                 jump: "assets:positions" },
      { key: "hsbc_etf",  icon: "🏛️", label: "ETF(HSBC)",      twd: hsbcEtfTwd,                 jump: "assets:positions" },
      { key: "property",  icon: "🏠", label: "房屋(板橋)",     twd: fixedAssets,                jump: "assets:accounts" }
    ];
    if (Math.abs(otherInvTwd) >= 1) {
      assetRows.push({ key: "other", icon: "📦", label: "其他投資", twd: otherInvTwd, jump: "assets:positions" });
    }

    // Count BOTH current month AND next month unpaid bills (matches 綜覽 R2 + R3: e.g. Dec & Jan mortgage/loan!)
    const unpaidCurYm = W.bills.filter(b => b.ym === ym).reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);
    const unpaidNextYm = W.bills.filter(b => b.ym === nextYm).reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);
    const unpaidBills = unpaidCurYm + unpaidNextYm;

    const liquidAssets = safeCashTotal + pensionTwd + futuresMargin + investTotalTwd;
    const totalAssets = liquidAssets + fixedAssets;
    const shortDebt = otherDebt + unpaidBills; // 流動負債（稅務分期＋近兩月尚欠帳單，信貸獨立出來！）
    const liquidDebt = shortDebt + loanDebt;   // 短期/非房貸負債合計
    const totalDebt = shortDebt + loanDebt + fixedDebt;
    const netWorth = totalAssets - totalDebt;
    const houseEquity = fixedAssets - fixedDebt;
    const cashEquity = netWorth - houseEquity;

    return {
      ym, nextYm,
      cashTwd: safeCashTotal, cashOnlyTwd: cashTwd, twdCdTwd, fxCdTwd, insTwd,
      fixedAssets, pensionTwd, futuresMargin,
      usStockUsd, usBondUsd, usBondTwd, twStockTwd, futFloatTwd,
      usSchwabStockTwd, usSchwabEtfTwd, ibkrEtfTwd, hsbcEtfTwd,
      assetRows,
      investTotalTwd: investTotalTwd + futuresMargin,
      unpaidCurYm, unpaidNextYm, unpaidBills,
      liquidAssets, totalAssets,
      shortDebt, loanDebt, liquidDebt, fixedDebt, totalDebt, netWorth,
      houseEquity, cashEquity
    };
  }

  // ---- Plan A: Call Supabase Edge Function + Google Sheets IMPORTHTML E.SUN Live FX! ----
  async function refreshLiveQuotes() {
    const sb = CV.getSb();
    if (!sb) { CV.toast("請先至「⚙️ 設定」連線 Supabase 並部署 market-quotes Edge Function"); return; }
    const pref = loadFxPref();
    const bankLabel = pref.bank === "bot" ? "台銀" : "玉山試算表／台銀";
    const posSyms = W.positions
      .filter(p => !p.manual_price && p.market !== "BOND" && (p.quote_symbol || p.symbol))
      .map(p => p.quote_symbol || p.symbol);
    const activeSyms = [...new Set([...posSyms, "VOO", "QQQM", "SOXQ", "0050.TW"])];
    CV.toast(`正在透過雲端抓 ${activeSyms.length} 檔報價與${bankLabel}即期買入匯率...`);
    try {
      // Step 1: If preferred bank is E.SUN & Apps Script Web App URL is set, trigger live Google Sheets IMPORTHTML + WMT& IMPORTXML sync first!
      let sheetFxMap = null;
      let sheetFxTime = "";
      let sheetWmtPrice = 0;
      if (pref.bank !== "bot" && backupCfg && backupCfg.url) {
        try {
          const sRes = await fetch(backupCfg.url, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({ action: "sync_esun_fx", pin: backupCfg.pin || "" })
          });
          const sJson = await sRes.json();
          if (sJson && sJson.ok) {
            if (sJson.fx && sJson.fx.USD) {
              sheetFxMap = sJson.fx;
              sheetFxTime = new Date().toISOString();
            }
            if (Number(sJson.wmt_price) > 5000) sheetWmtPrice = Number(sJson.wmt_price);
          }
        } catch (e) { console.warn("Apps Script E.SUN sync skipped:", e); }
      }

      // Step 2: Also check fin_quotes_cache for fresh FX:ESUN:* & WMT& synced by hourly Apps Script trigger
      if (pref.bank !== "bot" && (!sheetFxMap || !sheetWmtPrice)) {
        try {
          const { data: sheetRows } = await sb.from("fin_quotes_cache").select("*").or("symbol.like.FX:ESUN:%,symbol.eq.WMT&");
          if (Array.isArray(sheetRows) && sheetRows.length) {
            const tmp = {};
            let maxTs = "";
            sheetRows.forEach(r => {
              const sym = String(r.symbol || "");
              if (sym.startsWith("FX:ESUN:") && Number(r.price) > 0) {
                tmp[sym.slice(8)] = { spot_buy: Number(r.price), source: "esun_sheet" };
                if (r.updated_at && (!maxTs || r.updated_at > maxTs)) maxTs = r.updated_at;
              } else if (sym.toUpperCase() === "WMT&" && Number(r.price) > 5000 && !sheetWmtPrice) {
                sheetWmtPrice = Number(r.price);
              }
            });
            if (!sheetFxMap && tmp.USD) { sheetFxMap = tmp; sheetFxTime = maxTs || new Date().toISOString(); }
          }
        } catch (e) {}
      }

      const { data, error } = await sb.functions.invoke("market-quotes", {
        body: { symbols: activeSyms, fx: !sheetFxMap, fx_bank: pref.bank === "bot" ? "bot" : "esun" }
      });
      if (error) throw error;
      if (!data || !data.ok) throw new Error((data && data.error) || "報價回傳異常");

      // Apply spot_buy + user's preferential bonus (讓分: e.g. USD +0.031, AUD +0.05)
      const fxPatch = {};
      const rawMap = Object.assign({}, pref.raw || {});
      const chosenFx = sheetFxMap || data.fx;
      if (chosenFx) {
        Object.entries(chosenFx).forEach(([ccy, obj]) => {
          const base = Number(obj.spot_buy || obj.mid || obj.spot_sell || 0);
          if (ccy !== "TWD" && base > 0) {
            rawMap[ccy] = Number(base.toFixed(4));
            const bonus = Number((pref.bonus && pref.bonus[ccy]) || 0);
            fxPatch[ccy] = Number((base + bonus).toFixed(4));
          }
        });
        if (Object.keys(fxPatch).length) {
          CV.setFx(fxPatch);
          pref.raw = rawMap;
          pref.source = sheetFxMap ? "esun_sheet" : (data.fx_source || (data.fx && data.fx.USD && data.fx.USD.source) || "bot");
          pref.fallback = sheetFxMap ? false : Boolean(data.fx_fallback);
          pref.note = sheetFxMap ? "" : (data.fx_note || "");
          pref.updated_at = sheetFxMap ? sheetFxTime : (data.updated_at || new Date().toISOString());
          saveFxPref(pref);
        }
      }

      const quotes = data.quotes || {};
      if (sheetWmtPrice > 5000 && (!quotes["WMT&"] || Number(quotes["WMT&"].price) <= 0)) {
        quotes["WMT&"] = { symbol: "WMT&", price: sheetWmtPrice, prev_close: sheetWmtPrice, change_pct: 0, currency: "TWD", source: "yahoo_tw_sheet" };
      }
      const updatedPos = [];
      const cacheRows = [];
      W.positions.forEach(p => {
        if (p.manual_price) return;
        const key = p.quote_symbol || p.symbol;
        const q = quotes[key] || quotes[p.symbol];
        if (q && Number(q.price) > 0) {
          p.last_price = Number(q.price);
          p.meta = Object.assign({}, p.meta, { change_pct: q.change_pct, prev_close: q.prev_close, quote_source: q.source });
          updatedPos.push(p);
        }
      });
      Object.values(quotes).forEach(q => {
        cacheRows.push({
          symbol: q.symbol, price: q.price, prev_close: q.prev_close || q.price,
          change_pct: q.change_pct || 0, currency: q.currency || "USD", source: q.source || "yahoo",
          meta: q.meta || {}, updated_at: new Date().toISOString()
        });
      });
      const srcKey = pref.source === "esun" ? "esun_spot_buy" : "bot_spot_buy";
      Object.entries(fxPatch).forEach(([ccy, price]) => {
        cacheRows.push({
          symbol: `FX:${ccy}`, price, prev_close: price, change_pct: 0, currency: "TWD", source: srcKey,
          meta: { raw_spot_buy: rawMap[ccy], bonus: Number((pref.bonus && pref.bonus[ccy]) || 0) },
          updated_at: new Date().toISOString()
        });
      });

      W.quotes_updated_at = new Date().toLocaleTimeString("zh-TW", { hour12: false });
      saveW();
      if (CV.isCloud()) {
        if (updatedPos.length) await batchUpsert("fin_positions", updatedPos);
        if (cacheRows.length) await batchUpsert("fin_quotes_cache", cacheRows, "symbol");
      }
      // Auto-sync live month snapshot FX & futures/stock valuation if present
      const curYm = CV.localYm();
      const curSnap = W.snapshots.find(s => s.ym === curYm && !s.is_forecast);
      if (curSnap) {
        const tot = computeTotals();
        curSnap.fx_usd = fxRate("USD");
        curSnap.us_stock_usd = Math.round((tot.usStockUsd + tot.usBondUsd) * 100) / 100;
        curSnap.us_bond_usd = Math.round(tot.usBondUsd * 100) / 100;
        curSnap.tw_stock_twd = Math.round(tot.twStockTwd);
        curSnap.tw_futures_twd = Math.round(tot.futuresMargin + tot.futFloatTwd);
        await recalcAllSnapshots(true, new Set([curYm]));
      }
      CV.renderAll();
      const usdBonus = Number((pref.bonus && pref.bonus.USD) || 0);
      const bonusStr = usdBonus ? `，含讓分 ${usdBonus >= 0 ? "+" : ""}${usdBonus}` : "";
      CV.toast(`已更新 ${updatedPos.length} 檔報價與${fxSourceLabel()}（USD ${fxRate("USD")}${bonusStr}）✓`);
    } catch (err) {
      CV.toast("雲端報價尚未部署或失敗：" + (err.message || err));
    }
  }

  // ---- View 1: Executive Wealth Summary + 2-Month Bill Reminders (#ovWealthMount) ----
  function renderOverviewWealth() {
    const mount = document.getElementById("ovWealthMount");
    if (!mount) return;
    const ym = CV.getUi().ym;
    const nextYm = nextYmOf(ym);
    const today = CV.localToday();
    const t = computeTotals();
    const hasData = W.accounts.length > 0 || W.positions.length > 0 || W.bills.length > 0;
    const debtRatio = t.totalAssets > 0 ? Math.round((t.totalDebt / t.totalAssets) * 100) : 0;

    const invPct = t.totalAssets > 0 ? Math.max(0, (t.investTotalTwd / t.totalAssets) * 100) : 0;
    const cashInsPct = t.totalAssets > 0 ? Math.max(0, ((t.cashTwd + t.pensionTwd) / t.totalAssets) * 100) : 0;
    const propPct = t.totalAssets > 0 ? Math.max(0, (t.fixedAssets / t.totalAssets) * 100) : 0;

    // Bills reminder across BOTH current month AND next month!
    const twoMoBills = W.bills
      .filter(b => b.ym === ym || b.ym === nextYm)
      .sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || (a.ym || "").localeCompare(b.ym || ""));
    const curBills = twoMoBills.filter(b => b.ym === ym);
    const curAmt = curBills.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const curPaid = curBills.reduce((s, b) => s + (Number(b.paid_amount) || 0) + (Number(b.prepaid_amount) || 0), 0);
    const paidPct = curAmt > 0 ? Math.min(100, Math.round((curPaid / curAmt) * 100)) : 100;
    const unpaidList = twoMoBills.filter(b => Number(b.unpaid_amount) > 0);

    let billBodyHtml = "";
    if (twoMoBills.length) {
      if (unpaidList.length) {
        billBodyHtml = unpaidList.slice(0, 10).map(b => {
          const dd = b.due_date ? daysBetween(today, b.due_date) : null;
          let dueTag = b.due_date ? `<span class="badge badge-primary" style="font-size:10px;">${b.due_date.slice(5)} 截止</span>` : "";
          if (dd !== null) {
            if (dd < 0) dueTag = `<span class="badge badge-rose" style="font-size:10px;">⚠️ 逾期 ${Math.abs(dd)} 天</span>`;
            else if (dd === 0) dueTag = `<span class="badge badge-rose" style="font-size:10px;">🔴 今天截止</span>`;
            else if (dd <= 5) dueTag = `<span class="badge badge-gold" style="font-size:10px;">⏰ 剩 ${dd} 天 (${b.due_date.slice(5)})</span>`;
          }
          const isNext = b.ym === nextYm;
          return `
            <div class="pos-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                  ${isNext ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">${b.ym.slice(5)}月</span>` : ""}
                  <span>${CV.esc(b.bank)} ${CV.esc(b.card_name)}</span>
                  ${b.autopay ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自扣</span>` : ""}
                </div>
                <div style="margin-top:3px;">${dueTag}</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <b style="font-size:13.5px;color:var(--rose);">NT$ ${CV.fmt(b.unpaid_amount)}</b>
                <button type="button" class="mini-btn" data-ov-bill-pay="${b.id}" style="color:var(--emerald);">✅ 已繳</button>
              </div>
            </div>`;
        }).join("");
      } else {
        billBodyHtml = `<div style="text-align:center;padding:12px 6px;color:var(--emerald);font-weight:800;font-size:13px;">🎉 ${CV.esc(ym)}～${CV.esc(nextYm)} 帳單已全數繳清！</div>`;
      }
    } else {
      billBodyHtml = `<div class="small-muted" style="text-align:center;padding:10px;">${CV.esc(ym)} 尚無帳單紀錄，可到「💳 信用卡 → 🧾 帳單」建立。</div>`;
    }

    const realSnaps = W.snapshots.filter(s => !s.is_forecast).sort((a, b) => a.ym.localeCompare(b.ym));
    const latestSnap = realSnaps[realSnaps.length - 1];
    const travelUrl = CV.getTravelUrl ? CV.getTravelUrl() : "";

    mount.innerHTML = `
      <div class="card vault-hero">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span style="font-size:12px;opacity:0.9;font-weight:700;">💎 個人資產負債總覽</span>
          <span class="badge badge-glass">${CV.isCloud() ? "☁️ Supabase 即時同步" : "💾 本機體驗模式"}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px;margin-top:8px;">
          <div>
            <div style="font-size:11.5px;opacity:0.84;">總淨資產（總資產 − 總負債）</div>
            <div style="font-size:28px;font-weight:900;line-height:1.15;">NT$ ${CV.fmt(t.netWorth)}</div>
          </div>
          <div style="text-align:right;">
            <button id="ovRefreshQuotesBtn" type="button" class="badge badge-glass" style="border:none;cursor:pointer;font-family:inherit;padding:5px 9px;">🔄 更新市價</button>
            <div style="font-size:11px;opacity:0.84;margin-top:4px;">負債比 ${debtRatio}%</div>
          </div>
        </div>

        <div class="alloc-bar">
          <div style="width:${invPct.toFixed(1)}%;background:#34D399;"></div>
          <div style="width:${cashInsPct.toFixed(1)}%;background:#60A5FA;"></div>
          <div style="width:${propPct.toFixed(1)}%;background:#FBBF24;"></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10.5px;opacity:0.86;flex-wrap:wrap;gap:4px;">
          <span>🟢 投資 ${invPct.toFixed(0)}%・🔵 現金儲蓄險 ${cashInsPct.toFixed(0)}%・🟡 房產 ${propPct.toFixed(0)}%</span>
          <span>${fxSourceLabel()} USD ${fxRate("USD")}・AUD ${fxRate("AUD")}</span>
        </div>

        <div class="hero-grid">
          <button type="button" class="hero-box" data-ov-jump="assets:positions">💰 總資產<b>NT$ ${CV.fmt(t.totalAssets)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:accounts">📉 總負債（含兩月帳單）<b style="color:#FCA5A5;">NT$ ${CV.fmt(t.totalDebt)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:positions">📈 投資總市值<b style="color:#A7F3D0;">NT$ ${CV.fmt(t.investTotalTwd)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:accounts">🏦 現金・定存・儲蓄險<b>NT$ ${CV.fmt(t.cashTwd + t.pensionTwd)}</b></button>
        </div>
      </div>

      ${!hasData ? `
        <div class="card" style="border-left:4px solid var(--primary);">
          <div style="font-weight:800;font-size:14px;margin-bottom:4px;">📥 尚未匯入個人財務總表</div>
          <div class="small-muted" style="margin-bottom:8px;">請至底部「⚙️ 設定」匯入 <code>wealth_history_import.json</code>！</div>
          <button type="button" class="primary-btn" data-ov-jump="settings">前往「⚙️ 設定」匯入歷史總表 →</button>
        </div>` : ""}

      <!-- Credit Card & Loan Bill Reminders (Collapsible!) -->
      <div class="card" style="padding:11px 13px;">
        <button type="button" data-ov-fold="ovBills" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
          <span style="font-size:13.5px;font-weight:800;">🧾 信用卡＆貸款帳單提醒 (${CV.esc(ym)}＋${CV.esc(nextYm.slice(5))}月)</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="badge ${t.unpaidBills > 0 ? "badge-rose" : "badge-emerald"}">${t.unpaidBills > 0 ? `尚欠 NT$${CV.fmt(t.unpaidBills)}` : "已繳清 ✓"}</span>
            <span style="color:var(--muted);font-size:12px;">${foldPref.ovBills ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.ovBills ? `
          <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
            <div class="roi-grid" style="margin-top:0;">
              <div class="roi-box"><small>${ym.slice(5)}月尚欠</small><b style="color:${t.unpaidCurYm > 0 ? "var(--rose)" : "var(--emerald)"};">NT$ ${CV.fmt(t.unpaidCurYm)}</b></div>
              <div class="roi-box"><small>${nextYm.slice(5)}月預估/房信貸</small><b style="color:${t.unpaidNextYm > 0 ? "var(--gold)" : "var(--muted)"};">NT$ ${CV.fmt(t.unpaidNextYm)}</b></div>
              <div class="roi-box"><small>${ym.slice(5)}月繳款進度</small><b style="color:var(--emerald);">${paidPct}%</b></div>
            </div>
            ${curAmt > 0 ? `<div class="prog-track" style="margin-bottom:8px;"><div class="prog-fill" style="width:${paidPct}%;background:${t.unpaidCurYm > 0 ? "var(--primary)" : "var(--emerald)"};"></div></div>` : ""}
            ${billBodyHtml}
            <div class="row-btns">
              <button type="button" class="ghost-btn" data-ov-jump="cards:bills">🧾 完整月帳單明細 →</button>
              <button type="button" class="ghost-btn" data-ov-jump="cards:perks">🎯 結帳刷哪張＆權益 →</button>
            </div>
          </div>` : ""}
      </div>

      <!-- Asset & Liability Breakdown (Collapsible 13-Item 綜覽 Parity!) -->
      <div class="card" style="padding:11px 13px;">
        <button type="button" data-ov-fold="ovBreakdown" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
          <span style="font-size:13.5px;font-weight:800;">📊 資產負債結構總表（13 項）</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="badge badge-primary">淨資產 NT$${CV.fmt(t.netWorth)}</span>
            <span style="color:var(--muted);font-size:12px;">${foldPref.ovBreakdown ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.ovBreakdown ? `
          <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
            <div class="kpi-strip" style="margin-bottom:8px;">
              <div class="kpi-tile"><small>💧 流動資產（投資＋現金＋福儲）</small><b style="color:var(--emerald);">NT$ ${CV.fmt(t.liquidAssets)}</b></div>
              <div class="kpi-tile"><small>🏠 固定資產（不動產）</small><b>NT$ ${CV.fmt(t.fixedAssets)}</b></div>
            </div>
            <div class="roi-grid" style="margin-top:0;margin-bottom:10px;">
              <div class="roi-box"><small>🧾 流動負債<br>(分期＋兩月帳單)</small><b style="color:var(--rose);font-size:13px;">NT$ ${CV.fmt(t.shortDebt)}</b></div>
              <div class="roi-box"><small>💳 信貸<br>(獨立列示)</small><b style="color:var(--rose);font-size:13px;">NT$ ${CV.fmt(t.loanDebt)}</b></div>
              <div class="roi-box"><small>🏡 房貸<br>(長期負債)</small><b style="color:var(--rose);font-size:13px;">NT$ ${CV.fmt(t.fixedDebt)}</b></div>
            </div>

            <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:12px;padding:9px 11px;margin-bottom:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;font-weight:800;color:var(--muted);padding-bottom:5px;border-bottom:1px solid var(--border);">
                <span>資產項目明細</span>
                <span>等值台幣 / 佔比</span>
              </div>
              ${t.assetRows.map(r => {
                const pct = t.totalAssets > 0 ? ((r.twd / t.totalAssets) * 100).toFixed(1) : "0.0";
                return `
                  <div class="tl-row" data-ov-jump="${r.jump}" style="cursor:pointer;padding:5px 0;font-size:12.5px;">
                    <span>${r.icon} ${CV.esc(r.label)}</span>
                    <span style="display:flex;align-items:center;gap:7px;">
                      <b class="w-amt" style="color:${r.twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(r.twd)}</b>
                      <span class="small-muted" style="width:40px;text-align:right;font-size:11px;">${pct}%</span>
                    </span>
                  </div>`;
              }).join("")}
              <div class="tl-row" style="padding:6px 0 2px;border-top:1.5px solid var(--border);font-size:13px;">
                <b>💰 總資產合計</b>
                <b class="w-amt" style="color:var(--primary);">NT$ ${CV.fmt(t.totalAssets)}</b>
              </div>
              <div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);font-size:11.5px;color:var(--muted);flex-wrap:wrap;">
                <span>🏠 房屋權益：<b class="w-amt" style="color:var(--ink);">NT$ ${CV.fmt(t.houseEquity)}</b></span>
                <span>💵 現金投資權益：<b class="w-amt" style="color:var(--emerald);">NT$ ${CV.fmt(t.cashEquity)}</b></span>
              </div>
            </div>
          </div>` : ""}

        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:var(--surface-soft);font-size:12px;margin-top:8px;">
          <div>
            <b>📅 最新月損益${latestSnap ? ` (${latestSnap.ym})` : ""}</b>
            <div class="small-muted">${latestSnap ? `投資損益：<span style="font-weight:800;color:${Number(latestSnap.invest_pnl_twd) >= 0 ? "var(--emerald)" : "var(--rose)"};">${Number(latestSnap.invest_pnl_twd) >= 0 ? "+" : ""}NT$ ${CV.fmt(latestSnap.invest_pnl_twd)}</span>` : "尚未建立快照"}</div>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0;">
            ${travelUrl ? `<a href="${CV.esc(travelUrl)}" target="_blank" rel="noopener" class="mini-btn" style="text-decoration:none;">✈️ 旅遊</a>` : ""}
            <button type="button" class="mini-btn" id="ovSnapBtn" style="background:var(--primary-soft);color:var(--primary);">📸 快照</button>
            <button type="button" class="mini-btn" data-ov-jump="pnl">月損益 →</button>
          </div>
        </div>
      </div>
    `;

    const rqBtn = document.getElementById("ovRefreshQuotesBtn");
    if (rqBtn) rqBtn.addEventListener("click", refreshLiveQuotes);
    const snapBtn = document.getElementById("ovSnapBtn");
    if (snapBtn) snapBtn.addEventListener("click", openSnapshotModal);
    mount.querySelectorAll("[data-ov-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.ovFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderOverviewWealth();
    }));
    mount.querySelectorAll("[data-ov-jump]").forEach(b => b.addEventListener("click", () => {
      const [tab, sub] = b.dataset.ovJump.split(":");
      if (tab === "assets" && sub) assetsSub = sub;
      if (tab === "cards" && sub) CV.setWalletSub(sub);
      CV.switchTab(tab);
    }));
    mount.querySelectorAll("[data-ov-bill-pay]").forEach(btn => btn.addEventListener("click", async () => {
      const b = W.bills.find(x => x.id === btn.dataset.ovBillPay);
      if (!b) return;
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, b, {
        paid_amount: b.amount, unpaid_amount: 0, paid_date: CV.localToday()
      }));
      CV.renderAll();
      CV.toast(`${b.bank} ${b.card_name} 已標記繳清 ✓`);
    }));
  }

  // ---- View 2: Assets & Investments (#assetsMount) ----
  function renderAssets() {
    const mount = document.getElementById("assetsMount");
    if (!mount) return;
    const t = computeTotals();
    const today = CV.localToday();

    let bodyHtml = "";
    if (assetsSub === "positions") {
      // Investment & Pension Breakdown Card (債券 / 福儲 / 台股 / 期貨 / 美股 / 3家ETF — 同試算表綜覽!)
      const pensionAcct = W.accounts.find(a => a.acct_type === "pension");
      const marginAcct = W.accounts.find(a => a.meta && a.meta.is_futures_margin);
      const invBuckets = [
        { icon: "🇺🇸", label: "債券(嘉信)",     twd: t.usBondTwd,                    sub: `USD ${CV.fmt(t.usBondUsd)}（含即時內含息）`, filter: "BOND" },
        { icon: "🏢", label: "Google福儲帳戶", twd: t.pensionTwd,                   sub: "公司福儲提撥帳戶", acctEditId: pensionAcct ? pensionAcct.id : "" },
        { icon: "🇹🇼", label: "股票(TPE)",      twd: t.twStockTwd,                   sub: "台股現股市值", filter: "TW" },
        { icon: "📉", label: "期貨(TPE)",      twd: t.futuresMargin + t.futFloatTwd, sub: `保證金 NT$${CV.fmt(t.futuresMargin)} ${t.futFloatTwd >= 0 ? "+" : "−"} 浮動 NT$${CV.fmt(Math.abs(t.futFloatTwd))}`, filter: "FUTURES", acctEditId: marginAcct ? marginAcct.id : "" },
        { icon: "🇺🇸", label: "股票(嘉信)",     twd: t.usSchwabStockTwd,             sub: "美股個股（嘉信）", filter: "US" },
        { icon: "📈", label: "ETF(嘉信)",      twd: t.usSchwabEtfTwd,               sub: "美股 ETF（嘉信）", filter: "US" },
        { icon: "🌍", label: "ETF(盈透)",      twd: t.ibkrEtfTwd,                   sub: "愛爾蘭 ETF（IBKR）", filter: "UK_ETF" },
        { icon: "🏛️", label: "ETF(HSBC)",      twd: t.hsbcEtfTwd,                   sub: "美股 ETF（匯豐）", filter: "US" }
      ];
      const invWithPensionTot = t.investTotalTwd + t.pensionTwd;
      const invSummaryHtml = `
        <div class="card" style="padding:11px 13px;">
          <button type="button" data-pos-fold="posInv" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
            <span style="font-size:13.5px;font-weight:800;">📊 投資＆福儲分項總覽（8 項）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="badge badge-emerald">NT$ ${CV.fmt(invWithPensionTot)}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.posInv ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.posInv ? `
            <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
              ${invBuckets.map(b => {
                const pct = invWithPensionTot > 0 ? ((b.twd / invWithPensionTot) * 100).toFixed(1) : "0.0";
                return `
                  <div class="tl-row" style="padding:5px 0;font-size:12.5px;align-items:center;">
                    <div style="min-width:0;flex:1;cursor:${b.filter ? "pointer" : "default"};" ${b.filter ? `data-pm="${b.filter}"` : ""}>
                      <div><b>${b.icon} ${b.label}</b></div>
                      <div class="small-muted" style="font-size:10.5px;">${b.sub}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                      <div style="text-align:right;">
                        <b class="w-amt" style="color:${b.twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(b.twd)}</b>
                        <div class="small-muted" style="font-size:10px;">${pct}%</div>
                      </div>
                      ${b.acctEditId ? `<button type="button" class="mini-btn" data-quick-acct-bal="${b.acctEditId}" style="padding:2px 6px;font-size:10.5px;" title="修改餘額">✏️</button>` : ""}
                    </div>
                  </div>`;
              }).join("")}
            </div>` : ""}
        </div>`;

      const openFuts = W.positions.filter(p => p.market === "FUTURES" && Number(p.shares) !== 0);
      let futHtml = "";
      if (openFuts.length) {
        const f0 = openFuts[0];
        const fb = calcFuturesFloatBreakdown(f0);
        const totalLots = openFuts.reduce((s, p) => s + Number(p.shares || 0), 0);
        const maintPerLot = (f0.meta && Number(f0.meta.maint_per_lot)) || 134500;
        const totalMaint = Math.abs(totalLots) * maintPerLot;
        const marginEq = t.futuresMargin + t.futFloatTwd;
        const curPrice = Number(f0.last_price) || Number(f0.avg_cost);
        const liqPrice = totalLots !== 0 ? Math.round(curPrice - ((marginEq - totalMaint) / (totalLots * fb.mult))) : 0;
        const maintRatio = totalMaint > 0 ? Math.round((marginEq / totalMaint) * 100) : 0;
        const qSrc = (f0.meta && f0.meta.quote_source === "yahoo_tw_sheet") ? "試算表 IMPORTXML" : ((f0.meta && f0.meta.quote_source) || "手動/快取");
        futHtml = `
          <div class="card" style="padding:11px 13px;border-left:4px solid ${maintRatio < 150 ? "var(--rose)" : "var(--gold)"};">
            <button type="button" data-pos-fold="posFut" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
              <span style="font-size:13.5px;font-weight:800;">📉 期貨監控（${CV.esc(f0.symbol)}・${totalLots}口）</span>
              <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <span class="badge ${maintRatio < 150 ? "badge-rose" : "badge-emerald"}">維持率 ${maintRatio}%</span>
                <span style="color:var(--muted);font-size:12px;">${foldPref.posFut ? "▴" : "▾"}</span>
              </span>
            </button>
            ${foldPref.posFut ? `
              <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
                <div class="small-muted" style="margin-bottom:6px;">
                  現價 <b>${CV.fmt(curPrice)}</b>（${CV.esc(qSrc)}）｜未沖銷損益：<b style="color:${t.futFloatTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${t.futFloatTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(t.futFloatTwd)}</b>（${fb.mode === "lots" ? `逐筆 ${fb.lots.length} 筆合計 ×${fb.mult}` : `均價 ${CV.fmt(f0.avg_cost)} × ${totalLots}口 × ${fb.mult}`}）
                </div>
                <div class="roi-grid" style="margin:6px 0 0;">
                  <div class="roi-box"><small>期貨權益<br>(保證金＋浮動)</small><b class="w-amt">NT$ ${CV.fmt(marginEq)}</b></div>
                  <div class="roi-box"><small>維持保證金<br>(${totalLots}口)</small><b>NT$ ${CV.fmt(totalMaint)}</b></div>
                  <div class="roi-box"><small>預估強平價</small><b style="color:var(--rose);">${CV.fmt(liqPrice)}</b></div>
                </div>
              </div>` : ""}
          </div>`;
      }

      const list = W.positions.filter(p => {
        if (posMarketFilter !== "all" && p.market !== posMarketFilter) return false;
        if (posHideZero && Number(p.shares) === 0) return false;
        if (posHideThirdParty && isThirdPartyPos(p)) return false;
        return true;
      });
      const thirdPartyCnt = W.positions.filter(p => isThirdPartyPos(p) && Number(p.shares) !== 0).length;

      bodyHtml = `
        ${invSummaryHtml}
        ${futHtml}
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <button id="refreshQuotesBtn" type="button" class="primary-btn" style="flex:1;padding:8px 8px;font-size:12px;">🔄 市價＆即期買入${W.quotes_updated_at ? ` (${W.quotes_updated_at})` : ""}</button>
            <button id="posJumpCfBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 9px;font-size:12px;">💸 匯入/出</button>
            <button id="openPasteModalBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 9px;font-size:12px;">📋 貼上</button>
          </div>
          <div class="pill-bar" style="padding-bottom:4px;">
            ${[["all", "全部"], ...Object.entries(MARKET_LABELS)].map(([k, v]) => `<button type="button" class="pill sub ${posMarketFilter === k ? "active" : ""}" data-pm="${k}">${v}</button>`).join("")}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;flex-wrap:wrap;gap:6px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                <input type="checkbox" id="posHideZeroChk" ${posHideZero ? "checked" : ""} /> 僅顯示庫存 (${list.length})
              </label>
              ${thirdPartyCnt > 0 ? `<label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="posHide3pChk" ${posHideThirdParty ? "checked" : ""} /> 隱藏代買 (${thirdPartyCnt})</label>` : ""}
            </div>
            <button type="button" class="mini-btn" id="openAddPosBtn">➕ 新增持股</button>
          </div>
        </div>
        <div class="card">
          ${list.length ? list.map(p => {
            const nat = posValueNative(p);
            const twd = posValueTwd(p);
            const chg = p.meta && p.meta.change_pct;
            const is3p = isThirdPartyPos(p);
            const bondAcc = p.market === "BOND" && p.meta ? calcBondAccrued(p.shares, p.meta.coupon, p.meta.maturity_date, today) : null;
            const { openLots, closedLots } = getPositionLots(p);
            const isExp = expandedPosIds.has(p.id);
            const showClosed = expandedPosClosedIds.has(p.id);

            let openCostNat = 0, openPnlNat = 0, openIrr = null;
            const openCfs = [];
            const openMetrics = openLots.map(lot => {
              const m = calcTxMetrics(lot);
              openCostNat += m.costNative;
              openPnlNat += m.pnlNative;
              if (m.costNative > 0 && m.valNative > 0 && lot.tx_date) {
                openCfs.push({ date: lot.tx_date, amount: -m.costNative });
                const cl = lot.meta && Array.isArray(lot.meta.coupon_logs) ? lot.meta.coupon_logs : [];
                let lSum = 0;
                cl.forEach(c => { if (c.date && Number(c.amount) > 0) { openCfs.push({ date: c.date, amount: Number(c.amount) }); lSum += Number(c.amount); } });
                openCfs.push({ date: today, amount: Math.max(0, m.valNative - lSum) });
              }
              return { lot, m };
            });
            if (p.market === "BOND" && openLots.length) {
              const bIrr = openCfs.length >= 2 ? computeXirr(openCfs) : null;
              const wYtm = openLots.reduce((s, l) => s + ((Number(l.meta && l.meta.ytm) || 0) * (Number(l.amount) || 0)), 0);
              openIrr = bIrr !== null ? bIrr : (openCostNat > 0 ? wYtm / openCostNat : null);
            } else if (openCfs.length >= 2) {
              openIrr = computeXirr(openCfs);
            }
            const openRet = openCostNat > 0 ? openPnlNat / openCostNat : null;

            if (editingPosId === p.id) {
              return `
                <div class="inline-edit" style="margin-bottom:8px;">
                  <div style="font-weight:800;font-size:13px;margin-bottom:6px;">✏️ 編輯 ${CV.esc(p.name)} (${CV.esc(p.symbol)})</div>
                  <div class="form-2">
                    <div><label class="lbl">股數／口數</label><input id="epShares" class="inp" type="number" step="any" value="${p.shares}" /></div>
                    <div><label class="lbl">最新市價 (${p.currency})</label><input id="epPrice" class="inp" type="number" step="any" value="${p.last_price}" /></div>
                  </div>
                  <div class="form-2">
                    <div><label class="lbl">平均成本</label><input id="epCost" class="inp" type="number" step="any" value="${p.avg_cost}" /></div>
                    <div><label class="lbl">雲端查詢代碼 (Yahoo/期貨)</label><input id="epQsym" class="inp" type="text" value="${CV.esc(p.quote_symbol || p.symbol)}" /></div>
                  </div>
                  <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;margin-bottom:6px;">
                    <input type="checkbox" id="epManual" ${p.manual_price ? "checked" : ""} /> 鎖定手動價格（不自動覆寫）
                  </label>
                  <div class="row-btns">
                    <button type="button" class="primary-btn" style="flex:1;" data-ep-save="${p.id}">💾 儲存</button>
                    <button type="button" class="ghost-btn" data-ep-cancel>取消</button>
                    <button type="button" class="mini-btn" style="color:var(--rose);" data-ep-del="${p.id}">刪除</button>
                  </div>
                </div>`;
            }

            let drawerHtml = "";
            if (isExp) {
              const closedHtml = showClosed && closedLots.length ? `
                <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border);">
                  <div style="font-size:11.5px;font-weight:800;color:var(--muted);margin-bottom:4px;">⚪ 已平倉歷史（共 ${closedLots.length} 筆，顯示最新 20 筆）</div>
                  ${closedLots.slice(0, 20).map(lot => {
                    const m = calcTxMetrics(lot);
                    const irrTxt = m.irr !== null ? `IRR ${fmtPct(m.irr, 1)}` : (m.simpleRet !== null ? `報酬 ${fmtPct(m.simpleRet, 1)}` : "");
                    return `
                      <div class="lot-item" style="opacity:0.86;">
                        <div style="min-width:0;flex:1;">
                          <div><b>${CV.esc(lot.tx_date)} → ${CV.esc(lot.sell_date || "")}</b> <span class="small-muted">(${m.days}天)</span></div>
                          <div class="small-muted">${lot.shares} × ${lot.price} → ${lot.sell_price || "—"}・${CV.esc(lot.broker)}</div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(m.pnlNative)}</div>
                          ${irrTxt ? `<div class="small-muted">${irrTxt}</div>` : ""}
                        </div>
                        <button type="button" class="del-btn" data-tx-edit="${lot.id}">✏️</button>
                      </div>`;
                  }).join("")}
                </div>` : "";

              drawerHtml = `
                <div class="lot-drawer">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
                    <span style="font-size:12px;font-weight:800;color:var(--emerald);">🟢 目前持有中明細（未平倉 ${openLots.length} 筆）</span>
                    ${openIrr !== null ? `<span class="badge ${openIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10.5px;">${p.market === "BOND" ? "含息XIRR" : "持股XIRR"} ${fmtPct(openIrr, 1)}</span>` : ""}
                  </div>
                  ${openMetrics.length ? openMetrics.map(({ lot, m }) => {
                    const irrTxt = m.irr !== null ? `${m.irrLabel} ${fmtPct(m.irr, 1)}` : (m.simpleRet !== null ? `單筆 ${fmtPct(m.simpleRet, 1)}` : "");
                    const cLogs = (lot.meta && Array.isArray(lot.meta.coupon_logs)) ? lot.meta.coupon_logs : [];
                    return `
                      <div class="lot-item">
                        <div style="min-width:0;flex:1;">
                          <div>
                            <b>${CV.esc(lot.tx_date)}</b>
                            ${lot.tx_type === "rsu" ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">RSU</span>` : ""}
                            <span class="small-muted">${m.days}天・${CV.esc(lot.broker)}</span>
                          </div>
                          <div class="small-muted">
                            ${p.market === "BOND"
                              ? `${CV.esc(lot.name)}・已配息 $${CV.fmt(lot.dividend)}${cLogs.length ? ` (${cLogs.length}次)` : ""}${m.accruedInfo ? `・內含息 +$${CV.fmt(m.accruedInfo.accruedUsd)} (${m.accruedInfo.accruedDays}天)` : ""}`
                              : `${lot.shares} ${p.market === "FUTURES" ? "口" : "股"} @ ${lot.currency} ${lot.price}（成本 ${CV.fmt(m.costNative)}）`}
                          </div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(m.pnlNative)}</div>
                          <div style="font-size:11px;font-weight:700;color:${(m.irr ?? m.simpleRet ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${irrTxt}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                          ${p.market === "BOND" ? `<button type="button" class="mini-btn" data-bond-cpn="${lot.id}" style="padding:2px 6px;font-size:10.5px;color:var(--gold);">💵+息</button>` : ""}
                          ${Number(lot.shares) > 0 ? `<button type="button" class="mini-btn" data-tx-partial="${lot.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="部分平倉拆單">✂️部分平倉</button>` : ""}
                          <button type="button" class="del-btn" data-tx-edit="${lot.id}">✏️</button>
                        </div>
                      </div>`;
                  }).join("") : `<div class="small-muted">尚無對應的未平倉逐筆紀錄。</div>`}
                  <div style="margin-top:6px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <button type="button" class="mini-btn" data-add-lot-sym="${CV.esc(p.symbol)}" data-add-lot-mkt="${p.market}">➕ 新增一筆明細</button>
                    ${closedLots.length ? `<button type="button" class="mini-btn" data-pos-closed="${p.id}">${showClosed ? "▴ 隱藏已平倉" : `⚪ 已平倉歷史 (${closedLots.length})`}</button>` : ""}
                  </div>
                  ${closedHtml}
                </div>`;
            }

            return `
              <div style="border-bottom:1px solid var(--border);padding:2px 0;${is3p ? "opacity:0.78;border-left:3px solid var(--gold);padding-left:7px;" : ""}">
                <div class="pos-row" style="border-bottom:none;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <span>${CV.esc(p.name)}</span>
                      <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${CV.esc(p.symbol)}</span>
                      ${is3p ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">🏷️ 代買・不計入資產</span>` : ""}
                      ${p.manual_price && !is3p ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">手動價</span>` : ""}
                      ${openIrr !== null ? `<span class="badge ${openIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10px;padding:1px 5px;">IRR ${fmtPct(openIrr, 1)}</span>` : ""}
                    </div>
                    <div class="small-muted">${CV.esc(p.broker)}・${p.market === "BOND" ? `面額 ${p.currency} ${CV.fmt(p.shares)} × 淨價報價 ${bondDisplayQuote(p.last_price)}（淨價 ${p.currency} ${CV.fmt(Number(p.shares) * bondQuoteFactor(p.last_price))}）` : `${p.shares} ${p.market === "FUTURES" ? "口" : "股"} × ${p.currency} ${p.last_price}${chg !== undefined ? ` (<span style="color:${chg >= 0 ? "var(--emerald)" : "var(--rose)"};">${chg >= 0 ? "+" : ""}${chg}%</span>)` : ""}`}</div>
                    ${bondAcc ? `<div style="font-size:11px;color:var(--primary);font-weight:700;margin-top:2px;">💧 內含利息 +USD ${CV.fmt(bondAcc.accruedUsd)}（上次配息 ${bondAcc.lastCouponDate.slice(5)}・已計 ${bondAcc.accruedDays} 天）</div>` : ""}
                    ${openLots.length > 0 ? `
                      <div style="font-size:11px;margin-top:2px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span style="color:${openPnlNat >= 0 ? "var(--emerald)" : "var(--rose)"};font-weight:700;">未實現 ${openPnlNat >= 0 ? "+" : ""}${p.currency} ${CV.fmt(openPnlNat)}${openRet !== null ? ` (${fmtPct(openRet, 1)})` : ""}</span>
                        <button type="button" class="mini-btn" data-pos-lots="${p.id}" style="padding:1px 7px;font-size:10.5px;">${isExp ? "▴ 收合明細" : `📋 明細 (${openLots.length}筆)`}</button>
                        ${p.market !== "FUTURES" && p.market !== "BOND" ? `<button type="button" class="mini-btn" data-batch-div="${CV.esc(p.symbol)}" style="padding:1px 7px;font-size:10.5px;color:var(--gold);">💵 配息</button>` : ""}
                      </div>` : `
                      <div style="margin-top:2px;">
                        <button type="button" class="mini-btn" data-pos-lots="${p.id}" style="padding:1px 7px;font-size:10.5px;">${isExp ? "▴ 收合" : `📋 明細 (${closedLots.length}筆)`}</button>
                      </div>`}
                  </div>
                  <div style="text-align:right;flex-shrink:0;">
                    <div style="font-weight:800;font-size:13.5px;color:${twd < 0 ? "var(--rose)" : (is3p ? "var(--muted)" : "var(--ink)")};">NT$ ${CV.fmt(twd)}</div>
                    <div class="small-muted">${is3p ? "僅供代管對帳" : (p.currency !== "TWD" ? `${p.currency} ${CV.fmt(nat)}` : (p.market === "FUTURES" ? "浮動損益" : ""))}</div>
                  </div>
                  <button type="button" class="del-btn" data-ep-edit="${p.id}">✏️</button>
                </div>
                ${drawerHtml}
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">尚無持股資料。請至底部「⚙️ 設定」匯入歷史總表！</div>`}
        </div>`;
    } else if (assetsSub === "accounts") {
      const renderAcctRow = a => {
        const effLoan = (a.acct_type === "mortgage" || a.acct_type === "loan")
          ? getEffectiveLoanInfo(a, t.ym, t.nextYm)
          : null;
        const displayBal = effLoan ? effLoan.effectiveBal : Number(a.balance || 0);
        const twd = displayBal * fxRate(a.currency);
        const m = a.meta || {};
        if (editingAcctId === a.id) {
          return `
            <div class="inline-edit" style="margin-bottom:8px;">
              <div class="form-2">
                <div><label class="lbl">名稱</label><input id="eaName" class="inp" type="text" value="${CV.esc(a.name)}" /></div>
                <div><label class="lbl">餘額 (${a.currency})</label><input id="eaBal" class="inp" type="number" step="any" value="${a.balance}" /></div>
              </div>
              <div class="form-2">
                <div><label class="lbl">機構</label><input id="eaInst" class="inp" type="text" value="${CV.esc(a.institution || "")}" /></div>
                <div><label class="lbl">年利率 (例: 0.0218)</label><input id="eaRate" class="inp" type="number" step="0.0001" value="${a.rate || 0}" /></div>
              </div>
              <div class="row-btns">
                <button type="button" class="primary-btn" style="flex:1;" data-ea-save="${a.id}">💾 儲存</button>
                <button type="button" class="ghost-btn" data-ea-cancel>取消</button>
                <button type="button" class="mini-btn" style="color:var(--rose);" data-ea-del="${a.id}">刪除</button>
              </div>
            </div>`;
        }

        let subLine = `${CV.esc(a.institution || "")}`;
        if (a.rate > 0) subLine += `${subLine ? "・" : ""}利率 ${(a.rate * 100).toFixed(2)}%`;
        if (a.currency !== "TWD") subLine += `・${a.currency} ${CV.fmt(a.balance)}`;
        let extraHtml = "";

        if (a.acct_type === "twd_cd") {
          const dLeft = m.maturity_date ? daysBetween(today, m.maturity_date) : null;
          subLine = `${m.start_date || ""} → ${m.maturity_date || ""}・利率 ${(a.rate * 100).toFixed(2)}%${m.expected_interest ? `・預估息 NT$${CV.fmt(m.expected_interest)}` : ""}${dLeft !== null ? ` (${dLeft >= 0 ? `剩${dLeft}天` : "已到期"})` : ""}`;
        } else if (a.acct_type === "fx_cd") {
          const origTwd = Number(m.orig_cost_twd) || 0;
          const liveTwd = (Number(a.balance) + (Number(m.expected_interest) || 0)) * fxRate(a.currency);
          const fxPnl = origTwd > 0 ? liveTwd - origTwd : 0;
          const fxIrr = origTwd > 0 && m.start_date ? computeXirr([{ date: m.start_date, amount: -origTwd }, { date: today, amount: liveTwd }]) : null;
          subLine = `${m.start_date || ""} → ${m.maturity_date || ""}・${a.currency} ${CV.fmt(a.balance)}・利率 ${(a.rate * 100).toFixed(2)}%`;
          if (origTwd > 0) {
            extraHtml = `<div style="font-size:11px;margin-top:2px;color:${fxPnl >= 0 ? "var(--emerald)" : "var(--rose)"};font-weight:700;">原台幣成本 NT$${CV.fmt(origTwd)}・含息匯損益 ${fxPnl >= 0 ? "+" : ""}NT$${CV.fmt(fxPnl)}${fxIrr !== null ? `・台幣XIRR ${fmtPct(fxIrr, 1)}` : ""}</div>`;
          }
        } else if (a.acct_type === "insurance") {
          const cfsNat = calcInsuranceCashflows(m, a.currency, today, a.balance, false);
          const cfsTwd = calcInsuranceCashflows(m, a.currency, today, a.balance, true);
          const natIrr = computeXirr(cfsNat) ?? (Number(m.latest_irr) || null);
          const twdIrr = a.currency !== "TWD" ? computeXirr(cfsTwd) : natIrr;
          const totalPaid = Number(m.total_paid) || 0;
          const sched = Array.isArray(m.schedule) ? m.schedule : [];
          subLine = `投保 ${m.buy_date || ""}・總繳 ${a.currency} ${CV.fmt(totalPaid)}${m.paid_years > 1 ? ` (${m.paid_years}年期)` : ""}${a.currency !== "TWD" ? `・現值 ${a.currency} ${CV.fmt(a.balance)}` : ""}`;
          extraHtml = `
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:3px;">
              ${natIrr !== null ? `<span class="badge ${natIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10px;padding:1px 6px;">${a.currency} IRR ${fmtPct(natIrr, 2)}</span>` : ""}
              ${a.currency !== "TWD" && twdIrr !== null ? `<span class="badge ${twdIrr >= 0 ? "badge-primary" : "badge-rose"}" style="font-size:10px;padding:1px 6px;">台幣實質IRR ${fmtPct(twdIrr, 2)}</span>` : ""}
            </div>
            ${sched.length ? `
              <details style="margin-top:6px;background:var(--surface-soft);padding:6px 8px;border-radius:9px;">
                <summary style="font-size:11.5px;color:var(--primary);">📊 逐年解約金＆IRR明細表（共 ${sched.length} 年）</summary>
                <div style="overflow-x:auto;">
                  <table class="ins-tbl">
                    <thead><tr><th>年度</th><th>解約金(${a.currency})</th><th>約合台幣</th><th>宣告利率</th><th>${a.currency === "TWD" ? "IRR" : "原幣/台幣IRR"}</th></tr></thead>
                    <tbody>
                      ${sched.map(row => {
                        const isCur = row.date && row.date.slice(0, 4) === today.slice(0, 4);
                        const rNat = computeXirr(calcInsuranceCashflows(m, a.currency, row.date, row.value, false)) ?? (Number(row.irr) || null);
                        const rTwd = a.currency !== "TWD" ? computeXirr(calcInsuranceCashflows(m, a.currency, row.date, row.value, true)) : rNat;
                        return `
                          <tr class="${isCur ? "cur-yr" : ""}">
                            <td>Y${row.year} (${(row.date || "").slice(0, 7)})</td>
                            <td>${CV.fmt(row.value)}</td>
                            <td>NT$${CV.fmt(row.value * fxRate(a.currency))}</td>
                            <td>${row.rate ? (row.rate * 100).toFixed(2) + "%" : "—"}</td>
                            <td style="color:${(rTwd ?? rNat ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${a.currency === "TWD" ? fmtPct(rNat, 2) : `${fmtPct(rNat, 1)} / ${fmtPct(rTwd, 1)}`}</td>
                          </tr>`;
                      }).join("")}
                    </tbody>
                  </table>
                </div>
              </details>` : ""}`;
        } else if (DEBT_TYPES.has(a.acct_type) && m.monthly_payment) {
          subLine += `・月繳 NT$${CV.fmt(m.monthly_payment)}${m.due_day ? `（每月${m.due_day}日）` : ""}`;
          const sched = Array.isArray(m.amortization_schedule) ? m.amortization_schedule : [];
          if (sched.length) {
            const curYm = CV.getUi().ym;
            const upcoming = sched.filter(r => r.ym >= curYm);
            const previewRows = upcoming.slice(0, 12);
            const curRow = sched.find(r => r.ym === curYm);
            extraHtml = `
              ${effLoan && effLoan.note ? `<div style="font-size:11px;margin-top:2px;color:${effLoan.deductedPrin > 0 ? "var(--emerald)" : "var(--muted)"};font-weight:700;">🛡️ ${effLoan.note}</div>` : ""}
              ${curRow ? `<div style="font-size:11px;margin-top:2px;color:var(--primary);font-weight:700;">📅 ${curYm}（第 ${curRow.period} 期）：還本 NT$${CV.fmt(curRow.principal)} ＋ 利息 NT$${CV.fmt(curRow.interest)} ＝ NT$${CV.fmt(curRow.payment)}</div>` : ""}
              <details style="margin-top:6px;background:var(--surface-soft);padding:6px 8px;border-radius:9px;">
                <summary style="font-size:11.5px;color:var(--primary);">📋 本息攤還明細表（剩餘 ${upcoming.length} 期／共 ${sched.length} 期・顯示未來 12 期）</summary>
                <div style="overflow-x:auto;">
                  <table class="ins-tbl">
                    <thead><tr><th>期數/月份</th><th>還本</th><th>利息</th><th>月付</th><th>剩餘本金</th></tr></thead>
                    <tbody>
                      ${previewRows.map(r => `
                        <tr class="${r.ym === curYm ? "cur-yr" : ""}">
                          <td>#${r.period} (${r.ym})</td>
                          <td>NT$${CV.fmt(r.principal)}</td>
                          <td style="color:var(--rose);">NT$${CV.fmt(r.interest)}</td>
                          <td><b>NT$${CV.fmt(r.payment)}</b></td>
                          <td>NT$${CV.fmt(r.remaining)}</td>
                        </tr>`).join("")}
                    </tbody>
                  </table>
                </div>
              </details>`;
          }
        }

        const isCdRow = a.acct_type === "twd_cd" || a.acct_type === "fx_cd";
        return `
          <div style="border-bottom:1px solid var(--border);padding:7px 0;">
            <div class="pos-row" style="border-bottom:none;padding:0;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13.5px;">${CV.esc(a.name)}</div>
                <div class="small-muted">${subLine}</div>
              </div>
              <div style="font-weight:800;font-size:13.5px;color:${DEBT_TYPES.has(a.acct_type) ? "var(--rose)" : "var(--ink)"};flex-shrink:0;">NT$ ${CV.fmt(twd)}</div>
              ${isCdRow ? `<button type="button" class="mini-btn" data-cd-settle="${a.id}" style="padding:3px 7px;font-size:11px;color:var(--emerald);" title="標記到期並同步平倉交易配息">✅結清</button>` : ""}
              <button type="button" class="del-btn" data-ea-edit="${a.id}">✏️</button>
            </div>
            ${extraHtml}
          </div>`;
      };

      const staleCdIds = findStaleCdAccountIds();
      const groupsHtml = ACCT_GROUPS.map(g => {
        const allItems = W.accounts.filter(a => g.types.includes(a.acct_type) && !staleCdIds.has(a.id));
        let hiddenZeroCnt = 0;
        const items = allItems.filter(a => {
          if (g.id === "cash" && acctHideZeroCash && Number(a.balance || 0) === 0) { hiddenZeroCnt++; return false; }
          return true;
        });
        let grpSum = allItems.reduce((s, a) => {
          const bal = (a.acct_type === "mortgage" || a.acct_type === "loan")
            ? getEffectiveLoanInfo(a, t.ym, t.nextYm).effectiveBal
            : Number(a.balance || 0);
          return s + bal * fxRate(a.currency);
        }, 0);
        if (g.id === "debt") grpSum += t.unpaidBills;
        const isOpen = !!acctGroupOpen[g.id];
        const totalTxOfType = g.txLink ? W.transactions.filter(x => x.tx_type === g.txLink).length : 0;

        return `
          <div class="acct-grp">
            <button type="button" class="acct-grp-hd" data-agrp-toggle="${g.id}">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                <span style="font-size:15px;">${g.icon}</span>
                <span style="font-weight:800;font-size:13.5px;">${g.title}</span>
                <span class="badge ${g.isDebt ? "badge-rose" : "badge-primary"}" style="font-size:10px;padding:1px 6px;">${allItems.length + (g.id === "debt" ? 2 : 0)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <b style="font-size:13.5px;color:${g.isDebt ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(grpSum)}</b>
                <span style="color:var(--muted);font-size:12px;">${isOpen ? "▴" : "▾"}</span>
              </div>
            </button>
            ${isOpen ? `
              <div class="acct-grp-bd">
                ${items.length ? items.map(renderAcctRow).join("") : `<div class="small-muted" style="padding:10px 0;">尚無項目${hiddenZeroCnt ? `（已隱藏 ${hiddenZeroCnt} 個 $0 帳戶）` : ""}。</div>`}
                ${hiddenZeroCnt > 0 && items.length > 0 ? `<div class="small-muted" style="padding-top:6px;font-size:11px;">已自動隱藏 ${hiddenZeroCnt} 個餘額為 NT$ 0 的活存帳戶。</div>` : ""}
                ${g.id === "debt" ? `
                  <div class="pos-row">
                    <div><div style="font-weight:700;font-size:13.5px;">🧾 ${CV.esc(t.ym)} 尚欠帳單（自動連動）</div><div class="small-muted">來自「💳 信用卡 → 🧾 帳單」</div></div>
                    <div style="font-weight:800;color:var(--rose);">NT$ ${CV.fmt(t.unpaidCurYm)}</div>
                  </div>
                  <div class="pos-row" style="border-bottom:none;padding-bottom:2px;">
                    <div><div style="font-weight:700;font-size:13.5px;">🧾 ${CV.esc(t.nextYm)} 預估／房信貸帳單（自動連動）</div><div class="small-muted">與原版綜覽一致，防低估總負債</div></div>
                    <div style="font-weight:800;color:var(--rose);">NT$ ${CV.fmt(t.unpaidNextYm)}</div>
                  </div>` : ""}
                ${g.txLink && totalTxOfType > 0 ? `
                  <div style="margin-top:8px;text-align:right;">
                    <button type="button" class="mini-btn" data-jump-txtype="${g.txLink}" style="color:var(--primary);">📜 查看全部 ${totalTxOfType} 筆歷史明細＆IRR →</button>
                  </div>` : ""}
              </div>` : ""}
          </div>`;
      }).join("");

      bodyHtml = `
        <div class="card" style="padding:10px 13px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <div style="display:flex;gap:5px;">
              <button type="button" class="mini-btn" id="acctExpandAllBtn">📂 全部展開</button>
              <button type="button" class="mini-btn" id="acctCollapseAllBtn">📁 全部收合</button>
            </div>
            <button id="openAddAcctBtn" type="button" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">➕ 新增帳戶</button>
          </div>
          <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;margin-top:8px;cursor:pointer;">
            <input type="checkbox" id="acctHideZeroChk" ${acctHideZeroCash ? "checked" : ""} /> 隱藏餘額為 $0 的活存帳戶
          </label>
          ${staleCdIds.size > 0 ? `
            <div style="margin-top:8px;background:var(--gold-soft);border:1px solid color-mix(in srgb,var(--gold) 30%,transparent);border-radius:10px;padding:8px 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-size:12px;font-weight:700;">🧹 偵測到 <b>${staleCdIds.size}</b> 筆定存已在「交易配息」平倉，已自動隱藏不計入總資產。</span>
              <button type="button" id="purgeStaleCdBtn" class="mini-btn" style="background:var(--surface);color:var(--rose);font-weight:700;">🗑️ 從資料庫永久清理</button>
            </div>` : ""}
        </div>
        ${groupsHtml}`;
    } else {
      // Transactions + Open/Closed Filter + Full Edit + Bond Coupon + XIRR
      const q = txSearchQ.trim().toLowerCase();
      const nonLedgerTxs = W.transactions.filter(tx => tx.tx_type !== "income" && tx.tx_type !== "expense");
      const openAllCnt = nonLedgerTxs.filter(isTxOpen).length;
      const closedAllCnt = nonLedgerTxs.length - openAllCnt;

      const filteredTx = nonLedgerTxs.filter(tx => {
        if (txStatusFilter === "open" && !isTxOpen(tx)) return false;
        if (txStatusFilter === "closed" && isTxOpen(tx)) return false;
        if (txTypeFilter !== "all" && tx.tx_type !== txTypeFilter) return false;
        if (q && !`${tx.symbol} ${tx.name} ${tx.broker} ${tx.tx_date} ${tx.sell_date || ""} ${tx.note || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });

      let aggCostTwd = 0, aggPnlTwd = 0;
      const aggCfs = [];
      const rowPack = filteredTx.map(tx => {
        const m = calcTxMetrics(tx);
        if (!isThirdPartyTx(tx)) {
          if (!["dividend", "ipo", "cashflow"].includes(tx.tx_type)) aggCostTwd += m.costTwd;
          aggPnlTwd += m.pnlTwd;
          if (m.cfsTwd && m.cfsTwd.length >= 2) aggCfs.push(...m.cfsTwd);
        }
        return { tx, m };
      });
      const aggXirr = aggCfs.length >= 2 ? computeXirr(aggCfs) : null;

      bodyHtml = `
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:5px;margin-bottom:8px;flex-wrap:wrap;">
            <input id="txSearchInp" class="inp" type="search" value="${CV.esc(txSearchQ)}" placeholder="🔍 搜尋代號/名稱/銀行/年份" style="flex:1;min-width:140px;" />
            <button id="openBatchDivBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 9px;font-size:12px;color:var(--gold);">💵 批次配息</button>
            <button id="openAddTxBtn" type="button" class="primary-btn" style="width:auto;padding:8px 9px;font-size:12px;">➕ 新增</button>
            <button id="openPasteModalBtn2" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 9px;font-size:12px;">📋 貼上</button>
          </div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill ${txStatusFilter === "open" ? "active" : ""}" data-txst="open">🟢 持有中／未到期 (${openAllCnt})</button>
            <button type="button" class="pill ${txStatusFilter === "closed" ? "active" : ""}" data-txst="closed">⚪ 已平倉／已到期 (${closedAllCnt})</button>
            <button type="button" class="pill ${txStatusFilter === "all" ? "active" : ""}" data-txst="all">📋 全部 (${nonLedgerTxs.length})</button>
          </div>
          <div class="pill-bar" style="padding-bottom:0;">
            ${[["all", "全部類型"], ...Object.entries(TX_LABELS).filter(([k]) => !["income", "expense"].includes(k) && (nonLedgerTxs.some(x => x.tx_type === k) || ["us_stock", "tw_stock", "bond", "twd_cd", "fx_cd", "dividend", "cashflow"].includes(k)))].map(([k, v]) => `<button type="button" class="pill sub ${txTypeFilter === k ? "active" : ""}" data-txf="${k}">${v}</button>`).join("")}
          </div>
        </div>

        <div class="card" style="padding:10px 13px;">
          <div class="roi-grid" style="margin:0;">
            <div class="roi-box"><small>篩選筆數 / 成本</small><b>${filteredTx.length} 筆</b><small>NT$${CV.fmt(aggCostTwd)}</small></div>
            <div class="roi-box"><small>合計損益 (台幣)</small><b style="color:${aggPnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${aggPnlTwd >= 0 ? "+" : ""}NT$${CV.fmt(aggPnlTwd)}</b></div>
            <div class="roi-box"><small>篩選組合 XIRR</small><b style="color:${(aggXirr ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtPct(aggXirr, 2)}</b></div>
          </div>
        </div>

        <div class="card">
          <div class="sec-title"><span>📜 逐筆明細（點 ✏️ 可修改・顯示 ${Math.min(txShowLimit, rowPack.length)} / 共 ${rowPack.length} 筆）</span></div>
          ${rowPack.slice(0, txShowLimit).map(({ tx, m }) => {
            const stBadge = m.open
              ? `<span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">持有中</span>`
              : (["dividend", "ipo", "cashflow"].includes(tx.tx_type) ? "" : `<span class="badge" style="background:var(--surface-soft);color:var(--muted);font-size:9.5px;padding:1px 5px;">已平倉</span>`);
            const irrHtml = m.irr !== null
              ? `<div style="font-size:11px;font-weight:800;color:${m.irr >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.irrLabel} ${fmtPct(m.irr, 1)}</div>`
              : (m.simpleRet !== null ? `<div style="font-size:11px;font-weight:700;color:${m.simpleRet >= 0 ? "var(--emerald)" : "var(--rose)"};">單筆 ${fmtPct(m.simpleRet, 1)}</div>` : "");
            const pnlDisp = tx.tx_type === "fx_cd" ? `NT$ ${CV.fmt(m.pnlTwd)}` : `${tx.currency} ${CV.fmt(m.pnlNative)}`;
            const pnlSign = (tx.tx_type === "fx_cd" ? m.pnlTwd : m.pnlNative) >= 0;

            return `
              <div class="pos-row">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    <span>${TX_LABELS[tx.tx_type] || "📝"} ${CV.esc(tx.name || tx.symbol)}</span>
                    ${stBadge}
                    ${isThirdPartyTx(tx) ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">🏷️ 代買不計入</span>` : ""}
                  </div>
                  <div class="small-muted">
                    ${CV.esc(tx.tx_date)}${tx.sell_date && tx.tx_type !== "cashflow" ? " → " + CV.esc(tx.sell_date) : (m.open ? ` → 持有 ${m.days} 天` : "")}・${CV.esc(tx.broker)}${!["twd_cd", "fx_cd", "insurance", "cashflow"].includes(tx.tx_type) ? `・${tx.shares} × ${tx.currency} ${tx.price}` : ""}
                  </div>
                  ${m.accruedInfo ? `<div style="font-size:10.5px;color:var(--primary);font-weight:700;">💧 內含利息 +USD ${CV.fmt(m.accruedInfo.accruedUsd)}（${m.accruedInfo.lastCouponDate.slice(5)}起 ${m.accruedInfo.accruedDays}天）</div>` : ""}
                  ${tx.note ? `<div class="small-muted" style="font-size:10.5px;">${CV.esc(tx.note)}</div>` : ""}
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div style="font-weight:800;font-size:13px;">${tx.currency} ${CV.fmt(tx.amount)}</div>
                  ${(!["dividend", "cashflow"].includes(tx.tx_type) && (m.pnlNative !== 0 || m.pnlTwd !== 0)) ? `<div style="font-size:11px;color:${pnlSign ? "var(--emerald)" : "var(--rose)"};">${m.open ? "未實現" : "損益"} ${pnlSign ? "+" : ""}${pnlDisp}</div>` : ""}
                  ${irrHtml}
                </div>
                <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                  ${tx.tx_type === "bond" && m.open ? `<button type="button" class="mini-btn" data-bond-cpn="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--gold);">💵+息</button>` : ""}
                  ${m.open && Number(tx.shares) > 0 && !["twd_cd", "fx_cd", "insurance"].includes(tx.tx_type) ? `<button type="button" class="mini-btn" data-tx-partial="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="部分平倉拆單">✂️</button>` : ""}
                  <button type="button" class="del-btn" data-tx-edit="${tx.id}">✏️</button>
                </div>
              </div>`;
          }).join("") || `<div class="small-muted" style="text-align:center;padding:14px;">尚無符合條件的紀錄。</div>`}
          ${rowPack.length > txShowLimit ? `<button type="button" class="ghost-btn" id="txLoadMoreBtn" style="width:100%;margin-top:8px;">顯示更多（尚有 ${rowPack.length - txShowLimit} 筆）</button>` : ""}
        </div>`;
    }

    mount.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-tile"><small>💎 總淨資產</small><b style="color:var(--primary);">NT$ ${CV.fmt(t.netWorth)}</b></div>
        <div class="kpi-tile"><small>📈 投資總市值（含保證金）</small><b style="color:var(--emerald);">NT$ ${CV.fmt(t.investTotalTwd)}</b></div>
        <div class="kpi-tile"><small>🏦 現金・定存・儲蓄險・福儲</small><b>NT$ ${CV.fmt(t.cashTwd + t.pensionTwd)}</b></div>
        <div class="kpi-tile"><small>📉 總負債（含兩月帳單）</small><b style="color:var(--rose);">NT$ ${CV.fmt(t.totalDebt)}</b></div>
      </div>
      <div class="seg-tabs">
        <button type="button" class="seg-btn ${assetsSub === "positions" ? "active" : ""}" data-asub="positions">📈 持股期貨</button>
        <button type="button" class="seg-btn ${assetsSub === "accounts" ? "active" : ""}" data-asub="accounts">🏦 現金房貸</button>
        <button type="button" class="seg-btn ${assetsSub === "tx" ? "active" : ""}" data-asub="tx">📜 交易配息</button>
      </div>
      ${bodyHtml}
    `;

    mount.querySelectorAll("[data-asub]").forEach(b => b.addEventListener("click", () => { assetsSub = b.dataset.asub; renderAssets(); }));
    const rq = document.getElementById("refreshQuotesBtn"); if (rq) rq.addEventListener("click", refreshLiveQuotes);
    const jcf = document.getElementById("posJumpCfBtn"); if (jcf) jcf.addEventListener("click", () => { pnlSub = "cashflow"; CV.switchTab("pnl"); });
    const pm1 = document.getElementById("openPasteModalBtn"); if (pm1) pm1.addEventListener("click", openPasteModal);
    const pm2 = document.getElementById("openPasteModalBtn2"); if (pm2) pm2.addEventListener("click", openPasteModal);
    mount.querySelectorAll("[data-pm]").forEach(b => b.addEventListener("click", () => { posMarketFilter = b.dataset.pm; renderAssets(); }));
    const hz = document.getElementById("posHideZeroChk"); if (hz) hz.addEventListener("change", () => { posHideZero = hz.checked; renderAssets(); });
    const h3p = document.getElementById("posHide3pChk"); if (h3p) h3p.addEventListener("change", () => { posHideThirdParty = h3p.checked; renderAssets(); });
    const addPosBtn = document.getElementById("openAddPosBtn"); if (addPosBtn) addPosBtn.addEventListener("click", openAddPosModal);
    const addAcctBtn = document.getElementById("openAddAcctBtn"); if (addAcctBtn) addAcctBtn.addEventListener("click", openAddAcctModal);
    const addTxBtn = document.getElementById("openAddTxBtn"); if (addTxBtn) addTxBtn.addEventListener("click", () => openEditTxModal(null));

    mount.querySelectorAll("[data-pos-lots]").forEach(b => b.addEventListener("click", () => {
      const id = b.dataset.posLots;
      if (expandedPosIds.has(id)) expandedPosIds.delete(id); else expandedPosIds.add(id);
      renderAssets();
    }));
    mount.querySelectorAll("[data-pos-closed]").forEach(b => b.addEventListener("click", () => {
      const id = b.dataset.posClosed;
      if (expandedPosClosedIds.has(id)) expandedPosClosedIds.delete(id); else expandedPosClosedIds.add(id);
      renderAssets();
    }));
    mount.querySelectorAll("[data-add-lot-sym]").forEach(b => b.addEventListener("click", () => {
      const mkt = b.dataset.addLotMkt;
      const defType = mkt === "BOND" ? "bond" : (mkt === "FUTURES" ? "tw_futures" : (mkt === "TW" ? "tw_stock" : "us_stock"));
      openEditTxModal({ tx_type: defType, symbol: b.dataset.addLotSym, name: b.dataset.addLotSym, currency: (mkt === "TW" || mkt === "FUTURES") ? "TWD" : "USD", tx_date: CV.localToday() }, true);
    }));
    mount.querySelectorAll("[data-tx-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.txEdit);
      if (tx) openEditTxModal(tx);
    }));
    mount.querySelectorAll("[data-tx-partial]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.txPartial);
      if (tx) openPartialCloseModal(tx);
    }));
    mount.querySelectorAll("[data-batch-div]").forEach(b => b.addEventListener("click", () => {
      openBatchDivModal(b.dataset.batchDiv);
    }));
    const obd = document.getElementById("openBatchDivBtn");
    if (obd) obd.addEventListener("click", () => openBatchDivModal(""));
    mount.querySelectorAll("[data-bond-cpn]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.bondCpn);
      if (tx) openBondCouponModal(tx);
    }));

    mount.querySelectorAll("[data-pos-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.posFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderAssets();
    }));
    mount.querySelectorAll("[data-agrp-toggle]").forEach(b => b.addEventListener("click", () => {
      acctGroupOpen[b.dataset.agrpToggle] = !acctGroupOpen[b.dataset.agrpToggle];
      renderAssets();
    }));
    const expAll = document.getElementById("acctExpandAllBtn");
    if (expAll) expAll.addEventListener("click", () => { ACCT_GROUPS.forEach(g => acctGroupOpen[g.id] = true); renderAssets(); });
    const colAll = document.getElementById("acctCollapseAllBtn");
    if (colAll) colAll.addEventListener("click", () => { ACCT_GROUPS.forEach(g => acctGroupOpen[g.id] = false); renderAssets(); });
    const ahz = document.getElementById("acctHideZeroChk");
    if (ahz) ahz.addEventListener("change", () => { acctHideZeroCash = ahz.checked; renderAssets(); });
    const purgeCdBtn = document.getElementById("purgeStaleCdBtn");
    if (purgeCdBtn) purgeCdBtn.addEventListener("click", async () => {
      const ids = Array.from(findStaleCdAccountIds());
      if (!ids.length) return;
      for (const id of ids) await deleteRow("fin_accounts", "accounts", id);
      CV.renderAll();
      CV.toast(`已從資料庫清除 ${ids.length} 筆已平倉定存 ✓`);
    });
    mount.querySelectorAll("[data-cd-settle]").forEach(b => b.addEventListener("click", async () => {
      const a = W.accounts.find(x => x.id === b.dataset.cdSettle);
      if (!a) return;
      const m = a.meta || {};
      const matDate = m.maturity_date || CV.localToday();
      const expInt = Number(m.expected_interest) || 0;
      if (!confirm(`確定結清「${a.name}」並移至已到期紀錄？\n（將從現金房貸移除，並把交易配息標記到期日 ${matDate}、利息 ${a.currency} ${expInt}）`)) return;
      const matchTx = findMatchingCdTxForAccount(a);
      if (matchTx) {
        const divVal = Number(matchTx.dividend) > 0 ? Number(matchTx.dividend) : expInt;
        await upsertRow("fin_transactions", "transactions", Object.assign({}, matchTx, {
          sell_date: matDate,
          dividend: divVal,
          sell_price: Number(matchTx.amount || a.balance) + divVal,
          realized_pnl: divVal
        }));
      }
      await deleteRow("fin_accounts", "accounts", a.id);
      CV.renderAll();
      CV.toast(`已結清「${a.name}」並同步平倉交易配息 ✓`);
    }));
    mount.querySelectorAll("[data-jump-txtype]").forEach(b => b.addEventListener("click", () => {
      txStatusFilter = "all"; txTypeFilter = b.dataset.jumpTxtype; txShowLimit = 100; assetsSub = "tx"; renderAssets();
    }));

    mount.querySelectorAll("[data-ep-edit]").forEach(b => b.addEventListener("click", () => { editingPosId = b.dataset.epEdit; renderAssets(); }));
    mount.querySelectorAll("[data-ep-cancel]").forEach(b => b.addEventListener("click", () => { editingPosId = null; renderAssets(); }));
    mount.querySelectorAll("[data-ep-save]").forEach(b => b.addEventListener("click", async () => {
      const p = W.positions.find(x => x.id === b.dataset.epSave);
      if (!p) return;
      await upsertRow("fin_positions", "positions", Object.assign({}, p, {
        shares: parseFloat(document.getElementById("epShares").value) || 0,
        last_price: parseFloat(document.getElementById("epPrice").value) || 0,
        avg_cost: parseFloat(document.getElementById("epCost").value) || 0,
        quote_symbol: document.getElementById("epQsym").value.trim() || p.symbol,
        manual_price: document.getElementById("epManual").checked
      }));
      editingPosId = null; CV.renderAll(); CV.toast("已更新持股 ✓");
    }));
    mount.querySelectorAll("[data-ep-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此標的？")) return;
      await deleteRow("fin_positions", "positions", b.dataset.epDel);
      editingPosId = null; CV.renderAll(); CV.toast("已刪除標的");
    }));

    mount.querySelectorAll("[data-ea-edit]").forEach(b => b.addEventListener("click", () => { editingAcctId = b.dataset.eaEdit; renderAssets(); }));
    mount.querySelectorAll("[data-quick-acct-bal]").forEach(b => b.addEventListener("click", async () => {
      const a = W.accounts.find(x => x.id === b.dataset.quickAcctBal);
      if (!a) return;
      const ans = prompt(`修改「${a.name}」最新餘額 (${a.currency})：`, String(a.balance || 0));
      if (ans === null) return;
      const val = parseFloat(ans.replace(/,/g, ""));
      if (!Number.isFinite(val)) { CV.toast("請輸入有效數字"); return; }
      await upsertRow("fin_accounts", "accounts", Object.assign({}, a, { balance: val }));
      CV.renderAll();
      CV.toast(`已更新「${a.name}」餘額為 ${a.currency} ${CV.fmt(val)} ✓`);
    }));
    mount.querySelectorAll("[data-ea-cancel]").forEach(b => b.addEventListener("click", () => { editingAcctId = null; renderAssets(); }));
    mount.querySelectorAll("[data-ea-save]").forEach(b => b.addEventListener("click", async () => {
      const a = W.accounts.find(x => x.id === b.dataset.eaSave);
      if (!a) return;
      await upsertRow("fin_accounts", "accounts", Object.assign({}, a, {
        name: document.getElementById("eaName").value.trim() || a.name,
        balance: parseFloat(document.getElementById("eaBal").value) || 0,
        institution: document.getElementById("eaInst").value.trim(),
        rate: parseFloat(document.getElementById("eaRate").value) || 0
      }));
      editingAcctId = null; CV.renderAll(); CV.toast("已更新帳戶 ✓");
    }));
    mount.querySelectorAll("[data-ea-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此帳戶？")) return;
      await deleteRow("fin_accounts", "accounts", b.dataset.eaDel);
      editingAcctId = null; CV.renderAll(); CV.toast("已刪除帳戶");
    }));

    const txS = document.getElementById("txSearchInp");
    if (txS) txS.addEventListener("input", e => { txSearchQ = e.target.value; txShowLimit = 80; renderAssets(); });
    mount.querySelectorAll("[data-txst]").forEach(b => b.addEventListener("click", () => { txStatusFilter = b.dataset.txst; txShowLimit = 80; renderAssets(); }));
    mount.querySelectorAll("[data-txf]").forEach(b => b.addEventListener("click", () => { txTypeFilter = b.dataset.txf; txShowLimit = 80; renderAssets(); }));
    const moreBtn = document.getElementById("txLoadMoreBtn");
    if (moreBtn) moreBtn.addEventListener("click", () => { txShowLimit += 100; renderAssets(); });
  }

  // ---- View 3: Monthly & Annual PnL, Benchmarks, Income/Expense, Cashflow Transfers (#pnlMount) ----
  function snapInvestTwd(s) {
    const fx = Number(s.fx_usd) || 31.5;
    const d = s.details || {};
    const usdSum = d.us_includes_bond_rsu !== false
      ? (Number(s.us_stock_usd) || 0)
      : ((Number(s.us_stock_usd) || 0) + (Number(s.us_bond_usd) || 0) + (Number(s.rsu_usd) || 0));
    return Math.round(usdSum * fx + (Number(s.tw_stock_twd) || 0) + (Number(s.tw_futures_twd) || 0) + (Number(s.pension_twd) || 0));
  }

  function buildSvgChart(snaps, mode) {
    if (!snaps.length) return `<div class="small-muted" style="text-align:center;padding:24px;">匯入歷史總表或建立第一筆月快照後，這裡會自動繪製成長曲線！</div>`;
    const pts = snaps.slice(-36).map(s => {
      let val = 0;
      if (mode === "invest") val = snapInvestTwd(s);
      else if (mode === "pnl") val = Number(s.invest_pnl_twd) || 0;
      else val = Number(s.net_worth) || Number(s.savings_twd) || 0;
      return { ym: s.ym, val, fc: !!s.is_forecast };
    });
    const W_SVG = 480, H_SVG = 155, padL = 10, padR = 10, padT = 16, padB = 22;
    const vals = pts.map(p => p.val);
    let minV = Math.min(...vals, mode === "pnl" ? 0 : Math.min(...vals));
    let maxV = Math.max(...vals, mode === "pnl" ? 0 : Math.max(...vals));
    if (maxV === minV) { maxV += 1; minV -= 1; }
    const xAt = i => padL + (pts.length === 1 ? (W_SVG - padL - padR) / 2 : (i / (pts.length - 1)) * (W_SVG - padL - padR));
    const yAt = v => padT + (1 - (v - minV) / (maxV - minV)) * (H_SVG - padT - padB);

    let shapes = "";
    if (mode === "pnl") {
      const zeroY = yAt(0);
      const bw = Math.max(4, Math.min(14, (W_SVG - padL - padR) / pts.length - 2));
      shapes += `<line x1="${padL}" y1="${zeroY}" x2="${W_SVG - padR}" y2="${zeroY}" stroke="var(--border)" stroke-width="1" />`;
      pts.forEach((p, i) => {
        const x = xAt(i) - bw / 2;
        const y = p.val >= 0 ? yAt(p.val) : zeroY;
        const h = Math.max(1.5, Math.abs(yAt(p.val) - zeroY));
        shapes += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${p.val >= 0 ? "#10B981" : "#EF4444"}" opacity="${p.fc ? "0.45" : "0.88"}"><title>${p.ym}: NT$${CV.fmt(p.val)}</title></rect>`;
      });
    } else {
      const realPts = pts.filter(p => !p.fc);
      const allPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.val).toFixed(1)}`).join(" ");
      const realPath = realPts.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.val).toFixed(1)}`).join(" ");
      if (pts.some(p => p.fc)) shapes += `<path d="${allPath}" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="4 3" />`;
      if (realPts.length > 1) {
        const area = `${realPath} L${xAt(realPts.length - 1).toFixed(1)},${H_SVG - padB} L${xAt(0).toFixed(1)},${H_SVG - padB} Z`;
        shapes += `<path d="${area}" fill="var(--primary)" opacity="0.12" />`;
        shapes += `<path d="${realPath}" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linecap="round" />`;
      }
      const last = pts[pts.length - 1];
      shapes += `<circle cx="${xAt(pts.length - 1).toFixed(1)}" cy="${yAt(last.val).toFixed(1)}" r="4" fill="${last.fc ? "#F59E0B" : "var(--primary)"}" />`;
    }
    const first = pts[0], mid = pts[Math.floor(pts.length / 2)], last = pts[pts.length - 1];
    return `
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);padding:0 4px 4px;">
        <span>最高 ${(maxV / 10000).toFixed(0)}萬</span>
        <span>最新 (${last.ym}${last.fc ? " 預估" : ""})：<b>NT$ ${CV.fmt(last.val)}</b></span>
      </div>
      <svg viewBox="0 0 ${W_SVG} ${H_SVG}" style="width:100%;height:auto;display:block;">
        ${shapes}
        <text x="${padL}" y="${H_SVG - 5}" font-size="10" fill="var(--muted)">${first.ym}</text>
        <text x="${W_SVG / 2}" y="${H_SVG - 5}" text-anchor="middle" font-size="10" fill="var(--muted)">${mid.ym}</text>
        <text x="${W_SVG - padR}" y="${H_SVG - 5}" text-anchor="end" font-size="10" fill="var(--muted)">${last.ym}</text>
      </svg>`;
  }

  function computeAnnualSummaries(sortedReal) {
    const byYear = {};
    sortedReal.forEach((s, idx) => {
      const y = s.ym.slice(0, 4);
      if (y < "2021") return; // 2020-12 is opening baseline
      if (!byYear[y]) {
        byYear[y] = {
          year: y, months: 0,
          usStock: 0, usBond: 0, rsu: 0, twStock: 0, fut: 0, pension: 0,
          investTotal: 0, salary: 0, interest: 0, income: 0, expense: 0, savings: 0,
          bench: {}, usCfs: [], twCfs: []
        };
      }
      const g = byYear[y];
      const d = ensureSnapDetails(s);
      g.months++;
      g.usStock += Number(d.pnl.us_stock_twd) || 0;
      g.usBond += Number(d.pnl.us_bond_twd) || 0;
      g.rsu += Number(d.pnl.rsu_twd) || 0;
      g.twStock += Number(d.pnl.tw_stock_twd) || 0;
      g.fut += Number(d.pnl.tw_futures_twd) || 0;
      g.pension += Number(d.pnl.pension_twd) || 0;
      g.investTotal += Number(s.invest_pnl_twd) || 0;
      g.salary += (Number(d.inc.salary) || 0) + (Number(d.inc.pension_match) || 0) + (Number(d.inc.rsu) || 0);
      g.interest += (Number(d.inc.int_cash) || 0) + (Number(d.inc.int_twd_cd) || 0) + (Number(d.inc.int_fx_cd) || 0) +
                    (Number(d.inc.int_twd_ins) || 0) + (Number(d.inc.int_fx_ins) || 0) + (Number(d.inc.int_card) || 0);
      g.income += Number(s.income_twd) || 0;
      g.expense += Number(s.expense_twd) || 0;
      g.savings += Number(s.savings_twd) || 0;

      // Capture year-start benchmark row (Jan row in Excel holds annual IRR & VOO/QQQM/SOXQ/0050)
      if (d.bench) {
        ["us_irr", "voo", "qqqm", "soxq", "tw_irr", "tw0050", "fut_irr"].forEach(k => {
          if (d.bench[k] !== null && d.bench[k] !== undefined) g.bench[k] = Number(d.bench[k]);
        });
      }

      // Dynamic US & TW annual XIRR from monthly flows
      const prev = idx > 0 ? sortedReal[idx - 1] : null;
      if (g.months === 1 && prev) {
        const pFx = Number(prev.fx_usd) || 31.5;
        if (prev.us_stock_usd > 0) g.usCfs.push({ date: `${y}-01-01`, amount: -(prev.us_stock_usd * pFx) });
        if (prev.tw_stock_twd > 0) g.twCfs.push({ date: `${y}-01-01`, amount: -prev.tw_stock_twd });
      }
      const cfUsTwd = Number(d.cf.us_stock_twd) || ((Number(d.cf.us_stock_usd) || 0) * (Number(s.fx_usd) || 31.5));
      if (Math.abs(cfUsTwd) > 1) g.usCfs.push({ date: s.snap_date || `${s.ym}-28`, amount: -cfUsTwd });
      const cfTw = Number(d.cf.tw_stock_twd) || 0;
      if (Math.abs(cfTw) > 1) g.twCfs.push({ date: s.snap_date || `${s.ym}-28`, amount: -cfTw });
      g._lastSnap = s;
    });

    Object.values(byYear).forEach(g => {
      if (g._lastSnap) {
        const s = g._lastSnap;
        const endDt = s.snap_date || `${s.ym}-28`;
        if (s.us_stock_usd > 0) g.usCfs.push({ date: endDt, amount: s.us_stock_usd * (Number(s.fx_usd) || 31.5) });
        if (s.tw_stock_twd > 0) g.twCfs.push({ date: endDt, amount: s.tw_stock_twd });
      }
      g.dynUsIrr = computeXirr(g.usCfs);
      g.dynTwIrr = computeXirr(g.twCfs);
    });
    return byYear;
  }

  function renderPnl() {
    const mount = document.getElementById("pnlMount");
    if (!mount) return;
    const ym = CV.getUi().ym;
    const sorted = [...W.snapshots].sort((a, b) => a.ym.localeCompare(b.ym));
    const sortedReal = sorted.filter(s => !s.is_forecast);
    const years = [...new Set(sortedReal.map(s => s.ym.slice(0, 4)).filter(y => y >= "2021"))].sort().reverse();
    if (years.length && annualViewYear !== "all" && !years.includes(annualViewYear)) annualViewYear = years[0];
    const annMap = computeAnnualSummaries(sortedReal);

    let bodyHtml = "";
    if (pnlSub === "summary") {
      // Annual Summary + Benchmark Comparison + Monthly List
      const selAnn = annMap[annualViewYear];
      let annCardHtml = "";
      if (years.length) {
        if (annualViewYear === "all") {
          annCardHtml = `
            <div style="overflow-x:auto;">
              <table class="ins-tbl">
                <thead><tr><th>年度</th><th>投資年損益</th><th>年總收入</th><th>年總支出</th><th>年儲蓄</th><th>美股IRR/VOO</th></tr></thead>
                <tbody>
                  ${years.map(y => {
                    const g = annMap[y];
                    const uIrr = g.dynUsIrr ?? g.bench.us_irr ?? null;
                    return `
                      <tr>
                        <td><b>${y}</b></td>
                        <td style="font-weight:800;color:${g.investTotal >= 0 ? "var(--emerald)" : "var(--rose)"};">${g.investTotal >= 0 ? "+" : ""}${fmtWan(g.investTotal)}</td>
                        <td>${fmtWan(g.income)}</td>
                        <td>${fmtWan(g.expense)}</td>
                        <td style="color:${g.savings >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtWan(g.savings)}</td>
                        <td>${fmtPct(uIrr, 1)} / ${fmtPct(g.bench.voo, 1)}</td>
                      </tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>`;
        } else if (selAnn) {
          const usIrrDisp = selAnn.bench.us_irr ?? selAnn.dynUsIrr;
          const twIrrDisp = selAnn.bench.tw_irr ?? selAnn.dynTwIrr;
          const alphaChip = (mine, bm, lbl) => {
            if (bm === null || bm === undefined) return `<div class="bm-card"><small>${lbl}</small><b>—</b></div>`;
            const diff = (mine !== null && mine !== undefined) ? (mine - bm) : null;
            return `
              <div class="bm-card">
                <small>${lbl}</small>
                <b>${fmtPct(bm, 1)}</b>
                ${diff !== null ? `<div style="font-size:10.5px;font-weight:800;color:${diff >= 0 ? "var(--emerald)" : "var(--rose)"};">${diff >= 0 ? "領先" : "落後"} ${fmtPct(diff, 1)}</div>` : ""}
              </div>`;
          };
          annCardHtml = `
            <div class="roi-grid" style="margin-top:6px;">
              <div class="roi-box"><small>${annualViewYear} 投資年總損益</small><b style="color:${selAnn.investTotal >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.investTotal >= 0 ? "+" : ""}${fmtWan(selAnn.investTotal)}</b></div>
              <div class="roi-box"><small>年總收入 / 年支出</small><b>${fmtWan(selAnn.income)}</b><small>支 ${fmtWan(selAnn.expense)}</small></div>
              <div class="roi-box"><small>年總儲蓄(含本金)</small><b style="color:${selAnn.savings >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtWan(selAnn.savings)}</b></div>
            </div>
            <div style="background:var(--surface-soft);border-radius:11px;padding:9px 10px;margin-top:8px;font-size:12px;">
              <div style="font-weight:800;margin-bottom:5px;">📊 ${annualViewYear} 各項投資損益拆解（台幣・動態彙總）</div>
              <div class="form-2" style="margin-bottom:0;gap:5px 10px;">
                <div>🇺🇸 美股：<b style="color:${selAnn.usStock >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.usStock >= 0 ? "+" : ""}${CV.fmt(selAnn.usStock)}</b></div>
                <div>🏦 美債：<b style="color:${selAnn.usBond >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.usBond >= 0 ? "+" : ""}${CV.fmt(selAnn.usBond)}</b></div>
                <div>🎁 RSU：<b style="color:${selAnn.rsu >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.rsu >= 0 ? "+" : ""}${CV.fmt(selAnn.rsu)}</b></div>
                <div>🇹🇼 台股：<b style="color:${selAnn.twStock >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.twStock >= 0 ? "+" : ""}${CV.fmt(selAnn.twStock)}</b></div>
                <div>📉 期貨：<b style="color:${selAnn.fut >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.fut >= 0 ? "+" : ""}${CV.fmt(selAnn.fut)}</b></div>
                <div>🏢 福儲：<b style="color:${selAnn.pension >= 0 ? "var(--emerald)" : "var(--rose)"};">${selAnn.pension >= 0 ? "+" : ""}${CV.fmt(selAnn.pension)}</b></div>
              </div>
              <div class="small-muted" style="margin-top:5px;padding-top:5px;border-top:1px dashed var(--border);">
                💼 年薪資＋RSU：NT$${CV.fmt(selAnn.salary)}｜🪙 利息＆回饋：NT$${CV.fmt(selAnn.interest)}
              </div>
            </div>
            <div style="margin-top:9px;">
              <div style="font-size:12px;font-weight:800;display:flex;justify-content:space-between;">
                <span>🏆 ${annualViewYear} 績效 vs 大盤基準 (Benchmark)</span>
                <span class="small-muted">美股 ${fmtPct(usIrrDisp, 1)}・台股 ${fmtPct(twIrrDisp, 1)}</span>
              </div>
              <div class="bm-grid">
                ${alphaChip(usIrrDisp, selAnn.bench.voo, "🇺🇸 S&P 500 (VOO)")}
                ${alphaChip(usIrrDisp, selAnn.bench.qqqm, "🇺🇸 NASDAQ (QQQM)")}
                ${alphaChip(usIrrDisp, selAnn.bench.soxq, "🇺🇸 費半 SOX (SOXQ)")}
                ${alphaChip(twIrrDisp, selAnn.bench.tw0050, "🇹🇼 台灣50 (0050)")}
              </div>
            </div>`;
        }
      }

      const list = sorted.slice().reverse().filter(s => {
        if (pnlYearFilter === "forecast") return !!s.is_forecast;
        if (pnlYearFilter !== "all" && !s.ym.startsWith(pnlYearFilter)) return false;
        return true;
      });

      bodyHtml = `
        <div class="card">
          <div class="sec-title">
            <span>📆 年度損益與基準總表</span>
            <span class="badge badge-primary">動態連動</span>
          </div>
          <div class="pill-bar" style="padding-bottom:2px;">
            <button type="button" class="pill sub ${annualViewYear === "all" ? "active" : ""}" data-ann-yr="all">歷年總覽</button>
            ${years.map(y => `<button type="button" class="pill sub ${annualViewYear === y ? "active" : ""}" data-ann-yr="${y}">${y}年</button>`).join("")}
          </div>
          ${annCardHtml || `<div class="small-muted" style="padding:10px 0;">匯入歷史總表後自動呈現歷年年度損益與 Benchmark 對比。</div>`}
        </div>

        <div class="card">
          <div class="row-btns" style="margin-top:0;margin-bottom:10px;">
            <button id="openSnapModalBtn" type="button" class="primary-btn" style="flex:1;padding:9px 10px;font-size:13px;">📸 建立／更新本月快照</button>
            <button id="openRsuModalBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:9px 11px;">✨ RSU 預估</button>
          </div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill sub ${pnlChartMode === "invest" ? "active" : ""}" data-pcm="invest">📈 投資總資產</button>
            <button type="button" class="pill sub ${pnlChartMode === "pnl" ? "active" : ""}" data-pcm="pnl">📊 月投資損益</button>
            <button type="button" class="pill sub ${pnlChartMode === "networth" ? "active" : ""}" data-pcm="networth">💎 淨資產／儲蓄</button>
          </div>
          <div class="chart-box">${buildSvgChart(sorted, pnlChartMode)}</div>
        </div>

        <div class="card">
          <div class="sec-title"><span>📅 逐月損益明細（改任一月自動重算隔月）</span><span class="badge badge-primary">${sorted.length} 個月</span></div>
          <div class="pill-bar">
            <button type="button" class="pill sub ${pnlYearFilter === "all" ? "active" : ""}" data-pyf="all">全部年份</button>
            ${sorted.some(s => s.is_forecast) ? `<button type="button" class="pill sub ${pnlYearFilter === "forecast" ? "active" : ""}" data-pyf="forecast">✨ 預估</button>` : ""}
            ${years.map(y => `<button type="button" class="pill sub ${pnlYearFilter === y ? "active" : ""}" data-pyf="${y}">${y}</button>`).join("")}
          </div>
          ${list.length ? list.map(s => {
            const d = ensureSnapDetails(s);
            const invTwd = snapInvestTwd(s);
            const pnl = Number(s.invest_pnl_twd) || 0;
            return `
              <details style="padding:8px 0;border-bottom:1px solid var(--border);">
                <summary style="font-size:13.5px;">
                  <span>
                    <b>${CV.esc(s.ym)}</b>
                    ${s.is_forecast ? `<span class="badge badge-gold" style="font-size:10px;margin-left:4px;">✨ RSU預估</span>` : ""}
                    <span class="small-muted" style="margin-left:6px;">投資 ${(invTwd / 10000).toFixed(0)}萬</span>
                  </span>
                  <span style="font-weight:800;font-size:13px;color:${pnl >= 0 ? "var(--emerald)" : "var(--rose)"};margin-right:6px;">
                    ${pnl >= 0 ? "+" : ""}${CV.fmt(pnl)}
                  </span>
                </summary>
                <div style="margin-top:8px;padding:9px;border-radius:10px;background:var(--surface-soft);font-size:12px;">
                  <div style="font-weight:800;margin-bottom:4px;">📊 各項投資當月損益 (NT$)</div>
                  <div class="form-2" style="margin-bottom:6px;gap:3px 8px;">
                    <div>🇺🇸 美股：<b style="color:${d.pnl.us_stock_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.us_stock_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.us_stock_twd)}</b></div>
                    <div>🏦 美債：<b style="color:${d.pnl.us_bond_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.us_bond_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.us_bond_twd)}</b></div>
                    <div>🎁 RSU：<b style="color:${d.pnl.rsu_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.rsu_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.rsu_twd)}</b></div>
                    <div>🇹🇼 台股：<b style="color:${d.pnl.tw_stock_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.tw_stock_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.tw_stock_twd)}</b></div>
                    <div>📉 期貨：<b style="color:${d.pnl.tw_futures_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.tw_futures_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.tw_futures_twd)}</b></div>
                    <div>🏢 福儲：<b style="color:${d.pnl.pension_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.pension_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.pension_twd)}</b></div>
                  </div>
                  <div style="padding-top:5px;border-top:1px dashed var(--border);" class="form-2">
                    <div>💰 月總收入：NT$${CV.fmt(s.income_twd)}</div>
                    <div>💸 月總支出：NT$${CV.fmt(s.expense_twd)}</div>
                    <div>🏦 月儲蓄(含本金)：NT$${CV.fmt(s.savings_twd)}</div>
                    <div>💱 匯率：USD ${s.fx_usd}</div>
                  </div>
                  <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:7px;">
                    <button type="button" class="mini-btn" style="color:var(--primary);" data-snap-edit="${s.id}">✏️ 編輯此月（自動連動重算）</button>
                    <button type="button" class="mini-btn" style="color:var(--rose);" data-snap-del="${s.id}">✕ 刪除</button>
                  </div>
                </div>
              </details>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:14px;">尚無快照紀錄。</div>`}
        </div>`;
    } else if (pnlSub === "incexp") {
      // Full Monthly Income & Expense Ledger (Linked to Snapshot details.inc / details.exp!)
      const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
      const d = snap ? ensureSnapDetails(snap) : { inc: {}, exp: {} };
      const salTot = (Number(d.inc.salary) || 0) + (Number(d.inc.pension_match) || 0) + (Number(d.inc.rsu) || 0);
      const intTot = (Number(d.inc.int_cash) || 0) + (Number(d.inc.int_twd_cd) || 0) + (Number(d.inc.int_fx_cd) || 0) +
                     (Number(d.inc.int_twd_ins) || 0) + (Number(d.inc.int_fx_ins) || 0) + (Number(d.inc.int_card) || 0);
      const expTot = EXP_CATS.reduce((sum, c) => sum + (Number(d.exp[c.key]) || 0), 0);
      const loanPrin = (Number(d.exp.mortgage_prin) || 0) + (Number(d.exp.loan_prin) || 0);
      const monthLogs = W.transactions
        .filter(tx => (tx.tx_type === "income" || tx.tx_type === "expense") && (tx.tx_date || "").startsWith(ym))
        .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
      const loanSched = getLoanScheduleForMonth(ym);
      const loanAlreadyFilled = loanSched.items.length > 0 &&
        Math.abs((Number(d.exp.mortgage_prin) || 0) - loanSched.mortgage_prin) < 5 &&
        Math.abs((Number(d.exp.mortgage_int) || 0) - loanSched.mortgage_int) < 5 &&
        Math.abs((Number(d.exp.loan_prin) || 0) - loanSched.loan_prin) < 5 &&
        Math.abs((Number(d.exp.loan_int) || 0) - loanSched.loan_int) < 5;

      bodyHtml = `
        <div class="card">
          <div class="sec-title">
            <span>💵 ${CV.esc(ym)} 收支總覽（與月損益表即時連動）</span>
            ${snap ? `<span class="badge badge-emerald">已連動快照</span>` : `<span class="badge badge-gold">記錄後自動建月表</span>`}
          </div>
          <div class="roi-grid">
            <div class="roi-box"><small>薪資＋利息收入</small><b style="color:var(--emerald);">NT$ ${CV.fmt(salTot + intTot)}</b></div>
            <div class="roi-box"><small>本月總支出</small><b style="color:var(--rose);">NT$ ${CV.fmt(expTot)}</b></div>
            <div class="roi-box"><small>不含投資淨儲蓄<br>(含貸款本金)</small><b style="color:var(--primary);">NT$ ${CV.fmt(salTot + intTot - expTot + loanPrin)}</b></div>
          </div>
        </div>

        ${loanSched.items.length ? `
          <div class="card" style="border-left:4px solid var(--primary);">
            <div class="sec-title">
              <span>🏡 ${CV.esc(ym)} 房貸＆信貸本息攤還自動帶入</span>
              ${loanAlreadyFilled ? `<span class="badge badge-emerald">✓ 已帶入本月</span>` : `<span class="badge badge-gold">待帶入</span>`}
            </div>
            ${loanSched.items.map(({ acct, entry, isEstimated }) => `
              <div class="tl-row" style="font-size:12.5px;">
                <span><b>${CV.esc(acct.name)}</b>${entry.period ? ` 第${entry.period}期` : ""}${isEstimated ? " (估算)" : ""}</span>
                <span>還本 <b>NT$${CV.fmt(entry.principal)}</b> ＋ 息 <b style="color:var(--rose);">NT$${CV.fmt(entry.interest)}</b></span>
              </div>`).join("")}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
              <label style="font-size:11.5px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" id="loanSyncBalChk" ${ym === CV.localYm() ? "checked" : ""} /> 同時更新房／信貸剩餘本金餘額
              </label>
              <button id="ieApplyLoanBtn" type="button" class="mini-btn" style="background:var(--primary);color:#fff;border:none;padding:6px 11px;font-weight:700;">⚡ 一鍵帶入 ${CV.esc(ym)} 本金＆利息</button>
            </div>
          </div>` : ""}

        <div class="card">
          <div class="sec-title">
            <span>➕ 記一筆 ${CV.esc(ym)} 收入／支出</span>
            <div style="display:flex;gap:5px;">
              <button type="button" class="pill sub ${ieMode === "expense" ? "active" : ""}" data-iemode="expense">💸 記支出</button>
              <button type="button" class="pill sub ${ieMode === "income" ? "active" : ""}" data-iemode="income">💰 記收入</button>
            </div>
          </div>
          <div class="form-2">
            <div>
              <label class="lbl">${ieMode === "expense" ? "支出分類" : "收入分類"}</label>
              <select id="ieCatSel" class="sel">
                ${(ieMode === "expense" ? EXP_CATS : INC_CATS).map(c => `<option value="${c.key}">${c.label}</option>`).join("")}
              </select>
            </div>
            <div><label class="lbl">日期</label><input id="ieDateInp" class="inp" type="date" value="${ym === CV.localYm() ? CV.localToday() : `${ym}-15`}" /></div>
          </div>
          <div class="fx-bar">
            <span style="font-weight:700;">幣別</span>
            <select id="ieCcySel">
              <option value="TWD">🇹🇼 TWD 台幣</option>
              <option value="USD">🇺🇸 USD 美金</option>
              <option value="AUD">🇦🇺 AUD 澳幣</option>
            </select>
            <span id="ieFxWrap" style="display:none;align-items:center;gap:5px;flex-wrap:wrap;">
              <span>即期買入匯率</span>
              <input id="ieFxInp" type="number" step="0.001" style="width:76px;" value="${fxRate("USD")}" />
              <span id="ieTwdPrev" style="font-weight:800;color:var(--primary);"></span>
            </span>
          </div>
          <div class="form-2">
            <div><label class="lbl" id="ieAmtLbl">金額 (TWD) *</label><input id="ieAmtInp" class="inp" type="number" step="any" inputmode="decimal" placeholder="例：15000" /></div>
            <div><label class="lbl">備註說明</label><input id="ieNoteInp" class="inp" type="text" placeholder="例：RSU 24股、日本機票、王道定存息" /></div>
          </div>
          <button id="ieSaveBtn" type="button" class="primary-btn">✅ 記帳並即時更新 ${CV.esc(ym)} 月損益表</button>
        </div>

        <div class="card">
          <div class="sec-title"><span>📋 ${CV.esc(ym)} 各分類收支明細</span>${snap ? `<button type="button" class="mini-btn" data-snap-edit="${snap.id}">✏️ 批次調整本月欄位</button>` : ""}</div>
          <div style="font-size:12px;font-weight:800;color:var(--emerald);margin-bottom:4px;">💰 收入細項（合計 NT$${CV.fmt(salTot + intTot)}）</div>
          ${INC_CATS.filter(c => Number(d.inc[c.key]) > 0).map(c => `
            <div class="tl-row"><span>${c.label}</span><b style="color:var(--emerald);">+NT$ ${CV.fmt(d.inc[c.key])}</b></div>
          `).join("") || `<div class="small-muted" style="margin-bottom:6px;">尚無收入紀錄。</div>`}
          <div style="font-size:12px;font-weight:800;color:var(--rose);margin:10px 0 4px;">💸 支出細項（合計 NT$${CV.fmt(expTot)}）</div>
          ${EXP_CATS.filter(c => Number(d.exp[c.key]) > 0).map(c => `
            <div class="tl-row"><span>${c.label}</span><b style="color:var(--rose);">-NT$ ${CV.fmt(d.exp[c.key])}</b></div>
          `).join("") || `<div class="small-muted">尚無支出紀錄。</div>`}
        </div>

        ${monthLogs.length ? `
          <div class="card">
            <div class="sec-title"><span>🧾 ${CV.esc(ym)} 逐筆記帳紀錄 (${monthLogs.length} 筆)</span></div>
            ${monthLogs.map(tx => `
              <div class="pos-row">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;">${CV.esc(tx.name)}</div>
                  <div class="small-muted">${CV.esc(tx.tx_date)}${tx.note ? "・" + CV.esc(tx.note) : ""}</div>
                </div>
                <b style="color:${tx.tx_type === "income" ? "var(--emerald)" : "var(--rose)"};">${tx.tx_type === "income" ? "+" : "-"}NT$ ${CV.fmt(tx.amount)}</b>
                <button type="button" class="del-btn" data-ie-del="${tx.id}">✕</button>
              </div>`).join("")}
          </div>` : ""}`;
    } else {
      // Cashflow & Cross-Bucket Transfers (Point 6!)
      const cfList = W.transactions
        .filter(tx => tx.tx_type === "cashflow" && (cfBucketFilter === "all" || tx.symbol === cfBucketFilter || (tx.meta && tx.meta.bucket === cfBucketFilter)))
        .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));

      bodyHtml = `
        <div class="card">
          <div class="sec-title">
            <span>💸 資金調度／現金流入＆流出</span>
            <div style="display:flex;gap:5px;">
              <button type="button" class="pill sub ${cfMode === "transfer" ? "active" : ""}" data-cfmode="transfer">🔁 跨桶互轉</button>
              <button type="button" class="pill sub ${cfMode === "single" ? "active" : ""}" data-cfmode="single">➕ 單邊入出金</button>
            </div>
          </div>
          <div class="small-muted" style="margin-bottom:8px;">
            ${cfMode === "transfer"
              ? "例：把<b>美債配息轉去買美股</b> → 自動同時記一筆「美債流出 (−)」＋「美股流入 (+)」，並即時重算當月兩個項目的損益！"
              : "例：銀行匯款入金美股、期貨出金回活存，寫入後自動更新對應月份的現金流量並重算損益！"}
          </div>
          ${cfMode === "transfer" ? `
            <div class="form-2">
              <div><label class="lbl">轉出項目（記流出 −）</label><select id="cfFromBucket" class="sel">${Object.entries(CF_BUCKETS).map(([k, v]) => `<option value="${k}" ${k === "us_bond" ? "selected" : ""}>${v.label} (${v.ccy})</option>`).join("")}</select></div>
              <div><label class="lbl">轉入項目（記流入 ＋）</label><select id="cfToBucket" class="sel">${Object.entries(CF_BUCKETS).map(([k, v]) => `<option value="${k}" ${k === "us_stock" ? "selected" : ""}>${v.label} (${v.ccy})</option>`).join("")}</select></div>
            </div>
          ` : `
            <div class="form-2">
              <div><label class="lbl">所屬投資項目</label><select id="cfSingleBucket" class="sel">${Object.entries(CF_BUCKETS).map(([k, v]) => `<option value="${k}">${v.label} (${v.ccy})</option>`).join("")}</select></div>
              <div><label class="lbl">流向</label><select id="cfSingleDir" class="sel"><option value="in">➕ 現金流入（入金）</option><option value="out">➖ 現金流出（出金／轉出）</option></select></div>
            </div>
          `}
          <div class="form-2">
            <div><label class="lbl">日期</label><input id="cfDateInp" class="inp" type="date" value="${CV.localToday()}" /></div>
            <div><label class="lbl" id="cfAmtLbl">金額（原幣 USD/TWD）*</label><input id="cfAmtInp" class="inp" type="number" step="any" placeholder="例：1742.5" /></div>
          </div>
          <div class="form-2">
            <div>
              <label class="lbl">USD 匯率（預帶台銀即期買入・可改）</label>
              <input id="cfFxInp" class="inp" type="number" step="0.001" value="${fxRate("USD")}" />
            </div>
            <div><label class="lbl">等值台幣（自動依匯率算・可手改）</label><input id="cfTwdInp" class="inp" type="number" step="any" placeholder="自動換算" /></div>
          </div>
          <div style="margin-bottom:8px;">
            <label class="lbl">備註</label><input id="cfNoteInp" class="inp" type="text" placeholder="例：銀行匯款買美股、美債配息轉買QQQ、期貨入金" />
          </div>
          <button id="cfSaveBtn" type="button" class="primary-btn">✅ 記錄現金流並自動重算當月損益</button>
        </div>

        <div class="card">
          <div class="sec-title"><span>📜 歷史現金流紀錄（共 ${cfList.length} 筆）</span></div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill sub ${cfBucketFilter === "all" ? "active" : ""}" data-cfbf="all">全部</button>
            ${Object.entries(CF_BUCKETS).map(([k, v]) => `<button type="button" class="pill sub ${cfBucketFilter === k ? "active" : ""}" data-cfbf="${k}">${v.label}</button>`).join("")}
          </div>
          ${cfList.slice(0, 60).map(tx => {
            const amt = Number(tx.amount) || 0;
            return `
              <div class="pos-row">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;">${CV.esc(tx.name)}</div>
                  <div class="small-muted">${CV.esc(tx.tx_date)}・${CV.esc(tx.broker || "")}${tx.meta && tx.meta.twd_amount && tx.currency !== "TWD" ? `・NT$${CV.fmt(tx.meta.twd_amount)}` : ""}</div>
                </div>
                <b style="color:${amt >= 0 ? "var(--emerald)" : "var(--rose)"};">${amt >= 0 ? "+" : ""}${tx.currency} ${CV.fmt(amt)}</b>
                <button type="button" class="del-btn" data-cf-edit="${tx.id}">✏️</button>
                <button type="button" class="del-btn" data-cf-del="${tx.id}">✕</button>
              </div>`;
          }).join("") || `<div class="small-muted" style="text-align:center;padding:12px;">尚無現金流紀錄。</div>`}
        </div>`;
    }

    mount.innerHTML = `
      <div class="seg-tabs">
        <button type="button" class="seg-btn ${pnlSub === "summary" ? "active" : ""}" data-psub="summary">📊 損益與基準</button>
        <button type="button" class="seg-btn ${pnlSub === "incexp" ? "active" : ""}" data-psub="incexp">💵 收支記帳</button>
        <button type="button" class="seg-btn ${pnlSub === "cashflow" ? "active" : ""}" data-psub="cashflow">💸 資金調度</button>
      </div>
      ${bodyHtml}
    `;

    mount.querySelectorAll("[data-psub]").forEach(b => b.addEventListener("click", () => { pnlSub = b.dataset.psub; renderPnl(); }));
    mount.querySelectorAll("[data-ann-yr]").forEach(b => b.addEventListener("click", () => { annualViewYear = b.dataset.annYr; renderPnl(); }));
    const osBtn = document.getElementById("openSnapModalBtn"); if (osBtn) osBtn.addEventListener("click", openSnapshotModal);
    const orBtn = document.getElementById("openRsuModalBtn"); if (orBtn) orBtn.addEventListener("click", openRsuModal);
    mount.querySelectorAll("[data-pcm]").forEach(b => b.addEventListener("click", () => { pnlChartMode = b.dataset.pcm; renderPnl(); }));
    mount.querySelectorAll("[data-pyf]").forEach(b => b.addEventListener("click", () => { pnlYearFilter = b.dataset.pyf; renderPnl(); }));
    mount.querySelectorAll("[data-snap-edit]").forEach(b => b.addEventListener("click", () => {
      const s = W.snapshots.find(x => x.id === b.dataset.snapEdit);
      if (s) openEditSnapModal(s);
    }));
    mount.querySelectorAll("[data-snap-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆月快照？")) return;
      await deleteRow("fin_monthly_snapshots", "snapshots", b.dataset.snapDel);
      CV.renderAll(); CV.toast("已刪除快照");
    }));

    // Auto-fill Monthly Mortgage & Loan Principal/Interest from Amortization Schedule!
    const applyLoanBtn = document.getElementById("ieApplyLoanBtn");
    if (applyLoanBtn) applyLoanBtn.addEventListener("click", async () => {
      const sched = getLoanScheduleForMonth(ym);
      if (!sched.items.length) return;
      let snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
      if (!snap) {
        const t = computeTotals();
        snap = {
          id: CV.uuid(), ym, snap_date: `${ym}-28`, is_forecast: false, fx_usd: fxRate("USD"),
          net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
          liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
          total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
          us_stock_usd: Math.round(t.usStockUsd + t.usBondUsd), us_bond_usd: Math.round(t.usBondUsd), rsu_usd: 0,
          tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
          pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0, income_twd: 0, expense_twd: 0, savings_twd: 0, details: {}
        };
        await upsertRow("fin_monthly_snapshots", "snapshots", snap, "owner_id,ym");
      }
      const d = ensureSnapDetails(snap);
      if (sched.mortgage_prin > 0) d.exp.mortgage_prin = sched.mortgage_prin;
      if (sched.mortgage_int > 0) d.exp.mortgage_int = sched.mortgage_int;
      if (sched.loan_prin > 0) d.exp.loan_prin = sched.loan_prin;
      if (sched.loan_int > 0) d.exp.loan_int = sched.loan_int;

      const syncBal = document.getElementById("loanSyncBalChk") && document.getElementById("loanSyncBalChk").checked;
      if (syncBal) {
        const nextYm = nextYmOf(ym);
        for (const { acct, entry } of sched.items) {
          // 若次月帳單已把該筆房／信貸計入近兩期卡費，剩餘本金應同步至「扣完次月本金後」的餘額，避免重複計負債！
          const fullSched = Array.isArray(acct.meta && acct.meta.amortization_schedule) ? acct.meta.amortization_schedule : [];
          const nextEntry = hasUnpaidLoanBillInMonth(nextYm, acct.acct_type) ? fullSched.find(r => r.ym === nextYm) : null;
          const targetRem = nextEntry && Number(nextEntry.remaining) > 0 ? Number(nextEntry.remaining) : Number(entry.remaining);
          if (targetRem > 0) {
            await upsertRow("fin_accounts", "accounts", Object.assign({}, acct, { balance: targetRem }));
          }
        }
      }
      await recalcAllSnapshots(true, new Set([ym]));
      CV.renderAll();
      CV.toast(`已自動帶入 ${ym} 房／信貸本金＆利息（合計 NT$${CV.fmt(sched.total_payment)}）✓`);
    });

    // Income / Expense Handlers (With USD/AUD + Editable FX!)
    mount.querySelectorAll("[data-iemode]").forEach(b => b.addEventListener("click", () => { ieMode = b.dataset.iemode; renderPnl(); }));
    const ieCatSel = document.getElementById("ieCatSel");
    const ieCcySel = document.getElementById("ieCcySel");
    const ieFxWrap = document.getElementById("ieFxWrap");
    const ieFxInp = document.getElementById("ieFxInp");
    const ieAmtInp = document.getElementById("ieAmtInp");
    const ieAmtLbl = document.getElementById("ieAmtLbl");
    const ieTwdPrev = document.getElementById("ieTwdPrev");
    function syncIeFxUi() {
      if (!ieCcySel) return;
      const ccy = ieCcySel.value;
      const isFx = ccy !== "TWD";
      if (ieFxWrap) ieFxWrap.style.display = isFx ? "inline-flex" : "none";
      if (ieAmtLbl) ieAmtLbl.textContent = `金額 (${ccy}) *`;
      if (isFx && ieTwdPrev) {
        const a = parseFloat(ieAmtInp.value) || 0;
        const r = parseFloat(ieFxInp.value) || fxRate(ccy);
        ieTwdPrev.textContent = a > 0 ? `≈ NT$ ${CV.fmt(Math.round(a * r))}` : "";
      }
    }
    if (ieCatSel) ieCatSel.addEventListener("change", () => {
      const k = ieCatSel.value;
      if (k === "rsu" || k === "int_fx_cd" || k === "int_fx_ins") {
        ieCcySel.value = "USD";
        ieFxInp.value = fxRate("USD");
      } else {
        ieCcySel.value = "TWD";
      }
      syncIeFxUi();
    });
    if (ieCcySel) ieCcySel.addEventListener("change", () => {
      if (ieCcySel.value !== "TWD") ieFxInp.value = fxRate(ieCcySel.value);
      syncIeFxUi();
    });
    if (ieAmtInp) ieAmtInp.addEventListener("input", syncIeFxUi);
    if (ieFxInp) ieFxInp.addEventListener("input", syncIeFxUi);

    const ieSave = document.getElementById("ieSaveBtn");
    if (ieSave) ieSave.addEventListener("click", async () => {
      const catKey = document.getElementById("ieCatSel").value;
      const dt = document.getElementById("ieDateInp").value || CV.localToday();
      const ccy = ieCcySel ? ieCcySel.value : "TWD";
      const rawAmt = parseFloat(document.getElementById("ieAmtInp").value) || 0;
      const fxUsed = ccy === "TWD" ? 1 : (parseFloat(ieFxInp.value) || fxRate(ccy));
      const amtTwd = Math.round(rawAmt * fxUsed);
      const note = document.getElementById("ieNoteInp").value.trim();
      if (rawAmt <= 0) { CV.toast("請輸入大於 0 的金額"); return; }
      const catObj = (ieMode === "expense" ? EXP_CATS : INC_CATS).find(c => c.key === catKey) || { label: catKey };
      const targetYm = dt.slice(0, 7);
      const fxNote = ccy !== "TWD" ? `${ccy} ${CV.fmt(rawAmt)} × ${fxUsed}${note ? "・" + note : ""}` : note;

      await upsertRow("fin_transactions", "transactions", {
        tx_type: ieMode, tx_date: dt, sell_date: dt, symbol: catKey,
        name: catObj.label, broker: targetYm, currency: "TWD",
        shares: 1, price: amtTwd, sell_price: 0, amount: amtTwd, realized_pnl: 0, dividend: 0,
        dedup_key: `${ieMode}|${dt}|${catKey}|${amtTwd}|${Date.now()}`, note: fxNote,
        meta: { cat: catKey, orig_ccy: ccy, orig_amt: rawAmt, fx_rate: fxUsed }
      });

      let snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
      if (!snap) {
        const t = computeTotals();
        snap = {
          id: CV.uuid(), ym: targetYm, snap_date: `${targetYm}-28`, is_forecast: false, fx_usd: ccy === "USD" ? fxUsed : fxRate("USD"),
          net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
          liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
          total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
          us_stock_usd: Math.round(t.usStockUsd + t.usBondUsd), us_bond_usd: Math.round(t.usBondUsd), rsu_usd: 0,
          tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
          pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0, income_twd: 0, expense_twd: 0, savings_twd: 0, details: {}
        };
        await upsertRow("fin_monthly_snapshots", "snapshots", snap, "owner_id,ym");
      }
      const d = ensureSnapDetails(snap);
      if (ieMode === "income") {
        d.inc[catKey] = Math.round((Number(d.inc[catKey]) || 0) + amtTwd);
        if (catKey === "rsu" && ccy === "USD") {
          d.cf.rsu_usd = Number(((Number(d.cf.rsu_usd) || 0) + rawAmt).toFixed(2));
        }
      } else {
        d.exp[catKey] = Math.round((Number(d.exp[catKey]) || 0) + amtTwd);
      }
      await recalcAllSnapshots(true, new Set([targetYm]));
      CV.renderAll();
      CV.toast(`已記錄 ${catObj.label} NT$${CV.fmt(amtTwd)} 並更新 ${targetYm} 月損益 ✓`);
    });

    mount.querySelectorAll("[data-ie-del]").forEach(b => b.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === b.dataset.ieDel);
      if (!tx || !confirm("確定刪除此筆收支並扣回該月統計？")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
      if (snap) {
        const d = ensureSnapDetails(snap);
        const k = tx.symbol;
        if (tx.tx_type === "income") d.inc[k] = Math.max(0, Math.round((Number(d.inc[k]) || 0) - Number(tx.amount)));
        else d.exp[k] = Math.max(0, Math.round((Number(d.exp[k]) || 0) - Number(tx.amount)));
      }
      await deleteRow("fin_transactions", "transactions", tx.id);
      if (snap) await recalcAllSnapshots(true, new Set([targetYm]));
      CV.renderAll(); CV.toast("已刪除並重算 ✓");
    }));

    // Cashflow Transfer Handlers (With Live USD × Editable FX Auto-Conversion!)
    mount.querySelectorAll("[data-cfmode]").forEach(b => b.addEventListener("click", () => { cfMode = b.dataset.cfmode; renderPnl(); }));
    mount.querySelectorAll("[data-cfbf]").forEach(b => b.addEventListener("click", () => { cfBucketFilter = b.dataset.cfbf; renderPnl(); }));
    const cfAmtInp = document.getElementById("cfAmtInp");
    const cfFxInp = document.getElementById("cfFxInp");
    const cfTwdInp = document.getElementById("cfTwdInp");
    function autoCalcCfTwd() {
      if (!cfAmtInp || !cfTwdInp) return;
      const a = Math.abs(parseFloat(cfAmtInp.value) || 0);
      const fx = parseFloat(cfFxInp && cfFxInp.value) || fxRate("USD");
      const srcKey = cfMode === "transfer"
        ? (document.getElementById("cfFromBucket") && document.getElementById("cfFromBucket").value)
        : (document.getElementById("cfSingleBucket") && document.getElementById("cfSingleBucket").value);
      const ccy = (CF_BUCKETS[srcKey] && CF_BUCKETS[srcKey].ccy) || "USD";
      const lbl = document.getElementById("cfAmtLbl");
      if (lbl) lbl.textContent = `金額 (${ccy}) *`;
      if (a > 0) cfTwdInp.value = ccy === "USD" ? Math.round(a * fx) : Math.round(a);
    }
    if (cfAmtInp) cfAmtInp.addEventListener("input", autoCalcCfTwd);
    if (cfFxInp) cfFxInp.addEventListener("input", autoCalcCfTwd);
    const cfFromEl = document.getElementById("cfFromBucket"); if (cfFromEl) cfFromEl.addEventListener("change", autoCalcCfTwd);
    const cfSingleEl = document.getElementById("cfSingleBucket"); if (cfSingleEl) cfSingleEl.addEventListener("change", autoCalcCfTwd);

    const cfSave = document.getElementById("cfSaveBtn");
    if (cfSave) cfSave.addEventListener("click", async () => {
      const dt = document.getElementById("cfDateInp").value || CV.localToday();
      const amt = Math.abs(parseFloat(document.getElementById("cfAmtInp").value) || 0);
      const fx = parseFloat(cfFxInp && cfFxInp.value) || fxRate("USD");
      const twdOverride = parseFloat(document.getElementById("cfTwdInp").value) || 0;
      const note = document.getElementById("cfNoteInp").value.trim();
      if (amt <= 0) { CV.toast("請輸入金額"); return; }
      const targetYm = dt.slice(0, 7);

      if (cfMode === "transfer") {
        const fromB = document.getElementById("cfFromBucket").value;
        const toB = document.getElementById("cfToBucket").value;
        if (fromB === toB) { CV.toast("轉出與轉入項目不可相同"); return; }
        const fMeta = CF_BUCKETS[fromB], tMeta = CF_BUCKETS[toB];
        const outTwd = fMeta.ccy === "USD" ? (twdOverride || Math.round(amt * fx)) : amt;
        const inAmt = tMeta.ccy === fMeta.ccy ? amt : (tMeta.ccy === "USD" ? Number((outTwd / fx).toFixed(2)) : outTwd);

        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: fromB,
          name: `${fMeta.label} 轉出 → ${tMeta.label}`, broker: note || "跨桶調度", currency: fMeta.ccy,
          shares: 1, price: -amt, sell_price: 0, amount: -amt, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|${fromB}|${dt}|-${amt}|${Date.now()}`, note, meta: { bucket: fromB, twd_amount: -outTwd, fx_rate: fx, direction: "out" }
        });
        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: toB,
          name: `${tMeta.label} 轉入 ← ${fMeta.label}`, broker: note || "跨桶調度", currency: tMeta.ccy,
          shares: 1, price: inAmt, sell_price: 0, amount: inAmt, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|${toB}|${dt}|+${inAmt}|${Date.now() + 1}`, note, meta: { bucket: toB, twd_amount: outTwd, fx_rate: fx, direction: "in" }
        });
        await applyCashflowToSnapshot(targetYm, fromB, -amt, -outTwd);
        await applyCashflowToSnapshot(targetYm, toB, inAmt, outTwd);
        CV.renderAll();
        CV.toast(`已完成雙邊調度並重算 ${targetYm} 損益 ✓`);
      } else {
        const b = document.getElementById("cfSingleBucket").value;
        const dir = document.getElementById("cfSingleDir").value;
        const signed = dir === "out" ? -amt : amt;
        const bMeta = CF_BUCKETS[b];
        const twd = bMeta.ccy === "USD" ? (twdOverride ? (dir === "out" ? -Math.abs(twdOverride) : Math.abs(twdOverride)) : Math.round(signed * fx)) : signed;
        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: b,
          name: `${bMeta.label} ${dir === "in" ? "入金" : "出金"}`, broker: note || "資金調度", currency: bMeta.ccy,
          shares: 1, price: signed, sell_price: 0, amount: signed, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|${b}|${dt}|${signed}|${Date.now()}`, note, meta: { bucket: b, twd_amount: twd, fx_rate: fx, direction: dir }
        });
        await applyCashflowToSnapshot(targetYm, b, signed, twd);
        CV.renderAll();
        CV.toast(`已記錄現金流並重算 ${targetYm} 損益 ✓`);
      }
    });

    mount.querySelectorAll("[data-cf-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cfEdit);
      if (tx) openEditTxModal(tx);
    }));

    mount.querySelectorAll("[data-cf-del]").forEach(b => b.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cfDel);
      if (!tx || !confirm("確定刪除此筆現金流並重算對應月份損益？")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const bucket = (tx.meta && tx.meta.bucket) || tx.symbol;
      const twd = (tx.meta && Number(tx.meta.twd_amount)) || 0;
      await deleteRow("fin_transactions", "transactions", tx.id);
      await applyCashflowToSnapshot(targetYm, bucket, -(Number(tx.amount) || 0), -twd);
      CV.renderAll(); CV.toast("已刪除並重算損益 ✓");
    }));
  }

  // ---- View 4 Sub-Tab 3: Monthly Credit Card & Loan Bills (#walletBillsPanel) ----
  function renderBillsPanel() {
    const box = document.getElementById("walletBillsPanel");
    if (!box) return;
    const ym = CV.getUi().ym;
    const list = W.bills.filter(b => b.ym === ym).sort((a, b) => (a.due_date || "").localeCompare(b.due_date || "") || (a.sort_order - b.sort_order));
    const totAmt = list.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const totPaid = list.reduce((s, b) => s + (Number(b.paid_amount) || 0) + (Number(b.prepaid_amount) || 0), 0);
    const totUnpaid = list.reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);

    box.innerHTML = `
      <div class="card">
        <div class="sec-title">
          <span>🧾 ${CV.esc(ym)} 月帳單總表</span>
          <span class="badge ${totUnpaid > 0 ? "badge-rose" : "badge-emerald"}">${totUnpaid > 0 ? `尚欠 NT$${CV.fmt(totUnpaid)}` : "已全數繳清 ✓"}</span>
        </div>
        <div class="roi-grid">
          <div class="roi-box"><small>本月應繳</small><b>NT$ ${CV.fmt(totAmt)}</b></div>
          <div class="roi-box"><small>已繳／溢繳</small><b style="color:var(--emerald);">NT$ ${CV.fmt(totPaid)}</b></div>
          <div class="roi-box"><small>尚欠（入負債）</small><b style="color:${totUnpaid > 0 ? "var(--rose)" : "var(--emerald)"};">NT$ ${CV.fmt(totUnpaid)}</b></div>
        </div>
        <div class="row-btns">
          <button id="openAddBillBtn" type="button" class="ghost-btn">➕ 新增本月帳單</button>
          <button id="clonePrevBillsBtn" type="button" class="ghost-btn">📋 複製上月帳單清單</button>
        </div>
      </div>

      <div class="card">
        ${list.length ? list.map(b => {
          const isPaid = Number(b.unpaid_amount) <= 0;
          if (editingBillId === b.id) {
            return `
              <div class="inline-edit" style="margin-bottom:8px;">
                <div class="form-2">
                  <div><label class="lbl">銀行</label><input id="ebillBank" class="inp" type="text" value="${CV.esc(b.bank)}" /></div>
                  <div><label class="lbl">卡片／項目</label><input id="ebillCard" class="inp" type="text" value="${CV.esc(b.card_name)}" /></div>
                </div>
                <div class="form-2">
                  <div><label class="lbl">帳單金額</label><input id="ebillAmt" class="inp" type="number" value="${b.amount}" /></div>
                  <div><label class="lbl">已繳金額</label><input id="ebillPaid" class="inp" type="number" value="${b.paid_amount}" /></div>
                </div>
                <div class="form-2">
                  <div><label class="lbl">截止日</label><input id="ebillDue" class="inp" type="date" value="${CV.esc(b.due_date || "")}" /></div>
                  <div><label class="lbl">備註</label><input id="ebillNote" class="inp" type="text" value="${CV.esc(b.note || "")}" /></div>
                </div>
                <div class="row-btns">
                  <button type="button" class="primary-btn" style="flex:1;" data-ebill-save="${b.id}">💾 儲存</button>
                  <button type="button" class="ghost-btn" data-ebill-cancel>取消</button>
                  <button type="button" class="mini-btn" style="color:var(--rose);" data-ebill-del="${b.id}">刪除</button>
                </div>
              </div>`;
          }
          return `
            <div class="pos-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13.5px;${isPaid && b.amount > 0 ? "text-decoration:line-through;color:var(--muted);" : ""}">
                  ${CV.esc(b.bank)} ${CV.esc(b.card_name)}
                  ${b.autopay ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自扣</span>` : ""}
                </div>
                <div class="small-muted">${b.due_date ? `截止 ${b.due_date.slice(5)}` : ""}${b.statement_date ? `・結帳 ${b.statement_date.slice(5)}` : ""}${b.unpaid_amount > 0 ? `・<b style="color:var(--rose);">尚欠 $${CV.fmt(b.unpaid_amount)}</b>` : ""}</div>
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                <b style="font-size:13.5px;">$${CV.fmt(b.amount)}</b>
                ${b.amount > 0 ? `<button type="button" class="mini-btn" data-bill-toggle="${b.id}" style="color:${isPaid ? "var(--muted)" : "var(--emerald)"};">${isPaid ? "↺" : "✅ 已繳"}</button>` : ""}
                <button type="button" class="del-btn" data-ebill-edit="${b.id}">✏️</button>
              </div>
            </div>`;
        }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">${CV.esc(ym)} 尚無帳單紀錄。可用頂部 ◀▶ 切換月份，或點「📋 複製上月帳單清單」快速建立！</div>`}
      </div>
    `;

    document.getElementById("openAddBillBtn").addEventListener("click", openAddBillModal);
    document.getElementById("clonePrevBillsBtn").addEventListener("click", async () => {
      const [y, m] = ym.split("-").map(Number);
      const prevD = new Date(y, m - 2, 1);
      const prevYm = `${prevD.getFullYear()}-${String(prevD.getMonth() + 1).padStart(2, "0")}`;
      const src = W.bills.filter(b => b.ym === prevYm);
      if (!src.length) { CV.toast(`找不到 ${prevYm} 的帳單可複製`); return; }
      const u = CV.getUser();
      const created = src.map((b, i) => ({
        id: CV.uuid(), owner_id: u ? u.id : "local", ym,
        bank: b.bank, card_name: b.card_name, autopay: b.autopay,
        amount: b.card_name.includes("房貸") || b.card_name.includes("信貸") ? b.amount : 0,
        paid_amount: 0, prepaid_amount: 0,
        unpaid_amount: b.card_name.includes("房貸") || b.card_name.includes("信貸") ? b.amount : 0,
        statement_date: b.statement_date ? `${ym}-${b.statement_date.slice(8)}` : "",
        due_date: b.due_date ? `${ym}-${b.due_date.slice(8)}` : "",
        paid_date: "", note: "", sort_order: i + 1
      }));
      W.bills.push(...created);
      saveW();
      if (CV.isCloud()) await batchUpsert("fin_monthly_bills", created);
      CV.renderAll(); CV.toast(`已複製 ${created.length} 筆 ${prevYm} 帳單架構到 ${ym} ✓`);
    });

    box.querySelectorAll("[data-bill-toggle]").forEach(btn => btn.addEventListener("click", async () => {
      const b = W.bills.find(x => x.id === btn.dataset.billToggle);
      if (!b) return;
      const markPaid = Number(b.unpaid_amount) > 0;
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, b, {
        paid_amount: markPaid ? b.amount : 0,
        unpaid_amount: markPaid ? 0 : Math.max(0, b.amount - (b.prepaid_amount || 0)),
        paid_date: markPaid ? CV.localToday() : ""
      }));
      CV.renderAll(); CV.toast(markPaid ? `${b.bank} ${b.card_name} 已標記繳清 ✓` : "已改回未繳");
    }));
    box.querySelectorAll("[data-ebill-edit]").forEach(b => b.addEventListener("click", () => { editingBillId = b.dataset.ebillEdit; renderBillsPanel(); }));
    box.querySelectorAll("[data-ebill-cancel]").forEach(b => b.addEventListener("click", () => { editingBillId = null; renderBillsPanel(); }));
    box.querySelectorAll("[data-ebill-save]").forEach(b => b.addEventListener("click", async () => {
      const item = W.bills.find(x => x.id === b.dataset.ebillSave);
      if (!item) return;
      const amt = parseFloat(document.getElementById("ebillAmt").value) || 0;
      const paid = parseFloat(document.getElementById("ebillPaid").value) || 0;
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, item, {
        bank: document.getElementById("ebillBank").value.trim(),
        card_name: document.getElementById("ebillCard").value.trim(),
        amount: amt, paid_amount: paid, unpaid_amount: Math.max(0, amt - paid - (item.prepaid_amount || 0)),
        due_date: document.getElementById("ebillDue").value, note: document.getElementById("ebillNote").value.trim()
      }));
      editingBillId = null; CV.renderAll(); CV.toast("已更新帳單 ✓");
    }));
    box.querySelectorAll("[data-ebill-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆帳單？")) return;
      await deleteRow("fin_monthly_bills", "bills", b.dataset.ebillDel);
      editingBillId = null; CV.renderAll(); CV.toast("已刪除帳單");
    }));
  }

  // ---- Modals Mount ----
  const modalsMount = document.getElementById("wealthModalsMount");
  modalsMount.innerHTML = `
    <!-- 1. Batch Paste Table / CSV / JSON Importer -->
    <div id="wPasteModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">📋 批次貼上表格 / CSV / JSON 匯入</span>
          <button id="wpCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div class="small-muted" style="margin-bottom:8px;">從試算表或券商複製多列貼上即可（自動辨識 Tab / CSV / JSON 並防重複）！</div>
        <div class="form-2">
          <div>
            <label class="lbl">預設資料類型</label>
            <select id="wpType" class="sel">
              <option value="dividend">💰 配息紀錄</option>
              <option value="rsu">🎁 RSU 歸屬</option>
              <option value="us_stock">🇺🇸 美股交易</option>
              <option value="us_etf">🌐 美股ETF交易</option>
              <option value="tw_stock">🇹🇼 台股交易</option>
              <option value="tw_futures">📉 期貨交易</option>
              <option value="twd_cd">🏦 台幣定存</option>
              <option value="fx_cd">💱 外幣定存</option>
            </select>
          </div>
          <div>
            <label class="lbl">幣別</label>
            <select id="wpCcy" class="sel"><option value="USD">USD 美元</option><option value="TWD">TWD 台幣</option><option value="AUD">AUD 澳幣</option></select>
          </div>
        </div>
        <textarea id="wpInput" class="ta" placeholder="貼上表格文字或 JSON"></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:7px 0;">
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="wpUpdatePos" /> 同步累加到持股股數
          </label>
          <button id="wpParseBtn" type="button" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">🔍 解析預覽</button>
        </div>
        <div id="wpPreviewBox" style="max-height:170px;overflow-y:auto;margin-bottom:8px;"></div>
        <button id="wpCommitBtn" type="button" class="primary-btn" style="display:none;">✅ 匯入解析結果</button>
      </div>
    </div>

    <!-- 2. 1-Click Monthly Snapshot Modal (Auto-aggregates Cashflows & Income/Expense!) -->
    <div id="wSnapModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">📸 一鍵建立／更新月損益快照</span>
          <button id="wsCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div id="wsAutoSummary" style="background:var(--surface-soft);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:9px;"></div>
        <div class="form-2">
          <div><label class="lbl">快照月份 (YYYY-MM)</label><input id="wsYm" class="inp" type="month" /></div>
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;"><span>USD 匯率（可手改）</span><button type="button" id="wsResetFxBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">抓即期買入</button></label>
            <input id="wsFx" class="inp" type="number" step="0.001" />
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:2px 0 6px;">
          <span style="font-size:11.5px;font-weight:800;">💸 本月各帳戶淨匯入／匯出（防損益失真）</span>
          <button type="button" id="wsPullCfBtn" class="mini-btn" style="color:var(--primary);font-size:10.5px;">🔄 帶入資金調度表</button>
        </div>
        <div class="form-2">
          <div><label class="lbl">美股現金流 (USD)</label><input id="wsCfUs" class="inp" type="number" step="any" value="0" /><div id="wsCfUsTwdLbl" class="small-muted" style="font-size:10.5px;"></div></div>
          <div><label class="lbl">美債現金流 (USD)</label><input id="wsCfBond" class="inp" type="number" step="any" value="0" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">RSU 歸屬 (USD)</label><input id="wsCfRsu" class="inp" type="number" step="any" value="0" /><div id="wsCfRsuTwdLbl" class="small-muted" style="font-size:10.5px;"></div></div>
          <div><label class="lbl">台股現金流 (TWD)</label><input id="wsCfTw" class="inp" type="number" step="any" value="0" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">期貨現金流 (TWD)</label><input id="wsCfFut" class="inp" type="number" step="any" value="0" /></div>
          <div><label class="lbl">福儲提撥 (TWD)</label><input id="wsCfPen" class="inp" type="number" step="any" value="0" /></div>
        </div>
        <div class="small-muted" style="margin-bottom:8px;">儲存後將自動套用 81 欄連鎖公式計算各項損益，並以你指定的匯率換算美金項目！</div>
        <button id="wsCommitBtn" type="button" class="primary-btn">✅ 儲存並動態重算本月＆隔月損益</button>
      </div>
    </div>

    <!-- 3. RSU Forecast Generator Modal -->
    <div id="wRsuModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">✨ 一鍵產生未來 RSU 預估排程</span>
          <button id="wrCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div class="form-2">
          <div><label class="lbl">起始月份</label><input id="wrStartYm" class="inp" type="month" /></div>
          <div><label class="lbl">產生月數</label><input id="wrMonths" class="inp" type="number" min="1" max="24" value="12" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">每月預估歸屬股數 (GOOG)</label><input id="wrShares" class="inp" type="number" step="0.5" value="24" /></div>
          <div><label class="lbl">預估股價 (USD)</label><input id="wrPrice" class="inp" type="number" step="0.1" value="261" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">稅後實拿比例 (%)</label><input id="wrNetPct" class="inp" type="number" min="10" max="100" value="70" /></div>
          <div><label class="lbl">預估匯率 (USD)</label><input id="wrFx" class="inp" type="number" step="0.1" value="31.5" /></div>
        </div>
        <button id="wrCommitBtn" type="button" class="primary-btn">✨ 產生未來預估列</button>
      </div>
    </div>

    <!-- 4. Generic Modal (Edit/Add Transaction, Bond Coupon, Edit Snapshot, Add Position/Account/Bill) -->
    <div id="wAddModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span id="waTitle" style="font-size:15.5px;font-weight:800;">➕ 新增</span>
          <button id="waCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div id="waBody"></div>
      </div>
    </div>
  `;

  // ---- Generic Modal Close ----
  const wAddModal = document.getElementById("wAddModal");
  document.getElementById("waCloseBtn").addEventListener("click", () => wAddModal.classList.remove("open"));
  wAddModal.addEventListener("click", e => { if (e.target === wAddModal) wAddModal.classList.remove("open"); });

  // ---- Full Transaction / CD / Bond Editor Modal (Auto PnL = Sell - Buy + Dividend + CD Sync!) ----
  function openEditTxModal(tx, isNewPrefill = false) {
    const isNew = !tx || isNewPrefill;
    const o = Object.assign({
      tx_type: "us_stock", tx_date: CV.localToday(), sell_date: "", symbol: "", name: "",
      broker: "", currency: "USD", shares: 1, price: 0, sell_price: 0, amount: 0,
      realized_pnl: 0, dividend: 0, note: "", meta: {}
    }, tx || {});
    const m = o.meta || {};
    document.getElementById("waTitle").textContent = isNew ? "➕ 新增交易／定存／美債明細" : `✏️ 編輯明細：${o.name || o.symbol}`;
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">類型</label><select id="etxType" class="sel">${Object.entries(TX_LABELS).filter(([k]) => !["income", "expense"].includes(k)).map(([k, v]) => `<option value="${k}" ${o.tx_type === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div><label class="lbl">幣別</label><select id="etxCcy" class="sel">${["USD", "TWD", "AUD", "JPY", "EUR"].map(c => `<option value="${c}" ${o.currency === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">代號 *</label><input id="etxSym" class="inp" type="text" value="${CV.esc(o.symbol)}" /></div>
        <div><label class="lbl">名稱</label><input id="etxName" class="inp" type="text" value="${CV.esc(o.name)}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">買入／起息日</label><input id="etxDate" class="inp" type="date" value="${CV.esc(o.tx_date || "")}" /></div>
        <div><label class="lbl">賣出／到期日（留空＝未平倉）</label><input id="etxSellDate" class="inp" type="date" value="${CV.esc(o.sell_date || "")}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl" id="etxSharesLbl">${o.tx_type === "bond" ? "面額 Face Value (USD)" : "股數／口數／面額"}</label><input id="etxShares" class="inp" type="number" step="any" value="${o.shares}" /></div>
        <div><label class="lbl" id="etxPriceLbl">${o.tx_type === "bond" ? "成交淨價（每 $100 報價，例 98.41）" : "買入價／本金"}</label><input id="etxPrice" class="inp" type="number" step="any" value="${o.tx_type === "bond" ? bondDisplayQuote(o.price) : o.price}" /></div>
      </div>
      <div id="etxBondPanel" style="display:${o.tx_type === "bond" ? "block" : "none"};background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:8px 10px;margin-bottom:8px;">
        <div style="font-size:11.5px;font-weight:800;color:var(--primary);margin-bottom:6px;">🇺🇸 美債全價交割公式：淨價本金（面額 × 報價/100）＋ 買入前手息 ＋ 手續費</div>
        <div class="form-2">
          <div><label class="lbl">到期日 (Maturity)</label><input id="etxBondMat" class="inp" type="date" value="${CV.esc(m.maturity_date || "")}" /></div>
          <div><label class="lbl">票面利率（小數例 0.05125）</label><input id="etxBondCpn" class="inp" type="number" step="0.00001" value="${m.coupon || 0}" /></div>
        </div>
        <div class="form-2" style="margin-bottom:4px;">
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;"><span>買入前手息 (Accrued)</span><button type="button" id="etxBondCalcAccBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🧮 試算</button></label>
            <input id="etxBondBuyAcc" class="inp" type="number" step="any" value="${m.buy_accrued || 0}" />
          </div>
          <div><label class="lbl">手續費 (Fee, USD)</label><input id="etxBondFee" class="inp" type="number" step="any" value="${m.buy_fee || 0}" /></div>
        </div>
        <div id="etxBondBreakdown" class="small-muted" style="font-size:11px;line-height:1.5;"></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span id="etxAmtLbl">${o.tx_type === "bond" ? "實際交割總成本（全價）" : "投入成本總額"}</span><button type="button" id="etxCalcAmtBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">${o.tx_type === "bond" ? "=全價重算" : "=股×買價"}</button></label>
          <input id="etxAmt" class="inp" type="number" step="any" value="${o.amount}" />
        </div>
        <div><label class="lbl" id="etxSellPxLbl">${o.tx_type === "bond" ? "賣出淨價（每 $100，到期填 100）" : "賣出價／到期總金額"}</label><input id="etxSellPx" class="inp" type="number" step="any" value="${o.tx_type === "bond" && Number(o.sell_price) > 0 ? bondDisplayQuote(o.sell_price) : (o.sell_price || 0)}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">已配息／利息</label><input id="etxDiv" class="inp" type="number" step="any" value="${o.dividend || 0}" /></div>
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>已實現損益（自動試算）</span><button type="button" id="etxRecalcBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🧮重算</button></label>
          <input id="etxPnl" class="inp" type="number" step="any" value="${o.realized_pnl || 0}" />
        </div>
      </div>
      <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin-bottom:8px;font-size:11.5px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
          <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="etxAutoCalcChk" checked /> 自動算損益（賣出 − 買入）
          </label>
          <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="etxIncDivChk" checked /> 計入已配息
          </label>
        </div>
        <div id="etxCalcSummary" class="small-muted">填入賣出價或到期金額將即時自動計算含息已實現損益。</div>
        <div id="etxDivLookupBox" style="margin-top:5px;"></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">券商／銀行</label><input id="etxBroker" class="inp" type="text" value="${CV.esc(o.broker || "")}" /></div>
        <div><label class="lbl">年利率 / YTM（小數例 0.045）</label><input id="etxRate" class="inp" type="number" step="0.0001" value="${m.rate || m.ytm || 0}" /></div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">備註</label><input id="etxNote" class="inp" type="text" value="${CV.esc(o.note || "")}" />
      </div>
      <div class="row-btns">
        <button id="etxSaveBtn" type="button" class="primary-btn" style="flex:1;">💾 儲存明細</button>
        ${!isNew && !o.sell_date && Number(o.shares) > 0 && !["twd_cd", "fx_cd", "insurance"].includes(o.tx_type) ? `<button id="etxPartialBtn" type="button" class="mini-btn" style="color:var(--primary);">✂️ 部分平倉</button>` : ""}
        ${!isNew ? `<button id="etxDelBtn" type="button" class="mini-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
      </div>`;

    let userEditedAmt = !isNew && Number(o.amount) > 0 && Math.abs(Number(o.amount) - (o.tx_type === "bond" ? Number(o.shares) * bondQuoteFactor(o.price) + (Number(m.buy_accrued) || 0) + (Number(m.buy_fee) || 0) : Number(o.shares) * Number(o.price))) > 0.05;
    let userEditedPnl = false;

    function syncBondPanelVisibility() {
      const isBond = document.getElementById("etxType").value === "bond";
      const bp = document.getElementById("etxBondPanel");
      if (bp) bp.style.display = isBond ? "block" : "none";
      const sl = document.getElementById("etxSharesLbl"); if (sl) sl.textContent = isBond ? "面額 Face Value (USD)" : "股數／口數／面額";
      const pl = document.getElementById("etxPriceLbl"); if (pl) pl.textContent = isBond ? "成交淨價（每 $100 報價，例 98.41）" : "買入價／本金";
      const al = document.getElementById("etxAmtLbl"); if (al) al.textContent = isBond ? "實際交割總成本（全價）" : "投入成本總額";
      const sp = document.getElementById("etxSellPxLbl"); if (sp) sp.textContent = isBond ? "賣出淨價（每 $100，到期填 100）" : "賣出價／到期總金額";
      const cb = document.getElementById("etxCalcAmtBtn"); if (cb) cb.textContent = isBond ? "=全價重算" : "=股×買價";
    }
    const bondAccBtn = document.getElementById("etxBondCalcAccBtn");
    if (bondAccBtn) bondAccBtn.addEventListener("click", () => {
      const face = parseFloat(document.getElementById("etxShares").value) || 0;
      const cpn = parseFloat(document.getElementById("etxBondCpn").value) || 0;
      const mat = document.getElementById("etxBondMat").value;
      const buyDt = document.getElementById("etxDate").value || CV.localToday();
      const res = calcBondAccrued(face, cpn, mat, buyDt);
      if (!res) { CV.toast("請先填妥「面額」、「到期日」與「票面利率」才能試算前手息"); return; }
      document.getElementById("etxBondBuyAcc").value = res.accruedUsd;
      userEditedAmt = false;
      recalcTxForm(false);
      CV.toast(`依買入日 ${buyDt}（距上次配息 ${res.accruedDays} 天）試算前手息 USD ${CV.fmt(res.accruedUsd)} ✓`);
    });

    function getFuturesMult(sym) {
      const pos = W.positions.find(p => p.market === "FUTURES" && normSym(p.symbol) === normSym(sym));
      if (pos && Number(pos.multiplier) > 0) return Number(pos.multiplier);
      const u = String(sym || "").toUpperCase();
      if (u.includes("TXF") || u.includes("WTX")) return 200;
      if (u.includes("MTX") || u.includes("WMT")) return 50;
      return 50;
    }

    function refreshDivLookup() {
      const box = document.getElementById("etxDivLookupBox");
      if (!box) return;
      const tp = document.getElementById("etxType").value;
      const sym = normSym(document.getElementById("etxSym").value);
      const dt1 = document.getElementById("etxDate").value || "1900-01-01";
      const dt2 = document.getElementById("etxSellDate").value || CV.localToday();
      if (!sym || ["twd_cd", "fx_cd", "insurance", "dividend", "cashflow"].includes(tp)) { box.innerHTML = ""; return; }
      const hits = W.transactions.filter(x =>
        x.tx_type === "dividend" && normSym(x.symbol) === sym &&
        x.tx_date >= dt1 && x.tx_date <= dt2
      );
      if (!hits.length) { box.innerHTML = ""; return; }
      const sumDiv = hits.reduce((s, x) => s + (Number(x.dividend) || Number(x.amount) || 0), 0);
      const ccy = document.getElementById("etxCcy").value;
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--border);">
          <span style="color:var(--primary);font-weight:700;">💰 持有期間同標的配息：${hits.length} 筆共 ${ccy} ${CV.fmt(sumDiv)}</span>
          <button type="button" id="etxPullDivBtn" class="mini-btn" style="color:var(--primary);padding:2px 7px;font-size:10.5px;">➕ 帶入已配息並重算</button>
        </div>`;
      const pb = document.getElementById("etxPullDivBtn");
      if (pb) pb.addEventListener("click", () => {
        document.getElementById("etxDiv").value = Number(sumDiv.toFixed(2));
        userEditedPnl = false;
        recalcTxForm(true);
        CV.toast(`已帶入持有期間 ${hits.length} 筆配息並重算損益 ✓`);
      });
    }

    function recalcTxForm(forcePnl = false) {
      const tp = document.getElementById("etxType").value;
      const ccy = document.getElementById("etxCcy").value;
      const sh = parseFloat(document.getElementById("etxShares").value) || 0;
      const pr = parseFloat(document.getElementById("etxPrice").value) || 0;
      const amtEl = document.getElementById("etxAmt");
      const sellPx = parseFloat(document.getElementById("etxSellPx").value) || 0;
      const divEl = document.getElementById("etxDiv");
      const pnlEl = document.getElementById("etxPnl");
      const rateVal = parseFloat(document.getElementById("etxRate").value) || 0;
      const autoOn = document.getElementById("etxAutoCalcChk").checked;
      const incDiv = document.getElementById("etxIncDivChk").checked;
      const sumBox = document.getElementById("etxCalcSummary");

      syncBondPanelVisibility();
      if (tp === "bond") {
        const cleanPrincipal = sh > 0 && pr > 0 ? sh * bondQuoteFactor(pr) : 0;
        const buyAcc = parseFloat(document.getElementById("etxBondBuyAcc").value) || 0;
        const buyFee = parseFloat(document.getElementById("etxBondFee").value) || 0;
        const dirtyCost = Number((cleanPrincipal + buyAcc + buyFee).toFixed(2));
        if (!userEditedAmt && cleanPrincipal > 0) amtEl.value = dirtyCost;
        const bdEl = document.getElementById("etxBondBreakdown");
        if (bdEl && sh > 0 && pr > 0) {
          const capAtMat = sh - cleanPrincipal;
          bdEl.innerHTML = `淨價本金 <b>USD ${CV.fmt(cleanPrincipal)}</b>（${CV.fmt(sh)} × ${bondDisplayQuote(pr)}/100）＋ 前手息 <b>${CV.fmt(buyAcc)}</b> ＋ 手續費 <b>${CV.fmt(buyFee)}</b> ＝ <b>全價 USD ${CV.fmt(dirtyCost)}</b><br>持有至到期資本利得（${capAtMat >= 0 ? "折價賺" : "溢價扣"}）：<b style="color:${capAtMat >= 0 ? "var(--emerald)" : "var(--rose)"};">${capAtMat >= 0 ? "+" : ""}USD ${CV.fmt(capAtMat)}</b>`;
        }
      } else if (!userEditedAmt && !["twd_cd", "fx_cd", "insurance"].includes(tp) && sh > 0 && pr > 0) {
        amtEl.value = Number((sh * pr).toFixed(2));
      }
      const amt = parseFloat(amtEl.value) || (tp === "bond" ? sh * bondQuoteFactor(pr) : sh * pr);
      let div = parseFloat(divEl.value) || 0;

      if (!autoOn && !forcePnl) {
        sumBox.textContent = "已關閉自動試算（使用你手動輸入的已實現損益）。";
        return;
      }

      let capGain = 0;
      let totalPnl = 0;
      let desc = "";

      if (tp === "twd_cd" || tp === "fx_cd") {
        if (sellPx > 0 && amt > 0) {
          const interest = Number((sellPx - amt).toFixed(2));
          if (forcePnl || div === 0) { div = interest; divEl.value = interest; }
          capGain = 0;
          totalPnl = interest;
          desc = `到期金額 ${CV.fmt(sellPx)} − 本金 ${CV.fmt(amt)} ＝ 利息損益 ${interest >= 0 ? "+" : ""}${ccy} ${CV.fmt(interest)}`;
        } else if (amt > 0 && rateVal > 0 && document.getElementById("etxSellDate").value) {
          const days = Math.max(1, daysBetween(document.getElementById("etxDate").value, document.getElementById("etxSellDate").value));
          const estInt = Number((amt * rateVal * days / 365).toFixed(2));
          totalPnl = div > 0 ? div : estInt;
          desc = `持有 ${days} 天・依利率 ${(rateVal * 100).toFixed(2)}% 試算息 ≈ ${ccy} ${CV.fmt(estInt)}${div > 0 ? `（目前填配息 ${CV.fmt(div)}）` : ""}`;
        } else {
          totalPnl = div;
          desc = div > 0 ? `定存利息損益 ${ccy} ${CV.fmt(div)}` : "填入「到期總金額」或「已配息／利息」即可自動計算損益。";
        }
      } else if (sellPx > 0) {
        if (tp === "tw_futures") {
          const mult = getFuturesMult(document.getElementById("etxSym").value);
          capGain = (sellPx - pr) * sh * mult;
          totalPnl = capGain + (incDiv ? div : 0);
          desc = `(${sellPx} − ${pr}) × ${sh}口 × ${mult} ＝ 價差 ${capGain >= 0 ? "+" : ""}${CV.fmt(capGain)}${incDiv && div ? ` ＋ 息 ${CV.fmt(div)} ＝ ${totalPnl >= 0 ? "+" : ""}${CV.fmt(totalPnl)}` : ""}`;
        } else if (tp === "bond") {
          const sellProceeds = sh * bondQuoteFactor(sellPx);
          capGain = sellProceeds - amt;
          totalPnl = capGain + (incDiv ? div : 0);
          desc = `賣出淨額 ${ccy} ${CV.fmt(sellProceeds)}（${CV.fmt(sh)}×${bondDisplayQuote(sellPx)}/100） − 全價成本 ${CV.fmt(amt)} ＝ 價差 ${capGain >= 0 ? "+" : ""}${CV.fmt(capGain)}${incDiv && div ? ` ＋ 累積債息 ${CV.fmt(div)} ＝ <b>${totalPnl >= 0 ? "+" : ""}${ccy} ${CV.fmt(totalPnl)}</b>` : ""}`;
        } else {
          const sellProceeds = sellPx * sh;
          capGain = sellProceeds - amt;
          totalPnl = capGain + (incDiv ? div : 0);
          const retPct = amt > 0 ? ((totalPnl / amt) * 100).toFixed(1) : null;
          desc = `賣出 ${CV.fmt(sellProceeds)} − 成本 ${CV.fmt(amt)} ＝ 價差 <b>${capGain >= 0 ? "+" : ""}${CV.fmt(capGain)}</b>${incDiv && div ? ` ＋ 配息 <b>${CV.fmt(div)}</b>` : ""} ＝ <b style="color:${totalPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${totalPnl >= 0 ? "+" : ""}${ccy} ${CV.fmt(totalPnl)}</b>${retPct !== null ? ` (${retPct}%)` : ""}`;
        }
      } else {
        sumBox.textContent = "填入賣出價（或到期金額）後，系統會自動計算「賣出 − 買入 ＋ 已配息」。";
        return;
      }

      if (forcePnl || !userEditedPnl) {
        pnlEl.value = Number(totalPnl.toFixed(2));
      }
      sumBox.innerHTML = `📊 ${desc}`;
    }

    document.getElementById("etxAmt").addEventListener("input", () => { userEditedAmt = true; recalcTxForm(false); });
    document.getElementById("etxPnl").addEventListener("input", () => { userEditedPnl = true; });
    document.getElementById("etxCalcAmtBtn").addEventListener("click", () => {
      userEditedAmt = false;
      const tp = document.getElementById("etxType").value;
      const sh = parseFloat(document.getElementById("etxShares").value) || 0;
      const pr = parseFloat(document.getElementById("etxPrice").value) || 0;
      if (tp === "bond") {
        const buyAcc = parseFloat(document.getElementById("etxBondBuyAcc").value) || 0;
        const buyFee = parseFloat(document.getElementById("etxBondFee").value) || 0;
        document.getElementById("etxAmt").value = Number((sh * bondQuoteFactor(pr) + buyAcc + buyFee).toFixed(2));
      } else {
        document.getElementById("etxAmt").value = Number((sh * pr).toFixed(2));
      }
      recalcTxForm(true);
    });
    document.getElementById("etxRecalcBtn").addEventListener("click", () => { userEditedPnl = false; recalcTxForm(true); });
    ["etxType", "etxCcy", "etxShares", "etxPrice", "etxSellPx", "etxDiv", "etxRate", "etxAutoCalcChk", "etxIncDivChk", "etxBondMat", "etxBondCpn", "etxBondBuyAcc", "etxBondFee"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", () => recalcTxForm(false));
      if (el) el.addEventListener("change", () => { recalcTxForm(false); refreshDivLookup(); });
    });
    ["etxSym", "etxDate", "etxSellDate"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", () => { recalcTxForm(false); refreshDivLookup(); });
    });
    refreshDivLookup();
    if (Number(o.sell_price) > 0 || o.tx_type === "bond") {
      // Show live breakdown without overwriting user's saved realized_pnl unless they edit fields
      const prevEdited = userEditedPnl;
      const prevAmt = userEditedAmt;
      userEditedPnl = true;
      userEditedAmt = !isNew;
      recalcTxForm(false);
      userEditedPnl = prevEdited;
      userEditedAmt = prevAmt;
    }

    document.getElementById("etxSaveBtn").addEventListener("click", async () => {
      const sym = document.getElementById("etxSym").value.trim();
      const dt = document.getElementById("etxDate").value || CV.localToday();
      if (!sym) { CV.toast("請輸入代號"); return; }
      const tp = document.getElementById("etxType").value;
      const sh = parseFloat(document.getElementById("etxShares").value) || 0;
      const pr = parseFloat(document.getElementById("etxPrice").value) || 0;
      const amt = parseFloat(document.getElementById("etxAmt").value) || (sh * pr);
      const sd = document.getElementById("etxSellDate").value || null;
      const rateVal = parseFloat(document.getElementById("etxRate").value) || 0;
      const newMeta = Object.assign({}, m);
      if (tp === "bond") {
        if (rateVal > 0) newMeta.ytm = rateVal;
        const bMat = document.getElementById("etxBondMat").value;
        const bCpn = parseFloat(document.getElementById("etxBondCpn").value) || 0;
        const bAcc = parseFloat(document.getElementById("etxBondBuyAcc").value) || 0;
        const bFee = parseFloat(document.getElementById("etxBondFee").value) || 0;
        if (bMat) newMeta.maturity_date = bMat;
        if (bCpn > 0) newMeta.coupon = bCpn;
        newMeta.buy_accrued = bAcc;
        newMeta.buy_fee = bFee;
      } else if (rateVal > 0) {
        newMeta.rate = rateVal;
      }
      const finalAmt = parseFloat(document.getElementById("etxAmt").value) || (tp === "bond" ? sh * bondQuoteFactor(pr) + (newMeta.buy_accrued || 0) + (newMeta.buy_fee || 0) : sh * pr);

      const row = {
        id: isNew ? CV.uuid() : o.id,
        tx_type: tp, tx_date: dt, sell_date: sd,
        symbol: sym, name: document.getElementById("etxName").value.trim() || sym,
        broker: document.getElementById("etxBroker").value.trim(),
        currency: document.getElementById("etxCcy").value,
        shares: sh, price: tp === "bond" ? bondDisplayQuote(pr) : pr,
        sell_price: tp === "bond" && parseFloat(document.getElementById("etxSellPx").value) > 0 ? bondDisplayQuote(parseFloat(document.getElementById("etxSellPx").value)) : (parseFloat(document.getElementById("etxSellPx").value) || 0),
        amount: finalAmt,
        realized_pnl: parseFloat(document.getElementById("etxPnl").value) || 0,
        dividend: parseFloat(document.getElementById("etxDiv").value) || 0,
        dedup_key: isNew ? `${tp}|${dt}|${sym}|${amt}|${Date.now()}` : o.dedup_key,
        note: document.getElementById("etxNote").value.trim(),
        meta: newMeta
      };
      await upsertRow("fin_transactions", "transactions", row);

      // 2-Way Sync: When a TWD/FX CD is closed (sell_date set), auto-remove matching active CD from fin_accounts!
      let cdRemovedMsg = "";
      if ((tp === "twd_cd" || tp === "fx_cd") && sd) {
        const matchAcct = findMatchingCdAccountForTx(row);
        if (matchAcct) {
          await deleteRow("fin_accounts", "accounts", matchAcct.id);
          cdRemovedMsg = "，並已自動從「現金房貸」移除該筆定存";
        }
      }

      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast((isNew ? "已新增明細" : "已更新明細與 IRR") + cdRemovedMsg + " ✓");
    });

    const partBtn = document.getElementById("etxPartialBtn");
    if (partBtn) partBtn.addEventListener("click", () => openPartialCloseModal(o));

    const delBtn = document.getElementById("etxDelBtn");
    if (delBtn) delBtn.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆交易明細？")) return;
      await deleteRow("fin_transactions", "transactions", o.id);
      wAddModal.classList.remove("open");
      CV.renderAll(); CV.toast("已刪除明細");
    });
    wAddModal.classList.add("open");
  }

  // ---- Partial Close / Lot Split Modal (e.g. Sell 40 of 100 shares, keep 60 open!) ----
  function openPartialCloseModal(lot) {
    const totalSh = Number(lot.shares) || 0;
    const totalCost = Number(lot.amount) || (lot.tx_type === "bond" ? totalSh * bondQuoteFactor(lot.price) : totalSh * (Number(lot.price) || 0));
    const totalDiv = Number(lot.dividend) || 0;
    const matchPos = findMatchingPosition(lot);
    const defaultSellPx = matchPos && Number(matchPos.last_price) > 0
      ? (lot.tx_type === "bond" ? bondDisplayQuote(matchPos.last_price) : Number(matchPos.last_price))
      : (lot.tx_type === "bond" ? bondDisplayQuote(lot.price) : Number(lot.price));
    const unitLbl = lot.tx_type === "tw_futures" ? "口" : (lot.tx_type === "bond" ? "面額" : "股");

    document.getElementById("waTitle").textContent = `✂️ 部分平倉：${lot.name || lot.symbol}`;
    document.getElementById("waBody").innerHTML = `
      <div style="background:var(--surface-soft);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:9px;line-height:1.6;">
        <b>原持有明細：</b>${CV.esc(lot.tx_date)} 買入 <b>${totalSh} ${unitLbl}</b> @ ${lot.currency} ${lot.tx_type === "bond" ? bondDisplayQuote(lot.price) : lot.price}<br>
        投入成本 <b>${lot.currency} ${CV.fmt(totalCost)}</b>・已累積配息 <b>${lot.currency} ${CV.fmt(totalDiv)}</b>
      </div>
      <div class="form-2">
        <div><label class="lbl">本次平倉${unitLbl}數（需 < ${totalSh}）*</label><input id="pcShares" class="inp" type="number" step="any" placeholder="例：${Math.round(totalSh * 0.4 * 100) / 100}" /></div>
        <div><label class="lbl">賣出日期</label><input id="pcDate" class="inp" type="date" value="${CV.localToday()}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">賣出單價 (${lot.currency})${lot.tx_type === "bond" ? " 每$100" : ""} *</label><input id="pcPrice" class="inp" type="number" step="any" value="${defaultSellPx}" /></div>
        <div><label class="lbl">手續費／稅費（選填）</label><input id="pcFee" class="inp" type="number" step="any" value="0" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">本次分攤已配息（自動按比例）</label><input id="pcDiv" class="inp" type="number" step="any" value="0" /></div>
        <div style="display:flex;align-items:flex-end;">
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding-bottom:8px;">
            <input type="checkbox" id="pcSyncPos" ${matchPos ? "checked" : ""} /> 同步扣除持股庫存
          </label>
        </div>
      </div>
      <div id="pcPreviewBox" style="background:var(--primary-soft);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:10px;line-height:1.6;">
        請輸入本次賣出${unitLbl}數，系統會自動拆成「已平倉」與「剩餘持有中」兩筆明細！
      </div>
      <button id="pcCommitBtn" type="button" class="primary-btn">✂️ 確認部分平倉並自動拆單</button>
    `;

    let divManual = false;
    function updatePcPreview() {
      const sellSh = parseFloat(document.getElementById("pcShares").value) || 0;
      const sellPx = parseFloat(document.getElementById("pcPrice").value) || 0;
      const fee = parseFloat(document.getElementById("pcFee").value) || 0;
      const box = document.getElementById("pcPreviewBox");
      if (sellSh <= 0 || sellSh >= totalSh) {
        box.innerHTML = sellSh >= totalSh
          ? `<span style="color:var(--rose);font-weight:700;">若要全部賣出，請直接點 ✏️ 填入「賣出日」與「賣出價」即可！部分平倉數量需小於 ${totalSh}。</span>`
          : `請輸入本次賣出${unitLbl}數（需介於 0 ~ ${totalSh}）。`;
        return;
      }
      const ratio = sellSh / totalSh;
      const remSh = Number((totalSh - sellSh).toFixed(6));
      const sellCost = Number((totalCost * ratio).toFixed(2));
      const remCost = Number((totalCost - sellCost).toFixed(2));
      const autoDiv = Number((totalDiv * ratio).toFixed(2));
      if (!divManual) document.getElementById("pcDiv").value = autoDiv;
      const sellDiv = parseFloat(document.getElementById("pcDiv").value) || 0;
      const remDiv = Math.max(0, Number((totalDiv - sellDiv).toFixed(2)));
      let capGain = 0;
      if (lot.tx_type === "tw_futures") {
        const mult = (matchPos && Number(matchPos.multiplier)) || 50;
        capGain = (sellPx - Number(lot.price || 0)) * sellSh * mult - fee;
      } else if (lot.tx_type === "bond") {
        capGain = sellSh * bondQuoteFactor(sellPx) - sellCost - fee;
      } else {
        capGain = sellSh * sellPx - sellCost - fee;
      }
      const totalPnl = Number((capGain + sellDiv).toFixed(2));
      box.innerHTML = `
        <div>⚪ <b>新建立已平倉：</b>${sellSh} ${unitLbl}・成本 ${lot.currency} ${CV.fmt(sellCost)}・含息已實現損益 <b style="color:${totalPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${totalPnl >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(totalPnl)}</b></div>
        <div>🟢 <b>原明細保留為：</b>剩餘 <b>${remSh} ${unitLbl}</b>・成本 ${lot.currency} ${CV.fmt(remCost)}・剩餘配息 ${lot.currency} ${CV.fmt(remDiv)}</div>
      `;
    }
    document.getElementById("pcDiv").addEventListener("input", () => { divManual = true; updatePcPreview(); });
    ["pcShares", "pcPrice", "pcFee"].forEach(id => document.getElementById(id).addEventListener("input", updatePcPreview));

    document.getElementById("pcCommitBtn").addEventListener("click", async () => {
      const sellSh = parseFloat(document.getElementById("pcShares").value) || 0;
      const sellPx = parseFloat(document.getElementById("pcPrice").value) || 0;
      const sellDt = document.getElementById("pcDate").value || CV.localToday();
      const fee = parseFloat(document.getElementById("pcFee").value) || 0;
      if (sellSh <= 0 || sellSh >= totalSh) { CV.toast(`賣出數量必須大於 0 且小於 ${totalSh}`); return; }
      if (sellPx <= 0) { CV.toast("請輸入賣出單價"); return; }

      const ratio = sellSh / totalSh;
      const remSh = Number((totalSh - sellSh).toFixed(6));
      const sellCost = Number((totalCost * ratio).toFixed(2));
      const remCost = Number((totalCost - sellCost).toFixed(2));
      const sellDiv = parseFloat(document.getElementById("pcDiv").value) || 0;
      const remDiv = Math.max(0, Number((totalDiv - sellDiv).toFixed(2)));

      let capGain = 0;
      if (lot.tx_type === "tw_futures") {
        const mult = (matchPos && Number(matchPos.multiplier)) || 50;
        capGain = (sellPx - Number(lot.price || 0)) * sellSh * mult - fee;
      } else if (lot.tx_type === "bond") {
        capGain = sellSh * bondQuoteFactor(sellPx) - sellCost - fee;
      } else {
        capGain = sellSh * sellPx - sellCost - fee;
      }
      const totalPnl = Number((capGain + sellDiv).toFixed(2));

      // 1. Update original lot to remaining open shares
      const updatedOpen = Object.assign({}, lot, {
        shares: remSh,
        amount: remCost,
        dividend: remDiv
      });
      // 2. Create new closed lot for the sold portion
      const closedLot = {
        id: CV.uuid(),
        tx_type: lot.tx_type, tx_date: lot.tx_date, sell_date: sellDt,
        symbol: lot.symbol, name: lot.name, broker: lot.broker, currency: lot.currency,
        shares: sellSh, price: lot.price,
        sell_price: lot.tx_type === "bond" ? bondDisplayQuote(sellPx) : sellPx,
        amount: sellCost,
        realized_pnl: totalPnl,
        dividend: sellDiv,
        dedup_key: `${lot.tx_type}|${lot.tx_date}|${lot.symbol}|split_${sellSh}|${Date.now()}`,
        note: `部分平倉自 ${totalSh}${unitLbl}${fee > 0 ? `（含費 ${fee}）` : ""}${lot.note ? "・" + lot.note : ""}`,
        meta: Object.assign({}, lot.meta || {}, { split_from: lot.id, sell_fee: fee })
      };

      await upsertRow("fin_transactions", "transactions", updatedOpen);
      await upsertRow("fin_transactions", "transactions", closedLot);

      if (matchPos && document.getElementById("pcSyncPos").checked) {
        const nextPosSh = Math.max(0, Number((Number(matchPos.shares || 0) - sellSh).toFixed(6)));
        await upsertRow("fin_positions", "positions", Object.assign({}, matchPos, { shares: nextPosSh }));
      }
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已完成部分平倉 ${sellSh}${unitLbl}，保留 ${remSh}${unitLbl} ✓`);
    });
    wAddModal.classList.add("open");
  }

  // ---- Batch Dividend Distribution Modal (Default 30% US Tax = 70% Net across ALL Open Lots!) ----
  function openBatchDivModal(defaultSym) {
    // Gather all symbols that have open stock/ETF/RSU lots
    const openStockTxs = W.transactions.filter(tx => isTxOpen(tx) && ["us_stock", "us_etf", "rsu", "tw_stock"].includes(tx.tx_type) && Number(tx.shares) > 0);
    const symMap = new Map();
    openStockTxs.forEach(tx => {
      const ns = normSym(tx.symbol);
      if (!ns) return;
      if (!symMap.has(ns)) symMap.set(ns, { sym: ns, name: tx.name || ns, currency: tx.currency || "USD", tx_type: tx.tx_type, lots: [] });
      symMap.get(ns).lots.push(tx);
    });
    const syms = Array.from(symMap.values()).sort((a, b) => a.sym.localeCompare(b.sym));
    if (!syms.length) { CV.toast("目前沒有持有中的股票／ETF 明細可供批次配息"); return; }

    const initSym = (defaultSym && symMap.has(normSym(defaultSym))) ? normSym(defaultSym) : syms[0].sym;
    document.getElementById("waTitle").textContent = "💵 批次配息（一鍵分攤至所有持有明細）";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div>
          <label class="lbl">配息標的 *</label>
          <select id="bdSym" class="sel">
            ${syms.map(s => `<option value="${CV.esc(s.sym)}" ${s.sym === initSym ? "selected" : ""}>${CV.esc(s.sym)}（${s.lots.length}筆・共${CV.fmt(s.lots.reduce((a, x) => a + Number(x.shares || 0), 0))}股）</option>`).join("")}
          </select>
        </div>
        <div><label class="lbl">配息日期</label><input id="bdDate" class="inp" type="date" value="${CV.localToday()}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">每股配息（稅前 DPS）*</label><input id="bdDps" class="inp" type="number" step="any" placeholder="例：0.1" /></div>
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>稅後實拿比例 (%)</span><span id="bdTaxHint" style="color:var(--rose);font-size:10.5px;">預扣30%稅</span></label>
          <input id="bdNetPct" class="inp" type="number" step="1" min="1" max="100" value="70" />
        </div>
      </div>
      <div style="display:flex;gap:5px;margin-bottom:8px;flex-wrap:wrap;">
        <button type="button" class="mini-btn" data-bd-pct="70">🇺🇸 美股 70%（扣30%稅）</button>
        <button type="button" class="mini-btn" data-bd-pct="85">🇮🇪 愛爾蘭ETF 85%（扣15%稅）</button>
        <button type="button" class="mini-btn" data-bd-pct="100">🇹🇼 台股 100%（免扣）</button>
      </div>
      <div id="bdPreviewBox" style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 11px;font-size:11.5px;max-height:210px;overflow-y:auto;margin-bottom:10px;"></div>
      <button id="bdCommitBtn" type="button" class="primary-btn">✅ 一鍵套用到全部持有明細</button>
    `;

    function syncDefaultTaxBySym() {
      const info = symMap.get(document.getElementById("bdSym").value);
      if (!info) return;
      const pctEl = document.getElementById("bdNetPct");
      if (info.currency === "TWD" || info.tx_type === "tw_stock") pctEl.value = 100;
      else if (info.sym === "CSPX" || info.sym === "VWRA") pctEl.value = 85;
      else pctEl.value = 70; // 美股預設扣 30% 稅、實拿 70%！
    }

    function updateBdPreview() {
      const info = symMap.get(document.getElementById("bdSym").value);
      const dps = parseFloat(document.getElementById("bdDps").value) || 0;
      const netPct = Math.max(0, Math.min(100, parseFloat(document.getElementById("bdNetPct").value) || 70));
      const taxPct = Math.round((100 - netPct) * 10) / 10;
      const hint = document.getElementById("bdTaxHint");
      if (hint) hint.textContent = taxPct > 0 ? `預扣 ${taxPct}% 稅` : "免預扣稅";
      const box = document.getElementById("bdPreviewBox");
      if (!info) return;
      const totSh = info.lots.reduce((s, x) => s + Number(x.shares || 0), 0);
      const gross = totSh * dps;
      const net = gross * (netPct / 100);
      if (dps <= 0) {
        box.innerHTML = `偵測到 <b>${CV.esc(info.sym)}</b> 共有 <b>${info.lots.length}</b> 筆持有中明細（合計 <b>${CV.fmt(totSh)} 股</b>）。輸入每股配息金額即可預覽每一筆分攤的稅後配息！`;
        return;
      }
      box.innerHTML = `
        <div style="font-weight:800;margin-bottom:6px;color:var(--emerald);">
          合計稅後實領：+${info.currency} ${CV.fmt(net)}（稅前 ${CV.fmt(gross)} × ${netPct}%）
        </div>
        ${info.lots.map(l => {
          const lNet = Number((Number(l.shares || 0) * dps * (netPct / 100)).toFixed(4));
          return `<div class="tl-row" style="padding:3px 0;font-size:11.5px;">
            <span>${CV.esc(l.tx_date)}・${l.shares} 股 (${CV.esc(l.broker)})</span>
            <b style="color:var(--emerald);">+${info.currency} ${lNet.toFixed(2)}</b>
          </div>`;
        }).join("")}
      `;
    }

    document.getElementById("bdSym").addEventListener("change", () => { syncDefaultTaxBySym(); updateBdPreview(); });
    document.getElementById("bdDps").addEventListener("input", updateBdPreview);
    document.getElementById("bdNetPct").addEventListener("input", updateBdPreview);
    document.querySelectorAll("[data-bd-pct]").forEach(b => b.addEventListener("click", () => {
      document.getElementById("bdNetPct").value = b.dataset.bdPct;
      updateBdPreview();
    }));
    syncDefaultTaxBySym();
    updateBdPreview();

    document.getElementById("bdCommitBtn").addEventListener("click", async () => {
      const info = symMap.get(document.getElementById("bdSym").value);
      const dps = parseFloat(document.getElementById("bdDps").value) || 0;
      const dt = document.getElementById("bdDate").value || CV.localToday();
      const netPct = Math.max(0, Math.min(100, parseFloat(document.getElementById("bdNetPct").value) || 70));
      if (!info || dps <= 0) { CV.toast("請輸入大於 0 的每股配息金額"); return; }

      const updatedRows = [];
      let totalNet = 0;
      for (const lot of info.lots) {
        const addNet = Number((Number(lot.shares || 0) * dps * (netPct / 100)).toFixed(2));
        if (addNet <= 0) continue;
        totalNet += addNet;
        const oldMeta = Object.assign({}, lot.meta || {});
        const dLogs = Array.isArray(oldMeta.div_logs) ? oldMeta.div_logs.slice() : [];
        dLogs.push({ date: dt, dps, net_pct: netPct, amount: addNet });
        oldMeta.div_logs = dLogs;
        const updated = Object.assign({}, lot, {
          dividend: Number(((Number(lot.dividend) || 0) + addNet).toFixed(2)),
          meta: oldMeta
        });
        await upsertRow("fin_transactions", "transactions", updated);
        updatedRows.push(updated);
      }

      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已將 ${info.sym} 配息（稅後 ${netPct}% 共 ${info.currency} ${CV.fmt(totalNet)}）一鍵分攤至 ${updatedRows.length} 筆明細 ✓`);
    });
    wAddModal.classList.add("open");
  }

  // ---- US Treasury Bond Coupon Modal (Point 4 & 6!) ----
  function openBondCouponModal(tx) {
    const m = tx.meta || {};
    const couponRate = Number(m.coupon) || 0;
    const face = Number(tx.shares) || 0;
    const estSemi = couponRate > 0 && face > 0 ? Number((face * couponRate / 2).toFixed(2)) : 0;
    const logs = Array.isArray(m.coupon_logs) ? m.coupon_logs : [];

    document.getElementById("waTitle").textContent = `💵 記錄美債配息：${tx.name}`;
    document.getElementById("waBody").innerHTML = `
      <div class="small-muted" style="margin-bottom:8px;">
        面額 USD ${CV.fmt(face)}・票面利率 ${(couponRate * 100).toFixed(3)}%・目前累積已配息 <b>USD ${CV.fmt(tx.dividend)}</b>
      </div>
      <div class="form-2">
        <div><label class="lbl">配息入帳日</label><input id="bcDate" class="inp" type="date" value="${CV.localToday()}" /></div>
        <div><label class="lbl">實領配息金額 (USD) *</label><input id="bcAmt" class="inp" type="number" step="0.01" value="${estSemi || ""}" placeholder="例：1742.5" /></div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">備註</label><input id="bcNote" class="inp" type="text" value="半年配息" />
      </div>
      <label style="font-size:12px;display:flex;align-items:flex-start;gap:6px;margin-bottom:10px;padding:8px;border-radius:9px;background:var(--surface-soft);cursor:pointer;">
        <input type="checkbox" id="bcTransferStock" style="margin-top:2px;" />
        <span><b>🔁 同步記錄資金調度：美債流出 → 美股流入</b><br><span class="small-muted">勾選後會自動在「資金調度」記美債 (−) 與美股 (+)，確保當月美債損益不會少算！</span></span>
      </label>
      <button id="bcSaveBtn" type="button" class="primary-btn">✅ 寫入美債配息並重算含息 XIRR</button>
      ${logs.length ? `
        <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
          <div style="font-size:11.5px;font-weight:800;margin-bottom:4px;">歷史配息紀錄 (${logs.length} 次)</div>
          ${logs.map(l => `<div class="tl-row"><span>${CV.esc(l.date)}・${CV.esc(l.note || "")}</span><b style="color:var(--emerald);">+USD ${CV.fmt(l.amount)}</b></div>`).join("")}
        </div>` : ""}`;

    document.getElementById("bcSaveBtn").addEventListener("click", async () => {
      const dt = document.getElementById("bcDate").value || CV.localToday();
      const amt = parseFloat(document.getElementById("bcAmt").value) || 0;
      const note = document.getElementById("bcNote").value.trim() || "半年配息";
      if (amt <= 0) { CV.toast("請輸入配息金額"); return; }

      const newLogs = [...logs, { date: dt, amount: amt, note }];
      const newDiv = Number(((Number(tx.dividend) || 0) + amt).toFixed(2));
      const newMeta = Object.assign({}, m, { coupon_logs: newLogs });
      await upsertRow("fin_transactions", "transactions", Object.assign({}, tx, { dividend: newDiv, meta: newMeta }));

      // Also log dividend entry for history
      await upsertRow("fin_transactions", "transactions", {
        tx_type: "dividend", tx_date: dt, sell_date: dt, symbol: "US-BOND",
        name: `${tx.name} 配息`, broker: tx.broker || "嘉信(債券)", currency: "USD",
        shares: 1, price: amt, sell_price: 0, amount: amt, realized_pnl: amt, dividend: amt,
        dedup_key: `bond_cpn|${dt}|${tx.name}|${amt}|${Date.now()}`, note, meta: { bond_tx_id: tx.id }
      });

      if (document.getElementById("bcTransferStock").checked) {
        const targetYm = dt.slice(0, 7);
        const twd = Math.round(amt * fxRate("USD"));
        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: "us_bond",
          name: `美債配息轉出 → 美股`, broker: tx.name, currency: "USD",
          shares: 1, price: -amt, sell_price: 0, amount: -amt, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|us_bond|${dt}|-${amt}|${Date.now()}`, note, meta: { bucket: "us_bond", twd_amount: -twd, direction: "out" }
        });
        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: "us_stock",
          name: `美股轉入 ← 美債配息`, broker: tx.name, currency: "USD",
          shares: 1, price: amt, sell_price: 0, amount: amt, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|us_stock|${dt}|+${amt}|${Date.now() + 1}`, note, meta: { bucket: "us_stock", twd_amount: twd, direction: "in" }
        });
        await applyCashflowToSnapshot(targetYm, "us_bond", -amt, -twd);
        await applyCashflowToSnapshot(targetYm, "us_stock", amt, twd);
      }

      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已入帳美債配息 USD ${CV.fmt(amt)} 並更新 XIRR ✓`);
    });
    wAddModal.classList.add("open");
  }

  // ---- Dynamic Snapshot Month Editor Modal (USD-native + Editable FX Auto-Conversion!) ----
  function openEditSnapModal(s) {
    const d = ensureSnapDetails(s);
    const initFx = Number(s.fx_usd) || fxRate("USD");
    const rsuUsdInit = Number(d.cf.rsu_usd) || (initFx > 0 && d.inc.rsu ? Number((d.inc.rsu / initFx).toFixed(2)) : 0);
    document.getElementById("waTitle").textContent = `✏️ 編輯 ${s.ym} 月損益資料（支援美金＆手動改匯率）`;
    document.getElementById("waBody").innerHTML = `
      <div class="small-muted" style="margin-bottom:8px;">美股／美債／RSU 皆可直接填 <b>美金 (USD)</b>，調整匯率時自動連動換算台幣並重算 <b>${s.ym}</b> 與 <b>${nextYmOf(s.ym)}</b>！</div>
      <div style="font-weight:800;font-size:12px;margin-bottom:4px;">📈 期末投資資產＆匯率</div>
      <div class="form-2">
        <div><label class="lbl">美股總資產 (USD, 含債/RSU)</label><input id="esUs" class="inp" type="number" step="any" value="${s.us_stock_usd}" /></div>
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>USD 匯率（可手改）</span><button type="button" id="esLiveFxBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">套用 ${fxRate("USD")}</button></label>
          <input id="esFx" class="inp" type="number" step="0.001" value="${initFx}" />
        </div>
      </div>
      <div class="form-2">
        <div><label class="lbl">美債總資產 (USD)</label><input id="esBond" class="inp" type="number" step="any" value="${s.us_bond_usd}" /></div>
        <div><label class="lbl">RSU 總資產 (USD)</label><input id="esRsu" class="inp" type="number" step="any" value="${s.rsu_usd}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">台股總資產 (TWD)</label><input id="esTw" class="inp" type="number" step="any" value="${s.tw_stock_twd}" /></div>
        <div><label class="lbl">台期貨權益 (TWD)</label><input id="esFut" class="inp" type="number" step="any" value="${s.tw_futures_twd}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">Google 福儲 (TWD)</label><input id="esPen" class="inp" type="number" step="any" value="${s.pension_twd}" /></div>
        <div><label class="lbl">美股現金流 (USD)</label><input id="esCfUs" class="inp" type="number" step="any" value="${d.cf.us_stock_usd || 0}" /></div>
      </div>
      <div style="font-weight:800;font-size:12px;margin:6px 0 4px;">💸 當月各桶現金流量（美金自動 × 匯率換算）</div>
      <div class="form-2">
        <div><label class="lbl">美股現金流台幣（自動換算可手改）</label><input id="esCfUsTwd" class="inp" type="number" step="any" value="${d.cf.us_stock_twd || 0}" /></div>
        <div><label class="lbl">美債現金流 (USD)</label><input id="esCfBond" class="inp" type="number" step="any" value="${d.cf.us_bond_usd || 0}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">RSU 歸屬 (USD・自動算台幣收入)</label><input id="esCfRsu" class="inp" type="number" step="any" value="${rsuUsdInit}" /><div id="esRsuTwdHint" class="small-muted" style="font-size:10.5px;">≈ NT$ ${CV.fmt(Math.round(rsuUsdInit * initFx))}</div></div>
        <div><label class="lbl">台股現金流 (TWD)</label><input id="esCfTw" class="inp" type="number" step="any" value="${d.cf.tw_stock_twd || 0}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">期貨現金流 (TWD)</label><input id="esCfFut" class="inp" type="number" step="any" value="${d.cf.tw_futures_twd || 0}" /></div>
        <div><label class="lbl">福儲提撥 (TWD)</label><input id="esCfPen" class="inp" type="number" step="any" value="${d.cf.pension_twd || 0}" /></div>
      </div>
      <details style="margin:6px 0 10px;background:var(--surface-soft);padding:8px;border-radius:10px;">
        <summary style="font-size:12px;">💵 展開編輯本月收入＆支出細項</summary>
        <div class="form-2" style="margin-top:8px;">
          <div><label class="lbl">稅前薪資 (TWD)</label><input id="esIncSal" class="inp" type="number" value="${d.inc.salary || 0}" /></div>
          <div><label class="lbl">RSU 收入 (TWD・連動上方USD)</label><input id="esIncRsu" class="inp" type="number" value="${d.inc.rsu || Math.round(rsuUsdInit * initFx)}" /></div>
          <div><label class="lbl">活存/定存/儲蓄險息</label><input id="esIncInt" class="inp" type="number" value="${(d.inc.int_cash || 0) + (d.inc.int_twd_cd || 0) + (d.inc.int_fx_cd || 0) + (d.inc.int_twd_ins || 0) + (d.inc.int_fx_ins || 0)}" /></div>
          <div><label class="lbl">信用卡/發票回饋</label><input id="esIncCard" class="inp" type="number" value="${d.inc.int_card || 0}" /></div>
          <div><label class="lbl">月花費（生活）</label><input id="esExpLiv" class="inp" type="number" value="${d.exp.living || 0}" /></div>
          <div><label class="lbl">旅遊／稅費／保險</label><input id="esExpTax" class="inp" type="number" value="${(d.exp.travel || 0) + (d.exp.tax || 0) + (d.exp.insurance || 0)}" /></div>
          <div><label class="lbl">房貸本金</label><input id="esExpMp" class="inp" type="number" value="${d.exp.mortgage_prin || 0}" /></div>
          <div><label class="lbl">信貸本金</label><input id="esExpLp" class="inp" type="number" value="${d.exp.loan_prin || 0}" /></div>
        </div>
      </details>
      <button id="esSaveBtn" type="button" class="primary-btn">💾 儲存並連鎖重算本月＆隔月損益</button>`;

    const esFxEl = document.getElementById("esFx");
    const esCfUsEl = document.getElementById("esCfUs");
    const esCfUsTwdEl = document.getElementById("esCfUsTwd");
    const esCfRsuEl = document.getElementById("esCfRsu");
    const esIncRsuEl = document.getElementById("esIncRsu");
    const esRsuHint = document.getElementById("esRsuTwdHint");
    function syncEsUsdTwd() {
      const fx = parseFloat(esFxEl.value) || fxRate("USD");
      const cfUs = parseFloat(esCfUsEl.value) || 0;
      const rsuU = parseFloat(esCfRsuEl.value) || 0;
      esCfUsTwdEl.value = Math.round(cfUs * fx);
      esIncRsuEl.value = Math.round(rsuU * fx);
      if (esRsuHint) esRsuHint.textContent = `≈ NT$ ${CV.fmt(Math.round(rsuU * fx))}（× ${fx}）`;
    }
    esFxEl.addEventListener("input", syncEsUsdTwd);
    esCfUsEl.addEventListener("input", syncEsUsdTwd);
    esCfRsuEl.addEventListener("input", syncEsUsdTwd);
    document.getElementById("esLiveFxBtn").addEventListener("click", () => {
      esFxEl.value = fxRate("USD");
      syncEsUsdTwd();
      CV.toast(`已套用最新${fxSourceLabel()} USD ${fxRate("USD")}`);
    });

    document.getElementById("esSaveBtn").addEventListener("click", async () => {
      s.us_stock_usd = parseFloat(document.getElementById("esUs").value) || 0;
      s.fx_usd = parseFloat(document.getElementById("esFx").value) || 31.5;
      s.us_bond_usd = parseFloat(document.getElementById("esBond").value) || 0;
      s.rsu_usd = parseFloat(document.getElementById("esRsu").value) || 0;
      s.tw_stock_twd = parseFloat(document.getElementById("esTw").value) || 0;
      s.tw_futures_twd = parseFloat(document.getElementById("esFut").value) || 0;
      s.pension_twd = parseFloat(document.getElementById("esPen").value) || 0;
      d.cf.us_stock_usd = parseFloat(document.getElementById("esCfUs").value) || 0;
      d.cf.us_stock_twd = parseFloat(document.getElementById("esCfUsTwd").value) || 0;
      d.cf.us_bond_usd = parseFloat(document.getElementById("esCfBond").value) || 0;
      d.cf.rsu_usd = parseFloat(document.getElementById("esCfRsu").value) || 0;
      d.cf.tw_stock_twd = parseFloat(document.getElementById("esCfTw").value) || 0;
      d.cf.tw_futures_twd = parseFloat(document.getElementById("esCfFut").value) || 0;
      d.cf.pension_twd = parseFloat(document.getElementById("esCfPen").value) || 0;
      d.inc.salary = parseFloat(document.getElementById("esIncSal").value) || 0;
      d.inc.rsu = parseFloat(document.getElementById("esIncRsu").value) || 0;
      d.inc.pension_match = d.cf.pension_twd;
      d.inc.int_cash = parseFloat(document.getElementById("esIncInt").value) || 0;
      d.inc.int_twd_cd = 0; d.inc.int_fx_cd = 0; d.inc.int_twd_ins = 0; d.inc.int_fx_ins = 0;
      d.inc.int_card = parseFloat(document.getElementById("esIncCard").value) || 0;
      d.exp.living = parseFloat(document.getElementById("esExpLiv").value) || 0;
      d.exp.tax = parseFloat(document.getElementById("esExpTax").value) || 0;
      d.exp.travel = 0; d.exp.insurance = 0;
      d.exp.mortgage_prin = parseFloat(document.getElementById("esExpMp").value) || 0;
      d.exp.loan_prin = parseFloat(document.getElementById("esExpLp").value) || 0;

      await recalcAllSnapshots(true, new Set([s.ym, nextYmOf(s.ym)]));
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已更新 ${s.ym} 並連鎖重算 ${nextYmOf(s.ym)} 損益 ✓`);
    });
    wAddModal.classList.add("open");
  }

  // ---- Batch Paste Importer Logic ----
  const wPasteModal = document.getElementById("wPasteModal");
  let parsedBatchRows = [];
  function openPasteModal() {
    parsedBatchRows = [];
    document.getElementById("wpPreviewBox").innerHTML = "";
    document.getElementById("wpCommitBtn").style.display = "none";
    wPasteModal.classList.add("open");
  }
  document.getElementById("wpCloseBtn").addEventListener("click", () => wPasteModal.classList.remove("open"));
  wPasteModal.addEventListener("click", e => { if (e.target === wPasteModal) wPasteModal.classList.remove("open"); });

  function parseDateLoose(s) {
    const t = String(s || "").trim();
    let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(t);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
    if (m) return `${m[3]}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`;
    return "";
  }
  function parseNumLoose(s) {
    const n = parseFloat(String(s || "").replace(/[$,%\s]/g, ""));
    return isNaN(n) ? 0 : n;
  }

  document.getElementById("wpParseBtn").addEventListener("click", () => {
    const raw = document.getElementById("wpInput").value.trim();
    const defType = document.getElementById("wpType").value;
    const defCcy = document.getElementById("wpCcy").value;
    const existingKeys = new Set(W.transactions.map(t => t.dedup_key).filter(Boolean));
    const rows = [];
    if (!raw) { CV.toast("請先貼上表格文字或 JSON"); return; }
    if (raw.startsWith("[") || raw.startsWith("{")) {
      try {
        const j = JSON.parse(raw);
        const arr = Array.isArray(j) ? j : (j.transactions || [j]);
        arr.forEach(o => {
          const dt = parseDateLoose(o.tx_date || o.date || o.ex_date) || CV.localToday();
          const sym = String(o.symbol || o.ticker || o.代號 || "").trim();
          const sh = parseNumLoose(o.shares ?? o.qty ?? o.股數 ?? 1);
          const pr = parseNumLoose(o.price ?? o.dividend ?? o.配息 ?? o.買入價格 ?? 0);
          const amt = parseNumLoose(o.amount ?? o.cost ?? o.配息總額 ?? (sh * pr));
          const type = o.tx_type || defType;
          const dkey = `${type}|${dt}|${sym}|${sh.toFixed(4)}|${pr.toFixed(4)}|${amt.toFixed(2)}`;
          rows.push({
            tx_type: type, tx_date: dt, sell_date: parseDateLoose(o.sell_date) || null,
            symbol: sym, name: String(o.name || o.股名 || sym), broker: String(o.broker || o.券商 || ""),
            currency: o.currency || defCcy, shares: sh, price: pr, sell_price: parseNumLoose(o.sell_price),
            amount: amt, realized_pnl: parseNumLoose(o.realized_pnl), dividend: type === "dividend" ? amt : parseNumLoose(o.dividend),
            dedup_key: dkey, note: String(o.note || ""), meta: {}, _dup: existingKeys.has(dkey)
          });
        });
      } catch (e) { CV.toast("JSON 解析失敗：" + e.message); return; }
    } else {
      const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const sep = lines[0].includes("\t") ? "\t" : ",";
      lines.forEach(line => {
        const cols = line.split(sep).map(c => c.trim().replace(/^"|"$/g, ""));
        if (cols.length < 2) return;
        if (/^(index|date|symbol|代號|日期|股名|結算)/i.test(cols[0]) || /除息日|買入日期/.test(line)) return;
        let dt = "", sym = "", sh = 1, pr = 0, amt = 0, name = "";
        const dateIdx = cols.findIndex(c => !!parseDateLoose(c));
        dt = dateIdx >= 0 ? parseDateLoose(cols[dateIdx]) : CV.localToday();
        if (defType === "dividend") {
          const nonDate = cols.filter((_, i) => i !== dateIdx && !/^\d+(\.0)?$/.test(cols[i]));
          sym = (nonDate[0] || cols[0] || "").trim();
          const nums = cols.filter((_, i) => i !== dateIdx).map(parseNumLoose).filter(n => n > 0);
          amt = nums[nums.length - 1] || 0; pr = amt; sh = 1; name = `${sym} 配息`;
        } else {
          const symCol = cols.find((c, i) => i !== dateIdx && /^[A-Z0-9.:-]{1,10}$/i.test(c) && !/^\d+(\.\d+)?$/.test(c));
          const twSym = cols.find((c, i) => i !== dateIdx && /^\d{4,6}$/.test(c));
          sym = (symCol || twSym || cols[0] || "").trim(); name = sym;
          const nums = cols.filter((c, i) => i !== dateIdx && c !== sym).map(parseNumLoose).filter(n => n > 0);
          sh = nums[0] || 1; pr = nums[1] || 0; amt = nums[2] || Number((sh * pr).toFixed(2));
        }
        if (!sym || (amt <= 0 && pr <= 0)) return;
        const dkey = `${defType}|${dt}|${sym}|${Number(sh).toFixed(4)}|${Number(pr).toFixed(4)}|${Number(amt).toFixed(2)}`;
        rows.push({
          tx_type: defType, tx_date: dt, sell_date: null, symbol: sym, name, broker: defType === "rsu" ? "RSU" : "",
          currency: defCcy, shares: sh, price: pr, sell_price: 0, amount: amt, realized_pnl: 0,
          dividend: defType === "dividend" ? amt : 0, dedup_key: dkey, note: "批次貼上匯入", meta: {}, _dup: existingKeys.has(dkey)
        });
      });
    }
    parsedBatchRows = rows;
    const freshCnt = rows.filter(r => !r._dup).length;
    const prevEl = document.getElementById("wpPreviewBox");
    if (!rows.length) {
      prevEl.innerHTML = `<div class="small-muted" style="color:var(--rose);">未解析出有效資料。</div>`;
      document.getElementById("wpCommitBtn").style.display = "none"; return;
    }
    prevEl.innerHTML = `<div class="small-muted" style="margin-bottom:5px;">共解析 <b>${rows.length}</b> 筆（新增 <b>${freshCnt}</b> 筆、重複略過 ${rows.length - freshCnt} 筆）：</div>` +
      rows.slice(0, 20).map(r => `
        <div style="font-size:11.5px;padding:4px 6px;border-bottom:1px solid var(--border);opacity:${r._dup ? 0.5 : 1};display:flex;justify-content:space-between;">
          <span>${r._dup ? "🔁 " : "✅ "}${CV.esc(r.tx_date)}・<b>${CV.esc(r.symbol)}</b>・${r.shares} × ${r.price}</span>
          <b>${r.currency} ${CV.fmt(r.amount)}</b>
        </div>`).join("");
    const btn = document.getElementById("wpCommitBtn");
    btn.style.display = freshCnt > 0 ? "block" : "none";
    btn.textContent = `✅ 寫入 ${freshCnt} 筆新紀錄`;
  });

  document.getElementById("wpCommitBtn").addEventListener("click", async () => {
    const fresh = parsedBatchRows.filter(r => !r._dup);
    if (!fresh.length) return;
    const u = CV.getUser();
    const toInsert = fresh.map(r => {
      const clean = Object.assign({}, r, { id: CV.uuid(), owner_id: u ? u.id : "local" });
      delete clean._dup; return clean;
    });
    W.transactions.unshift(...toInsert);
    const updatedPositions = [];
    if (document.getElementById("wpUpdatePos").checked) {
      toInsert.forEach(tx => {
        if (tx.tx_type === "dividend" || !tx.symbol) return;
        const pos = W.positions.find(p => normSym(p.symbol) === normSym(tx.symbol));
        if (pos) { pos.shares = Number((Number(pos.shares) + Number(tx.shares)).toFixed(6)); updatedPositions.push(pos); }
      });
    }
    saveW();
    if (CV.isCloud()) {
      await batchUpsert("fin_transactions", toInsert);
      if (updatedPositions.length) await batchUpsert("fin_positions", updatedPositions);
    }
    document.getElementById("wpInput").value = "";
    wPasteModal.classList.remove("open");
    CV.renderAll();
    CV.toast(`成功匯入 ${toInsert.length} 筆紀錄 ✓`);
  });

  // ---- 1-Click Monthly Snapshot Modal (Auto-pulls Cashflows + Live Editable FX!) ----
  const wSnapModal = document.getElementById("wSnapModal");
  function updateSnapModalPreview() {
    const fx = parseFloat(document.getElementById("wsFx").value) || fxRate("USD");
    const cfUs = parseFloat(document.getElementById("wsCfUs").value) || 0;
    const cfRsu = parseFloat(document.getElementById("wsCfRsu").value) || 0;
    const uLbl = document.getElementById("wsCfUsTwdLbl");
    const rLbl = document.getElementById("wsCfRsuTwdLbl");
    if (uLbl) uLbl.textContent = cfUs !== 0 ? `≈ NT$ ${CV.fmt(Math.round(cfUs * fx))}` : "";
    if (rLbl) rLbl.textContent = cfRsu !== 0 ? `≈ NT$ ${CV.fmt(Math.round(cfRsu * fx))}` : "";
    const t = computeTotals();
    const usAllTwd = Math.round((t.usStockUsd + t.usBondUsd) * fx);
    document.getElementById("wsAutoSummary").innerHTML = `
      <div><b>依指定匯率 USD ${fx} 即時彙總：</b></div>
      <div>🇺🇸 美股含債 $${CV.fmt(t.usStockUsd + t.usBondUsd)} (約 NT$${CV.fmt(usAllTwd)})｜🏦 美債 $${CV.fmt(t.usBondUsd)}</div>
      <div>🇹🇼 台股 NT$${CV.fmt(t.twStockTwd)}｜📉 期貨權益 NT$${CV.fmt(t.futuresMargin + t.futFloatTwd)}｜💎 淨資產 NT$${CV.fmt(t.netWorth)}</div>
    `;
  }
  function fillSnapCashflows(ym, preferLedger = false) {
    const exist = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
    const d = exist ? ensureSnapDetails(exist) : null;
    const led = sumMonthCashflows(ym);
    const useLed = preferLedger || !d;
    document.getElementById("wsCfUs").value = useLed ? led.us_stock_usd : (d.cf.us_stock_usd || led.us_stock_usd || 0);
    document.getElementById("wsCfBond").value = useLed ? led.us_bond_usd : (d.cf.us_bond_usd || led.us_bond_usd || 0);
    document.getElementById("wsCfRsu").value = useLed ? led.rsu_usd : (d.cf.rsu_usd || led.rsu_usd || 0);
    document.getElementById("wsCfTw").value = useLed ? led.tw_stock_twd : (d.cf.tw_stock_twd || led.tw_stock_twd || 0);
    document.getElementById("wsCfFut").value = useLed ? led.tw_futures_twd : (d.cf.tw_futures_twd || led.tw_futures_twd || 0);
    document.getElementById("wsCfPen").value = useLed ? led.pension_twd : (d.cf.pension_twd || led.pension_twd || 0);
    updateSnapModalPreview();
  }
  function openSnapshotModal() {
    const ym = CV.getUi().ym;
    document.getElementById("wsYm").value = ym;
    document.getElementById("wsFx").value = fxRate("USD");
    fillSnapCashflows(ym, false);
    wSnapModal.classList.add("open");
  }
  ["wsFx", "wsCfUs", "wsCfRsu"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("input", updateSnapModalPreview);
  });
  document.getElementById("wsYm").addEventListener("change", e => fillSnapCashflows(e.target.value, false));
  document.getElementById("wsResetFxBtn").addEventListener("click", () => {
    document.getElementById("wsFx").value = fxRate("USD");
    updateSnapModalPreview();
    CV.toast(`已帶入${fxSourceLabel()} USD ${fxRate("USD")}`);
  });
  document.getElementById("wsPullCfBtn").addEventListener("click", () => {
    const ym = document.getElementById("wsYm").value || CV.getUi().ym;
    const led = sumMonthCashflows(ym);
    fillSnapCashflows(ym, true);
    CV.toast(`已從「資金調度」帶入 ${ym} 共 ${led.count} 筆匯入／匯出 ✓`);
  });
  document.getElementById("wsCloseBtn").addEventListener("click", () => wSnapModal.classList.remove("open"));
  wSnapModal.addEventListener("click", e => { if (e.target === wSnapModal) wSnapModal.classList.remove("open"); });
  document.getElementById("wsCommitBtn").addEventListener("click", async () => {
    const ym = document.getElementById("wsYm").value || CV.getUi().ym;
    const fx = parseFloat(document.getElementById("wsFx").value) || fxRate("USD");
    const t = computeTotals();
    const exist = W.snapshots.find(s => s.ym === ym);
    const prevDet = exist && exist.details ? JSON.parse(JSON.stringify(exist.details)) : {};
    prevDet.us_includes_bond_rsu = true;
    prevDet.cf = Object.assign({ us_stock_usd: 0, us_stock_twd: 0, us_bond_usd: 0, rsu_usd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0 }, prevDet.cf || {});
    prevDet.cf.us_stock_usd = parseFloat(document.getElementById("wsCfUs").value) || 0;
    prevDet.cf.us_stock_twd = Math.round(prevDet.cf.us_stock_usd * fx);
    prevDet.cf.us_bond_usd = parseFloat(document.getElementById("wsCfBond").value) || 0;
    prevDet.cf.rsu_usd = parseFloat(document.getElementById("wsCfRsu").value) || 0;
    prevDet.cf.tw_stock_twd = parseFloat(document.getElementById("wsCfTw").value) || 0;
    prevDet.cf.tw_futures_twd = parseFloat(document.getElementById("wsCfFut").value) || 0;
    prevDet.cf.pension_twd = parseFloat(document.getElementById("wsCfPen").value) || 0;
    if (prevDet.cf.rsu_usd > 0) {
      prevDet.inc = Object.assign({}, prevDet.inc || {});
      prevDet.inc.rsu = Math.round(prevDet.cf.rsu_usd * fx);
    }
    // Auto-fill mortgage & loan principal/interest from amortization schedule if not yet filled for this month!
    const loanSched = getLoanScheduleForMonth(ym);
    if (loanSched.items.length) {
      prevDet.exp = Object.assign({}, prevDet.exp || {});
      if (!Number(prevDet.exp.mortgage_prin) && loanSched.mortgage_prin > 0) prevDet.exp.mortgage_prin = loanSched.mortgage_prin;
      if (!Number(prevDet.exp.mortgage_int) && loanSched.mortgage_int > 0) prevDet.exp.mortgage_int = loanSched.mortgage_int;
      if (!Number(prevDet.exp.loan_prin) && loanSched.loan_prin > 0) prevDet.exp.loan_prin = loanSched.loan_prin;
      if (!Number(prevDet.exp.loan_int) && loanSched.loan_int > 0) prevDet.exp.loan_int = loanSched.loan_int;
    }

    const googPos = W.positions.find(p => p.symbol === "GOOG");
    const rsuSh = W.transactions.filter(x => x.tx_type === "rsu" && !x.sell_date).reduce((s, x) => s + (Number(x.shares) || 0), 0);
    const rsuValUsd = googPos ? Math.round(rsuSh * Number(googPos.last_price) * 100) / 100 : (exist ? exist.rsu_usd : 0);

    const row = {
      id: exist ? exist.id : CV.uuid(), ym, snap_date: CV.localToday(), is_forecast: false, fx_usd: fx,
      net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
      liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
      total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
      us_stock_usd: Math.round((t.usStockUsd + t.usBondUsd) * 100) / 100,
      us_bond_usd: Math.round(t.usBondUsd * 100) / 100,
      rsu_usd: rsuValUsd,
      tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
      pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0,
      income_twd: exist ? exist.income_twd : 0, expense_twd: exist ? exist.expense_twd : 0, savings_twd: 0,
      details: prevDet
    };
    await upsertRow("fin_monthly_snapshots", "snapshots", row, "owner_id,ym");
    await recalcAllSnapshots(true, new Set([ym, nextYmOf(ym)]));
    wSnapModal.classList.remove("open");
    CV.renderAll();
    CV.toast(`已以 USD ${fx} 建立 ${ym} 快照並自動重算損益 ✓`);
  });

  // ---- RSU Forecast Modal ----
  const wRsuModal = document.getElementById("wRsuModal");
  function openRsuModal() {
    const goog = W.positions.find(p => p.symbol === "GOOG");
    const [y, m] = CV.localYm().split("-").map(Number);
    const nextM = new Date(y, m, 1);
    document.getElementById("wrStartYm").value = `${nextM.getFullYear()}-${String(nextM.getMonth() + 1).padStart(2, "0")}`;
    if (goog && goog.last_price > 0) document.getElementById("wrPrice").value = goog.last_price;
    document.getElementById("wrFx").value = fxRate("USD");
    wRsuModal.classList.add("open");
  }
  document.getElementById("wrCloseBtn").addEventListener("click", () => wRsuModal.classList.remove("open"));
  wRsuModal.addEventListener("click", e => { if (e.target === wRsuModal) wRsuModal.classList.remove("open"); });
  document.getElementById("wrCommitBtn").addEventListener("click", async () => {
    const startYm = document.getElementById("wrStartYm").value;
    const months = Math.max(1, Math.min(24, Number(document.getElementById("wrMonths").value) || 12));
    const sh = parseFloat(document.getElementById("wrShares").value) || 0;
    const pr = parseFloat(document.getElementById("wrPrice").value) || 0;
    const netPct = (parseFloat(document.getElementById("wrNetPct").value) || 70) / 100;
    const fx = parseFloat(document.getElementById("wrFx").value) || fxRate("USD");
    if (!startYm || sh <= 0 || pr <= 0) { CV.toast("請輸入有效股數與股價"); return; }

    const t = computeTotals();
    const [sy, sm] = startYm.split("-").map(Number);
    const monthlyAddUsd = sh * pr * netPct;
    const u = CV.getUser();
    const created = [];
    for (let i = 0; i < months; i++) {
      const d = new Date(sy, sm - 1 + i, 25);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const exist = W.snapshots.find(s => s.ym === ym);
      if (exist && !exist.is_forecast) continue;
      const cumAddUsd = monthlyAddUsd * (i + 1);
      const cumAddTwd = cumAddUsd * fx;
      const row = {
        id: exist ? exist.id : CV.uuid(), owner_id: u ? u.id : "local",
        ym, snap_date: `${ym}-25`, is_forecast: true, fx_usd: fx,
        net_worth: Math.round(t.netWorth + cumAddTwd), total_assets: Math.round(t.totalAssets + cumAddTwd),
        liquid_assets: Math.round(t.liquidAssets + cumAddTwd), fixed_assets: Math.round(t.fixedAssets),
        total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
        us_stock_usd: Math.round(t.usStockUsd + t.usBondUsd + cumAddUsd), us_bond_usd: Math.round(t.usBondUsd),
        rsu_usd: Math.round(cumAddUsd), tw_stock_twd: Math.round(t.twStockTwd),
        tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd), pension_twd: Math.round(t.pensionTwd),
        invest_pnl_twd: 0, income_twd: Math.round(monthlyAddUsd * fx), expense_twd: 0, savings_twd: Math.round(monthlyAddUsd * fx),
        details: { us_includes_bond_rsu: true, rsu_shares_mo: sh, rsu_price: pr, net_pct: netPct }
      };
      const idx = W.snapshots.findIndex(x => x.ym === ym);
      if (idx >= 0) W.snapshots[idx] = row; else W.snapshots.push(row);
      created.push(row);
    }
    saveW();
    if (CV.isCloud() && created.length) await batchUpsert("fin_monthly_snapshots", created, "owner_id,ym");
    wRsuModal.classList.remove("open");
    CV.renderAll();
    CV.toast(`已產生 ${created.length} 個月 RSU 預估排程 ✓`);
  });

  // ---- Add Position / Account / Bill Modals ----
  function openAddPosModal() {
    document.getElementById("waTitle").textContent = "➕ 新增持股／期貨／美債";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">市場</label><select id="npMkt" class="sel">${Object.entries(MARKET_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div><label class="lbl">券商</label><input id="npBroker" class="inp" type="text" placeholder="嘉信 / 永豐 / IB" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">代號 *</label><input id="npSym" class="inp" type="text" placeholder="GOOG / 2330" /></div>
        <div><label class="lbl">名稱</label><input id="npName" class="inp" type="text" placeholder="台積電 / Google" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">股數／口數</label><input id="npSh" class="inp" type="number" step="any" value="0" /></div>
        <div><label class="lbl">現價（原幣）</label><input id="npPr" class="inp" type="number" step="any" value="0" /></div>
      </div>
      <button id="npSaveBtn" type="button" class="primary-btn">新增標的</button>`;
    document.getElementById("npSaveBtn").addEventListener("click", async () => {
      const mkt = document.getElementById("npMkt").value;
      const sym = document.getElementById("npSym").value.trim().toUpperCase();
      if (!sym) { CV.toast("請輸入代號"); return; }
      const ccy = (mkt === "TW" || mkt === "FUTURES") ? "TWD" : "USD";
      const qsym = mkt === "UK_ETF" ? `${sym}.L` : (mkt === "TW" && !sym.includes(".") ? `${sym}.TW` : sym);
      await upsertRow("fin_positions", "positions", {
        market: mkt, broker: document.getElementById("npBroker").value.trim(),
        symbol: sym, quote_symbol: qsym, name: document.getElementById("npName").value.trim() || sym,
        currency: ccy, shares: parseFloat(document.getElementById("npSh").value) || 0,
        avg_cost: parseFloat(document.getElementById("npPr").value) || 0,
        last_price: parseFloat(document.getElementById("npPr").value) || 0,
        multiplier: mkt === "FUTURES" ? 50 : 1, manual_price: mkt === "BOND", meta: {}, sort_order: W.positions.length + 1
      });
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast("已新增標的 ✓");
    });
    wAddModal.classList.add("open");
  }

  function openAddAcctModal() {
    document.getElementById("waTitle").textContent = "➕ 新增銀行帳戶／定存／儲蓄險／貸款";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">類型</label><select id="naType" class="sel">${Object.entries(ACCT_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div><label class="lbl">幣別</label><select id="naCcy" class="sel"><option value="TWD">TWD</option><option value="USD">USD</option><option value="AUD">AUD</option><option value="JPY">JPY</option></select></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">名稱 *</label><input id="naName" class="inp" type="text" placeholder="例：永豐大戶活存" /></div>
        <div><label class="lbl">餘額（原幣）</label><input id="naBal" class="inp" type="number" step="any" value="0" /></div>
      </div>
      <button id="naSaveBtn" type="button" class="primary-btn">新增帳戶</button>`;
    document.getElementById("naSaveBtn").addEventListener("click", async () => {
      const name = document.getElementById("naName").value.trim();
      if (!name) { CV.toast("請輸入名稱"); return; }
      await upsertRow("fin_accounts", "accounts", {
        acct_type: document.getElementById("naType").value, name, institution: name,
        currency: document.getElementById("naCcy").value, balance: parseFloat(document.getElementById("naBal").value) || 0,
        rate: 0, meta: {}, sort_order: W.accounts.length + 1
      });
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast("已新增帳戶 ✓");
    });
    wAddModal.classList.add("open");
  }

  function openAddBillModal() {
    const ym = CV.getUi().ym;
    document.getElementById("waTitle").textContent = `➕ 新增 ${ym} 帳單`;
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">銀行 *</label><input id="nbillBank" class="inp" type="text" placeholder="例：台新" /></div>
        <div><label class="lbl">卡片／項目 *</label><input id="nbillCard" class="inp" type="text" placeholder="例：主力信用卡" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">應繳金額 NT$</label><input id="nbillAmt" class="inp" type="number" value="0" /></div>
        <div><label class="lbl">繳款截止日</label><input id="nbillDue" class="inp" type="date" value="${ym}-15" /></div>
      </div>
      <button id="nbillSaveBtn" type="button" class="primary-btn">加入本月帳單</button>`;
    document.getElementById("nbillSaveBtn").addEventListener("click", async () => {
      const bank = document.getElementById("nbillBank").value.trim();
      const card = document.getElementById("nbillCard").value.trim();
      if (!bank || !card) { CV.toast("請填寫銀行與卡片名稱"); return; }
      const amt = parseFloat(document.getElementById("nbillAmt").value) || 0;
      await upsertRow("fin_monthly_bills", "bills", {
        ym, bank, card_name: card, autopay: true, amount: amt, paid_amount: 0, prepaid_amount: 0,
        unpaid_amount: amt, statement_date: "", due_date: document.getElementById("nbillDue").value,
        paid_date: "", note: "", sort_order: W.bills.length + 1
      });
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast("已新增帳單 ✓");
    });
    wAddModal.classList.add("open");
  }

  // ---- Settings Actions: Recalc All, Historical Import (Clean Replace), Google Sheets Backup ----
  const recalcBtn = document.getElementById("settingsRecalcBtn");
  if (recalcBtn) {
    recalcBtn.addEventListener("click", async () => {
      CV.toast("正在依 81 欄公式重算全部月份...");
      const cnt = await recalcAllSnapshots(true, null);
      CV.renderAll();
      CV.toast(`已完成 ${cnt} 個月份連鎖重算並同步雲端 ✓`);
    });
  }

  const histInp = document.getElementById("importWealthHistoryFile");
  const histBtn = document.getElementById("importWealthHistoryBtn");
  if (histBtn && histInp) {
    histBtn.addEventListener("click", () => histInp.click());
    histInp.addEventListener("change", () => {
      const f = histInp.files && histInp.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = async () => {
        try {
          const p = JSON.parse(r.result);
          if (!Array.isArray(p.accounts) || !Array.isArray(p.monthly_snapshots)) {
            throw new Error("請選擇 wealth_history_import.json");
          }
          if (!confirm(`即將匯入並覆蓋更新 (v${p.schema_version || 3})：\n• 帳戶・定存・儲蓄險・房信貸 ${p.accounts.length} 筆\n• 持股與期貨 ${p.positions.length} 筆\n• 交易・定存・儲蓄險・現金流・配息 ${p.transactions.length} 筆\n• 81欄完整月損益快照 ${p.monthly_snapshots.length} 個月\n• 歷年帳單 ${p.monthly_bills.length} 筆\n\n（會先清除舊版匯入避免重複）確定同步至 Supabase？`)) return;

          CV.toast("正在清理舊匯入並寫入 v3 完整資料（約 6 秒）...");
          const uid = CV.getUser() ? CV.getUser().id : "local";
          const stamp = arr => arr.map(x => Object.assign({ id: CV.uuid(), owner_id: uid }, x, { owner_id: uid }));
          const accounts = stamp(p.accounts);
          const positions = stamp(p.positions);
          const transactions = stamp(p.transactions);
          const snapshots = stamp(p.monthly_snapshots);
          const bills = stamp(p.monthly_bills);

          W.accounts = accounts; W.positions = positions; W.transactions = transactions;
          W.snapshots = snapshots; W.bills = bills;
          saveW();

          if (CV.isCloud()) {
            const sb = CV.getSb();
            for (const tbl of ["fin_accounts", "fin_positions", "fin_transactions", "fin_monthly_bills"]) {
              const { error } = await sb.from(tbl).delete().eq("owner_id", uid);
              if (error) throw error;
            }
            await batchUpsert("fin_accounts", accounts);
            await batchUpsert("fin_positions", positions);
            await batchUpsert("fin_transactions", transactions);
            await batchUpsert("fin_monthly_snapshots", snapshots, "owner_id,ym");
            await batchUpsert("fin_monthly_bills", bills);
          }
          CV.renderAll();
          CV.toast(`🎉 v3 完整歷史總表匯入完成（共 ${transactions.length + bills.length + snapshots.length} 筆）✓`);
        } catch (err) {
          CV.toast("匯入失敗：" + (err.message || err));
        } finally { histInp.value = ""; }
      };
      r.readAsText(f);
    });
  }

  const bUrlInp = document.getElementById("backupUrlInp");
  const bPinInp = document.getElementById("backupPinInp");
  const bSaveBtn = document.getElementById("backupUrlSaveBtn");
  const bTrigBtn = document.getElementById("triggerSheetsBackupBtn");
  if (bUrlInp) bUrlInp.value = backupCfg.url || "";
  if (bPinInp) bPinInp.value = backupCfg.pin || "";
  if (bSaveBtn) bSaveBtn.addEventListener("click", () => { saveBackupCfg(bUrlInp.value, bPinInp.value); CV.toast("已儲存 Google 試算表備份網址 ✓"); });
  if (bTrigBtn) {
    bTrigBtn.addEventListener("click", async () => {
      if (!backupCfg.url) { CV.toast("請先點「☁️ 開啟 Supabase 連線與登入」填入 backup_to_sheets.gs 部署網址！"); return; }
      CV.toast("正在觸發 Google 試算表鏡像備份...");
      try {
        const res = await fetch(backupCfg.url, { method: "POST", body: JSON.stringify({ pin: backupCfg.pin || "" }) });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || "備份失敗");
        CV.toast(`✅ 已完成 Google 試算表備份（${data.tables} 張表，${data.time}）`);
      } catch (err) { CV.toast("備份呼叫失敗：" + (err.message || err)); }
    });
  }

  function renderSettingsFx() {
    const mount = document.getElementById("settingsFxMount");
    if (!mount) return;
    const pref = loadFxPref();
    const rawUsd = Number(pref.raw && pref.raw.USD) || 0;
    const rawAud = Number(pref.raw && pref.raw.AUD) || 0;
    const rawJpy = Number(pref.raw && pref.raw.JPY) || 0;
    const bUsd = Number((pref.bonus && pref.bonus.USD) ?? 0.031);
    const bAud = Number((pref.bonus && pref.bonus.AUD) ?? 0.05);
    const bJpy = Number((pref.bonus && pref.bonus.JPY) ?? 0);
    const srcText = pref.source === "esun_sheet"
      ? "🟢 玉山銀行（Google 試算表 IMPORTHTML 即時同步）"
      : (pref.source === "esun"
        ? "🟢 玉山銀行官網即期買入"
        : (pref.source === "bot" ? (pref.fallback ? "🟡 台灣銀行即期買入（玉山備援）" : "🟢 台灣銀行官方 CSV 即期買入") : "⚪ 尚未更新／手動匯率"));
    mount.innerHTML = `
      <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:9px 11px;margin-bottom:10px;font-size:11.5px;line-height:1.6;">
        <div><b>目前匯率來源：</b>${srcText}${pref.updated_at ? ` <span class="small-muted">(${String(pref.updated_at).slice(0, 16).replace("T", " ")})</span>` : ""}</div>
        ${rawUsd > 0 ? `<div class="small-muted">原始牌告即期買入：USD ${rawUsd} ${bUsd ? `(${bUsd >= 0 ? "+" : ""}${bUsd} → <b>${fxRate("USD")}</b>)` : ""}・AUD ${rawAud || "—"} ${rawAud && bAud ? `(${bAud >= 0 ? "+" : ""}${bAud} → <b>${fxRate("AUD")}</b>)` : ""}</div>` : `<div class="small-muted">在 Google 試算表 Apps Script 啟用 <code>syncEsunFxFromSheet</code> 後，即可 100% 同步試算表 <code>=IMPORTHTML</code> 玉山即時匯率並自動加上讓分！</div>`}
        ${pref.note ? `<div style="color:var(--warn);margin-top:2px;">⚠️ ${CV.esc(pref.note)}</div>` : ""}
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">🏦 匯率抓取銀行來源</label>
        <select id="sfxBankSel" class="inp">
          <option value="esun" ${pref.bank !== "bot" ? "selected" : ""}>玉山銀行（優先用 Google 試算表 IMPORTHTML 同步，備援台銀）</option>
          <option value="bot" ${pref.bank === "bot" ? "selected" : ""}>台灣銀行官方 CSV 即期買入（flcsv/0/day）</option>
        </select>
      </div>
      <div class="form-2">
        <div><label class="lbl">🇺🇸 USD 採用匯率</label><input id="sfxUsd" class="inp" type="number" step="0.001" value="${fxRate("USD")}" /></div>
        <div><label class="lbl">✨ USD 讓分（預設 +0.031）</label><input id="sfxBonusUsd" class="inp" type="number" step="0.001" value="${bUsd}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">🇦🇺 AUD 採用匯率</label><input id="sfxAud" class="inp" type="number" step="0.001" value="${fxRate("AUD")}" /></div>
        <div><label class="lbl">✨ AUD 讓分（預設 +0.05）</label><input id="sfxBonusAud" class="inp" type="number" step="0.001" value="${bAud}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">🇯🇵 JPY 採用匯率</label><input id="sfxJpy" class="inp" type="number" step="0.0001" value="${fxRate("JPY")}" /></div>
        <div><label class="lbl">✨ JPY 讓分</label><input id="sfxBonusJpy" class="inp" type="number" step="0.0001" value="${bJpy}" /></div>
      </div>
      <div class="row-actions" style="margin-top:6px;">
        <button id="sfxSaveBtn" type="button" class="primary-btn" style="flex:1;padding:9px 10px;font-size:12.5px;">💾 儲存讓分並套用匯率</button>
        <button id="sfxRefreshBtn" type="button" class="ghost-btn" style="flex:1;padding:9px 10px;font-size:12.5px;">🔄 立即重抓匯率＆股價</button>
      </div>
    `;
    const syncPreview = (ccy, rawVal, bonusId, rateId) => {
      if (rawVal <= 0) return;
      const b = parseFloat(document.getElementById(bonusId).value) || 0;
      document.getElementById(rateId).value = Number((rawVal + b).toFixed(4));
    };
    document.getElementById("sfxBonusUsd").addEventListener("input", () => syncPreview("USD", rawUsd, "sfxBonusUsd", "sfxUsd"));
    document.getElementById("sfxBonusAud").addEventListener("input", () => syncPreview("AUD", rawAud, "sfxBonusAud", "sfxAud"));
    document.getElementById("sfxBonusJpy").addEventListener("input", () => syncPreview("JPY", rawJpy, "sfxBonusJpy", "sfxJpy"));
    document.getElementById("sfxBankSel").addEventListener("change", (e) => {
      const p = loadFxPref();
      p.bank = e.target.value;
      saveFxPref(p);
    });
    document.getElementById("sfxSaveBtn").addEventListener("click", () => {
      const p = loadFxPref();
      p.bank = document.getElementById("sfxBankSel").value || "esun";
      p.bonus = {
        USD: parseFloat(document.getElementById("sfxBonusUsd").value) || 0,
        AUD: parseFloat(document.getElementById("sfxBonusAud").value) || 0,
        JPY: parseFloat(document.getElementById("sfxBonusJpy").value) || 0
      };
      const u = parseFloat(document.getElementById("sfxUsd").value);
      const a = parseFloat(document.getElementById("sfxAud").value);
      const j = parseFloat(document.getElementById("sfxJpy").value);
      const patch = {};
      if (u > 0) patch.USD = u;
      if (a > 0) patch.AUD = a;
      if (j > 0) patch.JPY = j;
      if (!p.source) p.source = "manual";
      saveFxPref(p);
      if (Object.keys(patch).length) {
        CV.setFx(patch);
        CV.renderAll();
        CV.toast(`已儲存讓分並套用匯率（USD ${fxRate("USD")}・AUD ${fxRate("AUD")}）✓`);
      }
    });
    document.getElementById("sfxRefreshBtn").addEventListener("click", () => {
      const p = loadFxPref();
      p.bank = document.getElementById("sfxBankSel").value || "esun";
      p.bonus = {
        USD: parseFloat(document.getElementById("sfxBonusUsd").value) || 0,
        AUD: parseFloat(document.getElementById("sfxBonusAud").value) || 0,
        JPY: parseFloat(document.getElementById("sfxBonusJpy").value) || 0
      };
      saveFxPref(p);
      refreshLiveQuotes();
    });
  }

  // ============================================================================
  // View: 📒 記帳中心 (Bookkeeping Tab — Calculator + Members/Accounts/29 Categories
  //       + Live 2-Way Sync with Monthly PnL & Credit Card Spending Caps!)
  // ============================================================================
  const BK_CFG_KEY = "wealth_bk_cfg_v1";
  const DEFAULT_BK_MEMBERS = ["丈夫", "妻子", "孩子", "父母", "其他", "約會", "自己", "家庭", "女友"];
  const DEFAULT_BK_CUSTOM_ACCTS = [
    { id: "acct_cash", icon: "💵", name: "現金", isCard: false },
    { id: "acct_bank", icon: "🏛️", name: "銀行", isCard: false },
    { id: "acct_card_gen", icon: "💳", name: "信用卡（未指定卡）", isCard: true },
    { id: "acct_epay", icon: "📲", name: "電子票證／行動支付", isCard: false }
  ];
  const DEFAULT_BK_EXP_CATS = [
    { id: "food",      icon: "🍽️", name: "飲食",       pnlKey: "living" },
    { id: "daily",     icon: "🛍️", name: "日常用品",   pnlKey: "living" },
    { id: "transit",   icon: "🚇", name: "交通",       pnlKey: "living" },
    { id: "utility",   icon: "💡", name: "水電瓦斯",   pnlKey: "living" },
    { id: "telecom",   icon: "📱", name: "電話網路",   pnlKey: "living" },
    { id: "home",      icon: "🏠", name: "居家",       pnlKey: "living" },
    { id: "mort_p",    icon: "🏡", name: "房貸",       pnlKey: "mortgage_prin" },
    { id: "mort_i",    icon: "💵", name: "房貸利息",   pnlKey: "mortgage_int" },
    { id: "loan_p",    icon: "🧑", name: "信貸",       pnlKey: "loan_prin" },
    { id: "loan_i",    icon: "💸", name: "信貸利息",   pnlKey: "loan_int" },
    { id: "cloth",     icon: "👕", name: "服飾",       pnlKey: "living" },
    { id: "car",       icon: "🚗", name: "汽車",       pnlKey: "living" },
    { id: "fun",       icon: "🎤", name: "娛樂",       pnlKey: "living" },
    { id: "beauty",    icon: "💄", name: "美容美髮",   pnlKey: "living" },
    { id: "social",    icon: "🍻", name: "交際應酬",   pnlKey: "living" },
    { id: "study",     icon: "📖", name: "學習深造",   pnlKey: "living" },
    { id: "ins",       icon: "☂️", name: "保險",       pnlKey: "insurance" },
    { id: "tax",       icon: "🧾", name: "稅金",       pnlKey: "tax" },
    { id: "med",       icon: "💊", name: "醫療保健",   pnlKey: "living" },
    { id: "edu",       icon: "🎓", name: "教育",       pnlKey: "living" },
    { id: "travel",    icon: "✈️", name: "旅遊",       pnlKey: "travel" },
    { id: "tech",      icon: "🖥️", name: "電腦3C",     pnlKey: "living" },
    { id: "toy",       icon: "🧸", name: "玩具",       pnlKey: "living" },
    { id: "invest",    icon: "📈", name: "投資",       pnlKey: "living" },
    { id: "charity",   icon: "🏆", name: "慈善捐款",   pnlKey: "living" },
    { id: "sport",     icon: "🎳", name: "運動",       pnlKey: "living" },
    { id: "religion",  icon: "🧧", name: "宗教",       pnlKey: "living" },
    { id: "decor",     icon: "🌳", name: "裝潢",       pnlKey: "living" },
    { id: "gift",      icon: "🎁", name: "禮物",       pnlKey: "living" },
    { id: "cardfee",   icon: "💳", name: "信用卡年費", pnlKey: "living" },
    { id: "cosmetic",  icon: "💋", name: "化妝保養",   pnlKey: "living" },
    { id: "milestone", icon: "🌼", name: "人生大事",   pnlKey: "living" },
    { id: "xferfee",   icon: "🏦", name: "轉帳手續費", pnlKey: "living" }
  ];
  const DEFAULT_BK_INC_CATS = [
    { id: "salary",  icon: "💼", name: "薪資",     pnlKey: "salary" },
    { id: "pension", icon: "🏢", name: "福儲提撥", pnlKey: "pension_match" },
    { id: "rsu",     icon: "🎁", name: "RSU歸屬",  pnlKey: "rsu" },
    { id: "int_c",   icon: "💵", name: "活存息",   pnlKey: "int_cash" },
    { id: "int_cd",  icon: "🏦", name: "定存息",   pnlKey: "int_twd_cd" },
    { id: "int_fx",  icon: "💱", name: "外幣定存息", pnlKey: "int_fx_cd" },
    { id: "int_ins", icon: "🛡️", name: "儲蓄險息", pnlKey: "int_fx_ins" },
    { id: "int_cc",  icon: "💳", name: "刷卡回饋", pnlKey: "int_card" }
  ];

  function loadBkCfg() {
    try {
      const p = JSON.parse(localStorage.getItem(BK_CFG_KEY) || "null") || {};
      return {
        members: Array.isArray(p.members) && p.members.length ? p.members : DEFAULT_BK_MEMBERS.slice(),
        extraAccounts: Array.isArray(p.extraAccounts) ? p.extraAccounts : [],
        extraExpCats: Array.isArray(p.extraExpCats) ? p.extraExpCats : [],
        extraIncCats: Array.isArray(p.extraIncCats) ? p.extraIncCats : []
      };
    } catch {
      return { members: DEFAULT_BK_MEMBERS.slice(), extraAccounts: [], extraExpCats: [], extraIncCats: [] };
    }
  }
  let bkCfg = loadBkCfg();
  function saveBkCfg() { try { localStorage.setItem(BK_CFG_KEY, JSON.stringify(bkCfg)); } catch {} }

  // Safe arithmetic calculator parser (supports +, -, *, /, decimals, parentheses — ZERO eval()!)
  function evalCalcExpr(raw) {
    const cleaned = String(raw || "").replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\s+/g, "");
    if (!cleaned || !/^[0-9+\-*/().]+$/.test(cleaned)) return NaN;
    const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
    if (!tokens) return NaN;
    let idx = 0;
    function parseExpr() {
      let val = parseTerm();
      while (idx < tokens.length && (tokens[idx] === "+" || tokens[idx] === "-")) {
        const op = tokens[idx++];
        const r = parseTerm();
        val = op === "+" ? val + r : val - r;
      }
      return val;
    }
    function parseTerm() {
      let val = parseFactor();
      while (idx < tokens.length && (tokens[idx] === "*" || tokens[idx] === "/")) {
        const op = tokens[idx++];
        const r = parseFactor();
        val = op === "*" ? val * r : (r === 0 ? NaN : val / r);
      }
      return val;
    }
    function parseFactor() {
      if (tokens[idx] === "+") { idx++; return parseFactor(); }
      if (tokens[idx] === "-") { idx++; return -parseFactor(); }
      if (tokens[idx] === "(") {
        idx++;
        const v = parseExpr();
        if (tokens[idx] === ")") idx++;
        return v;
      }
      const n = parseFloat(tokens[idx++]);
      return Number.isFinite(n) ? n : NaN;
    }
    const res = parseExpr();
    return Number.isFinite(res) ? Math.round(res * 100) / 100 : NaN;
  }

  let bkState = {
    mode: "expense",        // expense | income
    expr: "",
    calcOpen: true,
    catId: "food",
    member: "自己",
    acctKey: "acct_cash",
    ccy: "TWD",
    fxFee: true,
    date: "",
    note: "",
    syncCardCap: false,
    cardId: "",
    cardChannel: "",
    filterMember: "all",
    filterPnl: "all"
  };

  function getAllBkAccounts() {
    const cards = (CV.getStore && CV.getStore().cards) || [];
    const cardAccts = cards.map(c => ({ id: `card:${c.id}`, icon: "💳", name: c.name, isCard: true, cardId: c.id }));
    return [...DEFAULT_BK_CUSTOM_ACCTS, ...cardAccts, ...(bkCfg.extraAccounts || [])];
  }

  function openAddBkCatModal(mode) {
    const isExp = mode === "expense";
    const pnlOpts = isExp ? EXP_CATS : INC_CATS;
    document.getElementById("waTitle").textContent = isExp ? "➕ 新增支出類別" : "➕ 新增收入類別";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">圖示 Emoji</label><input id="nbkCatIc" class="inp" type="text" value="${isExp ? "🏷️" : "💰"}" /></div>
        <div><label class="lbl">類別名稱 *</label><input id="nbkCatNm" class="inp" type="text" placeholder="例：寵物、咖啡、獎金" /></div>
      </div>
      <div style="margin-bottom:10px;">
        <label class="lbl">對應月損益表欄位（自動彙總）</label>
        <select id="nbkCatPnl" class="sel">${pnlOpts.map(c => `<option value="${c.key}">${c.label}</option>`).join("")}</select>
      </div>
      <button id="nbkCatSave" type="button" class="primary-btn">✅ 新增類別</button>
    `;
    document.getElementById("nbkCatSave").addEventListener("click", () => {
      const name = document.getElementById("nbkCatNm").value.trim();
      if (!name) { CV.toast("請輸入類別名稱"); return; }
      const item = {
        id: `custom_${Date.now()}`,
        icon: document.getElementById("nbkCatIc").value.trim() || "🏷️",
        name,
        pnlKey: document.getElementById("nbkCatPnl").value
      };
      if (isExp) bkCfg.extraExpCats.push(item); else bkCfg.extraIncCats.push(item);
      saveBkCfg();
      bkState.catId = item.id;
      wAddModal.classList.remove("open");
      renderBookkeeping();
      CV.toast(`已新增類別「${item.icon} ${item.name}」✓`);
    });
    wAddModal.classList.add("open");
  }

  function openManageBkMetaModal(kind) {
    if (kind === "member") {
      document.getElementById("waTitle").textContent = "👥 管理成員名單";
      document.getElementById("waBody").innerHTML = `
        <div style="display:flex;gap:6px;margin-bottom:10px;">
          <input id="nbkMemInp" class="inp" type="text" placeholder="輸入新成員名稱（例：毛孩、公費）" style="flex:1;" />
          <button id="nbkMemAdd" type="button" class="primary-btn" style="width:auto;padding:8px 12px;">➕ 新增</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${bkCfg.members.map((m, i) => `
            <span class="badge badge-primary" style="font-size:12px;padding:4px 9px;display:inline-flex;align-items:center;gap:5px;">
              ${CV.esc(m)}
              ${bkCfg.members.length > 1 ? `<button type="button" data-bk-delmem="${i}" style="border:none;background:none;color:inherit;cursor:pointer;font-weight:900;padding:0;">✕</button>` : ""}
            </span>`).join("")}
        </div>`;
      document.getElementById("nbkMemAdd").addEventListener("click", () => {
        const v = document.getElementById("nbkMemInp").value.trim();
        if (!v || bkCfg.members.includes(v)) return;
        bkCfg.members.push(v); saveBkCfg(); bkState.member = v;
        openManageBkMetaModal("member"); renderBookkeeping();
      });
      document.querySelectorAll("[data-bk-delmem]").forEach(b => b.addEventListener("click", () => {
        bkCfg.members.splice(Number(b.dataset.bkDelmem), 1); saveBkCfg();
        if (!bkCfg.members.includes(bkState.member)) bkState.member = bkCfg.members[0] || "自己";
        openManageBkMetaModal("member"); renderBookkeeping();
      }));
    } else {
      document.getElementById("waTitle").textContent = "💳 管理自訂付款帳戶";
      document.getElementById("waBody").innerHTML = `
        <div class="small-muted" style="margin-bottom:8px;">你「💳 卡夾」裡的信用卡會自動出現在帳戶選單裡！這裡可額外新增常用帳戶（如一卡通、悠遊卡或其他卡片）。</div>
        <div class="form-2">
          <div><label class="lbl">帳戶名稱 *</label><input id="nbkAccNm" class="inp" type="text" placeholder="例：悠遊卡、公司代墊" /></div>
          <div style="display:flex;align-items:flex-end;">
            <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;padding-bottom:8px;cursor:pointer;">
              <input type="checkbox" id="nbkAccIsCard" /> 屬於信用卡
            </label>
          </div>
        </div>
        <button id="nbkAccAdd" type="button" class="primary-btn" style="margin-bottom:10px;">➕ 新增帳戶</button>
        ${(bkCfg.extraAccounts || []).map((a, i) => `
          <div class="tl-row">
            <span>${a.icon} ${CV.esc(a.name)}${a.isCard ? " (信用卡)" : ""}</span>
            <button type="button" class="del-btn" data-bk-delacc="${i}">✕</button>
          </div>`).join("") || `<div class="small-muted">尚無自訂帳戶。</div>`}`;
      document.getElementById("nbkAccAdd").addEventListener("click", () => {
        const name = document.getElementById("nbkAccNm").value.trim();
        if (!name) return;
        const isCard = document.getElementById("nbkAccIsCard").checked;
        const item = { id: `xacct_${Date.now()}`, icon: isCard ? "💳" : "👛", name, isCard };
        bkCfg.extraAccounts.push(item); saveBkCfg(); bkState.acctKey = item.id;
        openManageBkMetaModal("account"); renderBookkeeping();
      });
      document.querySelectorAll("[data-bk-delacc]").forEach(b => b.addEventListener("click", () => {
        bkCfg.extraAccounts.splice(Number(b.dataset.bkDelacc), 1); saveBkCfg();
        openManageBkMetaModal("account"); renderBookkeeping();
      }));
    }
    wAddModal.classList.add("open");
  }

  function renderBookkeeping() {
    const mount = document.getElementById("bookkeepingMount");
    if (!mount) return;
    const ym = CV.getUi().ym;
    const today = CV.localToday();
    if (!bkState.date || !bkState.date.startsWith(ym)) {
      bkState.date = today.startsWith(ym) ? today : `${ym}-01`;
    }

    const cats = bkState.mode === "expense"
      ? [...DEFAULT_BK_EXP_CATS, ...(bkCfg.extraExpCats || [])]
      : [...DEFAULT_BK_INC_CATS, ...(bkCfg.extraIncCats || [])];
    if (!cats.some(c => c.id === bkState.catId)) bkState.catId = cats[0].id;
    const activeCat = cats.find(c => c.id === bkState.catId) || cats[0];

    const allAccts = getAllBkAccounts();
    if (!allAccts.some(a => a.id === bkState.acctKey)) bkState.acctKey = allAccts[0].id;
    const activeAcct = allAccts.find(a => a.id === bkState.acctKey) || allAccts[0];
    const cards = (CV.getStore && CV.getStore().cards) || [];
    if (activeAcct.cardId) {
      bkState.cardId = activeAcct.cardId;
    } else if (!bkState.cardId && cards.length) {
      bkState.cardId = cards[0].id;
    }

    const calcVal = evalCalcExpr(bkState.expr);
    const fx = bkState.ccy === "TWD" ? 1 : fxRate(bkState.ccy);
    const feeMul = (bkState.ccy !== "TWD" && bkState.mode === "expense" && bkState.fxFee) ? 1.015 : 1;
    const twdPreview = Number.isFinite(calcVal) && calcVal > 0 ? Math.round(calcVal * fx * feeMul) : 0;

    // Monthly logs from fin_transactions (income / expense)
    const monthAll = W.transactions
      .filter(tx => (tx.tx_type === "expense" || tx.tx_type === "income") && (tx.tx_date || "").startsWith(ym))
      .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || "") || String(b.id).localeCompare(String(a.id)));
    const mExpTot = monthAll.filter(x => x.tx_type === "expense").reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const mIncTot = monthAll.filter(x => x.tx_type === "income").reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const pnlBucketSum = (key) => monthAll.filter(x => x.tx_type === "expense" && x.symbol === key).reduce((s, x) => s + (Number(x.amount) || 0), 0);

    const filteredLogs = monthAll.filter(tx => {
      const m = tx.meta || {};
      if (bkState.filterMember !== "all" && (m.member || "自己") !== bkState.filterMember) return false;
      if (bkState.filterPnl !== "all" && tx.symbol !== bkState.filterPnl) return false;
      return true;
    });

    // Build channel options for selected credit card
    const selCard = cards.find(c => c.id === bkState.cardId);
    const cardBestSubs = selCard && CV.expandTags
      ? [...new Set(CV.expandTags(selCard.best_for || []).map(t => t.includes("/") ? t.split("/")[1] : t).filter(Boolean))]
      : [];
    const sceneGroups = (CV.SCENE_TREE || []);
    const defaultChVal = bkState.cardChannel || `${activeCat.icon} ${activeCat.name}`;

    mount.innerHTML = `
      <div class="card" style="padding:12px 13px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:9px;">
          <div style="display:flex;gap:5px;">
            <button type="button" class="pill ${bkState.mode === "expense" ? "active" : ""}" data-bk-mode="expense">💸 支出</button>
            <button type="button" class="pill ${bkState.mode === "income" ? "active" : ""}" data-bk-mode="income">💰 收入</button>
          </div>
          <span class="badge badge-primary">${CV.esc(ym)} 同步月損益＆卡額</span>
        </div>

        <!-- Calculator Display Bar -->
        <div id="bkCalcBar" class="bk-calc-display">
          <div style="min-width:0;flex:1;">
            <div style="font-size:11px;color:var(--muted);font-weight:700;">
              ${activeCat.icon} ${CV.esc(activeCat.name)}・${CV.esc(bkState.member)}・${activeAcct.icon} ${CV.esc(activeAcct.name)}
            </div>
            <div style="font-size:12px;color:var(--muted);min-height:16px;word-break:break-all;">${CV.esc(bkState.expr || "點下方小算盤輸入金額（支援 + − × ÷）")}</div>
          </div>
          <div style="text-align:right;flex-shrink:0;">
            <div style="font-size:22px;font-weight:900;color:${bkState.mode === "expense" ? "var(--rose)" : "var(--emerald)"};">
              ${bkState.ccy === "TWD" ? "NT$" : bkState.ccy} ${Number.isFinite(calcVal) && calcVal > 0 ? CV.fmt(calcVal) : "0"}
            </div>
            ${bkState.ccy !== "TWD" && twdPreview > 0 ? `<div style="font-size:10.5px;color:var(--primary);font-weight:700;">≈ NT$ ${CV.fmt(twdPreview)}</div>` : `<div style="font-size:10px;color:var(--muted);">${bkState.calcOpen ? "▴ 收合小算盤" : "🧮 展開小算盤"}</div>`}
          </div>
        </div>

        <!-- Built-in 4x4 Calculator Keypad -->
        ${bkState.calcOpen ? `
          <div class="bk-calc-grid">
            <button type="button" class="bk-key" data-bk-key="7">7</button>
            <button type="button" class="bk-key" data-bk-key="8">8</button>
            <button type="button" class="bk-key" data-bk-key="9">9</button>
            <button type="button" class="bk-key op" data-bk-key="÷">÷</button>
            <button type="button" class="bk-key" data-bk-key="4">4</button>
            <button type="button" class="bk-key" data-bk-key="5">5</button>
            <button type="button" class="bk-key" data-bk-key="6">6</button>
            <button type="button" class="bk-key op" data-bk-key="×">×</button>
            <button type="button" class="bk-key" data-bk-key="1">1</button>
            <button type="button" class="bk-key" data-bk-key="2">2</button>
            <button type="button" class="bk-key" data-bk-key="3">3</button>
            <button type="button" class="bk-key op" data-bk-key="−">−</button>
            <button type="button" class="bk-key clr" data-bk-key="C">C</button>
            <button type="button" class="bk-key" data-bk-key="0">0</button>
            <button type="button" class="bk-key" data-bk-key=".">.</button>
            <button type="button" class="bk-key op" data-bk-key="+">+</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 2fr;gap:6px;margin-top:-4px;margin-bottom:10px;">
            <button type="button" class="bk-key" style="padding:8px 0;font-size:14px;" data-bk-key="BS">⌫ 退格</button>
            <button type="button" class="bk-key op" style="padding:8px 0;font-size:15px;" data-bk-key="=">＝ 試算</button>
            <button type="button" id="bkSaveBtnTop" class="bk-key eq" style="padding:8px 0;font-size:13.5px;">✅ 儲存這筆記帳</button>
          </div>` : ""}

        <!-- Currency + Date + Member + Account -->
        <div class="form-2">
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;"><span>👥 成員</span><button type="button" id="bkEditMemBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">編輯</button></label>
            <select id="bkMemSel" class="sel">
              ${bkCfg.members.map(m => `<option value="${CV.esc(m)}" ${bkState.member === m ? "selected" : ""}>${CV.esc(m)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;"><span>💳 帳戶</span><button type="button" id="bkEditAccBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">管理</button></label>
            <select id="bkAccSel" class="sel">
              ${allAccts.map(a => `<option value="${CV.esc(a.id)}" ${bkState.acctKey === a.id ? "selected" : ""}>${a.icon} ${CV.esc(a.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="form-2">
          <div><label class="lbl">📅 日期</label><input id="bkDateInp" class="inp" type="date" value="${CV.esc(bkState.date)}" /></div>
          <div>
            <label class="lbl">💱 幣別</label>
            <select id="bkCcySel" class="sel">
              <option value="TWD" ${bkState.ccy === "TWD" ? "selected" : ""}>🇹🇼 TWD 台幣</option>
              <option value="JPY" ${bkState.ccy === "JPY" ? "selected" : ""}>🇯🇵 JPY 日幣 (${fxRate("JPY")})</option>
              <option value="USD" ${bkState.ccy === "USD" ? "selected" : ""}>🇺🇸 USD 美金 (${fxRate("USD")})</option>
              <option value="AUD" ${bkState.ccy === "AUD" ? "selected" : ""}>🇦🇺 AUD 澳幣 (${fxRate("AUD")})</option>
              <option value="EUR" ${bkState.ccy === "EUR" ? "selected" : ""}>🇪🇺 EUR 歐元 (${fxRate("EUR")})</option>
            </select>
          </div>
        </div>
        ${bkState.ccy !== "TWD" && bkState.mode === "expense" ? `
          <label style="font-size:11.5px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;margin-bottom:7px;cursor:pointer;">
            <input type="checkbox" id="bkFxFeeChk" ${bkState.fxFee ? "checked" : ""} /> 加上 1.5% 海外刷卡手續費
          </label>` : ""}

        <!-- Credit Card Spending Cap Sync Toggle -->
        ${bkState.mode === "expense" && cards.length ? `
          <div style="background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 24%,transparent);border-radius:11px;padding:8px 10px;margin-bottom:9px;">
            <label style="font-size:12.5px;font-weight:800;color:var(--primary);display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="bkSyncCcChk" ${bkState.syncCardCap ? "checked" : ""} /> 💳 同步計入「信用卡額度」追蹤
            </label>
            ${bkState.syncCardCap ? `
              <div class="form-2" style="margin-top:7px;margin-bottom:0;">
                <div>
                  <label class="lbl">計入哪張卡</label>
                  <select id="bkCardSel" class="sel">
                    ${cards.map(c => `<option value="${c.id}" ${bkState.cardId === c.id ? "selected" : ""}>${CV.esc(c.name)}</option>`).join("")}
                  </select>
                </div>
                <div>
                  <label class="lbl">刷卡通路</label>
                  <select id="bkCardChSel" class="sel">
                    <option value="${CV.esc(`${activeCat.icon} ${activeCat.name}`)}" ${defaultChVal === `${activeCat.icon} ${activeCat.name}` ? "selected" : ""}>依記帳類別 (${activeCat.icon} ${CV.esc(activeCat.name)})</option>
                    ${cardBestSubs.length ? `<optgroup label="⭐ 此卡適用通路">${cardBestSubs.map(s => `<option value="${CV.esc(s)}" ${defaultChVal === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>` : ""}
                    ${sceneGroups.map(g => `<optgroup label="${CV.esc(g.label)}">${g.subs.map(s => `<option value="${CV.esc(s)}" ${defaultChVal === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>`).join("")}
                  </select>
                </div>
              </div>` : ""}
          </div>` : ""}

        <div style="margin-bottom:9px;">
          <label class="lbl">📝 備註（選填）</label>
          <input id="bkNoteInp" class="inp" type="text" value="${CV.esc(bkState.note)}" placeholder="例：午餐、高鐵票、好市多採買..." />
        </div>

        <!-- 4-Column Icon Category Grid -->
        <div class="sec-title" style="margin-bottom:6px;">
          <span>🏷️ 選擇類別（對應月損益：${CV.esc((EXP_CATS.concat(INC_CATS).find(x => x.key === activeCat.pnlKey) || {}).label || activeCat.pnlKey)}）</span>
        </div>
        <div class="bk-cat-grid" style="margin-bottom:10px;">
          ${cats.map(c => `
            <button type="button" class="bk-cat-btn ${bkState.catId === c.id ? "active" : ""}" data-bk-cat="${CV.esc(c.id)}">
              <span class="bk-ic">${c.icon}</span>
              <span>${CV.esc(c.name)}</span>
            </button>`).join("")}
          <button type="button" class="bk-cat-btn" id="bkAddCatBtn" style="border-style:dashed;color:var(--primary);">
            <span class="bk-ic">➕</span>
            <span>新增類別</span>
          </button>
        </div>

        <button id="bkSaveBtn" type="button" class="primary-btn">✅ 記錄並同步月損益${bkState.mode === "expense" && bkState.syncCardCap ? "＋信用卡額度" : ""}</button>
      </div>

      <!-- Monthly Bookkeeping Summary & History -->
      <div class="card">
        <div class="sec-title">
          <span>📋 ${CV.esc(ym)} 記帳統計＆明細（${filteredLogs.length} 筆）</span>
          <button type="button" class="mini-btn" id="bkJumpPnlBtn" style="color:var(--primary);">📅 看月損益 →</button>
        </div>
        <div class="roi-grid" style="margin-top:0;">
          <div class="roi-box"><small>本月記帳支出</small><b style="color:var(--rose);">NT$ ${CV.fmt(mExpTot)}</b></div>
          <div class="roi-box"><small>月花費 / 旅遊</small><b style="font-size:12px;">${CV.fmt(pnlBucketSum("living"))} / ${CV.fmt(pnlBucketSum("travel"))}</b></div>
          <div class="roi-box"><small>保險 / 稅費</small><b style="font-size:12px;">${CV.fmt(pnlBucketSum("insurance"))} / ${CV.fmt(pnlBucketSum("tax"))}</b></div>
        </div>
        <div style="display:flex;gap:6px;margin-bottom:8px;">
          <select id="bkFiltMem" class="sel" style="flex:1;padding:6px 8px;font-size:12px;">
            <option value="all" ${bkState.filterMember === "all" ? "selected" : ""}>👥 全部成員</option>
            ${bkCfg.members.map(m => `<option value="${CV.esc(m)}" ${bkState.filterMember === m ? "selected" : ""}>${CV.esc(m)}</option>`).join("")}
          </select>
          <select id="bkFiltPnl" class="sel" style="flex:1;padding:6px 8px;font-size:12px;">
            <option value="all" ${bkState.filterPnl === "all" ? "selected" : ""}>📊 全部月損益類</option>
            ${EXP_CATS.map(c => `<option value="${c.key}" ${bkState.filterPnl === c.key ? "selected" : ""}>${c.label}</option>`).join("")}
          </select>
        </div>
        ${filteredLogs.length ? filteredLogs.slice(0, 60).map(tx => {
          const m = tx.meta || {};
          const tags = [m.member, m.account_name].filter(Boolean).join("・");
          return `
            <div class="pos-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                  <span>${CV.esc(tx.name)}</span>
                  ${m.cc_log_id ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">💳計入卡額</span>` : ""}
                </div>
                <div class="small-muted">${CV.esc(tx.tx_date)}${tags ? "・" + CV.esc(tags) : ""}${tx.note ? "・" + CV.esc(tx.note) : ""}</div>
              </div>
              <b style="color:${tx.tx_type === "income" ? "var(--emerald)" : "var(--rose)"};">${tx.tx_type === "income" ? "+" : "-"}NT$ ${CV.fmt(tx.amount)}</b>
              <button type="button" class="del-btn" data-bk-del="${tx.id}">✕</button>
            </div>`;
        }).join("") : `<div class="small-muted" style="text-align:center;padding:12px;">${CV.esc(ym)} 尚無逐筆記帳紀錄。</div>`}
      </div>
    `;

    // Bind Bookkeeping events
    mount.querySelectorAll("[data-bk-mode]").forEach(b => b.addEventListener("click", () => {
      bkState.mode = b.dataset.bkMode;
      renderBookkeeping();
    }));
    const cBar = document.getElementById("bkCalcBar");
    if (cBar) cBar.addEventListener("click", () => { bkState.calcOpen = !bkState.calcOpen; renderBookkeeping(); });
    mount.querySelectorAll("[data-bk-key]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.bkKey;
      if (k === "C") bkState.expr = "";
      else if (k === "BS") bkState.expr = bkState.expr.slice(0, -1);
      else if (k === "=") {
        const v = evalCalcExpr(bkState.expr);
        if (Number.isFinite(v)) bkState.expr = String(v);
        else CV.toast("算式格式有誤");
      } else {
        bkState.expr += k;
      }
      renderBookkeeping();
    }));
    mount.querySelectorAll("[data-bk-cat]").forEach(b => b.addEventListener("click", () => {
      bkState.catId = b.dataset.bkCat;
      bkState.cardChannel = "";
      renderBookkeeping();
    }));
    const addCatBtn = document.getElementById("bkAddCatBtn");
    if (addCatBtn) addCatBtn.addEventListener("click", () => openAddBkCatModal(bkState.mode));
    const emBtn = document.getElementById("bkEditMemBtn");
    if (emBtn) emBtn.addEventListener("click", () => openManageBkMetaModal("member"));
    const eaBtn = document.getElementById("bkEditAccBtn");
    if (eaBtn) eaBtn.addEventListener("click", () => openManageBkMetaModal("account"));

    document.getElementById("bkMemSel").addEventListener("change", e => { bkState.member = e.target.value; renderBookkeeping(); });
    document.getElementById("bkAccSel").addEventListener("change", e => {
      bkState.acctKey = e.target.value;
      const picked = allAccts.find(a => a.id === bkState.acctKey);
      if (picked && picked.isCard) {
        bkState.syncCardCap = true;
        if (picked.cardId) bkState.cardId = picked.cardId;
      } else {
        bkState.syncCardCap = false;
      }
      renderBookkeeping();
    });
    document.getElementById("bkDateInp").addEventListener("change", e => { bkState.date = e.target.value; });
    document.getElementById("bkCcySel").addEventListener("change", e => { bkState.ccy = e.target.value; renderBookkeeping(); });
    const feeChk = document.getElementById("bkFxFeeChk");
    if (feeChk) feeChk.addEventListener("change", e => { bkState.fxFee = e.target.checked; renderBookkeeping(); });
    const scChk = document.getElementById("bkSyncCcChk");
    if (scChk) scChk.addEventListener("change", e => { bkState.syncCardCap = e.target.checked; renderBookkeeping(); });
    const cSel = document.getElementById("bkCardSel");
    if (cSel) cSel.addEventListener("change", e => { bkState.cardId = e.target.value; bkState.cardChannel = ""; renderBookkeeping(); });
    const chSel = document.getElementById("bkCardChSel");
    if (chSel) chSel.addEventListener("change", e => { bkState.cardChannel = e.target.value; });
    document.getElementById("bkNoteInp").addEventListener("input", e => { bkState.note = e.target.value; });
    document.getElementById("bkFiltMem").addEventListener("change", e => { bkState.filterMember = e.target.value; renderBookkeeping(); });
    document.getElementById("bkFiltPnl").addEventListener("change", e => { bkState.filterPnl = e.target.value; renderBookkeeping(); });
    const jpBtn = document.getElementById("bkJumpPnlBtn");
    if (jpBtn) jpBtn.addEventListener("click", () => { pnlSub = "incexp"; CV.switchTab("pnl"); });

    async function commitBookkeeping() {
      const rawAmt = evalCalcExpr(bkState.expr);
      if (!Number.isFinite(rawAmt) || rawAmt <= 0) { CV.toast("請先用小算盤輸入大於 0 的金額"); return; }
      const dt = (document.getElementById("bkDateInp") && document.getElementById("bkDateInp").value) || bkState.date || today;
      const targetYm = dt.slice(0, 7);
      const ccy = bkState.ccy;
      const fxUsed = ccy === "TWD" ? 1 : fxRate(ccy);
      const fMul = (ccy !== "TWD" && bkState.mode === "expense" && bkState.fxFee) ? 1.015 : 1;
      const amtTwd = Math.round(rawAmt * fxUsed * fMul);
      const pnlKey = activeCat.pnlKey;
      const noteTxt = (document.getElementById("bkNoteInp") ? document.getElementById("bkNoteInp").value.trim() : bkState.note.trim());
      const fxTag = ccy !== "TWD" ? `${ccy} ${CV.fmt(rawAmt)} × ${fxUsed}${fMul > 1 ? "+1.5%" : ""}` : "";
      const fullNote = [fxTag, noteTxt].filter(Boolean).join("・");

      // Optional 2-way sync to Credit Card Spending Cap (cc_logs)
      let ccLogId = "";
      if (bkState.mode === "expense" && bkState.syncCardCap && bkState.cardId && CV.upsertLog) {
        ccLogId = CV.uuid();
        const chTitle = (document.getElementById("bkCardChSel") && document.getElementById("bkCardChSel").value) || `${activeCat.icon} ${activeCat.name}`;
        await CV.upsertLog({
          id: ccLogId,
          card_id: bkState.cardId,
          benefit_id: null,
          log_type: "spend",
          period_ym: targetYm,
          log_date: dt,
          amount: amtTwd,
          saved_value: 0,
          title: chTitle,
          note: `[記帳] ${bkState.member}${fullNote ? "・" + fullNote : ""}`
        });
      }

      await upsertRow("fin_transactions", "transactions", {
        tx_type: bkState.mode,
        tx_date: dt,
        sell_date: dt,
        symbol: pnlKey,
        name: `${activeCat.icon} ${activeCat.name}`,
        broker: targetYm,
        currency: "TWD",
        shares: 1, price: amtTwd, sell_price: 0, amount: amtTwd,
        realized_pnl: 0, dividend: 0,
        dedup_key: `bk|${bkState.mode}|${dt}|${activeCat.id}|${amtTwd}|${Date.now()}`,
        note: fullNote,
        meta: {
          cat_id: activeCat.id, cat_name: activeCat.name, pnl_key: pnlKey,
          member: bkState.member, account_id: activeAcct.id, account_name: activeAcct.name,
          card_id: ccLogId ? bkState.cardId : "", cc_log_id: ccLogId,
          orig_ccy: ccy, orig_amt: rawAmt, fx_rate: fxUsed
        }
      });

      // Sync into Monthly Snapshot (fin_monthly_snapshots) & recalculate!
      let snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
      if (!snap) {
        const t = computeTotals();
        snap = {
          id: CV.uuid(), ym: targetYm, snap_date: `${targetYm}-28`, is_forecast: false, fx_usd: ccy === "USD" ? fxUsed : fxRate("USD"),
          net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
          liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
          total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
          us_stock_usd: Math.round(t.usStockUsd + t.usBondUsd), us_bond_usd: Math.round(t.usBondUsd), rsu_usd: 0,
          tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
          pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0, income_twd: 0, expense_twd: 0, savings_twd: 0, details: {}
        };
        await upsertRow("fin_monthly_snapshots", "snapshots", snap, "owner_id,ym");
      }
      const d = ensureSnapDetails(snap);
      if (bkState.mode === "income") {
        d.inc[pnlKey] = Math.round((Number(d.inc[pnlKey]) || 0) + amtTwd);
        if (pnlKey === "rsu" && ccy === "USD") d.cf.rsu_usd = Number(((Number(d.cf.rsu_usd) || 0) + rawAmt).toFixed(2));
      } else {
        d.exp[pnlKey] = Math.round((Number(d.exp[pnlKey]) || 0) + amtTwd);
      }
      await recalcAllSnapshots(true, new Set([targetYm]));
      bkState.expr = "";
      bkState.note = "";
      CV.renderAll();
      CV.toast(`已記帳 ${activeCat.icon}${activeCat.name} NT$${CV.fmt(amtTwd)}（同步月損益${ccLogId ? "＋信用卡額度" : ""}）✓`);
    }

    const sBtn1 = document.getElementById("bkSaveBtn");
    const sBtn2 = document.getElementById("bkSaveBtnTop");
    if (sBtn1) sBtn1.addEventListener("click", commitBookkeeping);
    if (sBtn2) sBtn2.addEventListener("click", commitBookkeeping);

    mount.querySelectorAll("[data-bk-del]").forEach(b => b.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === b.dataset.bkDel);
      if (!tx || !confirm("確定刪除此筆記帳？（會同步扣回月損益與連動的信用卡額度）")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
      if (snap) {
        const d = ensureSnapDetails(snap);
        const k = tx.symbol;
        if (tx.tx_type === "income") d.inc[k] = Math.max(0, Math.round((Number(d.inc[k]) || 0) - Number(tx.amount)));
        else d.exp[k] = Math.max(0, Math.round((Number(d.exp[k]) || 0) - Number(tx.amount)));
      }
      if (tx.meta && tx.meta.cc_log_id && CV.deleteLog) {
        try { await CV.deleteLog(tx.meta.cc_log_id); } catch (e) {}
      }
      await deleteRow("fin_transactions", "transactions", tx.id);
      if (snap) await recalcAllSnapshots(true, new Set([targetYm]));
      CV.renderAll();
      CV.toast("已刪除記帳並同步扣回月損益與額度 ✓");
    }));
  }

  window.__WEALTH = {
    cloudLoad,
    clearMemory: () => {
      W = emptyWealth();
      ["ovWealthMount", "bookkeepingMount", "assetsMount", "pnlMount", "walletBillsPanel", "settingsFxMount"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = "";
      });
    },
    renderAll: () => {
      if (!CV.getUser()) return;
      renderOverviewWealth();
      renderBookkeeping();
      renderAssets();
      renderPnl();
      renderBillsPanel();
      renderSettingsFx();
    }
  };
  if (CV.getUser()) {
    window.__WEALTH.renderAll();
    if (CV.isCloud()) window.__WEALTH.cloudLoad().then(() => window.__WEALTH.renderAll());
  }
})();
