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
    { key: "int_card", label: "💳 信用卡回饋／發票", group: "interest" },
    { key: "invest_ignore", label: "📈 投資收入（不重複計入月損益）", group: "ignore" }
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
    { id: "broker", icon: "🏛️", title: "券商帳戶", types: [], isDebt: false, isBrokerGroup: true },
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
    try {
      localStorage.setItem(W_STORE_KEY, JSON.stringify(W));
    } catch (e) {
      // Fallback for mobile Safari ~5MB quota when >5,000 historical bookkeeping rows are loaded:
      // cache all investment/account/snapshot/bill data + latest 500 bookkeeping rows locally (full set stays in RAM + Supabase)
      try {
        const nonBk = [];
        const bk = [];
        for (let i = 0; i < (W.transactions || []).length; i++) {
          const tx = W.transactions[i];
          if (tx.tx_type === "expense" || tx.tx_type === "income" || tx.tx_type === "transfer") bk.push(tx);
          else nonBk.push(tx);
        }
        bk.sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
        const slim = Object.assign({}, W, { transactions: nonBk.concat(bk.slice(0, 500)) });
        localStorage.setItem(W_STORE_KEY, JSON.stringify(slim));
      } catch (e2) {
        try {
          const nonBk = (W.transactions || []).filter(tx => tx.tx_type !== "expense" && tx.tx_type !== "income" && tx.tx_type !== "transfer");
          const bk = (W.transactions || []).filter(tx => tx.tx_type === "expense" || tx.tx_type === "income" || tx.tx_type === "transfer")
            .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
          const ultraSlim = Object.assign({}, W, { transactions: nonBk.concat(bk.slice(0, 100)) });
          localStorage.setItem(W_STORE_KEY, JSON.stringify(ultraSlim));
        } catch (e3) {}
      }
    }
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
  let posSearchQ = "";
  let posHideZero = true;
  let posHideThirdParty = false;
  let expandedPosIds = new Set();
  let expandedPosClosedIds = new Set();
  let acctHideZeroCash = true;
  let acctSearchQ = "";
  let acctGroupOpen = {
    cash: false, broker: false, twd_cd: false, fx_cd: false, insurance: false,
    property: false, debt: false
  };
  const FOLD_KEY = "wealth_fold_pref_v1";
  function loadFoldPref() {
    const def = {
      ovAlerts: true, ovAlloc: false, ovCashCal: false, ovBills: false, ovBreakdown: false,
      posInv: false, posFut: false, posHoldings: false, posOptions: true, posEtfTarget: true, txList: true, txAdvFilter: false,
      pnlAnnual: true, pnlMonthly: false, cfList: true, fireTable: false,
      acctPolicy: false,
      bkRecent: false, bkRankList: true, bkHistoryList: false, bkRecList: true,
      billsList: true, billsSettled: false
    };
    try { return Object.assign(def, JSON.parse(localStorage.getItem(FOLD_KEY) || "null") || {}); }
    catch { return def; }
  }
  let foldPref = loadFoldPref();
  function saveFoldPref() { try { localStorage.setItem(FOLD_KEY, JSON.stringify(foldPref)); } catch {} }
  let txStatusFilter = "open"; // open | closed | all
  let txTypeFilter = "all";
  let txSymbolFilter = "all";
  let txYearFilter = "all";
  let txSortOrder = "date_desc"; // date_desc | date_asc | sell_desc | amt_desc | pnl_desc | pnl_asc | irr_desc
  let txSearchQ = "";
  let txShowLimit = 80;

  let pnlSub = "summary"; // summary | cashflow | fire
  let fireChartMetric = "nw"; // nw | liq
  let pnlChartMode = "invest"; // invest | pnl | networth
  let pnlChartRange = "3y"; // 1y | 3y | real | all | forecast
  let pnlChartZoom = null; // null or { startIdx, endIdx } relative to active preset points
  let pnlChartHoverIdx = null;
  let pnlYearFilter = "real"; // real | all | forecast | YYYY
  let annualViewYear = CV.localYm().slice(0, 4);
  let cfBucketFilter = "all";
  let cfYearFilter = "cur_ym"; // cur_ym | all | YYYY
  let cfMonthFilter = "all";
  let cfDirFilter = "all"; // all | in | out
  let cfSearchQ = "";
  let cfMode = "transfer"; // transfer | single
  let ieMode = "expense"; // expense | income
  let ieLogTypeFilter = "all"; // all | expense | income
  let ieLogSearchQ = "";
  let billStatusFilter = "all"; // all | unpaid | paid
  let billSearchQ = "";
  let bkRecFilter = "all"; // all | active | installment | paused

  let editingPosId = null;
  let editingAcctId = null;
  let editingBillId = null;
  const expandedBillIds = new Set();

  // ---- Helpers: Date, Symbol Normalization, XIRR ----
  function normSym(s) {
    return String(s || "")
      .replace(/^[A-Z]+:/i, "")
      .replace(/\s*[\(（][^)）]*[\)）]\s*$/, "")
      .toUpperCase()
      .trim();
  }
  function nextYmOf(ym) {
    const [y, m] = String(ym || CV.localYm()).split("-").map(Number);
    const d = new Date(y, m, 1); // m is 1-based, so (y, m, 1) is next month!
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  function prevYmOf(ym) {
    const [y, m] = String(ym || CV.localYm()).split("-").map(Number);
    const d = new Date(y, m - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  function lastDayOfYm(ym) {
    const [y, m] = String(ym || CV.localYm()).split("-").map(Number);
    const d = new Date(y, m, 0);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function fmtUsd2(n) {
    return (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
  function isBrokerCashPos(p) {
    if (!p) return false;
    return Boolean((p.meta && p.meta.is_broker_cash) || normSym(p.symbol) === "USD-CASH");
  }
  function isCsBrokerCashPos(p) {
    if (!isBrokerCashPos(p)) return false;
    return /\(CS\)|嘉信|Schwab/i.test(`${p.name || ""} ${p.broker || ""}`);
  }
  function isFuturesMarginAcct(a) {
    if (!a) return false;
    return Boolean((a.meta && a.meta.is_futures_margin) || (a.acct_type === "other_asset" && /期貨.*保證金|保證金/i.test(a.name || "")));
  }
  function isThirdPartyTx(tx) {
    if (!tx) return false;
    return !!(tx.meta && tx.meta.is_third_party) || /媽媽/.test(tx.broker || "") || /媽媽/.test(tx.name || "");
  }

  // ---- Mom Schwab Cashflow Reconciliation Ledger (代管對帳・計算我方代墊款 & 嘉信媽媽美元現金) ----
  const DEFAULT_MOM_CF_ITEMS = [
    { id: "mcf_1",  date: "", amount: 21834.23,  note: "現金流 #1" },
    { id: "mcf_2",  date: "", amount: -21955.37, note: "現金流 #2" },
    { id: "mcf_3",  date: "", amount: 467.5,     note: "現金流 #3" },
    { id: "mcf_4",  date: "", amount: -1002.45,  note: "現金流 #4" },
    { id: "mcf_5",  date: "", amount: 488.75,    note: "現金流 #5" },
    { id: "mcf_6",  date: "", amount: 23488.75,  note: "現金流 #6" },
    { id: "mcf_7",  date: "", amount: -23383.21, note: "現金流 #7" },
    { id: "mcf_8",  date: "", amount: 431.25,    note: "現金流 #8" },
    { id: "mcf_9",  date: "", amount: -1001.83,  note: "現金流 #9" },
    { id: "mcf_10", date: "", amount: 450,       note: "現金流 #10" }
  ];

  function parseMomCfFormula(raw) {
    const s = String(raw || "").trim().replace(/^=+/, "").replace(/,/g, "").replace(/[−–—]/g, "-").replace(/＋/g, "+").replace(/\s+/g, "");
    if (!s) return [];
    const tokens = s.match(/[+-]?\d+(?:\.\d+)?/g);
    if (!tokens || tokens.join("") !== s) return null;
    return tokens.map((tok, idx) => ({
      id: `mcf_${Date.now()}_${idx}`,
      date: "",
      amount: Number(parseFloat(tok).toFixed(2)),
      note: `現金流 #${idx + 1}`
    })).filter(x => Number.isFinite(x.amount) && x.amount !== 0);
  }

  function calcMomCfSummary(items) {
    const list = Array.isArray(items) ? items : [];
    let centsSum = 0, inCents = 0, outCents = 0;
    const running = [];
    list.forEach(it => {
      const c = Math.round((Number(it && it.amount) || 0) * 100);
      centsSum += c;
      if (c >= 0) inCents += c; else outCents += Math.abs(c);
      running.push(Number((centsSum / 100).toFixed(2)));
    });
    const netFlowUsd = Number((centsSum / 100).toFixed(2));
    // netFlowUsd < 0 -> Mom owes me (代墊款應收); netFlowUsd > 0 -> Mom's surplus cash inside Joint CS account (嘉信媽媽美元現金)
    const owedUsd = Number((Math.max(0, -centsSum) / 100).toFixed(2));
    const momCashUsd = Number((Math.max(0, centsSum) / 100).toFixed(2));
    const inflowUsd = Number((inCents / 100).toFixed(2));
    const outflowUsd = Number((outCents / 100).toFixed(2));
    const formula = list.length
      ? "=" + list.map((it, i) => {
          const v = Number((Number(it.amount) || 0).toFixed(2));
          return (v >= 0 && i > 0 ? "+" : "") + String(v);
        }).join("")
      : "=0";
    return { items: list, count: list.length, netFlowUsd, owedUsd, momCashUsd, inflowUsd, outflowUsd, running, formula };
  }

  function getMomCfItems() {
    const saved = W.transactions.find(tx => tx.tx_type === "mom_cf");
    if (saved && saved.meta && Array.isArray(saved.meta.items)) {
      return saved.meta.items.map((it, idx) => ({
        id: String((it && it.id) || `mcf_${idx + 1}`),
        date: String((it && it.date) || "").slice(0, 10),
        amount: Number((Number(it && it.amount) || 0).toFixed(2)),
        note: String((it && it.note) || "")
      }));
    }
    return DEFAULT_MOM_CF_ITEMS.map(x => Object.assign({}, x));
  }

  async function saveMomCfItems(items) {
    const clean = (Array.isArray(items) ? items : []).map((it, idx) => ({
      id: String((it && it.id) || `mcf_${Date.now()}_${idx}`),
      date: String((it && it.date) || "").slice(0, 10),
      amount: Number((Number(it && it.amount) || 0).toFixed(2)),
      note: String((it && it.note) || "").trim()
    })).filter(it => Number.isFinite(it.amount) && it.amount !== 0);
    const sum = calcMomCfSummary(clean);
    const exist = W.transactions.find(tx => tx.tx_type === "mom_cf");
    const row = {
      id: exist ? exist.id : CV.uuid(),
      tx_type: "mom_cf",
      tx_date: CV.localToday(),
      sell_date: null,
      symbol: "MOM-SCHWAB",
      name: "媽媽嘉信代墊現金流",
      broker: "媽媽嘉信",
      currency: "USD",
      shares: 1,
      price: sum.owedUsd,
      sell_price: 0,
      amount: sum.owedUsd,
      realized_pnl: 0,
      dividend: 0,
      dedup_key: "mom_schwab_cf_v1",
      note: sum.formula,
      meta: { items: clean, net_flow_usd: sum.netFlowUsd, owed_usd: sum.owedUsd, mom_cash_usd: sum.momCashUsd }
    };
    await upsertRow("fin_transactions", "transactions", row);
    return sum;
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
    const rawCpn = Number(couponRate) || 0;
    const cpn = rawCpn > 1 ? rawCpn / 100 : rawCpn;
    if (face <= 0 || cpn <= 0 || !maturityDate) return null;
    const asOf = (asOfDate || CV.localToday()).slice(0, 10);
    const lastCpn = lastBondCouponDate(maturityDate, asOf);
    if (!lastCpn) return null;
    const accruedDays = Math.max(0, daysBetween(lastCpn, asOf));
    const accruedUsd = Number((face * cpn * (accruedDays / 365)).toFixed(2));
    return { lastCouponDate: lastCpn, accruedDays, accruedUsd };
  }

  function generateBondCouponSchedule(face, couponRate, maturityDate, buyDate, endDate) {
    const f = Number(face) || 0;
    const rawCpn = Number(couponRate) || 0;
    const cpn = rawCpn > 1 ? rawCpn / 100 : rawCpn;
    if (f <= 0 || cpn <= 0 || !maturityDate || maturityDate.length < 10) return { logs: [], total: 0 };
    const [my, mm, md] = maturityDate.slice(0, 10).split("-").map(Number);
    if (!my || !mm || !md) return { logs: [], total: 0 };
    const stickEnd = isLastDayOfMonth(my, mm, md);
    const buyDt = String(buyDate || "1900-01-01").slice(0, 10);
    const endDt = String(endDate || CV.localToday()).slice(0, 10);
    const perPay = Number(((f * cpn) / 2).toFixed(2));
    const logs = [];
    for (let step = 0; step < 120; step++) {
      const dt = shiftMonthsYmd(my, mm, md, -6 * step, stickEnd);
      if (dt <= buyDt) break;
      if (dt <= endDt) logs.push({ date: dt, amount: perPay });
    }
    logs.sort((a, b) => a.date.localeCompare(b.date));
    const total = Number(logs.reduce((s, x) => s + x.amount, 0).toFixed(2));
    return { logs, total, perPay };
  }

  function calcOptionMetrics(params) {
    const side = String(params.side || "sell").toLowerCase() === "buy" ? "buy" : "sell";
    const optType = String(params.optType || params.opt_type || "call").toLowerCase() === "put" ? "put" : "call";
    const contracts = Math.max(0, Number(params.contracts ?? params.shares) || 0);
    const buyPrice = Number(params.buyPrice ?? params.buy_price ?? params.price) || 0;
    const sellPrice = Number(params.sellPrice ?? params.sell_price) || 0;
    const feeDisc = Number(params.feeDiscount ?? params.fee_discount) || 0;
    const isOpen = !!params.isOpen;
    const expired = !isOpen && !!params.expired;
    // Schwab standard: $0.65 commission + $0.01 industry/regulatory fee per contract (minus discount)
    const feePer = Math.max(0, 0.65 + 0.01 - feeDisc);

    // 開倉權利金 (sell = positive cash inflow, buy = negative cash outflow)
    const calcPremium = side === "sell"
      ? Number(((100 * sellPrice - feePer) * contracts).toFixed(2))
      : Number(((-100 * buyPrice - feePer) * contracts).toFixed(2));
    const rawPremOv = params.premiumOverride !== undefined ? params.premiumOverride : params.premOverride;
    const premium = (rawPremOv !== null && rawPremOv !== undefined && rawPremOv !== "")
      ? Number(Number(rawPremOv).toFixed(2))
      : calcPremium;

    let openVal = 0;
    let closeVal = 0;
    if (isOpen) {
      // 未平倉價值是反向 (sell → 買回平倉成本為負; buy → 賣出平倉價值為正)
      if (side === "sell") {
        openVal = buyPrice > 0 ? Number(((-100 * buyPrice - feePer) * contracts).toFixed(2)) : 0;
      } else {
        openVal = sellPrice > 0 ? Number(((100 * sellPrice - feePer) * contracts).toFixed(2)) : 0;
      }
    } else if (expired) {
      // 到期自動結算：無 $0.65 commission 與 $0.01 industry fee
      closeVal = 0;
    } else {
      // 中途平倉：依平倉價計算並扣 $0.65 + $0.01 手續費
      if (side === "sell") {
        closeVal = Number(((-100 * buyPrice - feePer) * contracts).toFixed(2));
      } else {
        closeVal = Number(((100 * sellPrice - feePer) * contracts).toFixed(2));
      }
    }
    const pnl = Number((premium + (isOpen ? openVal : closeVal)).toFixed(2));
    return { side, optType, contracts, buyPrice, sellPrice, feePer, calcPremium, premium, openVal, closeVal, pnl, isOpen, expired };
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

  // Linearly interpolate savings insurance surrender value between bracketing schedule dates (e.g. 2026-12-30 -> 2027-12-30 as of today)
  function calcInsuranceInterpolatedValue(acctOrMeta, asOfDate) {
    const m = (acctOrMeta && acctOrMeta.meta) ? acctOrMeta.meta : (acctOrMeta || {});
    const fallbackVal = (acctOrMeta && acctOrMeta.balance !== undefined) ? (Number(acctOrMeta.balance) || 0) : 0;
    const rawSched = Array.isArray(m.schedule) ? m.schedule : [];
    const sched = rawSched
      .filter(r => r && r.date && String(r.date).length >= 10 && Number(r.value) > 0)
      .map(r => Object.assign({}, r, { date: String(r.date).slice(0, 10), value: Number(r.value) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!sched.length) return { value: fallbackVal, interpolated: false, prevRow: null, nextRow: null, elapsedDays: 0, totalDays: 0 };
    const asOf = String(asOfDate || CV.localToday()).slice(0, 10);
    if (asOf <= sched[0].date) {
      return { value: sched[0].value, interpolated: false, prevRow: sched[0], nextRow: sched[1] || null, elapsedDays: 0, totalDays: 0 };
    }
    const last = sched[sched.length - 1];
    if (asOf >= last.date) {
      return { value: last.value, interpolated: false, prevRow: last, nextRow: null, elapsedDays: 0, totalDays: 0 };
    }
    for (let i = 0; i < sched.length - 1; i++) {
      const p = sched[i], n = sched[i + 1];
      if (p.date <= asOf && asOf <= n.date) {
        const totalDays = Math.max(1, daysBetween(p.date, n.date));
        const elapsedDays = Math.max(0, Math.min(totalDays, daysBetween(p.date, asOf)));
        const val = Number((p.value + (n.value - p.value) * (elapsedDays / totalDays)).toFixed(2));
        return { value: val, interpolated: elapsedDays > 0 && elapsedDays < totalDays, prevRow: p, nextRow: n, elapsedDays, totalDays };
      }
    }
    return { value: fallbackVal || last.value, interpolated: false, prevRow: last, nextRow: null, elapsedDays: 0, totalDays: 0 };
  }

  // Compute monthly savings-insurance surrender-value gain for month ym (end of ym minus end of prevYm, net of any premium paid in ym)
  function calcInsuranceMonthlyGain(ym) {
    const out = { twdInsTwd: 0, fxInsTwd: 0, totalTwd: 0, items: [] };
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return out;
    const endDt = lastDayOfYm(ym);
    const prevEndDt = lastDayOfYm(prevYmOf(ym));
    W.accounts.forEach(a => {
      if (a.acct_type !== "insurance") return;
      const m = a.meta || {};
      const sched = Array.isArray(m.schedule) ? m.schedule : [];
      if (sched.length < 2) return;
      const vEnd = calcInsuranceInterpolatedValue(a, endDt).value;
      const vPrev = calcInsuranceInterpolatedValue(a, prevEndDt).value;
      if (!(vEnd > 0 && vPrev > 0)) return;
      // Subtract any scheduled annual premium falling inside ym so only real interest gain counts
      let premInYm = 0;
      const paidYears = Number(m.paid_years) || 1;
      const annPrem = Number(m.annual_premium) || 0;
      const rebate = Number(m.cc_rebate) || 0;
      if (m.buy_date && paidYears > 1 && annPrem > 0) {
        for (let y = 0; y < paidYears; y++) {
          if (addYearsYmd(m.buy_date, y).slice(0, 7) === ym) {
            premInYm += annPrem * (1 - rebate);
          }
        }
      }
      const deltaNat = Number((vEnd - vPrev - premInYm).toFixed(2));
      if (deltaNat <= 0) return;
      const fx = fxRate(a.currency);
      const gainTwd = Math.round(deltaNat * fx);
      if (gainTwd <= 0) return;
      if (a.currency === "TWD") out.twdInsTwd += gainTwd;
      else out.fxInsTwd += gainTwd;
      out.totalTwd += gainTwd;
      out.items.push({ id: a.id, name: a.name, ccy: a.currency, vPrev, vEnd, deltaNat, gainTwd });
    });
    return out;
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

  function calcLiveRsuUsd() {
    const rsuPos = W.transactions.filter(x => x.tx_type === "rsu" && isTxOpen(x));
    const googPos = W.positions.find(p => normSym(p.symbol) === "GOOG" && !isThirdPartyPos(p));
    const googPx = googPos && Number(googPos.last_price) > 0 ? Number(googPos.last_price) : 0;
    return Number(rsuPos.reduce((sum, x) => sum + (Number(x.shares) || 0) * (googPx || Number(x.price) || 0), 0).toFixed(2));
  }

  let ensuredCurMonthYm = "";
  let ensuringCurMonthPromise = null;
  // Auto-create current month's PnL snapshot whenever entering a new calendar month (e.g. 2027-01)
  async function ensureCurrentMonthSnapshot(syncCloud = true) {
    const curYm = CV.localYm();
    if (!curYm || !/^\d{4}-\d{2}$/.test(curYm)) return false;
    const existReal = W.snapshots.find(s => s.ym === curYm && !s.is_forecast);
    if (existReal) {
      ensuredCurMonthYm = curYm;
      // Self-heal unlocked current month if rsu_usd is stale relative to live open RSU lots (e.g. after v66/v67 RSU vest or quote refresh)
      const isLocked = Boolean(existReal.details && existReal.details.settled_locked);
      const liveRsu = calcLiveRsuUsd();
      if (!isLocked && liveRsu > 0 && Math.abs((Number(existReal.rsu_usd) || 0) - liveRsu) > 1) {
        existReal.rsu_usd = liveRsu;
        await recalcAllSnapshots(Boolean(syncCloud && CV.isCloud()), new Set([curYm]));
        CV.renderAll();
      }
      return false;
    }
    if (!W.snapshots.length && !W.positions.length && !W.accounts.length) return false;
    if (ensuringCurMonthPromise) return ensuringCurMonthPromise;

    ensuringCurMonthPromise = (async () => {
      try {
        if (W.snapshots.some(s => s.ym === curYm && !s.is_forecast)) {
          ensuredCurMonthYm = curYm;
          return false;
        }
        const existForecast = W.snapshots.find(s => s.ym === curYm && s.is_forecast);
        const prevSnap = W.snapshots
          .filter(s => !s.is_forecast && s.ym < curYm)
          .sort((a, b) => b.ym.localeCompare(a.ym))[0] || null;
        const hasLiveAssets = W.positions.length > 0 || W.accounts.length > 0;
        const t = computeTotals();
        const fx = fxRate("USD") || (prevSnap && Number(prevSnap.fx_usd)) || 31.5;
        const rsuLiveUsd = calcLiveRsuUsd();

        const row = {
          id: existForecast ? existForecast.id : CV.uuid(),
          ym: curYm,
          snap_date: CV.localToday(),
          is_forecast: false,
          fx_usd: fx,
          net_worth: hasLiveAssets ? Math.round(t.netWorth) : (prevSnap ? Number(prevSnap.net_worth) || 0 : 0),
          total_assets: hasLiveAssets ? Math.round(t.totalAssets) : (prevSnap ? Number(prevSnap.total_assets) || 0 : 0),
          liquid_assets: hasLiveAssets ? Math.round(t.liquidAssets) : (prevSnap ? Number(prevSnap.liquid_assets) || 0 : 0),
          fixed_assets: hasLiveAssets ? Math.round(t.fixedAssets) : (prevSnap ? Number(prevSnap.fixed_assets) || 0 : 0),
          total_debt: hasLiveAssets ? Math.round(t.totalDebt) : (prevSnap ? Number(prevSnap.total_debt) || 0 : 0),
          liquid_debt: hasLiveAssets ? Math.round(t.liquidDebt) : (prevSnap ? Number(prevSnap.liquid_debt) || 0 : 0),
          fixed_debt: hasLiveAssets ? Math.round(t.fixedDebt) : (prevSnap ? Number(prevSnap.fixed_debt) || 0 : 0),
          us_stock_usd: hasLiveAssets ? Number((t.usStockUsd + t.usBondUsd).toFixed(2)) : (prevSnap ? Number(prevSnap.us_stock_usd) || 0 : 0),
          us_bond_usd: hasLiveAssets ? Number(t.usBondUsd.toFixed(2)) : (prevSnap ? Number(prevSnap.us_bond_usd) || 0 : 0),
          rsu_usd: rsuLiveUsd > 0 ? Number(rsuLiveUsd.toFixed(2)) : (prevSnap ? Number(prevSnap.rsu_usd) || 0 : 0),
          tw_stock_twd: hasLiveAssets ? Math.round(t.twStockTwd) : (prevSnap ? Number(prevSnap.tw_stock_twd) || 0 : 0),
          tw_futures_twd: hasLiveAssets ? Math.round(t.futuresMargin + t.futFloatTwd) : (prevSnap ? Number(prevSnap.tw_futures_twd) || 0 : 0),
          pension_twd: hasLiveAssets ? Math.round(t.pensionTwd) : (prevSnap ? Number(prevSnap.pension_twd) || 0 : 0),
          invest_pnl_twd: 0,
          income_twd: 0,
          expense_twd: 0,
          savings_twd: 0,
          details: { us_includes_bond_rsu: true, auto_created: true }
        };
        const d = ensureSnapDetails(row);
        const led = sumMonthCashflows(curYm);
        if (led.count > 0) {
          d.cf.us_stock_usd = led.us_stock_usd;
          d.cf.us_stock_twd = led.us_stock_twd || Math.round(led.us_stock_usd * fx);
          d.cf.us_bond_usd = led.us_bond_usd;
          d.cf.rsu_usd = led.rsu_usd;
          d.cf.tw_stock_twd = led.tw_stock_twd;
          d.cf.tw_futures_twd = led.tw_futures_twd;
          if (led.pension_twd !== 0) d.cf.pension_twd = led.pension_twd;
          if (led.rsu_usd > 0) d.inc.rsu = led.rsu_twd || Math.round(led.rsu_usd * fx);
        }
        const bk = sumMonthBookkeeping(curYm);
        if (bk.count > 0) {
          if (bk.inc.salary > 0) d.inc.salary = bk.inc.salary;
          if (bk.inc.rsu > 0) d.inc.rsu = bk.inc.rsu;
          if (bk.inc.pension_match > 0) { d.inc.pension_match = bk.inc.pension_match; d.cf.pension_twd = bk.inc.pension_match; }
          if (bk.intSum > 0) d.inc.int_cash = bk.intSum;
          if (bk.inc.int_card > 0) d.inc.int_card = bk.inc.int_card;
          if (bk.expCnt > 0) {
            d.exp.living = bk.exp.living;
            d.exp.travel = bk.exp.travel;
            d.exp.tax = bk.exp.tax;
            d.exp.insurance = bk.exp.insurance;
            if (bk.exp.withholding > 0) d.exp.withholding = bk.exp.withholding;
            if (bk.exp.mortgage_int > 0) d.exp.mortgage_int = bk.exp.mortgage_int;
            if (bk.exp.mortgage_prin > 0) d.exp.mortgage_prin = bk.exp.mortgage_prin;
            if (bk.exp.loan_int > 0) d.exp.loan_int = bk.exp.loan_int;
            if (bk.exp.loan_prin > 0) d.exp.loan_prin = bk.exp.loan_prin;
          }
        }
        const loan = getLoanScheduleForMonth(curYm);
        if (loan.items.length) {
          if (!Number(d.exp.mortgage_prin) && loan.mortgage_prin > 0) d.exp.mortgage_prin = loan.mortgage_prin;
          if (!Number(d.exp.mortgage_int) && loan.mortgage_int > 0) d.exp.mortgage_int = loan.mortgage_int;
          if (!Number(d.exp.loan_prin) && loan.loan_prin > 0) d.exp.loan_prin = loan.loan_prin;
          if (!Number(d.exp.loan_int) && loan.loan_int > 0) d.exp.loan_int = loan.loan_int;
        }
        await upsertRow("fin_monthly_snapshots", "snapshots", row, "owner_id,ym", { localOnly: !syncCloud });
        await recalcAllSnapshots(Boolean(syncCloud && CV.isCloud()), new Set([curYm]));
        ensuredCurMonthYm = curYm;
        CV.renderAll();
        return true;
      } finally {
        ensuringCurMonthPromise = null;
      }
    })();
    return ensuringCurMonthPromise;
  }

  // Apply incremental cashflow delta to matching month snapshot and cascade recalc!
  function sumMonthCashflows(ym) {
    const out = { us_stock_usd: 0, us_stock_twd: 0, us_bond_usd: 0, rsu_usd: 0, rsu_twd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0, count: 0 };
    W.transactions.forEach(tx => {
      if (tx.tx_type !== "cashflow" || !(tx.tx_date || "").startsWith(ym)) return;
      const b = (tx.meta && tx.meta.bucket) || tx.symbol;
      const amt = Number(tx.amount) || 0;
      const twd = Number((tx.meta && tx.meta.twd_amount) || 0);
      out.count++;
      if (b === "us_stock") { out.us_stock_usd += amt; out.us_stock_twd += twd || (amt * fxRate("USD")); }
      else if (b === "us_bond") {
        const bTwd = twd || (amt * fxRate("USD"));
        out.us_bond_usd += amt;
        out.us_stock_usd += amt;
        out.us_stock_twd += bTwd;
      }
      else if (b === "rsu") {
        const rTwd = twd || (amt * fxRate("USD"));
        out.rsu_usd += amt;
        out.rsu_twd += rTwd;
        out.us_stock_usd += amt;
        out.us_stock_twd += rTwd;
      }
      else if (b === "tw_stock") out.tw_stock_twd += amt;
      else if (b === "tw_futures") out.tw_futures_twd += amt;
      else if (b === "pension") out.pension_twd += amt;
    });
    out.us_stock_usd = Number(out.us_stock_usd.toFixed(2));
    out.us_stock_twd = Math.round(out.us_stock_twd);
    out.us_bond_usd = Number(out.us_bond_usd.toFixed(2));
    out.rsu_usd = Number(out.rsu_usd.toFixed(2));
    out.rsu_twd = Math.round(out.rsu_twd);
    out.tw_stock_twd = Math.round(out.tw_stock_twd);
    out.tw_futures_twd = Math.round(out.tw_futures_twd);
    out.pension_twd = Math.round(out.pension_twd);
    return out;
  }

  const INTEREST_PNL_KEYS = new Set(["int_cash", "int_twd_cd", "int_fx_cd", "int_twd_ins", "int_fx_ins"]);
  const OVERWRITE_EXP_PNL_KEYS = new Set(["mortgage_prin", "mortgage_int", "loan_prin", "loan_int", "withholding"]);
  const OVERWRITE_INC_PNL_KEYS = new Set(["salary", "rsu", "int_card", "pension_match", ...INTEREST_PNL_KEYS]);

  function sumMonthBookkeeping(ym) {
    const inc = { salary: 0, pension_match: 0, rsu: 0, int_cash: 0, int_twd_cd: 0, int_fx_cd: 0, int_twd_ins: 0, int_fx_ins: 0, int_card: 0 };
    const exp = { withholding: 0, living: 0, travel: 0, tax: 0, insurance: 0, mortgage_int: 0, mortgage_prin: 0, loan_int: 0, loan_prin: 0 };
    let incCnt = 0, expCnt = 0, ignoredIncAmt = 0;
    W.transactions.forEach(tx => {
      if ((tx.tx_type !== "income" && tx.tx_type !== "expense") || !(tx.tx_date || "").startsWith(ym)) return;
      const amt = Number(tx.amount) || 0;
      if (tx.tx_type === "income") {
        incCnt++;
        if (tx.symbol === "invest_ignore") {
          ignoredIncAmt = Math.round(ignoredIncAmt + amt);
          return;
        }
        const k = INC_CATS.some(c => c.key === tx.symbol && c.group !== "ignore") ? tx.symbol : "int_card";
        inc[k] = Math.round((inc[k] || 0) + amt);
      } else {
        expCnt++;
        const k = EXP_CATS.some(c => c.key === tx.symbol) ? tx.symbol : "living";
        exp[k] = Math.round((exp[k] || 0) + amt);
      }
    });
    const intSum = inc.int_cash + inc.int_twd_cd + inc.int_fx_cd + inc.int_twd_ins + inc.int_fx_ins;
    const incTot = inc.salary + inc.pension_match + inc.rsu + intSum + inc.int_card;
    const expTot = Object.values(exp).reduce((a, b) => a + b, 0);
    return { inc, exp, intSum, incTot, expTot, ignoredIncAmt, incCnt, expCnt, count: incCnt + expCnt };
  }

  function applyIncomePnlSync(d, ym, pnlKey, deltaAmt = 0) {
    if (!d || !pnlKey || pnlKey === "invest_ignore") return;
    if (INTEREST_PNL_KEYS.has(pnlKey)) {
      const bk = sumMonthBookkeeping(ym);
      INTEREST_PNL_KEYS.forEach(k => { d.inc[k] = bk.inc[k] || 0; });
      return;
    }
    if (OVERWRITE_INC_PNL_KEYS.has(pnlKey)) {
      const bk = sumMonthBookkeeping(ym);
      d.inc[pnlKey] = bk.inc[pnlKey] || 0;
      if (pnlKey === "pension_match" && d.cf) d.cf.pension_twd = bk.inc.pension_match || 0;
      return;
    }
    d.inc[pnlKey] = Math.max(0, Math.round((Number(d.inc[pnlKey]) || 0) + deltaAmt));
  }

  function getPendingLoanBkItems(ym, onlyDueUpToToday = false) {
    const sched = getLoanScheduleForMonth(ym);
    if (!sched.items.length) return [];
    const today = CV.localToday();
    const monthExp = W.transactions.filter(tx => tx.tx_type === "expense" && (tx.tx_date || "").startsWith(ym));
    const hasSym = k => monthExp.some(tx => tx.symbol === k);
    const out = [];
    sched.items.forEach(({ acct, entry }) => {
      const isMort = acct.acct_type === "mortgage";
      const dueDate = entry.date || `${ym}-${String((acct.meta && acct.meta.due_day) || (isMort ? 16 : 5)).padStart(2, "0")}`;
      if (onlyDueUpToToday && dueDate > today) return;
      const prinKey = isMort ? "mortgage_prin" : "loan_prin";
      const intKey = isMort ? "mortgage_int" : "loan_int";
      const prinAmt = Math.round(Number(entry.principal) || 0);
      const intAmt = Math.round(Number(entry.interest) || 0);
      const needPrin = prinAmt > 0 && !hasSym(prinKey);
      const needInt = intAmt > 0 && !hasSym(intKey);
      if (!needPrin && !needInt) return;
      out.push({
        acct, entry, isMort, dueDate,
        prinKey, intKey, prinAmt, intAmt, needPrin, needInt,
        totalAmt: (needPrin ? prinAmt : 0) + (needInt ? intAmt : 0)
      });
    });
    return out;
  }

  async function syncLoanScheduleToBookkeeping(ym, opts = {}) {
    const { onlyDueUpToToday = false, silent = false } = opts;
    const pending = getPendingLoanBkItems(ym, onlyDueUpToToday);
    if (!pending.length) {
      if (!silent) CV.toast(`${ym} 的房貸／信貸已全數登錄記帳，無需重複帶入 ✓`);
      return 0;
    }
    const uid = CV.getUser() ? CV.getUser().id : "local";
    const existingDedup = new Set(W.transactions.map(x => x.dedup_key).filter(Boolean));
    const newRows = [];
    const touchedKeys = new Set();

    pending.forEach(item => {
      const { acct, entry, isMort, dueDate, prinKey, intKey, prinAmt, intAmt, needPrin, needInt } = item;
      const acctName = `${acct.institution || ""}${acct.institution ? "自動扣款" : "銀行自動扣款"}`;
      const pTag = entry.period ? `[攤還表第${entry.period}期] ` : "[攤還表] ";
      const baseNote = `${pTag}${acct.institution || ""}${acct.name || ""}`.trim();

      const pushRow = (pnlKey, catId, icon, catName, amt) => {
        const dkey = `loan_sched|${acct.id}|${ym}|${pnlKey}`;
        if (existingDedup.has(dkey)) return;
        existingDedup.add(dkey);
        touchedKeys.add(pnlKey);
        newRows.push({
          id: CV.uuid(),
          owner_id: uid,
          tx_type: "expense",
          tx_date: dueDate,
          sell_date: dueDate,
          symbol: pnlKey,
          name: `${icon} ${catName}`,
          broker: ym,
          currency: "TWD",
          shares: 1,
          price: amt,
          sell_price: 0,
          amount: amt,
          realized_pnl: 0,
          dividend: 0,
          dedup_key: dkey,
          note: baseNote,
          meta: {
            sync_pnl: true,
            loan_auto_sched: true,
            loan_acct_id: acct.id,
            cat_id: catId,
            cat_name: catName,
            pnl_key: pnlKey,
            member: "自己",
            account_id: "acct_bank",
            account_name: acctName,
            tag: "房信貸攤還",
            orig_ccy: "TWD",
            orig_amt: amt,
            fx_rate: 1
          }
        });
      };

      if (needPrin) pushRow(prinKey, isMort ? "mort_p" : "loan_p", isMort ? "🏡" : "🧑", isMort ? "房貸" : "信貸", prinAmt);
      if (needInt) pushRow(intKey, isMort ? "mort_i" : "loan_i", isMort ? "💵" : "💸", isMort ? "房貸利息" : "信貸利息", intAmt);
    });

    if (!newRows.length) return 0;
    if (CV.isCloud()) {
      await batchUpsert("fin_transactions", newRows, "id");
    }
    W.transactions = newRows.concat(W.transactions);
    saveW();

    // Overwrite loan keys in that month's PnL snapshot from bookkeeping (NEVER additive += -> zero double count!)
    const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
    if (snap) {
      const d = ensureSnapDetails(snap);
      const bk = sumMonthBookkeeping(ym);
      touchedKeys.forEach(k => { d.exp[k] = bk.exp[k]; });
      await recalcAllSnapshots(true, new Set([ym]));
    }
    CV.renderAll();
    if (!silent) {
      const tot = newRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
      CV.toast(`🏦 已依攤還表帶入 ${ym} 共 ${newRows.length} 筆房信貸（NT$${CV.fmt(tot)}）並覆寫同步月損益 ✓`);
    }
    return newRows.length;
  }

  // ---- Payroll (Salary / Pension Match / Withholding) & RSU Auto-Sync to Bookkeeping ----
  const PAYROLL_BK_DEFS = {
    salary:        { tx_type: "income",  cat_id: "salary",   icon: "💼", cat_name: "薪資",     acct_name: "薪資入帳帳戶", tag: "每月薪資" },
    pension_match: { tx_type: "income",  cat_id: "pension",  icon: "🏢", cat_name: "福儲提撥", acct_name: "Google福儲帳戶", tag: "福儲提撥" },
    rsu:           { tx_type: "income",  cat_id: "rsu",      icon: "🎁", cat_name: "RSU歸屬",  acct_name: "Google RSU",   tag: "RSU歸屬" },
    withholding:   { tx_type: "expense", cat_id: "withhold", icon: "🏛️", cat_name: "薪資預扣", acct_name: "薪資預扣",     tag: "薪資預扣" }
  };

  function getPayrollConfig() {
    const saved = W.transactions.find(tx => tx.tx_type === "bk_payroll");
    if (saved && saved.meta) {
      const m = saved.meta;
      return {
        isSaved: true,
        id: saved.id,
        salary: Math.max(0, Math.round(Number(m.salary) || 0)),
        pension_match: Math.max(0, Math.round(Number(m.pension_match) || 0)),
        withholding: Math.max(0, Math.round(Number(m.withholding) || 0)),
        pay_day: Math.max(1, Math.min(28, parseInt(m.pay_day, 10) || 25)),
        auto_payroll: m.auto_payroll !== false,
        auto_rsu: m.auto_rsu !== false,
        _tx: saved
      };
    }
    const realSnaps = W.snapshots.filter(s => !s.is_forecast).sort((a, b) => b.ym.localeCompare(a.ym));
    let salary = 0, pension_match = 0, withholding = 0;
    for (const s of realSnaps) {
      const d = ensureSnapDetails(s);
      if (!salary && Number(d.inc.salary) > 0) salary = Math.round(Number(d.inc.salary));
      if (!pension_match && Number(d.inc.pension_match) > 0) pension_match = Math.round(Number(d.inc.pension_match));
      if (!withholding && Number(d.exp.withholding) > 0) withholding = Math.round(Number(d.exp.withholding));
      if (salary && pension_match && withholding) break;
    }
    return {
      isSaved: false,
      id: null,
      salary,
      pension_match,
      withholding,
      pay_day: 25,
      auto_payroll: true,
      auto_rsu: true,
      _tx: null
    };
  }

  async function savePayrollConfig(cfg) {
    const exist = W.transactions.find(tx => tx.tx_type === "bk_payroll");
    const row = Object.assign({}, exist || {
      id: CV.uuid(),
      tx_type: "bk_payroll",
      symbol: "bk_payroll",
      name: "每月薪資＆RSU同步設定",
      currency: "TWD",
      shares: 1,
      price: 0,
      tx_date: CV.localToday(),
      dedup_key: "bk_payroll|default"
    }, {
      amount: Math.max(0, Math.round(Number(cfg.salary) || 0)),
      meta: {
        salary: Math.max(0, Math.round(Number(cfg.salary) || 0)),
        pension_match: Math.max(0, Math.round(Number(cfg.pension_match) || 0)),
        withholding: Math.max(0, Math.round(Number(cfg.withholding) || 0)),
        pay_day: Math.max(1, Math.min(28, parseInt(cfg.pay_day, 10) || 25)),
        auto_payroll: cfg.auto_payroll !== false,
        auto_rsu: cfg.auto_rsu !== false
      }
    });
    await upsertRow("fin_transactions", "transactions", row);
    return row;
  }

  function getRsuVestSummaryForMonth(ym, onlyUpToDate) {
    const fx = fxRate("USD");
    // 1) Prefer recorded real cashflow RSU inflows for that month if any
    const cfRsu = W.transactions.filter(tx =>
      tx.tx_type === "cashflow" &&
      ((tx.meta && tx.meta.bucket === "rsu") || tx.symbol === "rsu") &&
      (tx.tx_date || "").startsWith(ym) &&
      Number(tx.amount) > 0
    );
    if (cfRsu.length) {
      const latestDt = cfRsu.map(x => String(x.tx_date || "").slice(0, 10)).sort().pop() || `${ym}-25`;
      if (!onlyUpToDate || latestDt <= onlyUpToDate) {
        const usd = Number(cfRsu.reduce((s, x) => s + (Number(x.amount) || 0), 0).toFixed(2));
        const twd = Math.round(cfRsu.reduce((s, x) => s + ((x.meta && Number(x.meta.twd_amount)) || ((Number(x.amount) || 0) * fx)), 0));
        return { shares: 0, costUsd: usd, twd, vestDate: latestDt, source: "cashflow", label: `資金調度 USD ${CV.fmt(usd)}` };
      }
    }
    // 2) Otherwise read from RSU grant schedules (rsu_grant)
    const grants = W.transactions.filter(tx => tx.tx_type === "rsu_grant");
    let shares = 0, costUsd = 0, vestDate = "";
    const parts = [];
    grants.forEach(g => {
      const m = g.meta || {};
      const gid = String(m.grant_id || g.symbol || "").trim();
      const cUsd = Number(m.cost_usd || g.price) || 0;
      const sched = Array.isArray(m.schedule) ? m.schedule : [];
      sched.forEach(ev => {
        const dt = String(ev.date || "").slice(0, 10);
        const sh = Number(ev.shares) || 0;
        if (!dt.startsWith(ym) || sh <= 0) return;
        if (onlyUpToDate && dt > onlyUpToDate) return;
        shares += sh;
        costUsd += sh * cUsd;
        if (!vestDate || dt > vestDate) vestDate = dt;
        parts.push(`${gid}×${sh}`);
      });
    });
    if (shares > 0 && costUsd > 0) {
      const rUsd = Number(costUsd.toFixed(2));
      return {
        shares,
        costUsd: rUsd,
        twd: Math.round(rUsd * fx),
        vestDate: vestDate || `${ym}-25`,
        source: "rsu_grant",
        label: `${parts.join("+")}（共 ${shares} 股・成本 $${CV.fmt(rUsd)}）`
      };
    }
    return null;
  }

  async function syncPayrollItemsToBookkeeping(ym, vals, opts = {}) {
    const {
      payDate = "",
      rsuDate = "",
      respectManual = false,
      deleteIfZero = false,
      syncPnl = true,
      notePrefix = "[自動同步]",
      rsuNote = "",
      fxUsd = fxRate("USD"),
      rsuUsd = 0,
      skipSave = false,
      localOnly = false
    } = opts;
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return { upserted: 0, deleted: 0, skipped: 0, rows: [], deleteIds: [] };
    const uid = CV.getUser() ? CV.getUser().id : "local";
    const [yy, mm] = ym.split("-").map(Number);
    const maxD = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const defPayDay = Math.min(getPayrollConfig().pay_day || 25, maxD);
    const effPayDate = payDate || `${ym}-${String(defPayDay).padStart(2, "0")}`;
    const effRsuDate = rsuDate || `${ym}-${String(Math.min(25, maxD)).padStart(2, "0")}`;

    const upsertedRows = [];
    const deleteIds = [];
    let skipped = 0;

    for (const key of ["salary", "pension_match", "rsu", "withholding"]) {
      if (!(key in vals)) continue;
      const amt = Math.max(0, Math.round(Number(vals[key]) || 0));
      const def = PAYROLL_BK_DEFS[key];
      const dkey = `pnl_bk|${ym}|${key}`;
      const existingSynced = W.transactions.find(tx => tx.dedup_key === dkey);
      const existingManual = W.transactions.filter(tx =>
        tx.tx_type === def.tx_type &&
        tx.symbol === key &&
        (tx.tx_date || "").startsWith(ym) &&
        tx.dedup_key !== dkey
      );

      if (amt <= 0) {
        if (deleteIfZero && existingSynced) {
          W.transactions = W.transactions.filter(x => x.id !== existingSynced.id);
          deleteIds.push(existingSynced.id);
        }
        continue;
      }

      if (respectManual && existingManual.length > 0) {
        skipped += 1;
        continue;
      }

      const txDate = key === "rsu" ? effRsuDate : effPayDate;
      const note = key === "rsu"
        ? (rsuNote || `${notePrefix} ${ym} RSU 歸屬收入${rsuUsd > 0 ? ` (USD ${CV.fmt(rsuUsd)} × ${fxUsd})` : ""}`)
        : `${notePrefix} ${ym} ${def.cat_name}`;
      const row = Object.assign({}, existingSynced || {
        id: CV.uuid(),
        owner_id: uid,
        tx_type: def.tx_type,
        symbol: key,
        currency: "TWD",
        shares: 1,
        sell_price: 0,
        realized_pnl: 0,
        dividend: 0,
        dedup_key: dkey
      }, {
        tx_date: existingSynced ? existingSynced.tx_date : txDate,
        sell_date: existingSynced ? existingSynced.sell_date : txDate,
        name: `${def.icon} ${def.cat_name}`,
        broker: ym,
        price: amt,
        amount: amt,
        note,
        meta: Object.assign({}, (existingSynced && existingSynced.meta) || {}, {
          sync_pnl: true,
          payroll_auto_sync: true,
          cat_id: def.cat_id,
          cat_name: def.cat_name,
          pnl_key: key,
          member: "自己",
          account_id: "acct_bank",
          account_name: def.acct_name,
          tag: def.tag,
          orig_ccy: "TWD",
          orig_amt: amt,
          fx_rate: key === "rsu" ? fxUsd : 1
        })
      });
      await upsertRow("fin_transactions", "transactions", row, undefined, { skipSave: true, localOnly: true });
      upsertedRows.push(row);
    }

    if (!skipSave && (upsertedRows.length || deleteIds.length)) {
      saveW();
    }
    if (!localOnly && CV.isCloud()) {
      if (deleteIds.length) {
        for (let i = 0; i < deleteIds.length; i += 200) {
          const { error } = await CV.getSb().from("fin_transactions").delete().in("id", deleteIds.slice(i, i + 200));
          if (error) throw error;
        }
      }
      if (upsertedRows.length) {
        await batchUpsert("fin_transactions", upsertedRows);
      }
    }
    if (syncPnl && (upsertedRows.length || deleteIds.length)) {
      const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
      if (snap) {
        const d = ensureSnapDetails(snap);
        const bk = sumMonthBookkeeping(ym);
        if ("salary" in vals) d.inc.salary = bk.inc.salary;
        if ("pension_match" in vals) { d.inc.pension_match = bk.inc.pension_match; if (d.cf) d.cf.pension_twd = bk.inc.pension_match; }
        if ("rsu" in vals && bk.inc.rsu > 0) d.inc.rsu = bk.inc.rsu;
        if ("withholding" in vals) d.exp.withholding = bk.exp.withholding;
        await recalcAllSnapshots(true, new Set([ym, nextYmOf(ym)]));
      }
    }
    return { upserted: upsertedRows.length, deleted: deleteIds.length, skipped, rows: upsertedRows, deleteIds };
  }

  async function syncDuePayrollAndRsuToBookkeeping(ym, opts = {}) {
    const { onlyDueUpToToday = false, silent = false } = opts;
    const cfg = getPayrollConfig();
    const today = CV.localToday();
    const [yy, mm] = ym.split("-").map(Number);
    const maxD = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const payDate = `${ym}-${String(Math.min(cfg.pay_day || 25, maxD)).padStart(2, "0")}`;
    const vals = {};
    let rsuInfo = null;

    if (cfg.auto_payroll && (!onlyDueUpToToday || payDate <= today)) {
      if (cfg.salary > 0) vals.salary = cfg.salary;
      if (cfg.pension_match > 0) vals.pension_match = cfg.pension_match;
      if (cfg.withholding > 0) vals.withholding = cfg.withholding;
    }
    if (cfg.auto_rsu) {
      rsuInfo = getRsuVestSummaryForMonth(ym, onlyDueUpToToday ? today : "");
      if (rsuInfo && rsuInfo.twd > 0) {
        vals.rsu = rsuInfo.twd;
      }
    }

    if (!Object.keys(vals).length) {
      if (!silent) CV.toast(`${ym} 目前沒有待同步的薪資／福儲／預扣或 RSU 歸屬項目`);
      return 0;
    }

    // Check if every target dedup_key already exists (skip unnecessary cloud write on silent boot!)
    const missingKeys = Object.keys(vals).filter(k => {
      const dkey = `pnl_bk|${ym}|${k}`;
      const def = PAYROLL_BK_DEFS[k];
      const hasSynced = W.transactions.some(tx => tx.dedup_key === dkey);
      const hasManual = W.transactions.some(tx => tx.tx_type === def.tx_type && tx.symbol === k && (tx.tx_date || "").startsWith(ym));
      return !hasSynced && !hasManual;
    });
    if (onlyDueUpToToday && !missingKeys.length) return 0;

    const res = await syncPayrollItemsToBookkeeping(ym, vals, {
      payDate,
      rsuDate: rsuInfo ? rsuInfo.vestDate : payDate,
      respectManual: true,
      deleteIfZero: false,
      syncPnl: true,
      notePrefix: "[每月自動同步]",
      rsuNote: rsuInfo ? `[RSU自動同步] ${rsuInfo.label}` : "",
      rsuUsd: rsuInfo ? rsuInfo.costUsd : 0
    });
    if (!silent) {
      CV.renderAll();
      CV.toast(res.upserted > 0
        ? `💼 已同步 ${ym} 共 ${res.upserted} 筆薪資／福儲／預扣／RSU 至記帳簿 ✓`
        : `${ym} 記帳簿已有對應紀錄，無需重複同步 ✓`);
    }
    return res.upserted;
  }

  // Auto-post due RSU vesting lots (ev.date <= today) to 交易明細 (tx_type:"rsu"), 投資部位 (GOOG shares), and 資金調度 (bucket:"rsu")
  async function syncDueRsuVestsToAssets(ym, opts = {}) {
    const { onlyDueUpToToday = true, silent = true, syncCashflow = true } = opts;
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return { postedTx: 0, postedCf: 0, postedShares: 0 };
    const cfg = getPayrollConfig();
    if (onlyDueUpToToday && !cfg.auto_rsu) return { postedTx: 0, postedCf: 0, postedShares: 0 };

    const today = CV.localToday();
    const grants = W.transactions.filter(tx => tx.tx_type === "rsu_grant");
    if (!grants.length) return { postedTx: 0, postedCf: 0, postedShares: 0 };

    const dueEvents = [];
    grants.forEach(g => {
      const m = g.meta || {};
      const grantId = String(m.grant_id || g.symbol || g.name || "").trim() || "RSU";
      const costUsd = Number(m.cost_usd || g.price) || 0;
      const sched = Array.isArray(m.schedule) ? m.schedule : [];
      sched.forEach(ev => {
        const dt = String(ev.date || "").slice(0, 10);
        const sh = Number(ev.shares) || 0;
        if (!dt.startsWith(ym) || sh <= 0) return;
        if (onlyDueUpToToday && dt > today) return;
        dueEvents.push({ grantId, costUsd, date: dt, shares: sh });
      });
    });
    if (!dueEvents.length) return { postedTx: 0, postedCf: 0, postedShares: 0 };

    dueEvents.sort((a, b) => a.date.localeCompare(b.date) || a.grantId.localeCompare(b.grantId));
    const sampleRsuTx = W.transactions.find(x => x.tx_type === "rsu" && x.broker);
    const googPos = W.positions.find(p => normSym(p.symbol) === "GOOG" && !isThirdPartyPos(p));
    const defaultBroker = (sampleRsuTx && sampleRsuTx.broker) || (googPos && googPos.broker) || "Google RSU";
    const hasManualMonthCf = W.transactions.some(x =>
      x.tx_type === "cashflow" &&
      ((x.meta && x.meta.bucket === "rsu") || x.symbol === "rsu") &&
      (x.tx_date || "").startsWith(ym) &&
      !String(x.dedup_key || "").startsWith("rsu_cf|")
    );

    let postedTx = 0;
    let postedCf = 0;
    let postedShares = 0;
    const fx = fxRate("USD");

    for (const ev of dueEvents) {
      const txDedupKey = `rsu_vest|${ev.grantId}|${ev.date}`;
      const hasAutoTx = W.transactions.some(x => x.dedup_key === txDedupKey);
      const hasManualTx = W.transactions.some(x => {
        if (x.tx_type !== "rsu" || !(x.tx_date || "").startsWith(ym)) return false;
        if (String(x.dedup_key || "").startsWith("rsu_vest|")) return false;
        const sameGrant = ev.grantId && `${x.name || ""} ${x.note || ""}`.toLowerCase().includes(ev.grantId.toLowerCase());
        const sameDateAndShares = String(x.tx_date || "").slice(0, 10) === ev.date && Math.abs((Number(x.shares) || 0) - ev.shares) < 0.001;
        return sameGrant || sameDateAndShares;
      });
      const amtUsd = Number((ev.shares * ev.costUsd).toFixed(2));

      if (!hasAutoTx && !hasManualTx) {
        const rsuRow = {
          id: CV.uuid(),
          tx_type: "rsu",
          tx_date: ev.date,
          sell_date: null,
          symbol: "GOOG",
          name: `GOOG RSU (${ev.grantId})`,
          broker: defaultBroker,
          currency: "USD",
          shares: ev.shares,
          price: ev.costUsd,
          sell_price: 0,
          amount: amtUsd,
          realized_pnl: 0,
          dividend: 0,
          dedup_key: txDedupKey,
          note: `[RSU自動歸屬] ${ev.grantId}・${ev.shares} 股 × $${ev.costUsd}`,
          meta: {
            grant_id: ev.grantId,
            vest_date: ev.date,
            auto_vest: true,
            cost_usd: ev.costUsd
          }
        };
        await upsertRow("fin_transactions", "transactions", rsuRow);
        await syncPositionFromTxChange(null, rsuRow);
        postedTx += 1;
        postedShares = Number((postedShares + ev.shares).toFixed(6));
      }

      if (syncCashflow && !hasManualMonthCf && amtUsd > 0) {
        const cfDedupKey = `rsu_cf|${ev.grantId}|${ev.date}`;
        const hasAutoCf = W.transactions.some(x => x.dedup_key === cfDedupKey);
        if (!hasAutoCf) {
          const twd = Math.round(amtUsd * fx);
          const cfRow = {
            id: CV.uuid(),
            tx_type: "cashflow",
            tx_date: ev.date,
            sell_date: ev.date,
            symbol: "rsu",
            name: `🎁 美股 RSU 入金 (${ev.grantId})`,
            broker: "RSU歸屬排程",
            currency: "USD",
            shares: 1,
            price: amtUsd,
            sell_price: 0,
            amount: amtUsd,
            realized_pnl: 0,
            dividend: 0,
            dedup_key: cfDedupKey,
            note: `[RSU自動歸屬] ${ev.grantId} × ${ev.shares} 股（成本 $${amtUsd}）`,
            meta: {
              bucket: "rsu",
              twd_amount: twd,
              fx_rate: fx,
              direction: "in",
              sync_snap: true,
              grant_id: ev.grantId,
              auto_vest: true
            }
          };
          await upsertRow("fin_transactions", "transactions", cfRow);
          await applyCashflowToSnapshot(ym, "rsu", amtUsd, twd);
          postedCf += 1;
        }
      }
    }

    if (postedTx > 0 || postedCf > 0) {
      // Sync unlocked target month snapshot's us_stock_usd & rsu_usd immediately so RSU vs US Stock PnL splits accurately
      const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
      if (snap && !(snap.details && snap.details.settled_locked)) {
        const tot = computeTotals();
        const liveRsu = calcLiveRsuUsd();
        snap.us_stock_usd = Number((tot.usStockUsd + tot.usBondUsd).toFixed(2));
        snap.us_bond_usd = Number(tot.usBondUsd.toFixed(2));
        if (liveRsu > 0) snap.rsu_usd = liveRsu;
        snap.net_worth = Math.round(tot.netWorth);
        snap.total_assets = Math.round(tot.totalAssets);
        snap.total_debt = Math.round(tot.totalDebt);
        await recalcAllSnapshots(true, new Set([ym, nextYmOf(ym)]));
      }
      CV.renderAll();
      if (!silent) {
        CV.toast(`🎁 已自動歸屬 ${ym} RSU：交易明細 ${postedTx} 筆（GOOG +${postedShares} 股）、資金調度 ${postedCf} 筆 ✓`);
      }
    }
    return { postedTx, postedCf, postedShares };
  }

  async function backfillHistoryPayrollToBookkeeping() {
    const realSnaps = W.snapshots.filter(s => !s.is_forecast).sort((a, b) => a.ym.localeCompare(b.ym));
    const allRows = [];
    let monthsTouched = 0;
    for (const s of realSnaps) {
      const d = ensureSnapDetails(s);
      const vals = {};
      if (Number(d.inc.salary) > 0) vals.salary = Math.round(Number(d.inc.salary));
      if (Number(d.inc.pension_match) > 0) vals.pension_match = Math.round(Number(d.inc.pension_match));
      if (Number(d.inc.rsu) > 0) vals.rsu = Math.round(Number(d.inc.rsu));
      if (Number(d.exp.withholding) > 0) vals.withholding = Math.round(Number(d.exp.withholding));
      if (!Object.keys(vals).length) continue;

      // Only backfill missing keys (never overwrite existing manual or previously synced entries)
      const missingVals = {};
      Object.entries(vals).forEach(([k, v]) => {
        const def = PAYROLL_BK_DEFS[k];
        const exists = W.transactions.some(tx =>
          tx.dedup_key === `pnl_bk|${s.ym}|${k}` ||
          (tx.tx_type === def.tx_type && tx.symbol === k && (tx.tx_date || "").startsWith(s.ym))
        );
        if (!exists) missingVals[k] = v;
      });
      if (!Object.keys(missingVals).length) continue;

      const r = await syncPayrollItemsToBookkeeping(s.ym, missingVals, {
        respectManual: true,
        deleteIfZero: false,
        syncPnl: false,
        notePrefix: "[月損益補齊]",
        fxUsd: Number(s.fx_usd) || fxRate("USD"),
        rsuUsd: Number(d.cf && d.cf.rsu_usd) || 0,
        skipSave: true,
        localOnly: true
      });
      if (r.rows.length) {
        allRows.push(...r.rows);
        monthsTouched += 1;
      }
    }
    if (allRows.length) {
      saveW();
      if (CV.isCloud()) await batchUpsert("fin_transactions", allRows);
    }
    return { count: allRows.length, months: monthsTouched };
  }

  function openPayrollSyncModal() {
    const ym = CV.getUi().ym;
    const cfg = getPayrollConfig();
    const rsuCur = getRsuVestSummaryForMonth(ym, "");
    // Count missing historical snapshot items for backfill button label
    let missingHistCnt = 0;
    W.snapshots.filter(s => !s.is_forecast).forEach(s => {
      const d = ensureSnapDetails(s);
      [["salary", d.inc.salary], ["pension_match", d.inc.pension_match], ["rsu", d.inc.rsu], ["withholding", d.exp.withholding]].forEach(([k, v]) => {
        if (!(Number(v) > 0)) return;
        const def = PAYROLL_BK_DEFS[k];
        const exists = W.transactions.some(tx =>
          tx.dedup_key === `pnl_bk|${s.ym}|${k}` ||
          (tx.tx_type === def.tx_type && tx.symbol === k && (tx.tx_date || "").startsWith(s.ym))
        );
        if (!exists) missingHistCnt += 1;
      });
    });

    document.getElementById("waTitle").textContent = "💼 薪資／RSU 自動同步";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">💼 稅前薪資 (收入)</label><input id="psSal" class="inp" type="number" step="1" min="0" value="${cfg.salary}" /></div>
        <div><label class="lbl">🏢 福儲提撥 (收入)</label><input id="psPen" class="inp" type="number" step="1" min="0" value="${cfg.pension_match}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">🏛️ 薪資預扣 (支出)</label><input id="psWh" class="inp" type="number" step="1" min="0" value="${cfg.withholding}" /></div>
        <div><label class="lbl">📅 每月入帳日 (1–28)</label><input id="psDay" class="inp" type="number" min="1" max="28" value="${cfg.pay_day}" /></div>
      </div>
      <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin-bottom:9px;display:flex;flex-direction:column;gap:6px;font-size:12px;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
          <input id="psAutoPay" type="checkbox" ${cfg.auto_payroll ? "checked" : ""} /> 發薪日自動同步（薪資／福儲／預扣）
        </label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
          <input id="psAutoRsu" type="checkbox" ${cfg.auto_rsu ? "checked" : ""} /> RSU 歸屬日自動入帳（交易明細＋GOOG 持股＋資金調度＋記帳）
        </label>
        <div class="small-muted" style="font-size:11px;padding-top:4px;border-top:1px dashed var(--border);">
          🎁 ${CV.esc(ym)} RSU：${rsuCur ? `<b style="color:var(--emerald);">+NT$ ${CV.fmt(rsuCur.twd)}</b>（${CV.esc(rsuCur.label)}）` : "本月無歸屬"}
        </div>
      </div>
      <button id="psSaveBtn" type="button" class="primary-btn" style="margin-bottom:7px;">💾 儲存設定</button>
      <div class="row-btns" style="gap:6px;">
        <button id="psRunCurBtn" type="button" class="ghost-btn" style="flex:1;font-size:12px;color:var(--primary);">⚡ 同步 ${CV.esc(ym)}</button>
        <button id="psBackfillBtn" type="button" class="ghost-btn" style="flex:1;font-size:12px;">📥 補齊歷史 (${missingHistCnt})</button>
      </div>
    `;

    const readCfg = () => ({
      salary: Math.max(0, Math.round(parseFloat(document.getElementById("psSal").value) || 0)),
      pension_match: Math.max(0, Math.round(parseFloat(document.getElementById("psPen").value) || 0)),
      withholding: Math.max(0, Math.round(parseFloat(document.getElementById("psWh").value) || 0)),
      pay_day: Math.max(1, Math.min(28, parseInt(document.getElementById("psDay").value, 10) || 25)),
      auto_payroll: document.getElementById("psAutoPay").checked,
      auto_rsu: document.getElementById("psAutoRsu").checked
    });

    document.getElementById("psSaveBtn").addEventListener("click", async () => {
      await savePayrollConfig(readCfg());
      CV.renderAll();
      CV.toast("已儲存薪資／福儲／預扣＆RSU 自動同步設定 ✓");
    });

    document.getElementById("psRunCurBtn").addEventListener("click", async () => {
      const btn = document.getElementById("psRunCurBtn");
      btn.disabled = true; btn.textContent = "⏳ 同步中...";
      try {
        const nextCfg = readCfg();
        await savePayrollConfig(nextCfg);
        if (nextCfg.auto_rsu) {
          await syncDueRsuVestsToAssets(ym, { onlyDueUpToToday: false, silent: true, syncCashflow: true });
        }
        await syncDuePayrollAndRsuToBookkeeping(ym, { onlyDueUpToToday: false, silent: false });
        wAddModal.classList.remove("open");
      } catch (err) {
        CV.toast(`⚠️ 同步失敗：${err && err.message ? err.message : err}`);
        btn.disabled = false; btn.textContent = `⚡ 同步 ${ym}`;
      }
    });

    document.getElementById("psBackfillBtn").addEventListener("click", async () => {
      if (!missingHistCnt) { CV.toast("所有歷史月損益的薪資／RSU／福儲／預扣皆已在記帳簿中 ✓"); return; }
      if (!confirm(`將從現有歷史月損益快照補齊 ${missingHistCnt} 筆「稅前薪資／福儲提撥／RSU／薪資預扣」至記帳簿（已存在的月份與手動紀錄會自動跳過，絕不重複計算）。確定繼續？`)) return;
      const btn = document.getElementById("psBackfillBtn");
      btn.disabled = true; btn.textContent = "⏳ 補齊中...";
      try {
        const res = await backfillHistoryPayrollToBookkeeping();
        wAddModal.classList.remove("open");
        CV.renderAll();
        CV.toast(`🎉 已補齊 ${res.months} 個月共 ${res.count} 筆薪資／RSU／福儲／預扣至記帳簿 ✓`);
      } catch (err) {
        CV.toast(`⚠️ 補齊失敗：${err && err.message ? err.message : err}`);
        btn.disabled = false; btn.textContent = `📥 補齊歷史月損益 (${missingHistCnt})`;
      }
    });

    wAddModal.classList.add("open");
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
      if (d.us_includes_bond_rsu !== false) {
        d.cf.us_stock_usd = Number(((Number(d.cf.us_stock_usd) || 0) + deltaAmt).toFixed(2));
        d.cf.us_stock_twd = Number(((Number(d.cf.us_stock_twd) || 0) + (deltaTwd || deltaAmt * fx)).toFixed(2));
      }
    } else if (bucket === "rsu") {
      d.cf.rsu_usd = Number(((Number(d.cf.rsu_usd) || 0) + deltaAmt).toFixed(2));
      if (d.us_includes_bond_rsu !== false) {
        d.cf.us_stock_usd = Number(((Number(d.cf.us_stock_usd) || 0) + deltaAmt).toFixed(2));
        d.cf.us_stock_twd = Number(((Number(d.cf.us_stock_twd) || 0) + (deltaTwd || deltaAmt * fx)).toFixed(2));
      }
    } else if (bucket === "tw_stock") {
      d.cf.tw_stock_twd = Math.round((Number(d.cf.tw_stock_twd) || 0) + deltaAmt);
    } else if (bucket === "tw_futures") {
      d.cf.tw_futures_twd = Math.round((Number(d.cf.tw_futures_twd) || 0) + deltaAmt);
    } else if (bucket === "pension") {
      d.cf.pension_twd = Math.round((Number(d.cf.pension_twd) || 0) + deltaAmt);
    }
    if (bucket === "rsu") {
      const led = sumMonthCashflows(ym);
      const rsuTwd = led.rsu_twd > 0 ? led.rsu_twd : Math.max(0, Math.round((Number(d.cf.rsu_usd) || 0) * fx));
      d.inc.rsu = rsuTwd;
      const latestRsuDt = W.transactions
        .filter(tx => tx.tx_type === "cashflow" && ((tx.meta && tx.meta.bucket === "rsu") || tx.symbol === "rsu") && (tx.tx_date || "").startsWith(ym) && Number(tx.amount) > 0)
        .map(tx => String(tx.tx_date || "").slice(0, 10))
        .sort()
        .pop() || "";
      await syncPayrollItemsToBookkeeping(ym, { rsu: rsuTwd }, {
        rsuDate: latestRsuDt,
        respectManual: true, deleteIfZero: true, syncPnl: false,
        notePrefix: "[資金調度同步]", fxUsd: fx, rsuUsd: Math.max(0, Number(d.cf.rsu_usd) || 0)
      }).catch(() => {});
    } else if (bucket === "pension") {
      const penTwd = Math.max(0, Math.round(Number(d.cf.pension_twd) || 0));
      d.inc.pension_match = penTwd;
      await syncPayrollItemsToBookkeeping(ym, { pension_match: penTwd }, {
        respectManual: true, deleteIfZero: true, syncPnl: false,
        notePrefix: "[資金調度同步]"
      }).catch(() => {});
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
    const hasIdCol = table !== "fin_quotes_cache";
    while (true) {
      let q = sb.from(table).select("*").order(orderCol, { ascending: asc });
      if (hasIdCol && orderCol !== "id") q = q.order("id", { ascending: true });
      const { data, error } = await q.range(from, from + step - 1);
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

  const DB_DATE_COLS = new Set(["tx_date", "sell_date", "snap_date", "due_date", "statement_date"]);
  function sanitizeDbRow(table, row) {
    const clean = Object.assign({}, row);
    delete clean.created_at;
    if (table !== "fin_quotes_cache") delete clean.updated_at;
    Object.keys(clean).forEach(k => {
      if (clean[k] === undefined) delete clean[k];
      else if (DB_DATE_COLS.has(k) && typeof clean[k] === "string" && !clean[k].trim()) clean[k] = null;
    });
    return clean;
  }

  async function batchUpsert(table, rows, onConflict, onProgress) {
    const sb = CV.getSb();
    if (!sb || !CV.isCloud() || !rows.length) return;
    // Group rows by identical key signature so PostgREST never pads missing columns with NULL across mixed DB/local rows
    const groups = new Map();
    for (let i = 0; i < rows.length; i++) {
      const clean = sanitizeDbRow(table, rows[i]);
      const sig = Object.keys(clean).sort().join("|");
      if (!groups.has(sig)) groups.set(sig, []);
      groups.get(sig).push(clean);
    }
    const opts = onConflict ? { onConflict, defaultToNull: false } : { defaultToNull: false };
    const chunk = 200;
    let done = 0;
    for (const groupRows of groups.values()) {
      for (let i = 0; i < groupRows.length; i += chunk) {
        const part = groupRows.slice(i, i + chunk);
        const { error } = await sb.from(table).upsert(part, opts);
        if (error) throw error;
        done += part.length;
        if (onProgress) onProgress(Math.min(done, rows.length), rows.length);
      }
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
        // Ensure current calendar month snapshot exists BEFORE auto-posting due recurring/RSU cashflows!
        ensureCurrentMonthSnapshot(true)
          .catch(() => {})
          .finally(() => { runDueRecurringRules(true).catch(() => {}); });
        // Auto-create any missing holdings in fin_positions for open stock/ETF/RSU/futures trades (e.g. newly bought AVGO) & fetch live quotes
        reconcileMissingPositionsFromOpenTxs(true).catch(() => {});
      }
    } catch (e) {
      console.warn("wealth cloudLoad:", e);
    }
  }

  let bgSyncInFlight = 0;
  let snapSyncChain = Promise.resolve();
  function setCloudSyncIndicator(delta) {
    bgSyncInFlight = Math.max(0, bgSyncInFlight + delta);
    const btn = document.getElementById("cloudBtn");
    if (!btn || !CV.isCloud()) return;
    if (bgSyncInFlight > 0) {
      btn.textContent = "☁️⟳";
      btn.title = "背景同步雲端中...";
    } else {
      btn.textContent = "☁️✓";
      btn.title = "已連線 Supabase 雲端";
    }
  }
  function runBgCloudSync(label, promises) {
    if (!CV.isCloud()) return;
    const list = (promises || []).filter(Boolean);
    if (!list.length) return;
    setCloudSyncIndicator(1);
    Promise.all(list)
      .catch(err => {
        console.error(`Background cloud sync (${label}) failed:`, err);
        CV.toast(`⚠️ 雲端同步失敗（${label}）：${err && err.message ? err.message : err}`);
      })
      .finally(() => setCloudSyncIndicator(-1));
  }
  function enqueueSnapshotCloudSync(yms) {
    if (!CV.isCloud() || !yms || !yms.size) return Promise.resolve();
    const ymList = Array.from(yms);
    const run = snapSyncChain.then(async () => {
      const rows = ymList
        .map(ym => W.snapshots.find(s => s.ym === ym && !s.is_forecast))
        .filter(Boolean);
      if (rows.length) await batchUpsert("fin_monthly_snapshots", rows, "owner_id,ym");
    });
    // Keep chain alive even if a previous sync failed so future saves still sync
    snapSyncChain = run.catch(() => {});
    return run;
  }

  async function upsertRow(table, listKey, row, onConflict, opts = {}) {
    const u = CV.getUser();
    row.owner_id = u ? u.id : "local";
    if (!row.id) row.id = CV.uuid();
    const arr = W[listKey];
    const idx = onConflict === "owner_id,ym"
      ? arr.findIndex(x => x.ym === row.ym)
      : arr.findIndex(x => x.id === row.id);
    if (idx >= 0) {
      row.id = arr[idx].id;
      if (!row.created_at && arr[idx].created_at) row.created_at = arr[idx].created_at;
      arr[idx] = row;
    } else {
      if (!row.created_at) row.created_at = new Date().toISOString();
      arr.push(row);
    }
    if (!opts.skipSave) saveW();
    if (CV.isCloud() && !opts.localOnly) {
      const sb = CV.getSb();
      const payload = sanitizeDbRow(table, row);
      const qOpts = onConflict ? { onConflict, defaultToNull: false } : { defaultToNull: false };
      const { error } = await sb.from(table).upsert(payload, qOpts);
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
    if (["dividend", "ipo", "cashflow", "income", "expense", "transfer", "bk_recurring", "rsu_grant", "fire_plan", "etf_target", "policy_cov", "bill_tpl", "bk_payroll", "mom_cf"].includes(tx.tx_type)) return false;
    return !String(tx.sell_date || "").trim();
  }

  function getTxSettleDate(tx) {
    if (!tx) return "";
    if (tx.sell_date) return String(tx.sell_date).slice(0, 10);
    const m = tx.meta || {};
    if (tx.tx_type === "option" && m.exp_date) return String(m.exp_date).slice(0, 10);
    if (["bond", "twd_cd", "fx_cd"].includes(tx.tx_type) && m.maturity_date) return String(m.maturity_date).slice(0, 10);
    return CV.localToday();
  }

  function divSymKey(sym) {
    const s = normSym(sym);
    if (s === "2330" || s === "2330.TW" || s === "台積電") return "2330";
    return s;
  }

  function getDivTaxFactor(tx) {
    if (!tx) return 1;
    if (tx.tx_type === "tw_stock" || tx.currency === "TWD") return 1.0;
    const ns = normSym(tx.symbol);
    if (["CSPX", "VWRA", "VWCE", "IWDA", "SWRD"].includes(ns)) return 0.85;
    if (["us_stock", "us_etf", "rsu"].includes(tx.tx_type) || tx.currency === "USD") return 0.7;
    return 1.0;
  }

  function getLotDividendEvents(tx, endDate) {
    const storedDiv = Number(tx.dividend) || 0;
    const shares = Number(tx.shares) || 0;
    const open = isTxOpen(tx);
    if (!tx || !tx.tx_date || shares <= 0 || !["us_stock", "us_etf", "rsu", "tw_stock"].includes(tx.tx_type)) {
      return { total: storedDiv, events: [], rem: storedDiv, schedCount: 0, netPct: 1 };
    }
    const key = divSymKey(tx.symbol);
    if (!key) return { total: storedDiv, events: [], rem: storedDiv, schedCount: 0, netPct: 1 };
    const netPct = getDivTaxFactor(tx);
    const buyDt = String(tx.tx_date).slice(0, 10);
    const endDt = String(endDate || CV.localToday()).slice(0, 10);

    // Match per-share ex-dividend schedule rows (buy_date < ex_date <= end_date)
    const schedRows = W.transactions
      .filter(d =>
        d.tx_type === "dividend" &&
        divSymKey(d.symbol) === key &&
        d.symbol !== "US-BOND" &&
        (Number(d.shares) || 1) === 1 &&
        d.tx_date && d.tx_date > buyDt && d.tx_date <= endDt
      )
      .sort((a, b) => String(a.tx_date).localeCompare(String(b.tx_date)));

    const rawEvents = schedRows.map(d => {
      const dps = Number(d.price) || Number(d.dividend) || Number(d.amount) || 0;
      const amt = Number((dps * shares * netPct).toFixed(2));
      return { date: String(d.tx_date).slice(0, 10), dps, netPct, amount: amt };
    }).filter(e => e.amount > 0);
    const schedSum = Number(rawEvents.reduce((s, e) => s + e.amount, 0).toFixed(2));

    if (open) {
      if (rawEvents.length > 0) {
        if (storedDiv > schedSum + 0.05) {
          return { total: storedDiv, events: rawEvents, rem: Number((storedDiv - schedSum).toFixed(2)), schedCount: rawEvents.length, netPct };
        }
        return { total: schedSum, events: rawEvents, rem: 0, schedCount: rawEvents.length, netPct };
      }
      return { total: storedDiv, events: [], rem: storedDiv, schedCount: 0, netPct };
    } else {
      // Closed lot: preserve recorded closed dividend from sheet if present; otherwise apply schedule!
      if (storedDiv > 0) {
        if (rawEvents.length > 0 && schedSum > 0) {
          if (schedSum <= storedDiv + 0.02) {
            return { total: storedDiv, events: rawEvents, rem: Math.max(0, Number((storedDiv - schedSum).toFixed(2))), schedCount: rawEvents.length, netPct };
          }
          const scale = storedDiv / schedSum;
          const scaled = rawEvents.map(e => Object.assign({}, e, { amount: Number((e.amount * scale).toFixed(2)) }));
          const scaledSum = scaled.reduce((s, e) => s + e.amount, 0);
          return { total: storedDiv, events: scaled, rem: Number((storedDiv - scaledSum).toFixed(2)), schedCount: scaled.length, netPct };
        }
        return { total: storedDiv, events: [], rem: storedDiv, schedCount: 0, netPct };
      }
      if (rawEvents.length > 0) {
        return { total: schedSum, events: rawEvents, rem: 0, schedCount: rawEvents.length, netPct };
      }
      return { total: 0, events: [], rem: 0, schedCount: 0, netPct };
    }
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
    let effDiv = div;
    let divEvents = [];

    let effRate = 0;

    function extractCdRate(t, acct) {
      const tm = (t && t.meta) || {};
      const am = (acct && acct.meta) || {};
      let raw = Number(tm.rate) || Number(tm.interest_rate) || Number(tm.apy) || Number(t && t.rate)
        || Number(acct && acct.rate) || Number(am.rate) || 0;
      if (!(raw > 0)) {
        const txt = `${(t && t.name) || ""} ${(t && t.note) || ""} ${(acct && acct.name) || ""}`;
        const mPct = txt.match(/(\d+(?:\.\d+)?)\s*%/);
        if (mPct) raw = parseFloat(mPct[1]) || 0;
      }
      if (!(raw > 0)) return 0;
      return raw > 1 ? raw / 100 : raw;
    }

    if (tx.tx_type === "twd_cd") {
      const linkedAcct = open ? findMatchingCdAccountForTx(tx) : null;
      const rate = extractCdRate(tx, linkedAcct);
      effRate = rate;
      const matDate = open
        ? (meta.maturity_date || (linkedAcct && linkedAcct.meta && linkedAcct.meta.maturity_date) || "")
        : (tx.sell_date || meta.maturity_date || endDate);
      // Before maturity, early termination forfeits interest -> asset value uses principal only!
      valNative = open ? costNative : (costNative + div);
      pnlNative = div;
      costTwd = costNative;
      pnlTwd = div;
      if (open) {
        const buyDt = tx.tx_date || today;
        const projDate = (matDate && daysBetween(buyDt, matDate) >= 1)
          ? matDate
          : shiftMonthsYmd(Number(buyDt.slice(0, 4)) || 2026, Number(buyDt.slice(5, 7)) || 1, Number(buyDt.slice(8, 10)) || 1, 12, false);
        const termDays = Math.max(1, daysBetween(buyDt, projDate));
        const rateInt = rate > 0 ? costTwd * rate * (termDays / 365) : 0;
        const storedExpInt = Number(meta.expected_interest)
          || Number(linkedAcct && linkedAcct.meta && linkedAcct.meta.expected_interest)
          || 0;
        const projInt = rate > 0 ? Math.max(div, rateInt) : Math.max(div, storedExpInt);
        cfsTwd = [{ date: buyDt, amount: -costTwd }, { date: projDate, amount: costTwd + projInt }];
        const projIrr = (costTwd > 0 && termDays >= 1) ? computeXirr(cfsTwd) : null;
        irr = rate > 0 ? rate : projIrr;
        irrLabel = "年利率";
      } else {
        const calcIrr = (costNative > 0 && valNative > 0 && daysBetween(tx.tx_date, matDate) >= 1)
          ? computeXirr([{ date: tx.tx_date, amount: -costNative }, { date: matDate, amount: valNative }])
          : null;
        irr = calcIrr !== null ? calcIrr : (rate || null);
        irrLabel = "IRR";
        cfsTwd = [{ date: tx.tx_date, amount: -costTwd }, { date: matDate, amount: costTwd + pnlTwd }];
      }
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
    } else if (tx.tx_type === "fx_cd") {
      const linkedAcct = open ? findMatchingCdAccountForTx(tx) : null;
      const rate = extractCdRate(tx, linkedAcct);
      effRate = rate;
      const matDate = open
        ? (meta.maturity_date || (linkedAcct && linkedAcct.meta && linkedAcct.meta.maturity_date) || "")
        : (tx.sell_date || meta.maturity_date || endDate);
      const origTwd = Number(meta.orig_cost_twd) || (costNative * (Number(meta.fx_rate) || fx));
      costTwd = origTwd;
      if (open) {
        // Before maturity, asset value uses principal only (converted at live spot FX).
        valNative = costNative;
        const curTwd = (costNative + div) * fx;
        pnlTwd = curTwd - origTwd;
        pnlNative = div;
        const buyDt = tx.tx_date || today;
        if (rate > 0 && matDate && daysBetween(buyDt, matDate) >= 1) {
          const termDays = daysBetween(buyDt, matDate);
          const rateIntNat = costNative * rate * (termDays / 365);
          const projTwd = (costNative + Math.max(div, rateIntNat)) * fx;
          cfsTwd = [{ date: buyDt, amount: -origTwd }, { date: matDate, amount: projTwd }];
          irr = computeXirr(cfsTwd);
          irrLabel = "預估台幣XIRR";
        } else {
          cfsTwd = [{ date: buyDt, amount: -origTwd }, { date: today, amount: curTwd }];
          irr = computeXirr(cfsTwd);
          irrLabel = "台幣XIRR";
        }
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
      const m = Object.assign({}, meta, acct ? acct.meta : {}, { buy_date: tx.tx_date });
      const insInfo = calcInsuranceInterpolatedValue({ meta: m, balance: acct ? acct.balance : (Number(tx.sell_price) || costNative) }, endDate);
      const curVal = insInfo && insInfo.value > 0 ? insInfo.value : (acct ? Number(acct.balance) : (Number(tx.sell_price) || costNative));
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
      const rawCouponLogs = Array.isArray(meta.coupon_logs) ? meta.coupon_logs.filter(cl => cl && cl.date && Number(cl.amount) > 0) : [];
      const autoSched = (!rawCouponLogs.length && div > 0 && meta.maturity_date && Number(meta.coupon) > 0)
        ? generateBondCouponSchedule(shares, meta.coupon, meta.maturity_date, tx.tx_date, endDate)
        : { logs: [], total: 0 };
      const couponLogs = rawCouponLogs.length ? rawCouponLogs : autoSched.logs;
      const buyAccrued = Number(meta.buy_accrued) || 0;
      const buyFee = Number(meta.buy_fee) || 0;
      const cleanCost = shares > 0 && price > 0 ? shares * bondQuoteFactor(price) : 0;
      costNative = Number(tx.amount) || (cleanCost + buyAccrued + buyFee);
      costTwd = costNative * fx;
      if (open) {
        const matchPos = W.positions.find(p => p.market === "BOND" && p.name === tx.name && p.broker === tx.broker && Math.abs(Number(p.shares) - shares) < 1)
          || W.positions.find(p => p.market === "BOND" && ((tx.symbol && normSym(p.symbol) === normSym(tx.symbol)) || p.name === tx.name));
        const rawPx = matchPos && Number(matchPos.last_price) > 0
          ? Number(matchPos.last_price)
          : (Number(meta.clean_price) > 0 ? Number(meta.clean_price) : price);
        const cleanVal = shares > 0 ? shares * bondQuoteFactor(rawPx) : costNative;
        const acc = calcBondAccrued(shares, meta.coupon, meta.maturity_date, today);
        const accruedUsd = acc ? acc.accruedUsd : (Number(meta.accrued_interest) || 0);
        valNative = cleanVal + accruedUsd + div;
        pnlNative = valNative - costNative;
        pnlTwd = pnlNative * fx;
        // Build exact multi-cashflow XIRR with live clean price + accrued interest + dated received coupons!
        const bCfs = [{ date: tx.tx_date, amount: -costNative }];
        let loggedSum = 0;
        couponLogs.forEach(cl => {
          const amt = Number(cl.amount) || 0;
          if (cl.date && amt > 0) {
            bCfs.push({ date: cl.date, amount: amt });
            loggedSum += amt;
          }
        });
        const remDiv = Math.max(0, div - loggedSum);
        bCfs.push({ date: today, amount: cleanVal + accruedUsd + remDiv });
        const realIrr = days >= 14 ? computeXirr(bCfs) : null;
        irr = realIrr !== null ? realIrr : (Number(meta.ytm) > 0 ? Number(meta.ytm) : null);
        irrLabel = realIrr !== null ? "含息XIRR" : (Number(meta.ytm) > 0 ? "YTM" : "XIRR");
        cfsTwd = bCfs.map(x => ({ date: x.date, amount: x.amount * fx }));
        return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr, irrLabel, simpleRet: costNative > 0 ? pnlNative / costNative : null, cfsTwd, accruedInfo: acc, effDiv: div, divEvents: couponLogs };
      } else {
        valNative = costNative + pnlNative;
        pnlTwd = pnlNative * fx;
        if (valNative > 0 && costNative > 0) {
          const bCfs = [{ date: tx.tx_date, amount: -costNative }];
          let loggedSum = 0;
          couponLogs.forEach(cl => {
            const amt = Number(cl.amount) || 0;
            if (cl.date && cl.date <= endDate && amt > 0) {
              bCfs.push({ date: cl.date, amount: amt });
              loggedSum += amt;
            }
          });
          const endExLogged = Math.max(0, valNative - loggedSum);
          if (endExLogged > 0) bCfs.push({ date: endDate, amount: endExLogged });
          if (days >= 7) {
            irr = computeXirr(bCfs);
            irrLabel = div > 0 ? "含息XIRR" : "XIRR";
          }
          cfsTwd = bCfs.map(x => ({ date: x.date, amount: x.amount * fx }));
        }
        return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr, irrLabel, simpleRet: costNative > 0 ? pnlNative / costNative : null, cfsTwd, effDiv: div, divEvents: couponLogs };
      }
    } else if (tx.tx_type === "option") {
      const side = meta.side || (/\bbuy\b/i.test(tx.name || "") ? "buy" : "sell");
      const optType = meta.opt_type || (/\bput\b/i.test(tx.name || "") ? "put" : "call");
      const strike = Number(meta.strike) || 0;
      const expDate = meta.exp_date || "";
      const buyPx = meta.buy_price !== undefined ? Number(meta.buy_price) : price;
      const sellPx = meta.sell_price !== undefined ? Number(meta.sell_price) : (Number(tx.sell_price) || 0);
      const feeDisc = Number(meta.fee_discount) || 0;
      const expired = !open && (meta.expired !== undefined ? !!meta.expired : ((side === "sell" && buyPx === 0) || (side === "buy" && sellPx === 0)));
      const premOv = (meta.premium !== undefined && meta.premium !== null) ? Number(meta.premium) : (Number(tx.amount) || null);
      const om = calcOptionMetrics({ side, optType, contracts: shares, buyPrice: buyPx, sellPrice: sellPx, isOpen: open, expired, feeDiscount: feeDisc, premiumOverride: premOv });
      const storedClosedPnl = (!open && tx.realized_pnl !== undefined && tx.realized_pnl !== null && Number(tx.realized_pnl) !== 0) ? Number(tx.realized_pnl) : null;
      pnlNative = open ? om.pnl : (storedClosedPnl !== null ? storedClosedPnl : om.pnl);
      costNative = Math.abs(om.premium);
      valNative = open ? om.openVal : (om.premium + om.closeVal);
      costTwd = costNative * fx;
      pnlTwd = pnlNative * fx;
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      const optInfo = Object.assign({}, om, { strike, expDate });
      return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr: null, irrLabel: "選擇權", simpleRet, cfsTwd: [], effDiv: 0, divEvents: [], optInfo };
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
    } else if (["dividend", "ipo", "cashflow", "income", "expense", "transfer", "bk_recurring", "rsu_grant", "fire_plan", "etf_target", "policy_cov", "bill_tpl", "bk_payroll", "mom_cf"].includes(tx.tx_type)) {
      pnlNative = tx.tx_type === "dividend" ? (div || costNative) : (tx.tx_type === "ipo" ? (Number(tx.realized_pnl) || 0) : 0);
      pnlTwd = pnlNative * fx;
      valNative = costNative;
      simpleRet = null; irr = null;
    } else {
      const pos = findMatchingPosition(tx);
      const divInfo = getLotDividendEvents(tx, endDate);
      effDiv = divInfo.total;
      divEvents = divInfo.events;
      let endProceedsExDiv = 0;
      if (open) {
        const curPx = pos && Number(pos.last_price) > 0 ? Number(pos.last_price) : price;
        endProceedsExDiv = shares * curPx;
        valNative = endProceedsExDiv + effDiv;
        pnlNative = valNative - costNative;
        pnlTwd = pnlNative * fx;
      } else {
        const sellPx = Number(tx.sell_price) || 0;
        const storedRp = Number(tx.realized_pnl) || 0;
        const extraDynDiv = (div <= 0 && effDiv > 0) ? effDiv : 0;
        pnlNative = storedRp !== 0
          ? (storedRp + extraDynDiv)
          : ((shares * sellPx + effDiv) - costNative);
        valNative = costNative + pnlNative;
        endProceedsExDiv = Math.max(0, valNative - effDiv);
        pnlTwd = pnlNative * fx;
      }
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      // Multi-cashflow XIRR: -cost on buy date, +dividend on each ex-date, +sell/market value on end date
      if (costNative > 0 && valNative > 0) {
        const xCfs = [{ date: tx.tx_date, amount: -costNative }];
        divEvents.forEach(ev => {
          if (ev.date && ev.amount > 0) xCfs.push({ date: ev.date, amount: ev.amount });
        });
        const finalAmt = endProceedsExDiv + divInfo.rem;
        if (finalAmt > 0) xCfs.push({ date: endDate, amount: finalAmt });
        if (days >= 7) {
          irr = computeXirr(xCfs);
          irrLabel = effDiv > 0 ? "含息XIRR" : "XIRR";
        }
        cfsTwd = xCfs.map(x => ({ date: x.date, amount: x.amount * fx }));
      }
    }

    return { open, endDate, days, ccy, fx, costNative, valNative, pnlNative, costTwd, pnlTwd, irr, irrLabel, simpleRet, cfsTwd, effDiv, divEvents, effRate };
  }

  function getPositionLots(pos) {
    const ns = normSym(pos.symbol);
    const matching = W.transactions.filter(tx => {
      if (["dividend", "ipo", "cashflow", "income", "expense", "transfer", "bk_recurring", "rsu_grant", "option", "fire_plan", "etf_target", "policy_cov", "bill_tpl", "bk_payroll", "mom_cf"].includes(tx.tx_type)) return false;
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
    hit = cdAccts.find(a => Math.abs(Number(a.balance || 0) - Number(tx.amount || 0)) < 0.05);
    if (hit) return hit;
    const txBk = normBankName(tx.broker || tx.name);
    if (txBk) {
      const byBank = cdAccts.filter(a => {
        const ab = normBankName(a.institution || a.name);
        return ab && (ab === txBk || String(a.name || "").includes(txBk) || String(tx.name || "").includes(ab));
      });
      if (byBank.length) return byBank.find(a => Number(a.rate) > 0) || byBank[0];
    }
    return null;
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
      return { effectiveBal: rawBal, actualBal: rawBal, deductedPrin: 0, targetYm: ym, note: "" };
    }
    const m = acct.meta || {};
    const sched = Array.isArray(m.amortization_schedule) ? m.amortization_schedule : [];
    const prinKey = acct.acct_type === "mortgage" ? "mortgage_prin" : "loan_prin";
    const bkPrinByYm = new Map();
    W.transactions.forEach(tx => {
      if (tx.tx_type !== "expense" || tx.symbol !== prinKey || !tx.tx_date) return;
      const tym = String(tx.tx_date).slice(0, 7);
      bkPrinByYm.set(tym, Math.round((bkPrinByYm.get(tym) || 0) + (Number(tx.amount) || 0)));
    });

    const curRow = sched.find(r => r.ym === ym);
    const nextRow = sched.find(r => r.ym === nextYm);
    const curBilled = hasUnpaidLoanBillInMonth(ym, acct.acct_type);
    const nextBilled = hasUnpaidLoanBillInMonth(nextYm, acct.acct_type);
    const curBkPrin = bkPrinByYm.get(ym) || 0;
    const curSchedPrin = curRow ? Math.round(Number(curRow.principal) || 0) : 0;

    // Anchor mode: start from verified base_balance (as of base_ym) and deduct actual bookkeeping principal (supports offset mortgages!)
    const baseBal = Number(m.base_balance) || 0;
    const baseYm = String(m.base_ym || "");
    if (baseBal > 0 && /^\d{4}-\d{2}$/.test(baseYm)) {
      const monthSet = new Set();
      sched.forEach(r => { if (r.ym && r.ym > baseYm && r.ym <= ym) monthSet.add(r.ym); });
      bkPrinByYm.forEach((_, tym) => { if (tym > baseYm && tym <= ym) monthSet.add(tym); });
      const months = Array.from(monthSet).sort();

      let paidPrinCum = 0;
      let extraPrinCum = 0;
      let curUnpaidBillDed = 0;
      months.forEach(my => {
        const bkP = bkPrinByYm.get(my) || 0;
        const sr = sched.find(r => r.ym === my);
        const scP = sr ? Math.round(Number(sr.principal) || 0) : 0;
        if (bkP > 0) {
          paidPrinCum += bkP;
          if (scP > 0) extraPrinCum += (bkP - scP);
        } else if (my < ym && scP > 0) {
          paidPrinCum += scP;
        } else if (my === ym && curBilled && scP > 0) {
          curUnpaidBillDed = scP;
        }
      });

      const actualBal = Math.max(0, Math.round(baseBal - paidPrinCum));
      const nextBkPrin = bkPrinByYm.get(nextYm) || 0;
      const nextSchedPrin = nextRow ? Math.round(Number(nextRow.principal) || 0) : 0;
      let nextDed = 0;
      if (nextBkPrin > 0) nextDed = nextBkPrin;
      else if (nextBilled && nextSchedPrin > 0) nextDed = nextSchedPrin;

      const totalBillDed = curUnpaidBillDed + nextDed;
      const effectiveBal = Math.max(0, actualBal - totalBillDed);
      const notes = [];
      if (curUnpaidBillDed > 0) notes.push(`已扣除已計入 ${ym} 帳單本金 NT$${CV.fmt(curUnpaidBillDed)}`);
      if (nextDed > 0) notes.push(`已自動扣除已計入 ${nextYm} 帳單之本金 NT$${CV.fmt(nextDed)}（防重複計負債）`);
      return {
        effectiveBal,
        actualBal,
        deductedPrin: Math.round(totalBillDed),
        curBkPrin,
        curSchedPrin,
        paidPrinCum,
        extraPrinCum,
        baseYm,
        baseBal,
        targetYm: nextDed > 0 ? nextYm : ym,
        note: notes.join("；")
      };
    }

    // Legacy fallback (when no base_balance/base_ym anchor is configured)
    if (nextBilled && nextRow) {
      const nextRem = Number(nextRow.remaining) || 0;
      const nextPrin = Number(nextRow.principal) || 0;
      if (rawBal > nextRem + Math.max(50, nextPrin * 0.5)) {
        const ded = Math.min(nextPrin, Math.max(0, rawBal - nextRem));
        return {
          effectiveBal: Math.max(0, rawBal - ded),
          actualBal: rawBal,
          deductedPrin: Math.round(ded),
          curBkPrin,
          curSchedPrin,
          targetYm: nextYm,
          note: `已自動扣除已計入 ${nextYm} 帳單之本金 NT$${CV.fmt(ded)}（防重複計負債）`
        };
      }
      return {
        effectiveBal: rawBal,
        actualBal: rawBal,
        deductedPrin: 0,
        curBkPrin,
        curSchedPrin,
        targetYm: nextYm,
        note: `已反映扣除 ${nextYm} 帳單本金後餘額`
      };
    }
    return { effectiveBal: rawBal, actualBal: rawBal, deductedPrin: 0, curBkPrin, curSchedPrin, targetYm: ym, note: "" };
  }

  function getAccountAssetBalance(a) {
    if (!a) return 0;
    const m = a.meta || {};
    // Savings Insurance: interpolate live surrender value between bracketing schedule dates as of today!
    if (a.acct_type === "insurance") {
      const insInfo = calcInsuranceInterpolatedValue(a, CV.localToday());
      if (insInfo && insInfo.value > 0) return insInfo.value;
      const paid = Number(m.total_paid) || 0;
      if (paid > 0 && !m.matured) return paid;
    }
    return Number(a.balance || 0);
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
      if (staleCdIds.has(a.id)) return; // Auto-exclude CDs already closed in 交易明細!
      if (DEBT_TYPES.has(a.acct_type)) {
        const effBal = (a.acct_type === "mortgage" || a.acct_type === "loan")
          ? getEffectiveLoanInfo(a, ym, nextYm).effectiveBal
          : Number(a.balance || 0);
        const twd = effBal * fxRate(a.currency);
        if (a.acct_type === "mortgage") fixedDebt += twd;
        else if (a.acct_type === "loan") loanDebt += twd;
        else otherDebt += twd;
      } else {
        const twd = getAccountAssetBalance(a) * fxRate(a.currency);
        if (a.acct_type === "property") fixedAssets += twd;
        else if (a.acct_type === "pension") pensionTwd += twd;
        else if (isFuturesMarginAcct(a)) futuresMargin += twd;
        else if (a.acct_type === "twd_cd") twdCdTwd += twd;
        else if (a.acct_type === "fx_cd") fxCdTwd += twd;
        else if (a.acct_type === "insurance") insTwd += twd;
        else cashTwd += twd;
      }
    });
    const safeCashTotal = cashTwd + twdCdTwd + fxCdTwd + insTwd;

    let usStockUsd = 0, usBondUsd = 0, twStockTwd = 0, futFloatTwd = 0, investTotalTwd = 0;
    let usBondTwd = 0, usSchwabStockTwd = 0, usSchwabEtfTwd = 0, ibkrEtfTwd = 0, hsbcEtfTwd = 0, otherInvTwd = 0;
    let momSchwabHoldUsd = 0, momSchwabHoldTwd = 0, momPosCount = 0;
    const fxUsdNow = fxRate("USD");
    const momCfSum = calcMomCfSummary(getMomCfItems());
    const momOwedUsd = momCfSum.owedUsd;       // >= 0: Mom still owes me (counted in my US assets)
    const momOwedTwd = momOwedUsd * fxUsdNow;
    const momCashUsd = momCfSum.momCashUsd;    // >= 0: Mom's surplus cash inside Joint CS account (excluded from my assets)
    const momCashTwd = momCashUsd * fxUsdNow;
    let csCashDeducted = false;

    W.positions.forEach(p => {
      let nat = posValueNative(p);
      let twd = nat * fxRate(p.currency);
      if (isThirdPartyPos(p)) {
        // Track 媽媽代買 separately for display; never include Mom's holdings in personal net worth!
        if (Math.abs(Number(p.shares || 0)) > 0 || Math.abs(nat) > 0.01) {
          momPosCount++;
          momSchwabHoldTwd += twd;
          momSchwabHoldUsd += (String(p.currency || "USD").toUpperCase() === "USD" ? nat : (fxUsdNow > 0 ? twd / fxUsdNow : 0));
        }
        return;
      }
      // Joint CS account cash: deduct Mom's surplus cash (momCashUsd) so only user's own portion counts in personal assets
      if (!csCashDeducted && isCsBrokerCashPos(p)) {
        csCashDeducted = true;
        nat = Number((nat - momCashUsd).toFixed(2));
        twd = nat * fxRate(p.currency);
      }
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

    // Include open personal US options mark-to-market value (openVal: negative liability for short, positive asset for long)
    // Premium cash is already in broker USD cash; adding openVal yields true Schwab/broker Net Liquidating Value and tracks mark-to-market option PnL!
    let usOpenOptUsd = 0, usOpenOptTwd = 0, usOpenOptCount = 0;
    W.transactions.forEach(tx => {
      if (tx.tx_type !== "option" || !isTxOpen(tx) || isThirdPartyTx(tx)) return;
      const meta = tx.meta || {};
      const side = meta.side || (/\bbuy\b/i.test(tx.name || "") ? "buy" : "sell");
      const optType = meta.opt_type || (/\bput\b/i.test(tx.name || "") ? "put" : "call");
      const buyPx = meta.buy_price !== undefined ? Number(meta.buy_price) : (Number(tx.price) || 0);
      const sellPx = meta.sell_price !== undefined ? Number(meta.sell_price) : (Number(tx.sell_price) || 0);
      const feeDisc = Number(meta.fee_discount) || 0;
      const premOv = (meta.premium !== undefined && meta.premium !== null) ? Number(meta.premium) : (Number(tx.amount) || null);
      const om = calcOptionMetrics({ side, optType, contracts: Number(tx.shares) || 0, buyPrice: buyPx, sellPrice: sellPx, isOpen: true, expired: false, feeDiscount: feeDisc, premiumOverride: premOv });
      const ov = Number(om.openVal) || 0;
      const ccy = tx.currency || "USD";
      const twd = ov * fxRate(ccy);
      usOpenOptCount += 1;
      usOpenOptUsd += ov;
      usOpenOptTwd += twd;
      usStockUsd += ov;
      const brk = String(tx.broker || "");
      if (/盈透|IBKR|IB/i.test(brk)) ibkrEtfTwd += twd;
      else if (/匯豐|滙豐|HSBC/i.test(brk)) hsbcEtfTwd += twd;
      else usSchwabStockTwd += twd;
      investTotalTwd += twd;
    });
    usOpenOptUsd = Number(usOpenOptUsd.toFixed(2));

    // If momCashUsd > 0 and no CS cash row exists yet, still deduct momCashUsd from US Schwab stock total
    if (!csCashDeducted && momCashUsd >= 0.01) {
      usStockUsd -= momCashUsd;
      usSchwabStockTwd -= momCashTwd;
      investTotalTwd -= momCashTwd;
    }
    // Include user's personal advance inside Mom's Schwab (媽媽欠我代墊款) in personal US Schwab holdings
    if (momOwedUsd >= 0.01) {
      usStockUsd += momOwedUsd;
      usSchwabStockTwd += momOwedTwd;
      investTotalTwd += momOwedTwd;
    }
    const momSchwabUsd = Number((momSchwabHoldUsd + momCashUsd).toFixed(2));
    const momSchwabTwd = momSchwabHoldTwd + momCashTwd;
    const momNetUsd = Number((momSchwabUsd - momOwedUsd).toFixed(2));
    const momNetTwd = momSchwabTwd - momOwedTwd;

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
      usOpenOptUsd, usOpenOptTwd, usOpenOptCount,
      usSchwabStockTwd, usSchwabEtfTwd, ibkrEtfTwd, hsbcEtfTwd,
      momSchwabUsd, momSchwabTwd, momSchwabHoldUsd: Number(momSchwabHoldUsd.toFixed(2)), momSchwabHoldTwd, momPosCount,
      momOwedUsd, momOwedTwd, momCashUsd, momCashTwd, momNetUsd, momNetTwd,
      momCfCount: momCfSum.count, momCfNetFlowUsd: momCfSum.netFlowUsd,
      assetRows,
      investTotalTwd: investTotalTwd + futuresMargin,
      unpaidCurYm, unpaidNextYm, unpaidBills,
      liquidAssets, totalAssets,
      shortDebt, loanDebt, liquidDebt, fixedDebt, totalDebt, netWorth,
      houseEquity, cashEquity
    };
  }

  // ---- Plan A: Call Supabase Edge Function + Google Sheets IMPORTHTML E.SUN Live FX! ----
  async function refreshLiveQuotes(opts) {
    const o = (opts && typeof opts === "object" && !(opts instanceof Event)) ? opts : {};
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

      const optReqs = W.transactions
        .filter(tx => tx.tx_type === "option" && isTxOpen(tx) && !(tx.meta && tx.meta.manual_price) && tx.meta && tx.meta.exp_date && Number(tx.meta.strike) > 0)
        .map(tx => ({
          id: tx.id,
          symbol: tx.symbol,
          quote_symbol: (tx.meta && tx.meta.quote_symbol) || "",
          exp_date: tx.meta.exp_date,
          opt_type: tx.meta.opt_type || "call",
          strike: Number(tx.meta.strike) || 0
        }));
      const bondReqs = W.positions
        .filter(p => p.market === "BOND" && p.meta && p.meta.maturity_date)
        .map(p => ({
          id: p.id,
          coupon: Number(p.meta.coupon) || 0,
          maturity_date: p.meta.maturity_date
        }));

      const { data, error } = await sb.functions.invoke("market-quotes", {
        body: { symbols: activeSyms, options: optReqs, bonds: bondReqs, fx: !sheetFxMap, fx_bank: pref.bank === "bot" ? "bot" : "esun" }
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
      const updatedTxs = [];
      const cacheRows = [];
      let updatedBondCnt = 0;
      let updatedOptCnt = 0;
      const bondQuotes = data.bonds || {};
      const optQuotes = data.options || {};

      W.positions.forEach(p => {
        if (p.market === "BOND") {
          const bq = bondQuotes[p.id];
          if (bq && Number(bq.clean_decimal) > 0) {
            const nextMeta = Object.assign({}, p.meta || {}, {
              curve_price: bq.clean_decimal,
              curve_quote: bq.clean_quote,
              curve_ytm: bq.ytm,
              curve_date: bq.curve_date,
              curve_source: bq.source
            });
            if (!p.manual_price) {
              p.last_price = Number(bq.clean_decimal);
              nextMeta.quote_source = bq.source;
              nextMeta.quote_updated_at = data.updated_at || new Date().toISOString();
              updatedBondCnt++;
              // Sync matching open bond transaction clean_price
              W.transactions.forEach(tx => {
                if (tx.tx_type === "bond" && isTxOpen(tx) && tx.name === p.name && Math.abs(Number(tx.shares || 0) - Number(p.shares || 0)) < 1) {
                  tx.meta = Object.assign({}, tx.meta || {}, { clean_price: Number(bq.clean_decimal), curve_ytm: bq.ytm });
                  updatedTxs.push(tx);
                }
              });
            }
            p.meta = nextMeta;
            updatedPos.push(p);
          }
          return;
        }
        if (p.manual_price) return;
        const key = p.quote_symbol || p.symbol;
        const q = quotes[key] || quotes[p.symbol];
        if (q && Number(q.price) > 0) {
          p.last_price = Number(q.price);
          p.meta = Object.assign({}, p.meta, { change_pct: q.change_pct, prev_close: q.prev_close, quote_source: q.source });
          updatedPos.push(p);
        }
      });

      // Apply live Option quotes (Bid/Ask Mid or Last) to open option transactions
      W.transactions.forEach(tx => {
        if (tx.tx_type !== "option" || !isTxOpen(tx)) return;
        const oq = optQuotes[tx.id];
        if (!oq || !(Number(oq.price) > 0)) return;
        const m = Object.assign({}, tx.meta || {});
        if (m.manual_price) return;
        const side = m.side || "sell";
        const px = Number(oq.price);
        if (side === "sell") {
          m.buy_price = px;
          tx.price = px;
        } else {
          m.sell_price = px;
          tx.sell_price = px;
        }
        const om = calcOptionMetrics({
          side,
          optType: m.opt_type || "call",
          contracts: Number(tx.shares) || 0,
          buyPrice: Number(m.buy_price) || 0,
          sellPrice: Number(m.sell_price) || 0,
          feeDiscount: Number(m.fee_discount) || 0,
          isOpen: true,
          expired: false,
          premOverride: m.premium !== undefined ? Number(m.premium) : null
        });
        m.open_val = om.openVal;
        m.quote_source = oq.source;
        m.quote_bid = oq.bid || 0;
        m.quote_ask = oq.ask || 0;
        m.quote_occ = oq.occ || "";
        m.quote_updated_at = data.updated_at || new Date().toISOString();
        tx.meta = m;
        updatedTxs.push(tx);
        updatedOptCnt++;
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
        if (updatedTxs.length) await batchUpsert("fin_transactions", updatedTxs);
        if (cacheRows.length) await batchUpsert("fin_quotes_cache", cacheRows, "symbol");
      }
      // Auto-sync live quotes ONLY to current active month if unlocked (past months & locked months are never overwritten by quote refresh)
      let syncedYm = "";
      let skippedLockedYm = "";
      if (!o.skipSnapSync) {
        const realCurYm = CV.localYm();
        const isLocked = s => Boolean(s && s.details && s.details.settled_locked);
        let targetSnap = null;
        if (o.targetYm) {
          const cand = W.snapshots.find(s => s.ym === o.targetYm && !s.is_forecast);
          if (cand) {
            if (!isLocked(cand) || o.force) targetSnap = cand;
            else skippedLockedYm = cand.ym;
          }
        } else {
          const curSnap = W.snapshots.find(s => s.ym === realCurYm && !s.is_forecast);
          if (curSnap) {
            if (!isLocked(curSnap)) targetSnap = curSnap;
            else skippedLockedYm = realCurYm;
          }
        }
        if (targetSnap) {
          const tot = computeTotals();
          const liveRsu = calcLiveRsuUsd();
          targetSnap.fx_usd = fxRate("USD");
          targetSnap.us_stock_usd = Math.round((tot.usStockUsd + tot.usBondUsd) * 100) / 100;
          targetSnap.us_bond_usd = Math.round(tot.usBondUsd * 100) / 100;
          if (liveRsu > 0) targetSnap.rsu_usd = liveRsu;
          targetSnap.tw_stock_twd = Math.round(tot.twStockTwd);
          targetSnap.tw_futures_twd = Math.round(tot.futuresMargin + tot.futFloatTwd);
          targetSnap.pension_twd = Math.round(tot.pensionTwd);
          targetSnap.net_worth = Math.round(tot.netWorth);
          targetSnap.total_assets = Math.round(tot.totalAssets);
          targetSnap.total_debt = Math.round(tot.totalDebt);
          syncedYm = targetSnap.ym;
          await recalcAllSnapshots(true, new Set([syncedYm, nextYmOf(syncedYm)]));
        }
      }
      CV.renderAll();
      const usdBonus = Number((pref.bonus && pref.bonus.USD) || 0);
      const bonusStr = usdBonus ? `，含讓分 ${usdBonus >= 0 ? "+" : ""}${usdBonus}` : "";
      const stockCnt = updatedPos.filter(p => p.market !== "BOND").length;
      const extraParts = [];
      if (updatedBondCnt > 0) extraParts.push(`美債 ${updatedBondCnt} 檔`);
      if (updatedOptCnt > 0) extraParts.push(`選擇權 ${updatedOptCnt} 筆`);
      const snapNote = syncedYm
        ? `｜已同步 ${syncedYm} 快照`
        : (skippedLockedYm ? `｜${skippedLockedYm} 已結算鎖定` : (o.skipSnapSync ? "｜僅更新報價" : ""));
      CV.toast(`已更新 ${stockCnt} 檔股價${extraParts.length ? "、" + extraParts.join("、") : ""}與${fxSourceLabel()}（USD ${fxRate("USD")}${bonusStr}）${snapNote} ✓`);
    } catch (err) {
      CV.toast("雲端報價尚未部署或失敗：" + (err.message || err));
    }
  }

  // ---- Auto Transaction -> Position Sync & Targeted Live Quote Fetch (v63) ----
  const POS_SYNC_TX_TYPES = new Set(["us_stock", "us_etf", "rsu", "tw_stock", "tw_futures", "bond"]);
  const AUTO_RECONCILE_TX_TYPES = new Set(["us_stock", "us_etf", "rsu", "tw_stock", "tw_futures"]);
  const UK_ETF_SYMS = new Set(["CSPX", "VWRA", "VWCE", "IWDA", "SWRD", "VUAA", "EIMI", "WSML", "AGGU", "ISAC", "EQQQ"]);

  function inferPositionSpecFromTx(tx) {
    const tp = String((tx && tx.tx_type) || "");
    const rawSym = String((tx && tx.symbol) || "").trim();
    const ns = normSym(rawSym);
    const baseSym = ns.replace(/\.(TW|TWO|L)$/i, "");
    const broker = String((tx && tx.broker) || "").trim();
    const isUkEtf = (tp === "us_etf" || tp === "us_stock") &&
      (UK_ETF_SYMS.has(baseSym) || /\.L$/i.test(rawSym) || (/盈透|IBKR/i.test(broker) && tp === "us_etf"));
    let market = "US";
    if (tp === "tw_stock") market = "TW";
    else if (tp === "tw_futures") market = "FUTURES";
    else if (tp === "bond") market = "BOND";
    else if (isUkEtf) market = "UK_ETF";
    const currency = (tx && tx.currency) || ((market === "TW" || market === "FUTURES") ? "TWD" : "USD");
    let quote_symbol = ns;
    if (market === "UK_ETF") quote_symbol = ns.includes(".") ? ns : `${ns}.L`;
    else if (market === "TW") quote_symbol = ns.includes(".") ? ns : `${ns}.TW`;
    const symbol = (market === "TW" || market === "UK_ETF") ? baseSym : ns;
    const multiplier = market === "FUTURES" ? 50 : 1;
    const is3p = isThirdPartyTx(tx);
    return { market, currency, symbol, quote_symbol, broker, multiplier, is3p };
  }

  function findPositionForTx(tx) {
    if (!tx) return null;
    const tp = String(tx.tx_type || "");
    const ns = normSym(tx.symbol);
    const is3p = isThirdPartyTx(tx);
    if (tp === "bond") {
      const sh = Number(tx.shares || 0);
      return W.positions.find(p => p.market === "BOND" && p.meta && p.meta.tx_id === tx.id)
        || W.positions.find(p => p.market === "BOND" && p.name === tx.name && p.broker === tx.broker && Math.abs(Number(p.shares) - sh) < 1)
        || (ns ? W.positions.find(p => p.market === "BOND" && normSym(p.symbol) === ns && p.name === tx.name) : null)
        || null;
    }
    if (!ns) return null;
    const wantFut = tp === "tw_futures";
    const exact = W.positions.find(p =>
      normSym(p.symbol) === ns &&
      isThirdPartyPos(p) === is3p &&
      (wantFut ? p.market === "FUTURES" : (p.market !== "FUTURES" && p.market !== "BOND"))
    );
    if (exact) return exact;
    return W.positions.find(p =>
      normSym(p.symbol) === ns &&
      (wantFut ? p.market === "FUTURES" : (p.market !== "FUTURES" && p.market !== "BOND"))
    ) || null;
  }

  async function fetchLiveQuotesForPositions(posList, opts = {}) {
    const targets = (posList || []).filter(p => p && !p.manual_price && !isBrokerCashPos(p));
    if (!targets.length) return 0;
    const sb = CV.getSb();
    if (!sb || !CV.isCloud()) return 0;
    const syms = [...new Set(targets.filter(p => p.market !== "BOND" && (p.quote_symbol || p.symbol)).map(p => p.quote_symbol || p.symbol))];
    const bondReqs = targets
      .filter(p => p.market === "BOND" && p.meta && p.meta.maturity_date)
      .map(p => ({ id: p.id, coupon: Number(p.meta.coupon) || 0, maturity_date: p.meta.maturity_date }));
    if (!syms.length && !bondReqs.length) return 0;
    try {
      const { data, error } = await sb.functions.invoke("market-quotes", {
        body: { symbols: syms, options: [], bonds: bondReqs, fx: false }
      });
      if (error || !data || !data.ok) return 0;
      const quotes = data.quotes || {};
      const bondQuotes = data.bonds || {};
      const updatedPos = [];
      const cacheRows = [];
      targets.forEach(t => {
        const p = W.positions.find(x => x.id === t.id) || t;
        if (p.manual_price) return;
        if (p.market === "BOND") {
          const bq = bondQuotes[p.id];
          if (bq && Number(bq.clean_decimal) > 0) {
            p.last_price = Number(bq.clean_decimal);
            p.meta = Object.assign({}, p.meta || {}, {
              curve_price: bq.clean_decimal,
              curve_quote: bq.clean_quote,
              curve_ytm: bq.ytm,
              curve_date: bq.curve_date,
              curve_source: bq.source,
              quote_source: bq.source,
              quote_updated_at: data.updated_at || new Date().toISOString()
            });
            updatedPos.push(p);
          }
          return;
        }
        const key = p.quote_symbol || p.symbol;
        const q = quotes[key] || quotes[p.symbol] || quotes[normSym(key)] || quotes[normSym(p.symbol)];
        if (q && Number(q.price) > 0) {
          p.last_price = Number(q.price);
          p.meta = Object.assign({}, p.meta || {}, {
            change_pct: q.change_pct,
            prev_close: q.prev_close,
            quote_source: q.source || "yahoo",
            quote_updated_at: data.updated_at || new Date().toISOString()
          });
          updatedPos.push(p);
        }
      });
      Object.values(quotes).forEach(q => {
        if (q && q.symbol && Number(q.price) > 0) {
          cacheRows.push({
            symbol: q.symbol, price: q.price, prev_close: q.prev_close || q.price,
            change_pct: q.change_pct || 0, currency: q.currency || "USD", source: q.source || "yahoo",
            meta: q.meta || {}, updated_at: new Date().toISOString()
          });
        }
      });
      if (updatedPos.length) {
        saveW();
        await batchUpsert("fin_positions", updatedPos);
        if (cacheRows.length) await batchUpsert("fin_quotes_cache", cacheRows, "symbol");
        CV.renderAll();
        if (!opts.silent) {
          const labels = updatedPos.map(p => `${p.symbol} ${p.currency} ${p.market === "BOND" ? bondDisplayQuote(p.last_price) : p.last_price}`).join("、");
          CV.toast(`📈 已同步即時市價：${labels} ✓`);
        }
      }
      return updatedPos.length;
    } catch (e) {
      console.warn("fetchLiveQuotesForPositions:", e);
      return 0;
    }
  }

  function calcTxUnitCost(tx) {
    if (!tx) return 0;
    const sh = Number(tx.shares || 0);
    if (tx.tx_type === "bond") return bondQuoteFactor(tx.price);
    const amt = Number(tx.amount || 0);
    if (sh > 0 && amt > 0) return Number((amt / sh).toFixed(4));
    return Number(tx.price || 0);
  }

  async function syncPositionFromTxChange(prevTx, nextTx) {
    const prevSync = !!(prevTx && POS_SYNC_TX_TYPES.has(prevTx.tx_type));
    const nextSync = !!(nextTx && POS_SYNC_TX_TYPES.has(nextTx.tx_type));
    if (!prevSync && !nextSync) return { action: "none", pos: null, needQuote: false };

    const prevOpenSh = (prevSync && isTxOpen(prevTx)) ? Math.max(0, Number(prevTx.shares || 0)) : 0;
    const nextOpenSh = (nextSync && isTxOpen(nextTx)) ? Math.max(0, Number(nextTx.shares || 0)) : 0;
    const prevPos = prevSync ? findPositionForTx(prevTx) : null;
    const nextPos = nextSync ? findPositionForTx(nextTx) : null;

    // If user renamed symbol or switched market/account on an open lot, deduct from old position first
    if (prevPos && prevOpenSh > 0 && (!nextPos || prevPos.id !== nextPos.id)) {
      const reducedSh = Math.max(0, Number((Number(prevPos.shares || 0) - prevOpenSh).toFixed(6)));
      await upsertRow("fin_positions", "positions", Object.assign({}, prevPos, { shares: reducedSh }));
    }

    if (!nextSync) {
      return { action: prevPos && prevOpenSh > 0 ? "updated" : "none", pos: prevPos, needQuote: false };
    }

    // Bond metadata sync when bond is open & matches an existing position
    if (nextTx.tx_type === "bond") {
      const m = nextTx.meta || {};
      if (nextPos) {
        const deltaSh = (prevPos && prevPos.id === nextPos.id) ? (nextOpenSh - prevOpenSh) : nextOpenSh;
        const nextSh = Math.max(0, Number((Number(nextPos.shares || 0) + deltaSh).toFixed(6)));
        const pm = Object.assign({}, nextPos.meta || {}, { paid_interest: Number(nextTx.dividend || 0) });
        if (m.maturity_date) pm.maturity_date = m.maturity_date;
        if (Number(m.coupon) > 0) pm.coupon = Number(m.coupon);
        const updated = Object.assign({}, nextPos, { shares: nextSh, meta: pm });
        await upsertRow("fin_positions", "positions", updated);
        return { action: "updated", pos: updated, needQuote: nextSh > 0 && !updated.manual_price && !(Number(updated.last_price) > 0) };
      }
      if (nextOpenSh > 0) {
        const spec = inferPositionSpecFromTx(nextTx);
        const cleanDec = bondQuoteFactor(nextTx.price);
        const created = {
          id: CV.uuid(),
          market: "BOND",
          broker: spec.broker,
          symbol: spec.symbol,
          quote_symbol: spec.quote_symbol,
          name: nextTx.name || spec.symbol,
          currency: spec.currency,
          shares: nextOpenSh,
          avg_cost: cleanDec,
          last_price: cleanDec,
          multiplier: 1,
          manual_price: false,
          meta: Object.assign({
            auto_created_from_tx: true,
            tx_id: nextTx.id,
            buy_date: nextTx.tx_date || "",
            paid_interest: Number(nextTx.dividend || 0)
          }, m.maturity_date ? { maturity_date: m.maturity_date } : {}, Number(m.coupon) > 0 ? { coupon: Number(m.coupon) } : {}, spec.is3p ? { exclude_from_net_worth: true } : {}),
          sort_order: W.positions.length + 1
        };
        await upsertRow("fin_positions", "positions", created);
        return { action: "created", pos: created, needQuote: Boolean(m.maturity_date) };
      }
      return { action: "none", pos: null, needQuote: false };
    }

    // Equity / ETF / RSU / Futures sync
    if (nextPos) {
      const samePos = prevPos && prevPos.id === nextPos.id;
      const deltaSh = samePos ? (nextOpenSh - prevOpenSh) : nextOpenSh;
      if (Math.abs(deltaSh) < 1e-8) {
        return { action: "none", pos: nextPos, needQuote: false };
      }
      const curSh = Number(nextPos.shares || 0);
      const nextSh = Math.max(0, Number((curSh + deltaSh).toFixed(6)));
      let nextAvg = Number(nextPos.avg_cost || 0);
      const { openLots } = getPositionLots(nextPos);
      const matchingOpenLots = openLots.filter(l => isThirdPartyTx(l) === isThirdPartyPos(nextPos));
      const lotsSh = matchingOpenLots.reduce((s, l) => s + (Number(l.shares) || 0), 0);
      if (nextSh > 0 && Math.abs(lotsSh - nextSh) < 0.001) {
        const lotsCost = matchingOpenLots.reduce((s, l) => s + (Number(l.amount) || (Number(l.shares || 0) * Number(l.price || 0))), 0);
        if (lotsCost > 0) nextAvg = Number((lotsCost / nextSh).toFixed(4));
      } else if (deltaSh > 0 && nextSh > 0) {
        const unitCost = calcTxUnitCost(nextTx);
        if (unitCost > 0) {
          nextAvg = Number((((Math.max(0, curSh) * nextAvg) + (deltaSh * unitCost)) / nextSh).toFixed(4));
        }
      }
      const updated = Object.assign({}, nextPos, {
        shares: nextSh,
        avg_cost: nextAvg,
        last_price: Number(nextPos.last_price) > 0 ? Number(nextPos.last_price) : (Number(nextTx.price) || nextAvg || 0)
      });
      await upsertRow("fin_positions", "positions", updated);
      const needQuote = nextSh > 0 && !updated.manual_price && (curSh <= 0 || !(Number(nextPos.last_price) > 0) || !(nextPos.meta && nextPos.meta.quote_source));
      return { action: "updated", pos: updated, needQuote };
    }

    // No matching position exists yet -> auto-create when transaction is open!
    if (nextOpenSh > 0) {
      const spec = inferPositionSpecFromTx(nextTx);
      const unitCost = calcTxUnitCost(nextTx);
      const initPx = Number(nextTx.price) > 0 ? Number(nextTx.price) : unitCost;
      const created = {
        id: CV.uuid(),
        market: spec.market,
        broker: spec.broker,
        symbol: spec.symbol,
        quote_symbol: spec.quote_symbol,
        name: nextTx.name || spec.symbol,
        currency: spec.currency,
        shares: nextOpenSh,
        avg_cost: unitCost || initPx,
        last_price: initPx,
        multiplier: spec.multiplier,
        manual_price: false,
        meta: Object.assign({ auto_created_from_tx: true }, spec.is3p ? { exclude_from_net_worth: true } : {}),
        sort_order: W.positions.length + 1
      };
      await upsertRow("fin_positions", "positions", created);
      return { action: "created", pos: created, needQuote: true };
    }

    return { action: "none", pos: null, needQuote: false };
  }

  function getEffectiveTxShares(tx) {
    if (!tx) return 0;
    const sh = Number(tx.shares || 0);
    if (sh > 0) return sh;
    const amt = Number(tx.amount || 0);
    const pr = Number(tx.price || 0);
    if (amt > 0 && pr > 0) return Number((amt / pr).toFixed(6));
    return 0;
  }

  let reconcilingMissingPos = false;
  let lastAutoReconcileTxCount = -1;
  async function reconcileMissingPositionsFromOpenTxs(autoFetchQuotes = true, opts = {}) {
    if (reconcilingMissingPos) return [];
    reconcilingMissingPos = true;
    const manual = Boolean(opts && opts.manual);
    try {
      const openEquityTxs = (W.transactions || []).filter(tx =>
        isTxOpen(tx) &&
        AUTO_RECONCILE_TX_TYPES.has(tx.tx_type) &&
        getEffectiveTxShares(tx) > 0 &&
        normSym(tx.symbol)
      );
      lastAutoReconcileTxCount = (W.transactions || []).length;
      if (!openEquityTxs.length) {
        if (manual) CV.toast("所有未平倉交易均已同步至「投資部位」✓");
        return [];
      }

      const missingGroups = new Map();
      openEquityTxs.forEach(tx => {
        const existing = findPositionForTx(tx);
        // Skip only if an active (>0 shares) position already exists!
        // If existing position has 0 shares (e.g. legacy empty row / watchlist), allow recovering recent (2026+) or manual open lots!
        if (existing && Number(existing.shares || 0) > 0) return;
        const spec = inferPositionSpecFromTx(tx);
        const gk = `${spec.is3p ? "3p" : "me"}|${spec.market === "FUTURES" ? "FUT" : "EQ"}|${spec.symbol}`;
        if (!missingGroups.has(gk)) missingGroups.set(gk, { spec, existing: existing || null, lots: [] });
        missingGroups.get(gk).lots.push(tx);
      });
      if (!missingGroups.size) {
        if (manual) CV.toast("所有未平倉交易均已存在於「投資部位」✓");
        return [];
      }

      // Process newest trades first (e.g. recent AVGO buys) and isolate each upsert so one error never blocks others
      const orderedGroups = Array.from(missingGroups.values()).map(g => {
        g.lots.sort((a, b) => String(b.tx_date || "").localeCompare(String(a.tx_date || "")));
        g.latestDate = String((g.lots[0] && g.lots[0].tx_date) || "");
        return g;
      }).sort((a, b) => b.latestDate.localeCompare(a.latestDate));

      const syncedList = [];
      let nextOrder = W.positions.length + 1;
      for (const { spec, existing, lots, latestDate } of orderedGroups) {
        // For pre-existing 0-share legacy rows, only auto-reactivate if there is a 2026+ open lot or user clicked manual sync
        if (existing && !manual && latestDate < "2026-01-01") continue;
        const totalSh = Number(lots.reduce((s, l) => s + getEffectiveTxShares(l), 0).toFixed(6));
        if (totalSh <= 0) continue;
        const totalCost = lots.reduce((s, l) => {
          const effSh = getEffectiveTxShares(l);
          return s + (Number(l.amount) || (effSh * Number(l.price || 0)));
        }, 0);
        const latest = lots[0];
        const avgCost = totalCost > 0 ? Number((totalCost / totalSh).toFixed(4)) : (Number(latest.price) || 0);
        const initPx = Number(latest.price) > 0 ? Number(latest.price) : avgCost;
        const parenM = String(latest.symbol || "").match(/[\(（]([^)）]+)[\)）]/);
        const bestName = (lots.find(l => l.name && normSym(l.name) !== spec.symbol) || latest).name
          || (parenM ? parenM[1].trim() : "")
          || spec.symbol;
        const bestBroker = (lots.find(l => l.broker) || latest).broker || (existing && existing.broker) || "";
        const pos = existing
          ? Object.assign({}, existing, {
              shares: totalSh,
              avg_cost: avgCost || Number(existing.avg_cost || 0),
              last_price: Number(existing.last_price) > 0 ? Number(existing.last_price) : initPx,
              quote_symbol: existing.quote_symbol || spec.quote_symbol,
              name: existing.name || bestName,
              broker: existing.broker || bestBroker
            })
          : {
              id: CV.uuid(),
              market: spec.market,
              broker: bestBroker,
              symbol: spec.symbol,
              quote_symbol: spec.quote_symbol,
              name: bestName,
              currency: spec.currency,
              shares: totalSh,
              avg_cost: avgCost,
              last_price: initPx,
              multiplier: spec.multiplier,
              manual_price: false,
              meta: Object.assign({ auto_created_from_tx: true }, spec.is3p ? { exclude_from_net_worth: true } : {}),
              sort_order: nextOrder++
            };
        try {
          await upsertRow("fin_positions", "positions", pos);
          syncedList.push(pos);
        } catch (itemErr) {
          console.warn("reconcile pos cloud upsert warning:", spec.symbol, itemErr);
          // Even if cloud upsert errored transiently, keep locally pushed row visible & report
          if (W.positions.some(x => x.id === pos.id)) syncedList.push(pos);
        }
      }

      if (syncedList.length) {
        CV.renderAll();
        const names = syncedList.map(p => `${p.symbol}(${p.shares}股)`).join("、");
        CV.toast(`🔄 已自動將交易明細同步至「投資部位」：${names}`);
        if (autoFetchQuotes) {
          fetchLiveQuotesForPositions(syncedList, { silent: false });
        }
      } else if (manual) {
        CV.toast("所有未平倉交易均已同步至「投資部位」✓");
      }
      return syncedList;
    } catch (e) {
      console.warn("reconcileMissingPositionsFromOpenTxs:", e);
      if (manual) CV.toast("同步交易持股失敗：" + (e && e.message ? e.message : e));
      return [];
    } finally {
      reconcilingMissingPos = false;
    }
  }

  function addDaysYmd(ymd, deltaDays) {
    const ms = parseYmdMs(ymd);
    if (isNaN(ms)) return ymd;
    return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
  }

  function buildUpcomingCashflowEvents(daysAhead = 90) {
    const today = CV.localToday();
    const limitDt = addDaysYmd(today, daysAhead);
    const fxUsd = fxRate("USD");
    const events = [];

    // 1) Unpaid bills due within daysAhead (or overdue)
    W.bills.filter(b => Number(b.unpaid_amount) > 0 && b.due_date && b.due_date <= limitDt).forEach(b => {
      const dd = daysBetween(today, b.due_date);
      events.push({
        date: b.due_date, dd, kind: "bill", icon: "🧾",
        title: `${b.bank} ${b.card_name}`,
        sub: b.autopay ? "自動扣繳" : "手動繳款",
        twd: -Math.round(Number(b.unpaid_amount) || 0),
        urgent: dd <= 14,
        billId: b.id
      });
    });

    // 2) Open options expiring within daysAhead (or already past expiration!)
    W.transactions.filter(tx => tx.tx_type === "option" && isTxOpen(tx)).forEach(tx => {
      const exp = (tx.meta && tx.meta.exp_date) || "";
      if (!exp || exp > limitDt) return;
      const dd = daysBetween(today, exp);
      const m = calcTxMetrics(tx);
      const oi = m.optInfo || {};
      events.push({
        date: exp, dd, kind: "option", icon: "⚡",
        title: `${tx.symbol} ${oi.side || "sell"} ${oi.optType || "call"}${oi.strike ? ` $${oi.strike}` : ""} (${tx.shares}口)`,
        sub: dd <= 0 ? "已達到期日・可一鍵結算" : `權利金 +$${CV.fmt(oi.premium || 0)}`,
        twd: Math.round((oi.premium || 0) * fxUsd),
        urgent: dd <= 14,
        optId: tx.id
      });
    });

    // 3) Personal US Treasury semi-annual coupons due within daysAhead
    W.transactions.filter(tx => tx.tx_type === "bond" && isTxOpen(tx) && !isThirdPartyTx(tx)).forEach(tx => {
      const m = tx.meta || {};
      const mat = m.maturity_date;
      const cpn = Number(m.coupon) || 0;
      const face = Number(tx.shares) || 0;
      if (!mat || cpn <= 0 || face <= 0) return;
      const [my, mm, md] = mat.slice(0, 10).split("-").map(Number);
      const stickEnd = isLastDayOfMonth(my, mm, md);
      for (let step = 0; step < 120; step++) {
        const dt = shiftMonthsYmd(my, mm, md, -6 * step, stickEnd);
        if (dt < today) break;
        if (dt <= limitDt) {
          const usdAmt = Number(((face * cpn) / 2).toFixed(2));
          events.push({
            date: dt, dd: daysBetween(today, dt), kind: "bond_cpn", icon: "🇺🇸",
            title: `美債配息・${tx.name}`,
            sub: `USD ${CV.fmt(usdAmt)}（半年息 ${(cpn * 100).toFixed(3)}%）`,
            twd: Math.round(usdAmt * fxUsd),
            urgent: daysBetween(today, dt) <= 14
          });
        }
      }
    });

    // 4) RSU Grants vesting within daysAhead
    const googPos = W.positions.find(p => normSym(p.symbol) === "GOOG");
    const googPx = googPos && Number(googPos.last_price) > 0 ? Number(googPos.last_price) : 265;
    W.transactions.filter(tx => tx.tx_type === "rsu_grant").forEach(g => {
      const sched = (g.meta && Array.isArray(g.meta.vest_schedule)) ? g.meta.vest_schedule : [];
      sched.forEach(v => {
        if (v.date && v.date >= today && v.date <= limitDt && Number(v.shares) > 0) {
          const usdVal = Number(v.shares) * googPx;
          events.push({
            date: v.date, dd: daysBetween(today, v.date), kind: "rsu_vest", icon: "🎁",
            title: `RSU 歸屬・${g.symbol} (${v.shares}股)`,
            sub: `估值 ≈ USD ${CV.fmt(usdVal)}`,
            twd: Math.round(usdVal * fxUsd),
            urgent: daysBetween(today, v.date) <= 10
          });
        }
      });
    });

    // 5) Maturing CDs within daysAhead
    W.transactions.filter(tx => (tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd") && isTxOpen(tx)).forEach(tx => {
      const mat = (tx.meta && tx.meta.maturity_date) || "";
      if (!mat || mat > limitDt) return;
      const dd = daysBetween(today, mat);
      const amtTwd = Math.round((Number(tx.amount) || 0) * fxRate(tx.currency));
      events.push({
        date: mat, dd, kind: "cd_mat", icon: "🏦",
        title: `定存到期・${tx.name || tx.broker}`,
        sub: `${tx.currency} ${CV.fmt(tx.amount)}`,
        twd: amtTwd,
        urgent: dd <= 21
      });
    });

    events.sort((a, b) => a.date.localeCompare(b.date));
    return events;
  }

  function buildAssetDonutSvg(t) {
    const usEq = Math.max(0, (t.usSchwabStockTwd || 0) + (t.usSchwabEtfTwd || 0) + (t.ibkrEtfTwd || 0) + (t.hsbcEtfTwd || 0));
    const slices = [
      { label: "房屋不動產", val: Math.max(0, t.fixedAssets || 0), color: "#F59E0B" },
      { label: "美股 / ETF / RSU", val: usEq, color: "#2563EB" },
      { label: "美國公債", val: Math.max(0, t.usBondTwd || 0), color: "#10B981" },
      { label: "台期貨 / 台股", val: Math.max(0, (t.futuresMargin || 0) + (t.futFloatTwd || 0) + (t.twStockTwd || 0)), color: "#8B5CF6" },
      { label: "現金・定存・福儲", val: Math.max(0, (t.cashTwd || 0) + (t.pensionTwd || 0)), color: "#06B6D4" }
    ].filter(s => s.val > 0);
    const total = slices.reduce((s, x) => s + x.val, 0);
    if (total <= 0) return "";
    const R = 42, C = 2 * Math.PI * R;
    let offset = 0;
    const arcs = slices.map(s => {
      const len = (s.val / total) * C;
      const html = `<circle cx="56" cy="56" r="${R}" fill="none" stroke="${s.color}" stroke-width="15" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 56 56)" />`;
      offset += len;
      return html;
    }).join("");
    return `
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
        <svg viewBox="0 0 112 112" style="width:104px;height:104px;flex-shrink:0;">
          ${arcs}
          <text x="56" y="53" text-anchor="middle" font-size="9" font-weight="700" fill="var(--muted)">總資產</text>
          <text x="56" y="66" text-anchor="middle" font-size="11.5" font-weight="900" fill="var(--ink)">${fmtWan(total)}</text>
        </svg>
        <div style="flex:1;min-width:165px;display:flex;flex-direction:column;gap:4px;">
          ${slices.map(s => {
            const pct = ((s.val / total) * 100).toFixed(1);
            return `
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;gap:6px;">
                <span style="display:flex;align-items:center;gap:5px;"><span style="width:8px;height:8px;border-radius:50%;background:${s.color};display:inline-block;"></span>${s.label}</span>
                <span style="white-space:nowrap;"><b>${fmtWan(s.val)}</b> <span class="small-muted">${pct}%</span></span>
              </div>`;
          }).join("")}
        </div>
      </div>`;
  }

  // ---- View 1: Executive Wealth Summary + Action Alerts + Donut + 90-Day Calendar (#ovWealthMount) ----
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
                  <span>${CV.esc(formatBillDisplayTitle(b))}</span>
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

    // Upcoming alerts & 90-day cashflow calendar
    const upEvents = buildUpcomingCashflowEvents(90);
    const urgentEvents = upEvents.filter(e => e.urgent);
    const calIn90 = upEvents.filter(e => e.twd > 0 && e.kind !== "option").reduce((s, e) => s + e.twd, 0);
    const calOut90 = upEvents.filter(e => e.twd < 0).reduce((s, e) => s + Math.abs(e.twd), 0);

    // Financial Health metrics
    const liqCoverX = t.shortDebt > 0 ? (t.liquidAssets / t.shortDebt).toFixed(1) : "∞";
    const last12 = realSnaps.slice(-12);
    const avgSavRate = (() => {
      const inc12 = last12.reduce((s, x) => {
        const d = ensureSnapDetails(x);
        const sal = (Number(d.inc.salary) || 0) + (Number(d.inc.pension_match) || 0) + (Number(d.inc.rsu) || 0);
        const intr = (Number(d.inc.int_cash) || 0) + (Number(d.inc.int_twd_cd) || 0) + (Number(d.inc.int_fx_cd) || 0) + (Number(d.inc.int_twd_ins) || 0) + (Number(d.inc.int_fx_ins) || 0) + (Number(d.inc.int_card) || 0);
        return s + (sal + intr);
      }, 0);
      const exp12 = last12.reduce((s, x) => {
        const d = ensureSnapDetails(x);
        const prin = (Number(d.exp.mortgage_prin) || 0) + (Number(d.exp.loan_prin) || 0);
        return s + Math.max(0, (Number(x.expense_twd) || 0) - prin);
      }, 0);
      return inc12 > 0 ? Math.round(((inc12 - exp12) / inc12) * 100) : null;
    })();

    // FIRE plan teaser
    const fireTx = W.transactions.find(x => x.tx_type === "fire_plan");
    const fireTargetWan = (fireTx && fireTx.meta && Number(fireTx.meta.target_nw_wan)) || 0;
    const firePct = fireTargetWan > 0 ? Math.min(100, ((t.netWorth / 10000) / fireTargetWan) * 100) : 0;

    mount.innerHTML = `
      <div class="card vault-hero">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span style="font-size:12px;opacity:0.9;font-weight:700;">💎 個人資產負債總覽</span>
          <span class="badge badge-glass">${CV.isCloud() ? `☁️ 雲端同步${CV.getAppVersion ? `・${CV.getAppVersion()}` : ""}` : `💾 本機模式${CV.getAppVersion ? `・${CV.getAppVersion()}` : ""}`}</span>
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

      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-bottom:10px;">
        <button type="button" class="ghost-btn" data-ov-jump="bookkeeping:entry" style="padding:8px 6px;font-size:12px;font-weight:800;border-radius:11px;background:var(--surface);border:1px solid var(--border);">✍️ 記一筆</button>
        <button type="button" class="ghost-btn" data-ov-jump="cards:perks" style="padding:8px 6px;font-size:12px;font-weight:800;border-radius:11px;background:var(--surface);border:1px solid var(--border);">🎯 刷哪張</button>
        <button type="button" class="ghost-btn" data-ov-jump="cards:bills" style="padding:8px 6px;font-size:12px;font-weight:800;border-radius:11px;background:var(--surface);border:1px solid var(--border);">🧾 看帳單</button>
      </div>

      ${!hasData ? `
        <div class="card" style="border-left:4px solid var(--primary);">
          <div style="font-weight:800;font-size:14px;margin-bottom:4px;">📥 尚未匯入個人財務總表</div>
          <div class="small-muted" style="margin-bottom:8px;">請至底部「⚙️ 設定」匯入 <code>wealth_history_import.json</code>！</div>
          <button type="button" class="primary-btn" data-ov-jump="settings">前往「⚙️ 設定」匯入歷史總表 →</button>
        </div>` : ""}

      ${urgentEvents.length ? `
      <div class="card" style="padding:11px 13px;border-left:4px solid var(--gold);">
        <button type="button" data-ov-fold="ovAlerts" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
          <span style="font-size:13.5px;font-weight:800;">🔔 近期行動提醒（14 天內 ${urgentEvents.length} 項）</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="badge badge-gold">${urgentEvents.length} 筆待關注</span>
            <span style="color:var(--muted);font-size:12px;">${foldPref.ovAlerts ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.ovAlerts ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
            ${urgentEvents.slice(0, 8).map(ev => {
              const dTag = ev.dd < 0 ? `逾期${Math.abs(ev.dd)}天` : (ev.dd === 0 ? "今天" : `${ev.dd}天後`);
              return `
                <div class="pos-row" style="padding:5px 0;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;font-size:12.5px;">${ev.icon} ${CV.esc(ev.title)}</div>
                    <div class="small-muted">${ev.date.slice(5)} (${dTag})・${CV.esc(ev.sub)}</div>
                  </div>
                  <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                    <b style="font-size:12.5px;color:${ev.twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${ev.twd >= 0 ? "+" : "-"}NT$${CV.fmt(Math.abs(ev.twd))}</b>
                    ${ev.billId ? `<button type="button" class="mini-btn" data-ov-bill-pay="${ev.billId}" style="color:var(--emerald);padding:2px 6px;font-size:10.5px;">✅已繳</button>` : ""}
                    ${ev.optId ? `<button type="button" class="mini-btn" data-ov-opt-exp="${ev.optId}" style="color:var(--primary);padding:2px 6px;font-size:10.5px;">🏁結算</button>` : ""}
                  </div>
                </div>`;
            }).join("")}
          </div>` : ""}
      </div>` : ""}

      <!-- Asset Allocation Donut + Financial Health + FIRE Teaser -->
      <div class="card" style="padding:11px 13px;">
        <button type="button" data-ov-fold="ovAlloc" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
          <span style="font-size:13.5px;font-weight:800;">🍩 資產配置圖 ＆ 財務體質</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            ${fireTargetWan > 0 ? `<span class="badge badge-gold">🔥 FIRE ${firePct.toFixed(1)}%</span>` : `<span class="badge badge-primary">負債比 ${debtRatio}%</span>`}
            <span style="color:var(--muted);font-size:12px;">${foldPref.ovAlloc ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.ovAlloc ? `
          <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
            ${buildAssetDonutSvg(t)}
            <div class="roi-grid" style="margin-top:9px;margin-bottom:0;">
              <div class="roi-box"><small>⚖️ 負債比</small><b style="color:${debtRatio <= 50 ? "var(--emerald)" : "var(--rose)"};">${debtRatio}%</b><small>總債÷總資產</small></div>
              <div class="roi-box"><small>💧 流動覆蓋短債</small><b style="color:var(--primary);">${liqCoverX}x</b><small>流動÷短債</small></div>
              <div class="roi-box"><small>🐷 近12月儲蓄率</small><b style="color:${(avgSavRate ?? 0) >= 30 ? "var(--emerald)" : "var(--gold)"};">${avgSavRate !== null ? avgSavRate + "%" : "—"}</b><small>不含投資損益</small></div>
            </div>
            ${fireTargetWan > 0 ? `
              <div style="margin-top:9px;padding:8px 10px;background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;cursor:pointer;" data-ov-jump="pnl:fire">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px;">
                  <b>🔥 退休目標進度（${CV.fmt(t.netWorth / 10000)}萬 / ${CV.fmt(fireTargetWan)}萬）</b>
                  <span style="color:var(--primary);font-weight:800;">${firePct.toFixed(1)}% →</span>
                </div>
                <div class="prog-track" style="margin:0;"><div class="prog-fill" style="width:${firePct.toFixed(1)}%;background:linear-gradient(90deg,var(--primary),var(--emerald));"></div></div>
              </div>` : ""}
          </div>` : ""}
      </div>

      <!-- 90-Day Future Cashflow Calendar -->
      ${upEvents.length ? `
      <div class="card" style="padding:11px 13px;">
        <button type="button" data-ov-fold="ovCashCal" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
          <span style="font-size:13.5px;font-weight:800;">📅 未來 90 天現金流行事曆（${upEvents.length} 筆）</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="badge badge-emerald">+${fmtWan(calIn90)}</span>
            <span style="color:var(--muted);font-size:12px;">${foldPref.ovCashCal ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.ovCashCal ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
            <div class="kpi-strip" style="margin-bottom:8px;">
              <div class="kpi-tile"><small>📈 預估流入 (債息/RSU/定存)</small><b style="color:var(--emerald);">+NT$ ${CV.fmt(calIn90)}</b></div>
              <div class="kpi-tile"><small>📉 待繳帳單流出</small><b style="color:var(--rose);">-NT$ ${CV.fmt(calOut90)}</b></div>
            </div>
            ${upEvents.slice(0, 20).map(ev => `
              <div class="pos-row" style="padding:5px 0;">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:12px;">${ev.icon} ${CV.esc(ev.title)}</div>
                  <div class="small-muted">${ev.date}・${CV.esc(ev.sub)}</div>
                </div>
                <b style="font-size:12px;color:${ev.twd >= 0 ? "var(--emerald)" : "var(--rose)"};white-space:nowrap;">${ev.twd >= 0 ? "+" : "-"}NT$${CV.fmt(Math.abs(ev.twd))}</b>
              </div>`).join("")}
          </div>` : ""}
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

            <div style="background:var(--surface-soft);border:1px solid var(--border);border-left:3px solid var(--gold);border-radius:11px;padding:8px 11px;margin-bottom:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
                <span style="font-size:11.5px;font-weight:800;color:var(--gold);">🏷️ 代管帳戶（不計入個人資產）</span>
                <button type="button" class="mini-btn" data-open-mom-cf style="padding:1px 7px;font-size:10.5px;color:var(--primary);">💱 現金流對帳</button>
              </div>
              <div class="tl-row" style="padding:3px 0;font-size:12.5px;">
                <span>👩 媽媽嘉信總餘額${t.momPosCount ? `（${t.momPosCount} 檔${t.momCashUsd > 0 ? "＋現金" : ""}）` : ""}</span>
                <span style="text-align:right;">
                  <b class="w-amt">NT$ ${CV.fmt(t.momSchwabTwd)}</b>
                  <span class="small-muted" style="font-size:10.5px;margin-left:4px;">USD ${CV.fmt(t.momSchwabUsd)}</span>
                </span>
              </div>
              ${t.momCashUsd > 0 ? `
                <div class="tl-row" style="padding:2px 0;font-size:11.5px;color:var(--muted);">
                  <span>💵 帳戶（嘉信媽媽）美元現金（已自嘉信現金扣除）</span>
                  <b class="w-amt" style="color:var(--gold);">USD ${fmtUsd2(t.momCashUsd)} <span style="font-weight:600;opacity:0.85;">(NT$${CV.fmt(t.momCashTwd)})</span></b>
                </div>` : `
                <div class="tl-row" style="padding:2px 0;font-size:11.5px;color:var(--muted);">
                  <span>🤝 其中我方代墊（已計入美股）</span>
                  <b class="w-amt" style="color:var(--emerald);">+USD ${fmtUsd2(t.momOwedUsd)} <span style="font-weight:600;opacity:0.85;">(NT$${CV.fmt(t.momOwedTwd)})</span></b>
                </div>`}
              ${t.momSchwabUsd > 0 ? `
                <div class="tl-row" style="padding:2px 0;font-size:11.5px;color:var(--muted);">
                  <span>📌 媽媽實質淨額</span>
                  <b class="w-amt" style="color:var(--ink);">USD ${CV.fmt(t.momNetUsd)} <span style="font-weight:600;opacity:0.85;">(NT$${CV.fmt(t.momNetTwd)})</span></b>
                </div>` : ""}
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
    if (rqBtn) rqBtn.addEventListener("click", () => refreshLiveQuotes());
    const snapBtn = document.getElementById("ovSnapBtn");
    if (snapBtn) snapBtn.addEventListener("click", () => openMonthCloseWizard());
    mount.querySelectorAll("[data-open-mom-cf]").forEach(b => b.addEventListener("click", openMomCfModal));
    mount.querySelectorAll("[data-ov-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.ovFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderOverviewWealth();
    }));
    mount.querySelectorAll("[data-ov-jump]").forEach(b => b.addEventListener("click", () => {
      const [tab, sub] = b.dataset.ovJump.split(":");
      if (tab === "assets" && sub) assetsSub = sub;
      if (tab === "pnl" && sub) pnlSub = sub;
      if (tab === "cards" && sub) CV.setWalletSub(sub);
      if (tab === "bookkeeping" && sub) {
        bkState.sub = sub;
        if (sub === "entry") { bkState.date = CV.localToday(); bkState.calcOpen = true; }
      }
      CV.switchTab(tab);
    }));
    mount.querySelectorAll("[data-ov-opt-exp]").forEach(btn => btn.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === btn.dataset.ovOptExp);
      if (!tx) return;
      const m = Object.assign({}, tx.meta || {});
      const expDt = m.exp_date || CV.localToday();
      if (!confirm(`將「${tx.name}」設為 ${expDt} 到期自動結算（免平倉手續費）？`)) return;
      const side = m.side || "sell";
      const om = calcOptionMetrics({
        side, optType: m.opt_type || "call", contracts: Number(tx.shares) || 1,
        buyPrice: side === "sell" ? 0 : (Number(m.buy_price) || 0),
        sellPrice: side === "buy" ? 0 : (Number(m.sell_price) || 0),
        isOpen: false, expired: true, feeDiscount: Number(m.fee_discount) || 0,
        premiumOverride: m.premium !== undefined ? Number(m.premium) : Number(tx.amount)
      });
      await upsertRow("fin_transactions", "transactions", Object.assign({}, tx, {
        sell_date: expDt,
        price: side === "sell" ? 0 : tx.price,
        sell_price: side === "buy" ? 0 : tx.sell_price,
        realized_pnl: om.pnl,
        meta: Object.assign({}, m, { buy_price: side === "sell" ? 0 : m.buy_price, sell_price: side === "buy" ? 0 : m.sell_price, open_val: 0, close_val: 0, expired: true })
      }));
      CV.renderAll();
      CV.toast(`「${tx.name}」已到期結算，實現損益 ${om.pnl >= 0 ? "+" : ""}USD ${CV.fmt(om.pnl)} ✓`);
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
      // Auto-reconcile any newly added open equity/ETF/RSU/futures trades (e.g. AVGO) if transaction count changed
      if ((W.transactions || []).length > 0 && (W.transactions || []).length !== lastAutoReconcileTxCount && !reconcilingMissingPos) {
        setTimeout(() => reconcileMissingPositionsFromOpenTxs(true).catch(() => {}), 0);
      }
      // Investment & Pension Breakdown Card (債券 / 福儲 / 台股 / 期貨 / 美股 / 3家ETF — 同試算表綜覽!)
      const pensionAcct = W.accounts.find(a => a.acct_type === "pension");
      const invBuckets = [
        { icon: "🇺🇸", label: "債券(嘉信)",     twd: t.usBondTwd,                    sub: `USD ${CV.fmt(t.usBondUsd)}（含即時內含息）`, filter: "BOND" },
        { icon: "🏢", label: "Google福儲帳戶", twd: t.pensionTwd,                   sub: "公司福儲提撥帳戶", acctEditId: pensionAcct ? pensionAcct.id : "" },
        { icon: "🇹🇼", label: "股票(TPE)",      twd: t.twStockTwd,                   sub: "台股現股市值", filter: "TW" },
        { icon: "📉", label: "期貨(TPE)",      twd: t.futuresMargin + t.futFloatTwd, sub: `保證金 NT$${CV.fmt(t.futuresMargin)} ${t.futFloatTwd >= 0 ? "+" : "−"} 浮動 NT$${CV.fmt(Math.abs(t.futFloatTwd))}`, filter: "FUTURES" },
        { icon: "🇺🇸", label: "股票(嘉信)",     twd: t.usSchwabStockTwd,             sub: [
            t.momOwedUsd > 0 ? `含代墊 +USD ${CV.fmt(t.momOwedUsd)}` : (t.momCashUsd > 0 ? `已扣媽媽現金 USD ${CV.fmt(t.momCashUsd)}` : "美股個股（嘉信）"),
            t.usOpenOptCount > 0 ? `含未平倉選擇權 ${t.usOpenOptUsd >= 0 ? "+" : ""}$${CV.fmt(t.usOpenOptUsd)}` : ""
          ].filter(Boolean).join("・"), filter: "US" },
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
              <div class="tl-row" style="margin-top:6px;padding:7px 0 2px;border-top:1px dashed var(--border);font-size:12px;align-items:center;">
                <div style="min-width:0;flex:1;">
                  <div><b style="color:var(--gold);">🏷️ 媽媽嘉信（代管・不計入個人）</b></div>
                  <div class="small-muted" style="font-size:10.5px;">總餘額 USD ${CV.fmt(t.momSchwabUsd)}${t.momCashUsd > 0 ? `（含現金 USD ${CV.fmt(t.momCashUsd)}）` : `・我方代墊 +USD ${CV.fmt(t.momOwedUsd)}`}</div>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  <div style="text-align:right;">
                    <b class="w-amt" style="color:var(--muted);">NT$ ${CV.fmt(t.momSchwabTwd)}</b>
                    <div class="small-muted" style="font-size:10px;">不計合計</div>
                  </div>
                  <button type="button" class="mini-btn" data-open-mom-cf style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="媽媽嘉信現金流對帳">💱</button>
                </div>
              </div>
            </div>` : ""}
        </div>`;

      const openFuts = W.positions.filter(p => p.market === "FUTURES" && Number(p.shares) !== 0);
      let futHtml = "";
      if (openFuts.length) {
        const f0 = openFuts[0];
        const fb = calcFuturesFloatBreakdown(f0);
        const totalLots = openFuts.reduce((s, p) => s + Number(p.shares || 0), 0);
        const maintPerLot = (f0.meta && (Number(f0.meta.maint_margin_per_lot) || Number(f0.meta.maint_per_lot))) || 134500;
        const totalMaint = Math.abs(totalLots) * maintPerLot;
        const marginEq = t.futuresMargin + t.futFloatTwd;
        const curPrice = Number(f0.last_price) || Number(f0.avg_cost);
        const liqPrice = totalLots !== 0 ? Math.round(curPrice - ((marginEq - totalMaint) / (totalLots * fb.mult))) : 0;
        const maintRatio = totalMaint > 0 ? Math.round((marginEq / totalMaint) * 100) : 0;
        const bufPts = totalLots > 0 ? Math.round(curPrice - liqPrice) : Math.round(liqPrice - curPrice);
        const bufPct = curPrice > 0 ? ((bufPts / curPrice) * 100).toFixed(1) : "0.0";
        const riskPct = Math.max(4, Math.min(100, Math.round((maintRatio / 300) * 100)));
        const riskColor = maintRatio < 130 ? "var(--rose)" : (maintRatio < 180 ? "var(--gold)" : "var(--emerald)");
        const qSrc = (f0.meta && f0.meta.quote_source === "yahoo_tw_sheet") ? "試算表 IMPORTXML" : ((f0.meta && f0.meta.quote_source) || "手動/快取");
        futHtml = `
          <div class="card" style="padding:11px 13px;border-left:4px solid ${riskColor};">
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
                <div style="margin:6px 0 8px;">
                  <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;">
                    <span class="small-muted">安全緩衝空間（距追繳強平）</span>
                    <b style="color:${riskColor};">${bufPts >= 0 ? "+" : ""}${CV.fmt(bufPts)} 點 (${bufPts >= 0 ? "-" : "+"}${Math.abs(Number(bufPct))}%)</b>
                  </div>
                  <div style="height:7px;border-radius:999px;background:var(--surface-2);overflow:hidden;">
                    <div style="height:100%;width:${riskPct}%;background:${riskColor};border-radius:999px;"></div>
                  </div>
                </div>
                <div class="roi-grid" style="margin:6px 0 0;">
                  <div class="roi-box"><small>期貨權益<br>(保證金＋浮動)</small><b class="w-amt">NT$ ${CV.fmt(marginEq)}</b></div>
                  <div class="roi-box"><small>維持保證金<br>(${totalLots}口×${CV.fmt(maintPerLot)})</small><b>NT$ ${CV.fmt(totalMaint)}</b></div>
                  <div class="roi-box"><small>預估強平價</small><b style="color:var(--rose);">${CV.fmt(liqPrice)}</b></div>
                </div>
              </div>` : ""}
          </div>`;
      }

      const posQ = posSearchQ.trim().toLowerCase();
      const list = W.positions.filter(p => {
        if (isBrokerCashPos(p)) return false; // Broker cash accounts are unified in 現金負債 → 券商帳戶
        if (posMarketFilter !== "all" && p.market !== posMarketFilter) return false;
        if (posHideZero && Number(p.shares) === 0) return false;
        if (posHideThirdParty && isThirdPartyPos(p)) return false;
        if (posQ && !`${p.symbol || ""} ${p.name || ""} ${p.broker || ""}`.toLowerCase().includes(posQ)) return false;
        return true;
      });
      const thirdPartyCnt = W.positions.filter(p => !isBrokerCashPos(p) && isThirdPartyPos(p) && Number(p.shares) !== 0).length;
      const hasFuturesInList = list.some(p => p.market === "FUTURES");
      const firstFuturesId = (list.find(p => p.market === "FUTURES") || {}).id || "";
      const listTwdSum = list.reduce((s, p) => s + (isThirdPartyPos(p) ? 0 : posValueTwd(p)), 0) + (hasFuturesInList ? t.futuresMargin : 0);

      const quoteTimeShort = W.quotes_updated_at ? String(W.quotes_updated_at).slice(0, 5) : "";
      bodyHtml = `
        <div style="display:flex;gap:6px;margin-bottom:9px;align-items:center;">
          <button id="refreshQuotesBtn" type="button" class="primary-btn" style="flex:1;padding:8px 10px;font-size:12.5px;white-space:nowrap;">🔄 更新市價${quoteTimeShort ? ` <span style="opacity:0.84;font-weight:600;font-size:11px;">(${quoteTimeShort})</span>` : ""}</button>
          <button id="posJumpCfBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 10px;font-size:12px;background:var(--surface);border:1px solid var(--border);white-space:nowrap;">💸 匯入/出</button>
          <button id="openPasteModalBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 10px;font-size:12px;background:var(--surface);border:1px solid var(--border);white-space:nowrap;">📋 貼上</button>
        </div>
        ${invSummaryHtml}
        ${futHtml}
        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pos-fold="posHoldings">
            <span style="font-size:13.5px;font-weight:800;">📈 持有股票／標的明細（${list.length} 檔）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="badge badge-primary">NT$ ${CV.fmt(listTwdSum)}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.posHoldings ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.posHoldings ? `
          <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
            <div style="display:flex;gap:5px;margin-bottom:6px;align-items:center;">
              <input id="posSearchInp" class="inp" type="search" value="${CV.esc(posSearchQ)}" placeholder="🔍 搜尋標的代號 / 名稱 / 券商..." style="flex:1;padding:6px 9px;font-size:12px;" />
              ${(posSearchQ || posMarketFilter !== "all") ? `<button type="button" id="posClearFiltBtn" class="mini-btn" style="color:var(--rose);">清除</button>` : ""}
            </div>
            <div class="pill-bar" style="padding-bottom:4px;">
              ${[["all", "全部"], ...Object.entries(MARKET_LABELS)].map(([k, v]) => `<button type="button" class="pill sub ${posMarketFilter === k ? "active" : ""}" data-pm="${k}">${v}</button>`).join("")}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;margin-bottom:8px;flex-wrap:wrap;gap:6px;">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                  <input type="checkbox" id="posHideZeroChk" ${posHideZero ? "checked" : ""} /> 僅顯示庫存 (${list.length})
                </label>
                ${thirdPartyCnt > 0 ? `<label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="posHide3pChk" ${posHideThirdParty ? "checked" : ""} /> 隱藏代買 (${thirdPartyCnt})</label>` : ""}
              </div>
              <div style="display:flex;gap:5px;align-items:center;">
                <button type="button" class="mini-btn" id="syncMissingPosBtn" style="color:var(--primary);" title="從交易明細補建未平倉持股並抓市價">🔄 同步交易</button>
                <button type="button" class="mini-btn" id="openAddPosBtn">➕ 新增持股</button>
              </div>
            </div>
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
              if (isBrokerCashPos(p)) {
                return `
                  <div class="inline-edit" style="margin-bottom:8px;">
                    <div style="font-weight:800;font-size:13px;margin-bottom:6px;">💵 編輯券商交割現金：${CV.esc(p.name)}</div>
                    <div class="form-2">
                      <div><label class="lbl">美元現金餘額 (${CV.esc(p.currency)})</label><input id="epShares" class="inp" type="number" step="0.01" value="${p.shares}" /></div>
                      <div><label class="lbl">券商歸屬</label><input id="epQsym" class="inp" type="text" value="${CV.esc(p.broker || "嘉信(個股)")}" /></div>
                    </div>
                    <input id="epPrice" type="hidden" value="1" />
                    <input id="epCost" type="hidden" value="1" />
                    <input id="epManual" type="checkbox" checked style="display:none;" />
                    <div class="small-muted" style="font-size:11px;margin-bottom:7px;">自動併入「美股總資產 (USD)」與總淨資產，賣股／領配息留在嘉信的美元直接更新此餘額即可。</div>
                    <div class="row-btns">
                      <button type="button" class="primary-btn" style="flex:1;" data-ep-save="${p.id}">💾 儲存餘額</button>
                      <button type="button" class="ghost-btn" data-ep-cancel>取消</button>
                    </div>
                  </div>`;
              }
              const isBondPos = p.market === "BOND";
              const curveQuote = isBondPos && p.meta && Number(p.meta.curve_price) > 0 ? bondDisplayQuote(p.meta.curve_price) : 0;
              return `
                <div class="inline-edit" style="margin-bottom:8px;">
                  <div style="font-weight:800;font-size:13px;margin-bottom:6px;">✏️ 編輯 ${CV.esc(p.name)} (${CV.esc(p.symbol)})</div>
                  <div class="form-2">
                    <div><label class="lbl">${isBondPos ? "面額 Face Value (USD)" : "股數／口數"}</label><input id="epShares" class="inp" type="number" step="any" value="${p.shares}" /></div>
                    <div>
                      <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;">
                        <span>${isBondPos ? "最新淨價（每$100，例 92.5）" : `最新市價 (${p.currency})`}</span>
                        ${curveQuote > 0 ? `<button type="button" id="epUseCurveBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);" data-curve-q="${curveQuote}">📈 曲線 ${curveQuote}</button>` : ""}
                      </label>
                      <input id="epPrice" class="inp" type="number" step="any" value="${isBondPos ? bondDisplayQuote(p.last_price) : p.last_price}" />
                    </div>
                  </div>
                  <div class="form-2">
                    <div><label class="lbl">${isBondPos ? "買入淨價成本（每$100）" : "平均成本"}</label><input id="epCost" class="inp" type="number" step="any" value="${isBondPos ? bondDisplayQuote(p.avg_cost) : p.avg_cost}" /></div>
                    <div><label class="lbl">雲端查詢代碼 (Yahoo/期貨)</label><input id="epQsym" class="inp" type="text" value="${CV.esc(p.quote_symbol || p.symbol)}" /></div>
                  </div>
                  <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;margin-bottom:6px;cursor:pointer;">
                    <input type="checkbox" id="epManual" ${p.manual_price ? "checked" : ""} /> 🔒 鎖定手動價格（按「更新報價」時不自動覆寫${isBondPos ? "；取消勾選即恢復美債曲線估值" : ""}）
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
                          <div class="small-muted">${lot.shares} × ${lot.price} → ${lot.sell_price || "—"}・${CV.esc(lot.broker)}${m.effDiv > 0 ? `・<span style="color:var(--gold);font-weight:700;">💰息 ${lot.currency} ${CV.fmt(m.effDiv)}${m.divEvents && m.divEvents.length ? ` (${m.divEvents.length}次)` : ""}</span>` : ""}</div>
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
                              : `${lot.shares} ${p.market === "FUTURES" ? "口" : "股"} @ ${lot.currency} ${lot.price}（成本 ${CV.fmt(m.costNative)}）${m.effDiv > 0 ? `・<span style="color:var(--gold);font-weight:700;">💰已配息 ${lot.currency} ${CV.fmt(m.effDiv)}${m.divEvents && m.divEvents.length ? ` (${m.divEvents.length}次)` : ""}</span>` : ""}`}
                          </div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(m.pnlNative)}</div>
                          <div style="font-size:11px;font-weight:700;color:${(m.irr ?? m.simpleRet ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${irrTxt}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                          ${p.market === "BOND" ? `<button type="button" class="mini-btn" data-bond-cpn="${lot.id}" style="padding:2px 6px;font-size:10.5px;color:var(--gold);">💵+息</button>` : ""}
                          ${Number(lot.shares) > 0 ? `<button type="button" class="mini-btn" data-tx-partial="${lot.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="部分平倉拆單">✂️部分平倉</button>` : ""}
                          <button type="button" class="del-btn" data-tx-clone="${lot.id}" title="一鍵複製新增">📋</button>
                          <button type="button" class="del-btn" data-tx-edit="${lot.id}" title="編輯">✏️</button>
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

            if (isBrokerCashPos(p)) {
              return `
                <div style="border-bottom:1px solid var(--border);padding:4px 0;background:color-mix(in srgb,var(--emerald) 5%,transparent);border-radius:8px;margin:2px 0;padding-left:6px;padding-right:4px;">
                  <div class="pos-row" style="border-bottom:none;">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <span>💵 ${CV.esc(p.name)}</span>
                        <span class="badge badge-emerald" style="font-size:10px;padding:1px 6px;">券商交割現金</span>
                      </div>
                      <div class="small-muted">${CV.esc(p.broker || "嘉信(個股)")}・${p.currency} ${CV.fmt(Number(p.shares || 0))}（併入美股總資產・不隨股價覆寫）</div>
                    </div>
                    <div style="text-align:right;flex-shrink:0;">
                      <div style="font-weight:800;font-size:13.5px;color:${twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(twd)}</div>
                      <div class="small-muted">${p.currency} ${CV.fmt(nat)}</div>
                    </div>
                    <button type="button" class="del-btn" data-ep-edit="${p.id}" title="修改美元現金餘額">✏️</button>
                  </div>
                </div>`;
            }

            const isFutRow = p.market === "FUTURES";
            const futIncludeMargin = isFutRow && p.id === firstFuturesId;
            const dispTwd = futIncludeMargin ? (t.futuresMargin + twd) : twd;
            const dispSubHtml = is3p
              ? "僅供代管對帳"
              : (p.currency !== "TWD"
                ? `${p.currency} ${CV.fmt(nat)}`
                : (futIncludeMargin
                  ? `保證金 ${CV.fmt(t.futuresMargin)} ${twd >= 0 ? "+" : "−"} 損益 ${CV.fmt(Math.abs(twd))}`
                  : (isFutRow ? `浮動損益 ${twd >= 0 ? "+" : ""}${CV.fmt(twd)}` : "")));

            return `
              <div style="border-bottom:1px solid var(--border);padding:2px 0;${is3p ? "opacity:0.78;border-left:3px solid var(--gold);padding-left:7px;" : ""}">
                <div class="pos-row" style="border-bottom:none;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <span>${CV.esc(p.name)}</span>
                      <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${CV.esc(p.symbol)}</span>
                      ${is3p ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">🏷️ 代買・不計入資產</span>` : ""}
                      ${p.manual_price && !is3p ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">🔒 手動價</span>` : ""}
                      ${p.market === "BOND" && !p.manual_price && p.meta && (p.meta.quote_source === "ust_daily_curve" || p.meta.quote_source === "yahoo_yield_curve") ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">📈 曲線估值${p.meta.curve_ytm ? ` ${(Number(p.meta.curve_ytm) * 100).toFixed(2)}%` : ""}</span>` : ""}
                      ${openIrr !== null ? `<span class="badge ${openIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10px;padding:1px 5px;">IRR ${fmtPct(openIrr, 1)}</span>` : ""}
                    </div>
                    <div class="small-muted">${CV.esc(p.broker)}・${p.market === "BOND" ? `面額 ${p.currency} ${CV.fmt(p.shares)} × 淨價報價 ${bondDisplayQuote(p.last_price)}（淨價 ${p.currency} ${CV.fmt(Number(p.shares) * bondQuoteFactor(p.last_price))}）${p.manual_price && p.meta && Number(p.meta.curve_price) > 0 ? `・曲線參考 ${bondDisplayQuote(p.meta.curve_price)}` : ""}` : `${p.shares} ${p.market === "FUTURES" ? "口" : "股"} × ${p.currency} ${p.last_price}${chg !== undefined ? ` (<span style="color:${chg >= 0 ? "var(--emerald)" : "var(--rose)"};">${chg >= 0 ? "+" : ""}${chg}%</span>)` : ""}`}</div>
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
                    <div style="font-weight:800;font-size:13.5px;color:${dispTwd < 0 ? "var(--rose)" : (is3p ? "var(--muted)" : "var(--ink)")};">NT$ ${CV.fmt(dispTwd)}</div>
                    <div class="small-muted">${dispSubHtml}</div>
                  </div>
                  <button type="button" class="del-btn" data-ep-edit="${p.id}">✏️</button>
                </div>
                ${drawerHtml}
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">${(posSearchQ || posMarketFilter !== "all") ? `找不到符合「${CV.esc(posSearchQ || MARKET_LABELS[posMarketFilter] || "")}」的部位（可取消「僅顯示庫存」或點上方「🔄 同步交易」）。` : "尚無持股資料。請至底部「⚙️ 設定」匯入歷史總表！"}</div>`}
          </div>` : ""}
        </div>
        ${(() => {
          const openOpts = W.transactions
            .filter(tx => tx.tx_type === "option" && isTxOpen(tx))
            .sort((a, b) => String((a.meta && a.meta.exp_date) || a.tx_date || "").localeCompare(String((b.meta && b.meta.exp_date) || b.tx_date || "")));
          if (!openOpts.length) return "";
          const optPacks = openOpts.map(tx => ({ tx, m: calcTxMetrics(tx) }));
          const sumPrem = optPacks.reduce((s, x) => s + (x.m.optInfo ? x.m.optInfo.premium : 0), 0);
          const sumOpenVal = optPacks.reduce((s, x) => s + (x.m.optInfo ? x.m.optInfo.openVal : 0), 0);
          const sumOptPnl = optPacks.reduce((s, x) => s + (x.m.pnlNative || 0), 0);
          const optFx = fxRate("USD");
          return `
            <div class="card" style="padding:11px 13px;">
              <button type="button" class="fold-hdr-btn" data-pos-fold="posOptions">
                <span style="font-size:13.5px;font-weight:800;">⚡ 未平倉選擇權（${openOpts.length} 筆）</span>
                <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  <span style="font-size:12px;font-weight:800;color:${sumOptPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumOptPnl >= 0 ? "+" : ""}USD ${CV.fmt(sumOptPnl)}</span>
                  <span style="color:var(--muted);font-size:12px;">${foldPref.posOptions ? "▴" : "▾"}</span>
                </span>
              </button>
              ${foldPref.posOptions ? `
                <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
                  <div class="roi-grid" style="margin-bottom:8px;">
                    <div class="roi-box"><small>💰 權利金合計</small><b style="color:${sumPrem >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumPrem >= 0 ? "+" : ""}$${CV.fmt(sumPrem)}</b></div>
                    <div class="roi-box"><small>📉 未平倉價值(反向)</small><b style="color:${sumOpenVal >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumOpenVal >= 0 ? "+" : ""}$${CV.fmt(sumOpenVal)}</b></div>
                    <div class="roi-box"><small>📊 未實現損益</small><b style="color:${sumOptPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumOptPnl >= 0 ? "+" : ""}$${CV.fmt(sumOptPnl)}</b><small>≈ NT$${CV.fmt(sumOptPnl * optFx)}</small></div>
                  </div>
                  ${optPacks.map(({ tx, m }) => {
                    const oi = m.optInfo || {};
                    const posMatch = W.positions.find(p => normSym(p.symbol) === normSym(tx.symbol));
                    const underPx = posMatch && Number(posMatch.last_price) > 0 ? Number(posMatch.last_price) : 0;
                    return `
                      <div class="pos-row">
                        <div style="min-width:0;flex:1;">
                          <div style="font-weight:800;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                            <span>${CV.esc(tx.symbol)}</span>
                            <span class="badge ${oi.side === "sell" ? "badge-gold" : "badge-primary"}" style="font-size:10px;padding:1px 6px;">${oi.side} ${oi.optType}${oi.strike ? ` $${oi.strike}` : ""}</span>
                            <span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">${tx.shares} 口</span>
                            ${tx.meta && tx.meta.rolled_from ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">🔄 轉倉#${tx.meta.roll_count || 1}</span>` : ""}
                            ${tx.meta && tx.meta.manual_price ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">🔒 手動價</span>` : (tx.meta && tx.meta.quote_source ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">📈 ${tx.meta.quote_source === "cboe_delayed" ? "Cboe延遲" : "Yahoo"}</span>` : "")}
                          </div>
                          <div class="small-muted">開倉 ${CV.esc(tx.tx_date)}${oi.expDate ? `・到期 ${CV.esc(oi.expDate)}` : ""}${underPx > 0 ? `・標的現價 $${CV.fmt(underPx)}` : ""}${tx.meta && (tx.meta.quote_bid > 0 || tx.meta.quote_ask > 0) ? `・Bid ${tx.meta.quote_bid}/Ask ${tx.meta.quote_ask}` : ""}・${CV.esc(tx.broker || "嘉信")}</div>
                          <div style="font-size:11px;color:var(--muted);margin-top:1px;">
                            賣價 $${oi.sellPrice}／買價 $${oi.buyPrice}・權利金 <b style="color:var(--ink);">${oi.premium >= 0 ? "+" : ""}$${CV.fmt(oi.premium)}</b>・未平倉 <b style="color:${oi.openVal >= 0 ? "var(--emerald)" : "var(--rose)"};">${oi.openVal >= 0 ? "+" : ""}$${CV.fmt(oi.openVal)}</b>
                          </div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;font-size:13px;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}USD ${CV.fmt(m.pnlNative)}</div>
                          <div class="small-muted">≈ NT$ ${CV.fmt(m.pnlTwd)}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                          <button type="button" class="mini-btn" data-opt-roll="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="轉倉 Roll Position">🔄</button>
                          <button type="button" class="del-btn" data-tx-clone="${tx.id}" title="一鍵複製新增">📋</button>
                          <button type="button" class="del-btn" data-tx-edit="${tx.id}" title="編輯／平倉">✏️</button>
                        </div>
                      </div>`;
                  }).join("")}
                </div>` : ""}
            </div>`;
        })()}
        ${(() => {
          const etfTargets = W.transactions
            .filter(x => x.tx_type === "etf_target")
            .sort((a, b) => (Number((a.meta && a.meta.priority) || 99) - Number((b.meta && b.meta.priority) || 99)) || String(a.symbol || "").localeCompare(String(b.symbol || "")));
          const fxUsd = fxRate("USD");
          const rows = etfTargets.map(tx => {
            const sym = String(tx.symbol || "").toUpperCase();
            const pos = W.positions.find(p => String(p.symbol || "").toUpperCase() === sym && p.market !== "OPTION");
            const curSh = pos ? Number(pos.shares || 0) : 0;
            const px = (pos && Number(pos.last_price) > 0) ? Number(pos.last_price) : (Number(tx.price) || 0);
            const tgtSh = Number(tx.shares || 0);
            const gapSh = Math.max(0, tgtSh - curSh);
            const gapUsd = gapSh * px;
            const pct = tgtSh > 0 ? Math.min(100, Math.round((curSh / tgtSh) * 100)) : 0;
            const prio = Number((tx.meta && tx.meta.priority) || 9);
            const theme = (tx.meta && tx.meta.theme) || tx.name || "";
            return { tx, sym, curSh, tgtSh, gapSh, px, gapUsd, pct, prio, theme };
          });
          const totGapUsd = rows.reduce((s, r) => s + r.gapUsd, 0);
          const totGapTwd = Math.round(totGapUsd * fxUsd);
          const doneCnt = rows.filter(r => r.tgtSh > 0 && r.curSh >= r.tgtSh).length;
          return `
            <div class="card" style="padding:11px 13px;border-left:4px solid var(--primary);">
              <button type="button" data-pos-fold="posEtfTarget" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
                <span style="font-size:13.5px;font-weight:800;">🎯 ETF 目標配置與加碼雷達（${doneCnt}/${rows.length} 達標）</span>
                <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  ${totGapUsd > 0 ? `<span class="badge badge-primary" style="font-size:10.5px;">缺口 USD ${CV.fmt(Math.round(totGapUsd))}</span>` : `<span class="badge badge-emerald" style="font-size:10.5px;">全數達標</span>`}
                  <span style="color:var(--muted);font-size:12px;">${foldPref.posEtfTarget ? "▴" : "▾"}</span>
                </span>
              </button>
              ${foldPref.posEtfTarget ? `
                <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                    <span class="small-muted">依優先順序追蹤加碼進度${totGapTwd > 0 ? `｜總缺口約 <b>NT$ ${CV.fmt(totGapTwd)}</b>` : ""}</span>
                    <button type="button" id="openAddEtfTgtBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">➕ 新增目標</button>
                  </div>
                  ${rows.length ? rows.map(r => {
                    const pColor = r.prio <= 2 ? "badge-rose" : (r.prio <= 4 ? "badge-gold" : "badge-primary");
                    const barColor = r.pct >= 100 ? "var(--emerald)" : (r.prio <= 2 ? "var(--primary)" : "var(--gold)");
                    return `
                      <div style="padding:8px 0;border-bottom:1px solid var(--border);">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;">
                            <span class="badge ${pColor}" style="font-size:10px;padding:1px 6px;">P${r.prio}</span>
                            <b style="font-size:13.5px;">${CV.esc(r.sym)}</b>
                            ${r.theme ? `<span class="small-muted" style="font-size:11.5px;">${CV.esc(r.theme)}</span>` : ""}
                          </div>
                          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                            <span style="font-size:12px;font-weight:800;color:${r.pct >= 100 ? "var(--emerald)" : "var(--ink)"};">${CV.fmt(r.curSh)} / ${CV.fmt(r.tgtSh)} 股 (${r.pct}%)</span>
                            <button type="button" class="del-btn" data-etf-edit="${r.tx.id}" title="編輯目標">✏️</button>
                          </div>
                        </div>
                        <div style="height:6px;border-radius:999px;background:var(--surface-2);overflow:hidden;margin:5px 0 4px;">
                          <div style="height:100%;width:${r.pct}%;background:${barColor};border-radius:999px;"></div>
                        </div>
                        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);">
                          <span>${r.px > 0 ? `參考價 USD ${CV.fmt(r.px)}` : "尚無報價（可編輯填入）"}</span>
                          <span>${r.gapSh > 0
                            ? `還差 <b style="color:var(--ink);">${CV.fmt(r.gapSh)} 股</b>${r.gapUsd > 0 ? `（USD ${CV.fmt(Math.round(r.gapUsd))} ≈ NT$${CV.fmt(Math.round(r.gapUsd * fxUsd))}）` : ""}`
                            : `<b style="color:var(--emerald);">✅ 已達目標股數</b>`}</span>
                        </div>
                      </div>`;
                  }).join("") : `<div class="small-muted" style="text-align:center;padding:10px;">尚未設定 ETF 目標，點上方「➕ 新增目標」開始建立。</div>`}
                </div>` : ""}
            </div>`;
        })()}`;
    } else if (assetsSub === "accounts") {
      const renderAcctRow = a => {
        const effLoan = (a.acct_type === "mortgage" || a.acct_type === "loan")
          ? getEffectiveLoanInfo(a, t.ym, t.nextYm)
          : null;
        const displayBal = effLoan ? effLoan.effectiveBal : getAccountAssetBalance(a);
        const twd = displayBal * fxRate(a.currency);
        const m = a.meta || {};
        if (editingAcctId === a.id) {
          const isLoanAcct = a.acct_type === "mortgage" || a.acct_type === "loan";
          const isCdAcct = a.acct_type === "twd_cd" || a.acct_type === "fx_cd";
          const isFxCdAcct = a.acct_type === "fx_cd";
          const editBalVal = isLoanAcct && effLoan ? effLoan.actualBal : a.balance;
          const curCdFx = isFxCdAcct ? (Number(m.fx_rate) || (Number(m.orig_cost_twd) > 0 && Number(a.balance) > 0 ? Number((Number(m.orig_cost_twd) / Number(a.balance)).toFixed(4)) : fxRate(a.currency))) : 1;
          return `
            <div class="inline-edit" style="margin-bottom:8px;">
              <div class="form-2">
                <div><label class="lbl">名稱</label><input id="eaName" class="inp" type="text" value="${CV.esc(a.name)}" /></div>
                <div><label class="lbl">${isLoanAcct ? `實際剩餘本金 (${t.ym}還款後)` : `餘額 (${a.currency})`}</label><input id="eaBal" class="inp" type="number" step="any" value="${editBalVal}" /></div>
              </div>
              <div class="form-2">
                <div><label class="lbl">機構</label><input id="eaInst" class="inp" type="text" value="${CV.esc(a.institution || "")}" /></div>
                <div><label class="lbl">年利率 (例: 0.0218)</label><input id="eaRate" class="inp" type="number" step="0.0001" value="${a.rate || 0}" /></div>
              </div>
              ${a.acct_type === "cash" ? `
                <div class="form-2" style="margin-top:6px;">
                  <div><label class="lbl">高利額度上限 (TWD，0=無上限)</label><input id="eaCap" class="inp" type="number" step="1000" value="${Number(m.cap) || 0}" /></div>
                  <div><label class="lbl">發息日 (例: 21號 / 月底)</label><input id="eaIntDay" class="inp" type="text" value="${CV.esc(m.interest_day || "")}" /></div>
                </div>` : ""}
              ${isCdAcct ? `
                <div class="form-2" style="margin-top:6px;">
                  <div><label class="lbl">起息日</label><input id="eaStartDate" class="inp" type="date" value="${CV.esc(m.start_date || "")}" /></div>
                  <div><label class="lbl">到期日</label><input id="eaMatDate" class="inp" type="date" value="${CV.esc(m.maturity_date || "")}" /></div>
                </div>
                <div class="form-2" style="margin-top:6px;">
                  <div><label class="lbl">預估到期息 (${a.currency})</label><input id="eaExpInt" class="inp" type="number" step="any" value="${Number(m.expected_interest) || 0}" /></div>
                  ${isFxCdAcct ? `<div><label class="lbl">進場匯率</label><input id="eaFxRate" class="inp" type="number" step="0.0001" value="${curCdFx}" /></div>` : `<div></div>`}
                </div>
                ${isFxCdAcct ? `
                <div style="margin-top:6px;">
                  <label class="lbl">原台幣成本 (NT$，留空自動＝本金×進場匯率)</label>
                  <input id="eaOrigTwd" class="inp" type="number" step="1" value="${Number(m.orig_cost_twd) || Math.round(Number(a.balance || 0) * curCdFx)}" />
                </div>` : ""}` : ""}
              <div class="row-btns">
                <button type="button" class="primary-btn" style="flex:1;" data-ea-save="${a.id}">💾 儲存</button>
                ${isCdAcct ? `<button type="button" class="mini-btn" style="color:var(--primary);" data-cd-roll-acct="${a.id}">🔄 轉期</button>` : ""}
                <button type="button" class="ghost-btn" data-ea-cancel>取消</button>
                <button type="button" class="mini-btn" style="color:var(--rose);" data-ea-del="${a.id}">刪除</button>
              </div>
            </div>`;
        }

        let subLine = `${CV.esc(a.institution || "")}`;
        if (a.rate > 0) subLine += `${subLine ? "・" : ""}利率 ${(a.rate * 100).toFixed(2)}%`;
        if (a.currency !== "TWD") subLine += `・${a.currency} ${CV.fmt(a.balance)}`;
        let extraHtml = "";

        if (a.acct_type === "cash") {
          const cap = Number(m.cap) || 0;
          const intDay = m.interest_day || "";
          const bal = Number(a.balance) || 0;
          const effBal = cap > 0 ? Math.min(bal, cap) : bal;
          const estMoInt = (a.rate > 0 && effBal > 0) ? Math.round((effBal * a.rate / 12) * fxRate(a.currency)) : 0;
          const headroom = cap > 0 ? Math.max(0, cap - bal) : null;
          if (intDay) subLine += `${subLine ? "・" : ""}發息 ${CV.esc(intDay)}`;
          if (cap > 0 || estMoInt > 0) {
            const capPct = cap > 0 ? Math.min(100, Math.round((bal / cap) * 100)) : 0;
            extraHtml = `
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-top:3px;">
                ${cap > 0 ? (headroom > 0
                  ? `<span class="badge badge-emerald" style="font-size:10px;padding:1px 6px;">高利尚可存 NT$${CV.fmt(Math.round(headroom))}（上限 ${CV.fmt(Math.round(cap / 10000))}萬・${capPct}%）</span>`
                  : `<span class="badge badge-gold" style="font-size:10px;padding:1px 6px;">高利已滿額（上限 ${CV.fmt(Math.round(cap / 10000))}萬）</span>`)
                  : ""}
                ${estMoInt > 0 ? `<span class="small-muted" style="font-size:10.5px;">月息 ≈ <b style="color:var(--emerald);">NT$${CV.fmt(estMoInt)}</b></span>` : ""}
              </div>`;
          }
        } else if (a.acct_type === "twd_cd") {
          const dLeft = m.maturity_date ? daysBetween(today, m.maturity_date) : null;
          subLine = `${m.start_date || ""} → ${m.maturity_date || ""}・利率 ${(a.rate * 100).toFixed(2)}%${m.expected_interest ? `・預估息 NT$${CV.fmt(m.expected_interest)}` : ""}${dLeft !== null ? ` (${dLeft >= 0 ? `剩${dLeft}天` : "已到期"})` : ""}`;
        } else if (a.acct_type === "fx_cd") {
          const dLeft = m.maturity_date ? daysBetween(today, m.maturity_date) : null;
          const origTwd = Number(m.orig_cost_twd) || (Number(m.fx_rate) > 0 ? Math.round(Number(a.balance || 0) * Number(m.fx_rate)) : 0);
          const expIntNat = Number(m.expected_interest) || 0;
          const liveTwd = (Number(a.balance) + expIntNat) * fxRate(a.currency);
          const fxPnl = origTwd > 0 ? liveTwd - origTwd : 0;
          const fxEndDt = (m.maturity_date && m.start_date && daysBetween(m.start_date, m.maturity_date) >= 1) ? m.maturity_date : today;
          const fxIrr = origTwd > 0 && m.start_date ? computeXirr([{ date: m.start_date, amount: -origTwd }, { date: fxEndDt, amount: liveTwd }]) : null;
          const entryFxDisp = Number(m.fx_rate) > 0 ? Number(m.fx_rate) : (origTwd > 0 && Number(a.balance) > 0 ? Number((origTwd / Number(a.balance)).toFixed(4)) : 0);
          subLine = `${m.start_date || ""} → ${m.maturity_date || ""}・本金 ${a.currency} ${CV.fmt(a.balance)}・利率 ${(a.rate * 100).toFixed(2)}%${dLeft !== null ? ` (${dLeft >= 0 ? `剩${dLeft}天` : "已到期"})` : ""}`;
          if (origTwd > 0) {
            extraHtml = `<div style="font-size:11px;margin-top:2px;color:${fxPnl >= 0 ? "var(--emerald)" : "var(--rose)"};font-weight:700;">${entryFxDisp ? `匯率 ${entryFxDisp}・` : ""}原台幣成本 NT$${CV.fmt(origTwd)}・到期預估含息匯損益 ${fxPnl >= 0 ? "+" : ""}NT$${CV.fmt(fxPnl)}${fxIrr !== null ? `・台幣XIRR ${fmtPct(fxIrr, 1)}` : ""}</div>`;
          }
        } else if (a.acct_type === "insurance") {
          const insInfo = calcInsuranceInterpolatedValue(a, today);
          const liveInsVal = (insInfo && insInfo.value > 0) ? insInfo.value : (Number(a.balance) || 0);
          const cfsNat = calcInsuranceCashflows(m, a.currency, today, liveInsVal, false);
          const cfsTwd = calcInsuranceCashflows(m, a.currency, today, liveInsVal, true);
          const natIrr = computeXirr(cfsNat) ?? (Number(m.latest_irr) || null);
          const twdIrr = a.currency !== "TWD" ? computeXirr(cfsTwd) : natIrr;
          const totalPaid = Number(m.total_paid) || 0;
          const sched = Array.isArray(m.schedule) ? m.schedule : [];
          subLine = `投保 ${m.buy_date || ""}・總繳本金 ${a.currency} ${CV.fmt(totalPaid || liveInsVal)}${m.paid_years > 1 ? ` (${m.paid_years}年期)` : ""}・今日解約金 ${a.currency} ${fmtUsd2(liveInsVal)}`;
          const interpNote = (insInfo && insInfo.interpolated && insInfo.prevRow && insInfo.nextRow)
            ? `<div class="small-muted" style="font-size:10.5px;margin-top:3px;">📈 依 ${insInfo.prevRow.date} (${CV.fmt(insInfo.prevRow.value)}) → ${insInfo.nextRow.date} (${CV.fmt(insInfo.nextRow.value)}) 內插今日（+${insInfo.elapsedDays}/${insInfo.totalDays}天）</div>`
            : "";
          extraHtml = `
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:3px;">
              ${natIrr !== null ? `<span class="badge ${natIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10px;padding:1px 6px;">${a.currency} IRR ${fmtPct(natIrr, 2)}</span>` : ""}
              ${a.currency !== "TWD" && twdIrr !== null ? `<span class="badge ${twdIrr >= 0 ? "badge-primary" : "badge-rose"}" style="font-size:10px;padding:1px 6px;">台幣實質IRR ${fmtPct(twdIrr, 2)}</span>` : ""}
            </div>
            ${interpNote}
            ${sched.length ? `
              <details style="margin-top:6px;background:var(--surface-soft);padding:6px 8px;border-radius:9px;">
                <summary style="font-size:11.5px;color:var(--primary);">📊 逐年解約金＆IRR明細表（共 ${sched.length} 年）</summary>
                <div style="overflow-x:auto;">
                  <table class="ins-tbl">
                    <thead><tr><th>年度</th><th>解約金(${a.currency})</th><th>約合台幣</th><th>宣告利率</th><th>${a.currency === "TWD" ? "IRR" : "原幣/台幣IRR"}</th></tr></thead>
                    <tbody>
                      ${sched.map(row => {
                        const isCur = (insInfo && insInfo.prevRow && row.date === insInfo.prevRow.date) || (row.date && row.date.slice(0, 4) === today.slice(0, 4));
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
            const curDiff = effLoan && effLoan.curBkPrin > 0 && effLoan.curSchedPrin > 0 ? (effLoan.curBkPrin - effLoan.curSchedPrin) : 0;
            extraHtml = `
              ${effLoan && effLoan.baseYm ? `
                <div style="font-size:11px;margin-top:2px;color:var(--ink);font-weight:700;">
                  🏦 實際剩餘本金 NT$${CV.fmt(effLoan.actualBal)}
                  ${effLoan.extraPrinCum > 0 ? `<span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;margin-left:3px;">✨ 抵利累計多還 +NT$${CV.fmt(effLoan.extraPrinCum)}</span>` : ""}
                </div>` : ""}
              ${effLoan && effLoan.curBkPrin > 0
                ? `<div style="font-size:11px;margin-top:2px;color:var(--emerald);font-weight:700;">✅ ${curYm} 記帳實還本金 NT$${CV.fmt(effLoan.curBkPrin)}${curDiff !== 0 ? `（原攤還表 NT$${CV.fmt(effLoan.curSchedPrin)}，${curDiff > 0 ? `抵利多還 +NT$${CV.fmt(curDiff)}` : `少還 NT$${CV.fmt(Math.abs(curDiff))}`}）` : "（與攤還表一致）"}</div>`
                : (curRow ? `<div style="font-size:11px;margin-top:2px;color:var(--primary);font-weight:700;">📅 ${curYm}（第 ${curRow.period} 期預估）：還本 NT$${CV.fmt(curRow.principal)} ＋ 利息 NT$${CV.fmt(curRow.interest)} ＝ NT$${CV.fmt(curRow.payment)}</div>` : "")}
              ${effLoan && effLoan.note ? `<div style="font-size:11px;margin-top:2px;color:${effLoan.deductedPrin > 0 ? "var(--primary)" : "var(--muted)"};font-weight:700;">🛡️ ${effLoan.note}</div>` : ""}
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
        const isFutMarginRow = isFuturesMarginAcct(a);
        return `
          <div style="border-bottom:1px solid var(--border);padding:7px 0;">
            <div class="pos-row" style="border-bottom:none;padding:0;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                  <span>${isFutMarginRow ? "📉 " : ""}${CV.esc(a.name)}</span>
                  ${isFutMarginRow ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">併入期貨權益</span>` : ""}
                  ${isCdRow && Number(m.roll_count) > 0 ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">🔄 轉期#${m.roll_count}</span>` : ""}
                </div>
                <div class="small-muted">${subLine}${isFutMarginRow ? `${subLine ? "・" : ""}投資部位期貨自動加計浮動損益` : ""}</div>
              </div>
              <div style="font-weight:800;font-size:13.5px;color:${DEBT_TYPES.has(a.acct_type) ? "var(--rose)" : "var(--ink)"};flex-shrink:0;">NT$ ${CV.fmt(twd)}</div>
              ${isCdRow ? `<button type="button" class="mini-btn" data-cd-roll-acct="${a.id}" style="padding:3px 7px;font-size:11px;color:var(--primary);" title="定存一鍵轉期：結算本期損益並開立新一期">🔄轉期</button>` : ""}
              ${isCdRow ? `<button type="button" class="mini-btn" data-cd-settle="${a.id}" style="padding:3px 7px;font-size:11px;color:var(--emerald);" title="標記到期並同步平倉交易明細">✅結清</button>` : ""}
              <button type="button" class="del-btn" data-ea-edit="${a.id}">✏️</button>
            </div>
            ${extraHtml}
          </div>`;
      };

      const firstCsCashId = (W.positions.find(p => isCsBrokerCashPos(p)) || {}).id || "";
      const brokerCashDisplayName = p => (isCsBrokerCashPos(p) && p.id === firstCsCashId) ? "帳戶（嘉信）美元現金" : p.name;
      const renderBrokerCashRow = p => {
        const isJointCs = isCsBrokerCashPos(p) && p.id === firstCsCashId;
        const dispName = brokerCashDisplayName(p);
        const rawUsd = Number(p.shares || 0);
        const momDeduct = isJointCs ? t.momCashUsd : 0;
        const netUsd = Number((rawUsd - momDeduct).toFixed(2));
        const twd = netUsd * fxRate(p.currency);
        if (editingPosId === p.id) {
          return `
            <div class="inline-edit" style="margin:6px 0;">
              <div style="font-weight:800;font-size:13px;margin-bottom:6px;">💵 編輯券商交割現金：${CV.esc(dispName)}</div>
              <div class="form-2">
                <div><label class="lbl">${isJointCs ? `嘉信聯名美元現金總額 (${CV.esc(p.currency)})` : `美元現金餘額 (${CV.esc(p.currency)})`}</label><input id="epShares" class="inp" type="number" step="0.01" value="${p.shares}" data-mom-cash-deduct="${momDeduct}" /></div>
                <div><label class="lbl">券商歸屬</label><input id="epQsym" class="inp" type="text" value="${CV.esc(p.broker || "嘉信(個股)")}" /></div>
              </div>
              <input id="epPrice" type="hidden" value="1" />
              <input id="epCost" type="hidden" value="1" />
              <input id="epManual" type="checkbox" checked style="display:none;" />
              ${isJointCs ? `
                <div id="epCsNetPreview" style="background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:8px;padding:6px 9px;font-size:11.5px;margin-bottom:7px;">
                  🧮 聯名總額 USD ${fmtUsd2(rawUsd)} − 帳戶（嘉信媽媽） USD ${fmtUsd2(momDeduct)} ＝ <b style="color:${netUsd < 0 ? "var(--rose)" : "var(--emerald)"};">個人實質嘉信現金 USD ${fmtUsd2(netUsd)}</b>
                </div>` : ""}
              <div class="small-muted" style="font-size:11px;margin-bottom:7px;">${isJointCs ? "輸入嘉信聯名美元現金總額，系統會自動扣除「帳戶（嘉信媽媽）美元現金」。" : "自動併入「美股總資產 (USD)」與總淨資產，賣股／領配息留在券商的現金直接更新此餘額即可。"}</div>
              <div class="row-btns">
                <button type="button" class="primary-btn" style="flex:1;" data-ep-save="${p.id}">💾 儲存餘額</button>
                <button type="button" class="ghost-btn" data-ep-cancel>取消</button>
              </div>
            </div>`;
        }
        return `
          <div style="border-bottom:1px solid var(--border);padding:7px 0;">
            <div class="pos-row" style="border-bottom:none;padding:0;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <span>💵 ${CV.esc(dispName)}</span>
                  <span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">${isJointCs ? "聯名・個人淨額" : "券商交割現金"}</span>
                </div>
                <div class="small-muted">${isJointCs && momDeduct > 0
                  ? `${CV.esc(p.broker || "嘉信(個股)")}・聯名 USD ${fmtUsd2(rawUsd)} − 帳戶（嘉信媽媽） USD ${fmtUsd2(momDeduct)}`
                  : `${CV.esc(p.broker || "嘉信(個股)")}・${p.currency} ${fmtUsd2(rawUsd)}（併入美股資產${isJointCs ? "・自動扣媽媽現金" : ""}）`}</div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <div style="font-weight:800;font-size:13.5px;color:${twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(twd)}</div>
                <div class="small-muted">${p.currency} ${fmtUsd2(netUsd)}</div>
              </div>
              <button type="button" class="del-btn" data-ep-edit="${p.id}" title="修改美元現金餘額">✏️</button>
            </div>
          </div>`;
      };

      const staleCdIds = findStaleCdAccountIds();
      const acctQ = acctSearchQ.trim().toLowerCase();
      const groupsHtml = ACCT_GROUPS.map(g => {
        if (g.isBrokerGroup) {
          const allBrokerCash = W.positions.filter(p => isBrokerCashPos(p));
          const allMarginAccts = W.accounts.filter(a => isFuturesMarginAcct(a) && !staleCdIds.has(a.id));
          const brokerCashItems = allBrokerCash.filter(p => !acctQ || `${brokerCashDisplayName(p)} ${p.name || ""} ${p.broker || ""} ${p.currency || ""} 券商帳戶 美股現金 美元現金`.toLowerCase().includes(acctQ));
          const otherBrokerCashItems = brokerCashItems.filter(p => !isCsBrokerCashPos(p));
          const csBrokerCashItems = brokerCashItems.filter(p => isCsBrokerCashPos(p));
          const marginItems = allMarginAccts.filter(a => !acctQ || `${a.name || ""} ${a.institution || ""} ${a.currency || ""} 券商帳戶 期貨保證金`.toLowerCase().includes(acctQ));
          const showMomAdvance = !acctQ || `帳戶（嘉信）美元代墊 媽媽嘉信代墊款應收schwab cs 券商帳戶 usd`.includes(acctQ);
          const showMomCash = !acctQ || `帳戶（嘉信媽媽）美元現金 嘉信媽媽帳戶美元現金配息代管schwab cs 券商帳戶 usd`.includes(acctQ);
          const totalCount = allBrokerCash.length + allMarginAccts.length + 2;
          const matchedCount = brokerCashItems.length + marginItems.length + (showMomAdvance ? 1 : 0) + (showMomCash ? 1 : 0);
          if (acctQ && !matchedCount) return "";
          const personalBrokerCashTwd = allBrokerCash.reduce((s, p) => {
            const isJointCs = isCsBrokerCashPos(p) && p.id === firstCsCashId;
            const netUsd = Number(p.shares || 0) - (isJointCs ? t.momCashUsd : 0);
            return s + netUsd * fxRate(p.currency);
          }, 0);
          const grpSum = personalBrokerCashTwd + t.momOwedTwd + allMarginAccts.reduce((s, a) => s + getAccountAssetBalance(a) * fxRate(a.currency), 0);
          const isOpen = acctQ ? true : !!acctGroupOpen[g.id];
          const momAdvHtml = showMomAdvance ? `
            <div style="border-bottom:1px solid var(--border);padding:7px 0;">
              <div class="pos-row" style="border-bottom:none;padding:0;">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <span>🤝 帳戶（嘉信）美元代墊</span>
                    <span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">併入美股資產</span>
                  </div>
                  <div class="small-muted">${t.momOwedUsd > 0 ? `媽媽嘉信對帳・${t.momCfCount} 筆現金流（尚欠我 USD ${fmtUsd2(t.momOwedUsd)}）` : `已全數抵扣結清（超額配息已歸入下方嘉信媽媽帳戶）`}</div>
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div style="font-weight:800;font-size:13.5px;color:var(--ink);">NT$ ${CV.fmt(t.momOwedTwd)}</div>
                  <div class="small-muted">USD ${fmtUsd2(t.momOwedUsd)}</div>
                </div>
                <button type="button" class="del-btn" data-open-mom-cf title="編輯媽媽嘉信現金流">✏️</button>
              </div>
            </div>` : "";
          const momCashHtml = showMomCash ? `
            <div style="border-bottom:1px solid var(--border);padding:7px 0;opacity:0.88;border-left:3px solid var(--gold);padding-left:7px;margin:2px 0;border-radius:4px;background:color-mix(in srgb,var(--gold) 5%,transparent);">
              <div class="pos-row" style="border-bottom:none;padding:0;">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <span>👩 帳戶（嘉信媽媽）美元現金</span>
                    <span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">🏷️ 代管・不計入個人</span>
                  </div>
                  <div class="small-muted">${t.momCashUsd > 0 ? `媽媽債息／入帳超額結餘（已自帳戶（嘉信）美元現金自動扣除）` : `代墊款尚待抵扣 USD ${fmtUsd2(t.momOwedUsd)}，超額配息將自動歸入此帳戶`}</div>
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div style="font-weight:800;font-size:13.5px;color:var(--muted);">NT$ ${CV.fmt(t.momCashTwd)}</div>
                  <div class="small-muted">USD ${fmtUsd2(t.momCashUsd)}</div>
                </div>
                <button type="button" class="del-btn" data-open-mom-cf title="編輯媽媽嘉信現金流">✏️</button>
              </div>
            </div>` : "";
          return `
            <div class="acct-grp">
              <button type="button" class="acct-grp-hd" data-agrp-toggle="${g.id}">
                <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                  <span style="font-size:15px;">${g.icon}</span>
                  <span style="font-weight:800;font-size:13.5px;">${g.title}</span>
                  <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${totalCount}</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                  <b style="font-size:13.5px;color:${grpSum < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(grpSum)}</b>
                  <span style="color:var(--muted);font-size:12px;">${isOpen ? "▴" : "▾"}</span>
                </div>
              </button>
              ${isOpen ? `
                <div class="acct-grp-bd">
                  <div class="small-muted" style="font-size:11px;padding:4px 0 6px;">美股交割現金、美元代墊與期貨保證金統一於此編輯；帳戶（嘉信媽媽）不計入個人總資產，並自動自嘉信聯名現金扣除。</div>
                  ${marginItems.map(renderAcctRow).join("")}
                  ${otherBrokerCashItems.map(renderBrokerCashRow).join("")}
                  ${csBrokerCashItems.map(renderBrokerCashRow).join("")}
                  ${momAdvHtml}
                  ${momCashHtml}
                </div>` : ""}
            </div>`;
        }

        const allItems = W.accounts.filter(a => g.types.includes(a.acct_type) && !staleCdIds.has(a.id) && !isFuturesMarginAcct(a));
        let hiddenZeroCnt = 0;
        const items = allItems.filter(a => {
          if (g.id === "cash" && acctHideZeroCash && Number(a.balance || 0) === 0 && !acctQ) { hiddenZeroCnt++; return false; }
          if (acctQ && !`${a.name || ""} ${a.institution || ""} ${a.currency || ""} ${g.title || ""}`.toLowerCase().includes(acctQ)) return false;
          return true;
        });
        if (acctQ && !items.length) return "";
        let grpSum = allItems.reduce((s, a) => {
          const bal = (a.acct_type === "mortgage" || a.acct_type === "loan")
            ? getEffectiveLoanInfo(a, t.ym, t.nextYm).effectiveBal
            : getAccountAssetBalance(a);
          return s + bal * fxRate(a.currency);
        }, 0);
        if (g.id === "debt") grpSum += t.unpaidBills;
        const isOpen = acctQ ? true : !!acctGroupOpen[g.id];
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
                ${g.id === "cash" ? (() => {
                  const totMoInt = allItems.reduce((s, a) => {
                    const cap = Number((a.meta && a.meta.cap) || 0);
                    const bal = Number(a.balance || 0);
                    const eff = cap > 0 ? Math.min(bal, cap) : bal;
                    return s + ((a.rate > 0 && eff > 0) ? Math.round((eff * a.rate / 12) * fxRate(a.currency)) : 0);
                  }, 0);
                  const totHeadroom = allItems.reduce((s, a) => {
                    const cap = Number((a.meta && a.meta.cap) || 0);
                    const bal = Number(a.balance || 0);
                    return s + (cap > 0 ? Math.max(0, cap - bal) : 0);
                  }, 0);
                  return (totMoInt > 0 || totHeadroom > 0)
                    ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 9px;margin-bottom:6px;border-radius:8px;background:var(--surface-2);font-size:11.5px;">
                        <span>💰 高利活存預估月息：<b style="color:var(--emerald);">NT$ ${CV.fmt(totMoInt)}</b>（年息 ≈ NT$ ${CV.fmt(totMoInt * 12)}）</span>
                        ${totHeadroom > 0 ? `<span class="small-muted">尚有高利額度 <b>NT$ ${CV.fmt(Math.round(totHeadroom))}</b></span>` : ""}
                      </div>` : "";
                })() : ""}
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
          <div style="display:flex;gap:5px;margin-bottom:8px;align-items:center;">
            <input id="acctSearchInp" class="inp" type="search" value="${CV.esc(acctSearchQ)}" placeholder="🔍 搜尋銀行 / 帳戶名稱 / 幣別..." style="flex:1;padding:6px 9px;font-size:12px;" />
            ${acctSearchQ ? `<button type="button" id="acctClearSearchBtn" class="mini-btn" style="color:var(--rose);">清除</button>` : ""}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <div style="display:flex;gap:5px;">
              <button type="button" class="mini-btn" id="acctExpandAllBtn">📂 全部展開</button>
              <button type="button" class="mini-btn" id="acctCollapseAllBtn">📁 全部收合</button>
            </div>
            <div style="display:flex;gap:5px;">
              <button id="openFxCalcBtn" type="button" class="mini-btn" style="background:var(--gold-soft);color:var(--gold);font-weight:700;">💱 換匯試算</button>
              <button id="openAddAcctBtn" type="button" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">➕ 新增帳戶</button>
            </div>
          </div>
          <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;margin-top:8px;cursor:pointer;">
            <input type="checkbox" id="acctHideZeroChk" ${acctHideZeroCash ? "checked" : ""} /> 隱藏餘額為 $0 的活存帳戶
          </label>
          ${staleCdIds.size > 0 ? `
            <div style="margin-top:8px;background:var(--gold-soft);border:1px solid color-mix(in srgb,var(--gold) 30%,transparent);border-radius:10px;padding:8px 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-size:12px;font-weight:700;">🧹 偵測到 <b>${staleCdIds.size}</b> 筆定存已在「交易明細」平倉，已自動隱藏不計入總資產。</span>
              <button type="button" id="purgeStaleCdBtn" class="mini-btn" style="background:var(--surface);color:var(--rose);font-weight:700;">🗑️ 從資料庫永久清理</button>
            </div>` : ""}
        </div>
        ${groupsHtml || `<div class="card"><div class="small-muted" style="text-align:center;padding:14px;">查無符合「${CV.esc(acctSearchQ)}」的帳戶。</div></div>`}
        ${(() => {
          const policies = W.transactions.filter(x => x.tx_type === "policy_cov");
          const sumCov = k => policies.reduce((s, p) => s + (Number((p.meta && p.meta[k]) || 0)), 0);
          const totNat = sumCov("natural");
          const totAcc = sumCov("accident");
          const totCan = sumCov("cancer");
          const totTrn = sumCov("transit");
          const fmtWan = v => v >= 10000 ? `${CV.fmt(Math.round(v / 10000))}萬` : `NT$${CV.fmt(Math.round(v))}`;
          return `
            <div class="card" style="padding:11px 13px;border-left:4px solid var(--emerald);">
              <button type="button" data-pos-fold="acctPolicy" style="width:100%;border:none;background:transparent;padding:0;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;font-family:inherit;color:var(--ink);">
                <span style="font-size:13.5px;font-weight:800;">🛡️ 風險保障型保單總覽（${policies.length} 張）</span>
                <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  <span class="badge badge-emerald" style="font-size:10.5px;">意外 ${fmtWan(totAcc)}</span>
                  <span style="color:var(--muted);font-size:12px;">${foldPref.acctPolicy ? "▴" : "▾"}</span>
                </span>
              </button>
              ${foldPref.acctPolicy ? `
                <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
                    <div class="roi-box"><small>自然身故總保額</small><b class="w-amt">${fmtWan(totNat)}</b></div>
                    <div class="roi-box"><small>意外身故總保額</small><b class="w-amt" style="color:var(--primary);">${fmtWan(totAcc)}</b></div>
                    <div class="roi-box"><small>癌症身故總保額</small><b class="w-amt" style="color:var(--gold);">${fmtWan(totCan)}</b></div>
                    <div class="roi-box"><small>大眾運輸總保額</small><b class="w-amt" style="color:var(--emerald);">${fmtWan(totTrn)}</b></div>
                  </div>
                  ${policies.length ? policies.map(p => {
                    const pm = p.meta || {};
                    const items = [
                      pm.natural ? `自然 ${fmtWan(pm.natural)}` : "",
                      pm.accident ? `意外 ${fmtWan(pm.accident)}` : "",
                      pm.cancer ? `癌症 ${fmtWan(pm.cancer)}` : "",
                      pm.transit ? `大眾運輸 ${fmtWan(pm.transit)}` : ""
                    ].filter(Boolean).join("・");
                    return `
                      <div class="pos-row">
                        <div style="min-width:0;flex:1;">
                          <div style="font-weight:700;font-size:13px;">${CV.esc(p.name || p.symbol)}</div>
                          <div class="small-muted">${items || "尚無保障金額"}${p.note ? `・${CV.esc(p.note)}` : ""}</div>
                        </div>
                        <button type="button" class="del-btn" data-pol-edit="${p.id}" title="編輯保單">✏️</button>
                      </div>`;
                  }).join("") : `<div class="small-muted" style="text-align:center;padding:8px;">尚無風險保障型保單紀錄。</div>`}
                  <div style="margin-top:8px;text-align:right;">
                    <button type="button" id="openAddPolicyBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">➕ 新增保障型保單</button>
                  </div>
                </div>` : ""}
            </div>`;
        })()}`;
    } else {
      // Transactions + Open/Closed Filter + Full Edit + Bond Coupon + XIRR (Cashflow lives in 資金調度; Dividends live inside each lot!)
      const q = txSearchQ.trim().toLowerCase();
      const nonLedgerTxs = W.transactions.filter(tx => !["income", "expense", "transfer", "bk_recurring", "rsu_grant", "cashflow", "dividend", "fire_plan", "etf_target", "policy_cov", "bill_tpl", "bk_payroll", "mom_cf"].includes(tx.tx_type));
      if (txTypeFilter === "cashflow" || txTypeFilter === "dividend") txTypeFilter = "all";
      const openAllCnt = nonLedgerTxs.filter(isTxOpen).length;
      const closedAllCnt = nonLedgerTxs.length - openAllCnt;

      const baseScopedTx = nonLedgerTxs.filter(tx => {
        if (txStatusFilter === "open" && !isTxOpen(tx)) return false;
        if (txStatusFilter === "closed" && isTxOpen(tx)) return false;
        if (txTypeFilter !== "all" && tx.tx_type !== txTypeFilter) return false;
        return true;
      });
      const txYearMap = new Map();
      baseScopedTx.forEach(tx => {
        const yr = String(tx.tx_date || "").slice(0, 4);
        if (/^\d{4}$/.test(yr)) txYearMap.set(yr, (txYearMap.get(yr) || 0) + 1);
      });
      const txYears = Array.from(txYearMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
      if (txYearFilter !== "all" && !txYearMap.has(txYearFilter)) txYearFilter = "all";

      const yearScopedTx = txYearFilter === "all"
        ? baseScopedTx
        : baseScopedTx.filter(tx => String(tx.tx_date || "").startsWith(txYearFilter));

      const symMap = new Map();
      yearScopedTx.forEach(tx => {
        const ns = normSym(tx.symbol);
        if (!ns) return;
        const cur = symMap.get(ns) || { key: ns, sym: String(tx.symbol || ns).trim(), name: "", cnt: 0 };
        if (!cur.name && tx.name && normSym(tx.name) !== ns && !/配息$/.test(tx.name)) cur.name = String(tx.name).trim();
        cur.cnt += 1;
        symMap.set(ns, cur);
      });
      const symOptions = Array.from(symMap.values())
        .sort((a, b) => b.cnt - a.cnt || a.sym.localeCompare(b.sym))
        .map(o => ({ key: o.key, sym: o.sym, label: o.name && o.name !== o.sym ? `${o.sym}・${o.name}` : o.sym, cnt: o.cnt }));
      if (txSymbolFilter !== "all" && !symMap.has(txSymbolFilter)) txSymbolFilter = "all";

      const filteredTx = yearScopedTx.filter(tx => {
        if (txSymbolFilter !== "all" && normSym(tx.symbol) !== txSymbolFilter) return false;
        if (q && !`${tx.symbol} ${tx.name} ${tx.broker} ${tx.tx_date} ${tx.sell_date || ""} ${tx.note || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });

      let aggCostTwd = 0, aggValTwd = 0, aggDivTwd = 0, aggPnlTwd = 0, aggBondAccruedNat = 0;
      const aggNativeByCcy = {};
      const aggDivByCcy = {};
      const aggCfs = [];
      let ownedCnt = 0, ownedPrincipalOnlyCnt = 0, ownedBondCnt = 0;
      const rowPack = filteredTx.map(tx => {
        const m = calcTxMetrics(tx);
        if (!isThirdPartyTx(tx)) {
          ownedCnt += 1;
          let rowValTwd = 0;
          let rowValNat = 0;
          let rowDivNat = 0;
          let rowDivTwd = 0;
          if (tx.tx_type === "dividend") {
            rowValTwd = m.pnlTwd;
            rowValNat = m.pnlNative;
          } else if (tx.tx_type === "cashflow") {
            rowValNat = Number(tx.amount) || 0;
            rowValTwd = (tx.meta && Number(tx.meta.twd_amount)) || (rowValNat * m.fx);
          } else if (tx.tx_type === "option") {
            const oi = m.optInfo || {};
            rowValNat = m.open ? (oi.openVal || 0) : (oi.premium || 0);
            rowValTwd = rowValNat * m.fx;
            aggCostTwd += m.costTwd;
          } else {
            if (tx.tx_type !== "ipo") aggCostTwd += m.costTwd;
            const divNat = Number(m.effDiv ?? tx.dividend) || 0;
            const isOpenPrincipalOnly = ["twd_cd", "fx_cd"].includes(tx.tx_type) && m.open;
            const isHoldingExDiv = ["us_stock", "us_etf", "rsu", "tw_stock", "bond"].includes(tx.tx_type) && m.open;
            if (isOpenPrincipalOnly) {
              // Unmatured CDs value at principal only (early break loses interest); show received interest separately!
              ownedPrincipalOnlyCnt += 1;
              rowValNat = m.costNative;
              rowValTwd = m.costNative * m.fx;
              if (divNat > 0) {
                rowDivNat = divNat;
                rowDivTwd = divNat * m.fx;
              }
            } else if (isHoldingExDiv) {
              // Pure market value (for US Bond: cleanVal + accrued interest; received coupons shown separately!)
              if (tx.tx_type === "bond") {
                ownedBondCnt += 1;
                const accUsd = m.accruedInfo ? Number(m.accruedInfo.accruedUsd || 0) : (Number(tx.meta && tx.meta.accrued_interest) || 0);
                aggBondAccruedNat += accUsd;
              }
              rowValNat = Math.max(0, m.valNative - divNat);
              rowValTwd = rowValNat * m.fx;
              if (divNat > 0) {
                rowDivNat = divNat;
                rowDivTwd = divNat * m.fx;
              }
            } else {
              rowValTwd = m.costTwd + m.pnlTwd;
              rowValNat = m.valNative;
              if (divNat > 0) {
                rowDivNat = divNat;
                rowDivTwd = divNat * m.fx;
              }
            }
          }
          aggValTwd += rowValTwd;
          aggDivTwd += rowDivTwd;
          aggPnlTwd += m.pnlTwd;
          const ccyKey = tx.currency || "TWD";
          aggNativeByCcy[ccyKey] = (aggNativeByCcy[ccyKey] || 0) + rowValNat;
          if (rowDivNat > 0) aggDivByCcy[ccyKey] = (aggDivByCcy[ccyKey] || 0) + rowDivNat;
          if (m.cfsTwd && m.cfsTwd.length >= 2) aggCfs.push(...m.cfsTwd);
        }
        return { tx, m };
      });
      // Sort transaction rows according to txSortOrder
      rowPack.sort((a, b) => {
        if (txSortOrder === "date_asc") {
          return String(a.tx.tx_date || "").localeCompare(String(b.tx.tx_date || "")) || String(a.tx.symbol || "").localeCompare(String(b.tx.symbol || ""));
        }
        if (txSortOrder === "settle_desc" || txSortOrder === "sell_desc") {
          return getTxSettleDate(b.tx).localeCompare(getTxSettleDate(a.tx)) || String(b.tx.tx_date || "").localeCompare(String(a.tx.tx_date || ""));
        }
        if (txSortOrder === "settle_asc") {
          return getTxSettleDate(a.tx).localeCompare(getTxSettleDate(b.tx)) || String(a.tx.tx_date || "").localeCompare(String(b.tx.tx_date || ""));
        }
        if (txSortOrder === "amt_desc") return (b.m.costTwd || 0) - (a.m.costTwd || 0);
        if (txSortOrder === "pnl_desc") return (b.m.pnlTwd || 0) - (a.m.pnlTwd || 0);
        if (txSortOrder === "pnl_asc") return (a.m.pnlTwd || 0) - (b.m.pnlTwd || 0);
        if (txSortOrder === "irr_desc") {
          const ia = a.m.irr ?? a.m.simpleRet ?? -9999;
          const ib = b.m.irr ?? b.m.simpleRet ?? -9999;
          return ib - ia;
        }
        // default: date_desc (newest buy date first)
        return String(b.tx.tx_date || "").localeCompare(String(a.tx.tx_date || "")) || String(a.tx.symbol || "").localeCompare(String(b.tx.symbol || ""));
      });
      const aggXirr = aggCfs.length >= 2 ? computeXirr(aggCfs) : null;
      const ccyKeys = Object.keys(aggNativeByCcy);
      const singleFxCcy = (ccyKeys.length === 1 && ccyKeys[0] !== "TWD") ? ccyKeys[0] : "";
      const activeTypeLbl = txSymbolFilter !== "all"
        ? ((symOptions.find(o => o.key === txSymbolFilter) || {}).sym || txSymbolFilter)
        : (txTypeFilter !== "all" ? (TX_LABELS[txTypeFilter] || txTypeFilter).replace(/^\S+\s+/, "") : "篩選資產");
      const allPrincipalOnly = ownedCnt > 0 && ownedPrincipalOnlyCnt === ownedCnt;
      const allOpenBonds = ownedCnt > 0 && ownedBondCnt === ownedCnt;
      let valSubTxt = "";
      if (singleFxCcy) {
        if (allPrincipalOnly) {
          valSubTxt = `本金 ${singleFxCcy} ${CV.fmt(aggNativeByCcy[singleFxCcy])}${aggDivByCcy[singleFxCcy] > 0 ? `（另含配息 ${singleFxCcy} ${CV.fmt(aggDivByCcy[singleFxCcy])}）` : ""}`;
        } else if (allOpenBonds) {
          const parts = [];
          if (aggBondAccruedNat > 0) parts.push(`含內含息 ${CV.fmt(aggBondAccruedNat)}`);
          if (aggDivByCcy[singleFxCcy] > 0) parts.push(`另含配息 ${singleFxCcy} ${CV.fmt(aggDivByCcy[singleFxCcy])}`);
          valSubTxt = `${singleFxCcy} ${CV.fmt(aggNativeByCcy[singleFxCcy])}${parts.length ? `（${parts.join("・")}）` : ""}`;
        } else {
          valSubTxt = `${singleFxCcy} ${CV.fmt(aggNativeByCcy[singleFxCcy])}${aggDivByCcy[singleFxCcy] > 0 ? `（另含配息 ${singleFxCcy} ${CV.fmt(aggDivByCcy[singleFxCcy])}）` : ""}`;
        }
      } else if (allPrincipalOnly) {
        valSubTxt = aggDivTwd > 0 ? `本金（另含配息 NT$${CV.fmt(aggDivTwd)}）` : `本金（共 ${filteredTx.length} 筆）`;
      } else if (allOpenBonds) {
        valSubTxt = `市值含內含息${aggDivTwd > 0 ? `（另含配息 NT$${CV.fmt(aggDivTwd)}）` : ""}`;
      } else {
        valSubTxt = aggDivTwd > 0 ? `純市值（另含配息 NT$${CV.fmt(aggDivTwd)}）` : `共 ${filteredTx.length} 筆現值／總額`;
      }
      const hasTxFilt = !!(txSearchQ || txSymbolFilter !== "all" || txYearFilter !== "all" || txTypeFilter !== "all");
      const advFiltCnt = (txSymbolFilter !== "all" ? 1 : 0) + (txYearFilter !== "all" ? 1 : 0) + (txTypeFilter !== "all" ? 1 : 0) + (txSortOrder !== "date_desc" ? 1 : 0);
      const showQuickSyms = symOptions.length > 1 && (txTypeFilter !== "all" || symOptions.length <= 16);

      bodyHtml = `
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:5px;margin-bottom:7px;flex-wrap:wrap;">
            <input id="txSearchInp" class="inp" type="search" value="${CV.esc(txSearchQ)}" placeholder="🔍 搜尋代號/名稱/銀行/備註" style="flex:1;min-width:120px;" />
            <button id="openRsuModalBtnTx" type="button" class="ghost-btn" style="flex:0 0 auto;padding:7px 8px;font-size:12px;color:var(--primary);">🎁 RSU</button>
            <button id="openBatchDivBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:7px 8px;font-size:12px;color:var(--gold);">💵 配息</button>
            <button id="openAddTxBtn" type="button" class="primary-btn" style="width:auto;padding:7px 9px;font-size:12px;">➕ 新增</button>
            <button id="openPasteModalBtn2" type="button" class="ghost-btn" style="flex:0 0 auto;padding:7px 8px;font-size:12px;">📋 貼上</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <div class="pill-bar" style="padding-bottom:0;flex:1;min-width:0;">
              <button type="button" class="pill ${txStatusFilter === "open" ? "active" : ""}" data-txst="open">🟢 持有中 (${openAllCnt})</button>
              <button type="button" class="pill ${txStatusFilter === "closed" ? "active" : ""}" data-txst="closed">⚪ 已平倉 (${closedAllCnt})</button>
              <button type="button" class="pill ${txStatusFilter === "all" ? "active" : ""}" data-txst="all">📋 全部 (${nonLedgerTxs.length})</button>
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
              <button type="button" id="txAdvFilterToggleBtn" class="mini-btn" style="padding:5px 8px;font-size:11.5px;${(foldPref.txAdvFilter || advFiltCnt > 0) ? "color:var(--primary);border-color:var(--primary);" : ""}">🎛️ 篩選${advFiltCnt > 0 ? ` (${advFiltCnt})` : ""} ${foldPref.txAdvFilter ? "▴" : "▾"}</button>
              ${hasTxFilt ? `<button type="button" id="txSymClearBtn" class="mini-btn" style="color:var(--rose);padding:5px 8px;">✕ 清除</button>` : ""}
            </div>
          </div>
          ${foldPref.txAdvFilter ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);">
            <div style="display:flex;gap:5px;margin-bottom:7px;align-items:center;flex-wrap:wrap;">
              <select id="txSymSel" class="sel" style="flex:1;min-width:130px;padding:6px 8px;font-size:12px;">
                <option value="all" ${txSymbolFilter === "all" ? "selected" : ""}>🎯 全部標的 (${symOptions.length} 檔)</option>
                ${symOptions.map(o => `<option value="${CV.esc(o.key)}" ${txSymbolFilter === o.key ? "selected" : ""}>${CV.esc(o.label)} (${o.cnt}筆)</option>`).join("")}
              </select>
              <select id="txYearSel" class="sel" style="width:auto;min-width:96px;padding:6px 8px;font-size:12px;">
                <option value="all" ${txYearFilter === "all" ? "selected" : ""}>📅 全部年份</option>
                ${txYears.map(([yr, cnt]) => `<option value="${yr}" ${txYearFilter === yr ? "selected" : ""}>${yr}年 (${cnt})</option>`).join("")}
              </select>
              <select id="txSortSel" class="sel" style="width:auto;min-width:142px;padding:6px 8px;font-size:12px;">
                <option value="date_desc" ${txSortOrder === "date_desc" ? "selected" : ""}>🕒 買入日 新→舊</option>
                <option value="date_asc" ${txSortOrder === "date_asc" ? "selected" : ""}>🕒 買入日 舊→新</option>
                <option value="settle_desc" ${(txSortOrder === "settle_desc" || txSortOrder === "sell_desc") ? "selected" : ""}>🏁 結算／到期日 新→舊</option>
                <option value="settle_asc" ${txSortOrder === "settle_asc" ? "selected" : ""}>🏁 結算／到期日 舊→新</option>
                <option value="amt_desc" ${txSortOrder === "amt_desc" ? "selected" : ""}>💰 投入金額 大→小</option>
                <option value="pnl_desc" ${txSortOrder === "pnl_desc" ? "selected" : ""}>📈 損益 高→低</option>
                <option value="pnl_asc" ${txSortOrder === "pnl_asc" ? "selected" : ""}>📉 損益 低→高</option>
                <option value="irr_desc" ${txSortOrder === "irr_desc" ? "selected" : ""}>⚡ XIRR 高→低</option>
              </select>
            </div>
            <div class="pill-bar" style="padding-bottom:${showQuickSyms ? "6px" : "0"};">
              ${[["all", "全部類型"], ...Object.entries(TX_LABELS).filter(([k]) => !["income", "expense", "cashflow", "dividend"].includes(k) && (nonLedgerTxs.some(x => x.tx_type === k) || ["us_stock", "tw_stock", "bond", "option", "twd_cd", "fx_cd"].includes(k)))].map(([k, v]) => `<button type="button" class="pill sub ${txTypeFilter === k ? "active" : ""}" data-txf="${k}">${v}</button>`).join("")}
            </div>
            ${showQuickSyms ? `
            <div class="pill-bar" style="padding-bottom:0;border-top:1px dashed var(--border);padding-top:6px;">
              <button type="button" class="pill sub ${txSymbolFilter === "all" ? "active" : ""}" data-txsym="all" style="font-size:11px;padding:3px 8px;">🎯 全部 (${yearScopedTx.length})</button>
              ${symOptions.slice(0, 18).map(o => `<button type="button" class="pill sub ${txSymbolFilter === o.key ? "active" : ""}" data-txsym="${CV.esc(o.key)}" style="font-size:11px;padding:3px 8px;">${CV.esc(o.sym)} (${o.cnt})</button>`).join("")}
            </div>` : ""}
          </div>` : ""}
        </div>

        <div class="card" style="padding:10px 13px;">
          <div class="kpi-strip" style="margin-bottom:0;">
            <div class="kpi-tile">
              <small>💰 ${CV.esc(activeTypeLbl)}總額 (台幣)</small>
              <b class="w-amt" style="color:var(--primary);">NT$ ${CV.fmt(aggValTwd)}</b>
              <small style="margin-top:2px;">${valSubTxt}</small>
            </div>
            <div class="kpi-tile">
              <small>📦 篩選筆數 / 投入成本</small>
              <b class="w-amt">NT$ ${CV.fmt(aggCostTwd)}</b>
              <small style="margin-top:2px;">共 ${filteredTx.length} 筆明細</small>
            </div>
            <div class="kpi-tile">
              <small>📈 合計損益 (台幣)</small>
              <b class="w-amt" style="color:${aggPnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${aggPnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(aggPnlTwd)}</b>
            </div>
            <div class="kpi-tile">
              <small>⚡ 篩選組合 XIRR</small>
              <b class="w-amt" style="color:${(aggXirr ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtPct(aggXirr, 2)}</b>
            </div>
          </div>
        </div>

        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pos-fold="txList">
            <span style="font-size:13.5px;font-weight:800;">📜 逐筆明細（顯示 ${Math.min(txShowLimit, rowPack.length)} / 共 ${rowPack.length} 筆）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="small-muted" style="font-size:11.5px;">${foldPref.txList ? "收合" : "展開"}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.txList ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.txList ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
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
                    ${tx.tx_type === "option" && tx.meta && tx.meta.rolled_to ? `<span class="badge" style="background:var(--primary-soft);color:var(--primary);font-size:9.5px;padding:1px 5px;">🔄 已轉倉</span>` : ""}
                    ${tx.tx_type === "option" && tx.meta && tx.meta.rolled_from ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">🔄 轉倉#${tx.meta.roll_count || 1}</span>` : ""}
                    ${(tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd") && tx.meta && tx.meta.rolled_to ? `<span class="badge" style="background:var(--primary-soft);color:var(--primary);font-size:9.5px;padding:1px 5px;">🔄 已轉期</span>` : ""}
                    ${(tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd") && tx.meta && tx.meta.rolled_from ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">🔄 轉期#${tx.meta.roll_count || 1}</span>` : ""}
                    ${isThirdPartyTx(tx) ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">🏷️ 代買不計入</span>` : ""}
                  </div>
                  <div class="small-muted">
                    ${tx.tx_type === "option" && m.optInfo
                      ? `${CV.esc(tx.tx_date)}${tx.sell_date ? ` → ${CV.esc(tx.sell_date)}${tx.meta && tx.meta.rolled_to ? " (轉倉平倉)" : (m.optInfo.expired ? " (到期結算)" : " (平倉)")}` : (m.optInfo.expDate ? `・到期 ${CV.esc(m.optInfo.expDate)}` : ` → 持有 ${m.days} 天`)}・${tx.shares}口・賣$${m.optInfo.sellPrice}／買$${m.optInfo.buyPrice}・${CV.esc(tx.broker)}`
                      : ((tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd")
                        ? `${CV.esc(tx.tx_date)}${tx.sell_date ? ` → ${CV.esc(tx.sell_date)}${tx.meta && tx.meta.rolled_to ? " (轉期結算)" : ""}` : (tx.meta && tx.meta.maturity_date ? ` → 到期 ${CV.esc(tx.meta.maturity_date)}` : ` → 持有 ${m.days} 天`)}${tx.broker ? `・${CV.esc(tx.broker)}` : ""}${m.effRate > 0 ? `・利率 ${(m.effRate * 100).toFixed(2)}%` : (m.open ? `・<span style="color:var(--gold);">未填利率</span>` : "")}`
                        : `${CV.esc(tx.tx_date)}${tx.sell_date && tx.tx_type !== "cashflow" ? " → " + CV.esc(tx.sell_date) : (m.open ? ` → 持有 ${m.days} 天` : "")}・${CV.esc(tx.broker)}${!["twd_cd", "fx_cd", "insurance", "cashflow"].includes(tx.tx_type) ? `・${tx.shares} × ${tx.currency} ${tx.price}` : ""}`)}
                  </div>
                  ${tx.tx_type === "fx_cd" && tx.meta && (Number(tx.meta.fx_rate) > 0 || Number(tx.meta.exit_fx_rate) > 0) ? `
                    <div style="font-size:10.5px;color:var(--primary);font-weight:700;">
                      💱 ${!m.open && Number(tx.meta.exit_fx_rate) > 0
                        ? `匯率 ${tx.meta.fx_rate || "—"} → ${tx.meta.exit_fx_rate}${tx.meta.fx_pnl_twd !== undefined ? `（匯損益 ${tx.meta.fx_pnl_twd >= 0 ? "+" : ""}NT$${CV.fmt(tx.meta.fx_pnl_twd)}）` : ""}`
                        : `進場匯率 ${tx.meta.fx_rate}・原台幣成本 NT$${CV.fmt(tx.meta.orig_cost_twd || Math.round((Number(tx.amount) || 0) * Number(tx.meta.fx_rate)))}`}
                    </div>` : ""}
                  ${tx.tx_type === "option" && m.optInfo ? `<div style="font-size:10.5px;color:var(--primary);font-weight:700;">💰 權利金 ${m.optInfo.premium >= 0 ? "+" : ""}$${CV.fmt(m.optInfo.premium)}・${m.open ? `未平倉價值 ${m.optInfo.openVal >= 0 ? "+" : ""}$${CV.fmt(m.optInfo.openVal)}` : `平倉價值 ${m.optInfo.closeVal >= 0 ? "+" : ""}$${CV.fmt(m.optInfo.closeVal)}`}</div>` : ""}
                  ${m.effDiv > 0 && !["dividend", "cashflow", "ipo"].includes(tx.tx_type) ? (
                    m.divEvents && m.divEvents.length
                      ? `<details style="margin-top:2px;font-size:10.5px;">
                           <summary style="color:var(--gold);font-weight:700;cursor:pointer;list-style:none;">💰 已配息 ${tx.currency} ${CV.fmt(m.effDiv)}（${m.divEvents.length}次・點看明細 ▾）</summary>
                           <div style="margin-top:3px;padding:4px 7px;background:var(--surface-soft);border-radius:7px;border:1px solid var(--border);color:var(--muted);line-height:1.5;">
                             ${m.divEvents.map((ev, i) => `<div>第 ${i + 1} 次 (${CV.esc(ev.date)})：${ev.dps ? `${tx.currency} ${ev.dps}/股${ev.netPct < 1 ? ` × ${Math.round(ev.netPct * 100)}%` : ""}・` : ""}共 <b style="color:var(--ink);">${tx.currency} ${CV.fmt(ev.amount)}</b></div>`).join("")}
                           </div>
                         </details>`
                      : `<div style="font-size:10.5px;color:var(--gold);font-weight:700;">💰 已配息 ${tx.currency} ${CV.fmt(m.effDiv)}</div>`
                  ) : ""}
                  ${m.accruedInfo ? `<div style="font-size:10.5px;color:var(--primary);font-weight:700;">💧 內含利息 +USD ${CV.fmt(m.accruedInfo.accruedUsd)}（${m.accruedInfo.lastCouponDate.slice(5)}起 ${m.accruedInfo.accruedDays}天）</div>` : ""}
                  ${tx.note ? `<div class="small-muted" style="font-size:10.5px;">${CV.esc(tx.note)}</div>` : ""}
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div class="w-amt" style="font-weight:800;font-size:13px;">${tx.tx_type === "option" && m.optInfo ? `${m.open ? "未平倉 " : "權利金 "}${tx.currency} ${CV.fmt(m.open ? m.optInfo.openVal : m.optInfo.premium)}` : `${tx.currency} ${CV.fmt(tx.amount)}`}</div>
                  ${(!["dividend", "cashflow"].includes(tx.tx_type) && (m.pnlNative !== 0 || m.pnlTwd !== 0)) ? `<div style="font-size:11px;color:${pnlSign ? "var(--emerald)" : "var(--rose)"};">${m.open ? "未實現" : "損益"} ${pnlSign ? "+" : ""}${pnlDisp}</div>` : ""}
                  ${irrHtml}
                </div>
                <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                  ${tx.tx_type === "bond" && m.open ? `<button type="button" class="mini-btn" data-bond-cpn="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--gold);">💵+息</button>` : ""}
                  ${m.open && tx.tx_type === "option" ? `<button type="button" class="mini-btn" data-opt-roll="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="轉倉 Roll Position">🔄</button>` : ""}
                  ${m.open && (tx.tx_type === "twd_cd" || tx.tx_type === "fx_cd") ? `<button type="button" class="mini-btn" data-cd-roll-tx="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="定存一鍵轉期 (Rollover)">🔄</button>` : ""}
                  ${m.open && Number(tx.shares) > 0 && !["twd_cd", "fx_cd", "insurance", "option"].includes(tx.tx_type) ? `<button type="button" class="mini-btn" data-tx-partial="${tx.id}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);" title="部分平倉拆單">✂️</button>` : ""}
                  <button type="button" class="del-btn" data-tx-clone="${tx.id}" title="一鍵複製新增">📋</button>
                  <button type="button" class="del-btn" data-tx-edit="${tx.id}" title="編輯">✏️</button>
                </div>
              </div>`;
          }).join("") || `<div class="small-muted" style="text-align:center;padding:14px;">尚無符合條件的紀錄。</div>`}
          ${rowPack.length > txShowLimit ? `<button type="button" class="ghost-btn" id="txLoadMoreBtn" style="width:100%;margin-top:8px;">顯示更多（尚有 ${rowPack.length - txShowLimit} 筆）</button>` : ""}
          </div>` : ""}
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
        <button type="button" class="seg-btn ${assetsSub === "positions" ? "active" : ""}" data-asub="positions">📈 投資部位</button>
        <button type="button" class="seg-btn ${assetsSub === "accounts" ? "active" : ""}" data-asub="accounts">🏦 現金負債</button>
        <button type="button" class="seg-btn ${assetsSub === "tx" ? "active" : ""}" data-asub="tx">📜 交易明細</button>
      </div>
      ${bodyHtml}
    `;

    mount.querySelectorAll("[data-asub]").forEach(b => b.addEventListener("click", () => { assetsSub = b.dataset.asub; renderAssets(); }));
    const rq = document.getElementById("refreshQuotesBtn"); if (rq) rq.addEventListener("click", () => refreshLiveQuotes());
    const jcf = document.getElementById("posJumpCfBtn"); if (jcf) jcf.addEventListener("click", () => { pnlSub = "cashflow"; CV.switchTab("pnl"); });
    const pm1 = document.getElementById("openPasteModalBtn"); if (pm1) pm1.addEventListener("click", openPasteModal);
    const pm2 = document.getElementById("openPasteModalBtn2"); if (pm2) pm2.addEventListener("click", openPasteModal);
    mount.querySelectorAll("[data-pm]").forEach(b => b.addEventListener("click", () => {
      posMarketFilter = b.dataset.pm;
      if (!foldPref.posHoldings) { foldPref.posHoldings = true; saveFoldPref(); }
      renderAssets();
    }));
    const hz = document.getElementById("posHideZeroChk"); if (hz) hz.addEventListener("change", () => { posHideZero = hz.checked; renderAssets(); });
    const h3p = document.getElementById("posHide3pChk"); if (h3p) h3p.addEventListener("change", () => { posHideThirdParty = h3p.checked; renderAssets(); });
    const syncPosBtn = document.getElementById("syncMissingPosBtn");
    if (syncPosBtn) syncPosBtn.addEventListener("click", () => reconcileMissingPositionsFromOpenTxs(true, { manual: true }));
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
    const posS = document.getElementById("posSearchInp");
    if (posS) posS.addEventListener("input", e => {
      posSearchQ = e.target.value;
      const pos = posS.selectionStart;
      renderAssets();
      const el2 = document.getElementById("posSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    const posClr = document.getElementById("posClearFiltBtn");
    if (posClr) posClr.addEventListener("click", () => { posSearchQ = ""; posMarketFilter = "all"; renderAssets(); });
    const acctS = document.getElementById("acctSearchInp");
    if (acctS) acctS.addEventListener("input", e => {
      acctSearchQ = e.target.value;
      const pos = acctS.selectionStart;
      renderAssets();
      const el2 = document.getElementById("acctSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    const acctClr = document.getElementById("acctClearSearchBtn");
    if (acctClr) acctClr.addEventListener("click", () => { acctSearchQ = ""; renderAssets(); });
    mount.querySelectorAll("[data-tx-clone]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.txClone);
      if (!tx) return;
      if (tx.tx_type === "cashflow") {
        openEditCashflowModal(tx, true);
        CV.toast(`已複製「${tx.name || tx.symbol}」出入金範本，調整日期或金額即可儲存 ✓`);
        return;
      }
      openEditTxModal(cloneTxForPrefill(tx), true);
      CV.toast(`已複製「${tx.name || tx.symbol}」範本，調整日期或數量即可儲存 ✓`);
    }));
    mount.querySelectorAll("[data-tx-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.txEdit);
      if (!tx) return;
      if (tx.tx_type === "cashflow") openEditCashflowModal(tx);
      else openEditTxModal(tx);
    }));
    mount.querySelectorAll("[data-tx-partial]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.txPartial);
      if (tx) openPartialCloseModal(tx);
    }));
    mount.querySelectorAll("[data-opt-roll]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.optRoll);
      if (tx) openRollOptionModal(tx);
    }));
    mount.querySelectorAll("[data-cd-roll-tx]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cdRollTx);
      if (tx) openRollCdModal({ tx });
    }));
    mount.querySelectorAll("[data-cd-roll-acct]").forEach(b => b.addEventListener("click", () => {
      const acct = W.accounts.find(x => x.id === b.dataset.cdRollAcct);
      if (acct) openRollCdModal({ acct });
    }));
    mount.querySelectorAll("[data-open-mom-cf]").forEach(b => b.addEventListener("click", openMomCfModal));
    mount.querySelectorAll("[data-batch-div]").forEach(b => b.addEventListener("click", () => {
      openBatchDivModal(b.dataset.batchDiv);
    }));
    const obd = document.getElementById("openBatchDivBtn");
    if (obd) obd.addEventListener("click", () => openBatchDivModal(""));
    const orTx = document.getElementById("openRsuModalBtnTx");
    if (orTx) orTx.addEventListener("click", openRsuModal);
    const txAdvBtn = document.getElementById("txAdvFilterToggleBtn");
    if (txAdvBtn) txAdvBtn.addEventListener("click", () => {
      foldPref.txAdvFilter = !foldPref.txAdvFilter;
      saveFoldPref();
      renderAssets();
    });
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
      if (!confirm(`確定結清「${a.name}」並移至已到期紀錄？\n（將從現金負債移除，並把交易明細標記到期日 ${matDate}、利息 ${a.currency} ${expInt}）`)) return;
      const matchTx = findMatchingCdTxForAccount(a);
      if (matchTx) {
        const divVal = Number(matchTx.dividend) > 0 ? Number(matchTx.dividend) : expInt;
        const prin = Number(matchTx.amount || a.balance) || 0;
        const matNative = prin + divVal;
        const nextTxMeta = Object.assign({}, matchTx.meta || {}, { maturity_date: matDate });
        let finalPnl = divVal;
        if (a.acct_type === "fx_cd" || a.currency !== "TWD") {
          const curFx = fxRate(a.currency);
          const origTwd = Number(nextTxMeta.orig_cost_twd || m.orig_cost_twd) || Math.round(prin * (Number(nextTxMeta.fx_rate || m.fx_rate) || curFx));
          const matTwd = Math.round(matNative * curFx);
          finalPnl = matTwd - origTwd;
          nextTxMeta.exit_fx_rate = curFx;
          nextTxMeta.orig_cost_twd = origTwd;
          nextTxMeta.maturity_twd = matTwd;
          nextTxMeta.pnl_twd = finalPnl;
        }
        await upsertRow("fin_transactions", "transactions", Object.assign({}, matchTx, {
          sell_date: matDate,
          dividend: divVal,
          sell_price: matNative,
          realized_pnl: finalPnl,
          meta: nextTxMeta
        }));
      }
      await deleteRow("fin_accounts", "accounts", a.id);
      CV.renderAll();
      CV.toast(`已結清「${a.name}」並同步平倉交易明細 ✓`);
    }));
    mount.querySelectorAll("[data-jump-txtype]").forEach(b => b.addEventListener("click", () => {
      txStatusFilter = "all"; txTypeFilter = b.dataset.jumpTxtype; txSymbolFilter = "all"; txShowLimit = 100; assetsSub = "tx"; renderAssets();
    }));

    mount.querySelectorAll("[data-ep-edit]").forEach(b => b.addEventListener("click", () => { editingPosId = b.dataset.epEdit; renderAssets(); }));
    const epShInp = document.getElementById("epShares");
    const epCsPrev = document.getElementById("epCsNetPreview");
    if (epShInp && epCsPrev) {
      epShInp.addEventListener("input", () => {
        const rawV = parseFloat(epShInp.value) || 0;
        const momD = parseFloat(epShInp.dataset.momCashDeduct) || 0;
        const netV = Number((rawV - momD).toFixed(2));
        epCsPrev.innerHTML = `🧮 聯名總額 USD ${fmtUsd2(rawV)} − 帳戶（嘉信媽媽） USD ${fmtUsd2(momD)} ＝ <b style="color:${netV < 0 ? "var(--rose)" : "var(--emerald)"};">個人實質嘉信現金 USD ${fmtUsd2(netV)}</b>`;
      });
    }
    const useCurveBtn = document.getElementById("epUseCurveBtn");
    if (useCurveBtn) useCurveBtn.addEventListener("click", () => {
      document.getElementById("epPrice").value = useCurveBtn.dataset.curveQ;
      document.getElementById("epManual").checked = false;
    });
    mount.querySelectorAll("[data-ep-cancel]").forEach(b => b.addEventListener("click", () => { editingPosId = null; renderAssets(); }));
    mount.querySelectorAll("[data-ep-save]").forEach(b => b.addEventListener("click", async () => {
      const p = W.positions.find(x => x.id === b.dataset.epSave);
      if (!p) return;
      if (isBrokerCashPos(p)) {
        const cashAmt = Number((parseFloat(document.getElementById("epShares").value) || 0).toFixed(2));
        const brk = (document.getElementById("epQsym").value || "").trim() || p.broker || "嘉信(個股)";
        await upsertRow("fin_positions", "positions", Object.assign({}, p, {
          shares: cashAmt,
          last_price: 1,
          avg_cost: 1,
          broker: brk,
          manual_price: true
        }));
        const momDeduct = isCsBrokerCashPos(p) ? calcMomCfSummary(getMomCfItems()).momCashUsd : 0;
        const netAmt = Number((cashAmt - momDeduct).toFixed(2));
        editingPosId = null; CV.renderAll();
        CV.toast(momDeduct > 0
          ? `已更新「${p.name}」聯名總額 ${p.currency} ${fmtUsd2(cashAmt)}（扣媽媽現金後個人 ${p.currency} ${fmtUsd2(netAmt)}）✓`
          : `已更新「${p.name}」餘額為 ${p.currency} ${fmtUsd2(cashAmt)} ✓`);
        return;
      }
      const isBondPos = p.market === "BOND";
      const rawPx = parseFloat(document.getElementById("epPrice").value) || 0;
      const rawCost = parseFloat(document.getElementById("epCost").value) || 0;
      const finalPx = isBondPos ? bondQuoteFactor(rawPx) : rawPx;
      const finalCost = isBondPos ? bondQuoteFactor(rawCost) : rawCost;
      const isManual = document.getElementById("epManual").checked;
      const nextMeta = Object.assign({}, p.meta || {});
      if (isBondPos && isManual) nextMeta.quote_source = "manual";
      await upsertRow("fin_positions", "positions", Object.assign({}, p, {
        shares: parseFloat(document.getElementById("epShares").value) || 0,
        last_price: finalPx,
        avg_cost: finalCost,
        quote_symbol: document.getElementById("epQsym").value.trim() || p.symbol,
        manual_price: isManual,
        meta: nextMeta
      }));
      if (isBondPos) {
        const matchTxs = W.transactions.filter(tx => tx.tx_type === "bond" && isTxOpen(tx) && tx.name === p.name && Math.abs(Number(tx.shares || 0) - Number(p.shares || 0)) < 1);
        for (const tx of matchTxs) {
          await upsertRow("fin_transactions", "transactions", Object.assign({}, tx, {
            meta: Object.assign({}, tx.meta || {}, { clean_price: finalPx })
          }));
        }
      }
      editingPosId = null; CV.renderAll(); CV.toast(isBondPos ? `已更新美債淨價 ${bondDisplayQuote(finalPx)}${isManual ? "（已鎖定手動價）" : ""} ✓` : "已更新持股 ✓");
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
      const isLoan = a.acct_type === "mortgage" || a.acct_type === "loan";
      const curYm = CV.getUi().ym;
      const curDisp = isLoan ? getEffectiveLoanInfo(a, curYm, nextYmOf(curYm)).actualBal : (a.balance || 0);
      const ans = prompt(isLoan ? `校準「${a.name}」截至 ${curYm} 還款後的實際剩餘本金 (${a.currency})：` : `修改「${a.name}」最新餘額 (${a.currency})：`, String(curDisp));
      if (ans === null) return;
      const val = parseFloat(ans.replace(/,/g, ""));
      if (!Number.isFinite(val)) { CV.toast("請輸入有效數字"); return; }
      const nextMeta = Object.assign({}, a.meta || {});
      if (isLoan) { nextMeta.base_balance = val; nextMeta.base_ym = curYm; }
      await upsertRow("fin_accounts", "accounts", Object.assign({}, a, { balance: val, meta: nextMeta }));
      CV.renderAll();
      CV.toast(`已更新「${a.name}」餘額為 ${a.currency} ${CV.fmt(val)} ✓`);
    }));
    mount.querySelectorAll("[data-ea-cancel]").forEach(b => b.addEventListener("click", () => { editingAcctId = null; renderAssets(); }));
    mount.querySelectorAll("[data-ea-save]").forEach(b => b.addEventListener("click", async () => {
      const a = W.accounts.find(x => x.id === b.dataset.eaSave);
      if (!a) return;
      const nextMeta = Object.assign({}, a.meta || {});
      const capEl = document.getElementById("eaCap");
      const intDayEl = document.getElementById("eaIntDay");
      if (capEl) nextMeta.cap = Math.max(0, parseFloat(capEl.value) || 0);
      if (intDayEl) nextMeta.interest_day = intDayEl.value.trim();
      const newBal = parseFloat(document.getElementById("eaBal").value) || 0;
      const newName = document.getElementById("eaName").value.trim() || a.name;
      const newInst = document.getElementById("eaInst").value.trim();
      const newRate = parseFloat(document.getElementById("eaRate").value) || 0;
      const isLoan = a.acct_type === "mortgage" || a.acct_type === "loan";
      if (isLoan) {
        const curYm = CV.getUi().ym;
        const curInfo = getEffectiveLoanInfo(a, curYm, nextYmOf(curYm));
        if (Math.abs(newBal - curInfo.actualBal) > 0.5) {
          nextMeta.base_balance = newBal;
          nextMeta.base_ym = curYm;
        }
      }
      const isCd = a.acct_type === "twd_cd" || a.acct_type === "fx_cd";
      if (isCd) {
        const sdEl = document.getElementById("eaStartDate");
        const mdEl = document.getElementById("eaMatDate");
        const eiEl = document.getElementById("eaExpInt");
        const fxEl = document.getElementById("eaFxRate");
        const otEl = document.getElementById("eaOrigTwd");
        if (sdEl && sdEl.value) nextMeta.start_date = sdEl.value;
        if (mdEl && mdEl.value) nextMeta.maturity_date = mdEl.value;
        if (eiEl) nextMeta.expected_interest = Math.max(0, parseFloat(eiEl.value) || 0);
        if (a.acct_type === "fx_cd") {
          const fxv = fxEl ? (parseFloat(fxEl.value) || 0) : 0;
          if (fxv > 0) nextMeta.fx_rate = fxv;
          const otv = otEl ? (parseFloat(otEl.value) || 0) : 0;
          nextMeta.orig_cost_twd = otv > 0 ? Math.round(otv) : (fxv > 0 ? Math.round(newBal * fxv) : (nextMeta.orig_cost_twd || 0));
        }
        const matchTx = findMatchingCdTxForAccount(a);
        if (matchTx) {
          const txMeta = Object.assign({}, matchTx.meta || {}, {
            start_date: nextMeta.start_date || matchTx.tx_date,
            maturity_date: nextMeta.maturity_date || (matchTx.meta && matchTx.meta.maturity_date) || "",
            rate: newRate,
            expected_interest: nextMeta.expected_interest || 0
          });
          if (a.acct_type === "fx_cd") {
            if (nextMeta.fx_rate) txMeta.fx_rate = nextMeta.fx_rate;
            if (nextMeta.orig_cost_twd) txMeta.orig_cost_twd = nextMeta.orig_cost_twd;
          }
          await upsertRow("fin_transactions", "transactions", Object.assign({}, matchTx, {
            tx_date: nextMeta.start_date || matchTx.tx_date,
            name: newName,
            broker: newInst,
            price: newBal,
            amount: newBal,
            meta: txMeta
          }));
        }
      }
      await upsertRow("fin_accounts", "accounts", Object.assign({}, a, {
        name: newName,
        balance: newBal,
        institution: newInst,
        rate: newRate,
        meta: nextMeta
      }));
      editingAcctId = null; CV.renderAll(); CV.toast("已更新帳戶 ✓");
    }));
    const openFxCalcBtn = document.getElementById("openFxCalcBtn");
    if (openFxCalcBtn) openFxCalcBtn.addEventListener("click", () => openFxCalcModal());
    const openAddEtfTgtBtn = document.getElementById("openAddEtfTgtBtn");
    if (openAddEtfTgtBtn) openAddEtfTgtBtn.addEventListener("click", () => openEtfTargetModal(null));
    mount.querySelectorAll("[data-etf-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.etfEdit);
      if (tx) openEtfTargetModal(tx);
    }));
    const openAddPolicyBtn = document.getElementById("openAddPolicyBtn");
    if (openAddPolicyBtn) openAddPolicyBtn.addEventListener("click", () => openPolicyCovModal(null));
    mount.querySelectorAll("[data-pol-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.polEdit);
      if (tx) openPolicyCovModal(tx);
    }));
    mount.querySelectorAll("[data-ea-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此帳戶？")) return;
      await deleteRow("fin_accounts", "accounts", b.dataset.eaDel);
      editingAcctId = null; CV.renderAll(); CV.toast("已刪除帳戶");
    }));

    const txS = document.getElementById("txSearchInp");
    if (txS) txS.addEventListener("input", e => {
      txSearchQ = e.target.value; txShowLimit = 80;
      const pos = txS.selectionStart;
      renderAssets();
      const el2 = document.getElementById("txSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    const txSymSel = document.getElementById("txSymSel");
    if (txSymSel) txSymSel.addEventListener("change", e => { txSymbolFilter = e.target.value; txShowLimit = 80; renderAssets(); });
    const txYearSel = document.getElementById("txYearSel");
    if (txYearSel) txYearSel.addEventListener("change", e => { txYearFilter = e.target.value; txShowLimit = 80; renderAssets(); });
    const txSortSel = document.getElementById("txSortSel");
    if (txSortSel) txSortSel.addEventListener("change", e => { txSortOrder = e.target.value; txShowLimit = 80; renderAssets(); });
    const txSymClr = document.getElementById("txSymClearBtn");
    if (txSymClr) txSymClr.addEventListener("click", () => { txSearchQ = ""; txSymbolFilter = "all"; txYearFilter = "all"; txTypeFilter = "all"; txShowLimit = 80; renderAssets(); });
    mount.querySelectorAll("[data-txsym]").forEach(b => b.addEventListener("click", () => { txSymbolFilter = b.dataset.txsym; txShowLimit = 80; renderAssets(); }));
    mount.querySelectorAll("[data-txst]").forEach(b => b.addEventListener("click", () => { txStatusFilter = b.dataset.txst; txShowLimit = 80; renderAssets(); }));
    mount.querySelectorAll("[data-txf]").forEach(b => b.addEventListener("click", () => { txTypeFilter = b.dataset.txf; txSymbolFilter = "all"; txShowLimit = 80; renderAssets(); }));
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

  function fmtYAxisAmt(v) {
    if (Math.abs(v) < 0.5) return "0";
    const sign = v < 0 ? "-" : "";
    const abs = Math.abs(v);
    if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(abs >= 1e9 ? 1 : 2).replace(/\.?0+$/, "")}億`;
    if (abs >= 1e4) {
      const w = abs / 1e4;
      const str = w >= 100 ? Math.round(w).toLocaleString("en-US") : Number(w.toFixed(1)).toString();
      return `${sign}${str}萬`;
    }
    return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
  }

  function calcNiceTicks(rawMin, rawMax, targetCount = 4) {
    let lo = rawMin, hi = rawMax;
    if (lo === hi) { lo -= 10000; hi += 10000; }
    const range = hi - lo;
    const roughStep = range / targetCount;
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1, roughStep))));
    const norm = roughStep / pow10;
    const niceMult = norm <= 1 ? 1 : (norm <= 2 ? 2 : (norm <= 2.5 ? 2.5 : (norm <= 5 ? 5 : 10)));
    const step = niceMult * pow10;
    const niceMin = Math.floor(lo / step) * step;
    const niceMax = Math.ceil(hi / step) * step;
    const ticks = [];
    for (let v = niceMin; v <= niceMax + step * 0.001; v += step) {
      ticks.push(Math.abs(v) < step * 1e-6 ? 0 : Math.round(v));
    }
    return { niceMin, niceMax, ticks };
  }

  let pnlChartDragMode = "zoom"; // zoom | pan

  function getChartBasePoints(snaps, mode, range) {
    const realSnaps = snaps.filter(s => !s.is_forecast);
    const fcSnaps = snaps.filter(s => !!s.is_forecast);
    let pool = [];
    if (range === "1y") pool = realSnaps.slice(-12);
    else if (range === "3y") pool = realSnaps.slice(-36);
    else if (range === "real") pool = realSnaps;
    else if (range === "forecast") {
      pool = fcSnaps.length ? (realSnaps.length ? [realSnaps[realSnaps.length - 1], ...fcSnaps] : fcSnaps) : realSnaps.slice(-12);
    } else {
      pool = snaps; // "all" (real + forecast)
    }

    let nwFallbackSavings = false;
    let pts = [];
    if (mode === "networth") {
      const nwPool = pool.filter(s => Number(s.net_worth) > 0);
      if (nwPool.length) {
        pts = nwPool.map(s => ({ ym: s.ym, val: Number(s.net_worth), fc: !!s.is_forecast }));
      } else {
        const anyNw = realSnaps.filter(s => Number(s.net_worth) > 0);
        if (anyNw.length) {
          pts = anyNw.map(s => ({ ym: s.ym, val: Number(s.net_worth), fc: !!s.is_forecast }));
        } else {
          nwFallbackSavings = true;
          pts = pool.map(s => ({ ym: s.ym, val: Number(s.savings_twd) || 0, fc: !!s.is_forecast }));
        }
      }
    } else {
      pts = pool.map(s => ({
        ym: s.ym,
        val: mode === "invest" ? snapInvestTwd(s) : (Number(s.invest_pnl_twd) || 0),
        fc: !!s.is_forecast
      }));
    }
    return { pts, nwFallbackSavings, hasForecast: fcSnaps.length > 0 };
  }

  function buildSvgChart(snaps, mode) {
    if (!snaps.length) return `<div class="small-muted" style="text-align:center;padding:24px;">匯入歷史總表或建立第一筆月快照後，這裡會自動繪製成長曲線！</div>`;
    const { pts: basePts, nwFallbackSavings, hasForecast } = getChartBasePoints(snaps, mode, pnlChartRange);
    if (!basePts.length) return `<div class="small-muted" style="text-align:center;padding:24px;">尚無足夠資料可繪製圖表。</div>`;

    let sIdx = 0, eIdx = basePts.length - 1;
    if (pnlChartZoom && basePts.length >= 4) {
      sIdx = Math.max(0, Math.min(basePts.length - 2, pnlChartZoom.startIdx));
      eIdx = Math.max(sIdx + 1, Math.min(basePts.length - 1, pnlChartZoom.endIdx));
      if (sIdx === 0 && eIdx === basePts.length - 1) pnlChartZoom = null;
    } else {
      pnlChartZoom = null;
    }
    const isZoomed = !!pnlChartZoom && (sIdx > 0 || eIdx < basePts.length - 1);
    const pts = basePts.slice(sIdx, eIdx + 1);
    const hoverIdx = (pnlChartHoverIdx !== null && pnlChartHoverIdx >= 0 && pnlChartHoverIdx < pts.length) ? pnlChartHoverIdx : null;

    const W_SVG = 480, H_SVG = 192, padL = 58, padR = 14, padT = 16, padB = 26;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const vals = pts.map(p => p.val);
    const rawMin = mode === "pnl" ? Math.min(0, ...vals) : Math.min(...vals);
    const rawMax = mode === "pnl" ? Math.max(0, ...vals) : Math.max(...vals);
    const { niceMin: minV, niceMax: maxV, ticks } = calcNiceTicks(rawMin, rawMax, 4);
    const xAt = i => padL + (pts.length === 1 ? plotW / 2 : (i / (pts.length - 1)) * plotW);
    const yAt = v => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

    // Y-axis gridlines & formatted TWD amount labels
    let gridHtml = `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H_SVG - padB}" stroke="var(--border)" stroke-width="1" />`;
    ticks.forEach(tv => {
      const y = yAt(tv);
      const isZero = tv === 0;
      gridHtml += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W_SVG - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${isZero ? "1.2" : "0.8"}" ${isZero ? "" : `stroke-dasharray="3 3"`} opacity="${isZero ? "0.95" : "0.7"}" />`;
      gridHtml += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="var(--muted)">${fmtYAxisAmt(tv)}</text>`;
    });

    // Forecast boundary divider when mixing real & forecast
    const firstFcIdx = pts.findIndex(p => p.fc);
    if (firstFcIdx > 0) {
      const bx = xAt(firstFcIdx);
      gridHtml += `<line x1="${bx.toFixed(1)}" y1="${padT}" x2="${bx.toFixed(1)}" y2="${H_SVG - padB}" stroke="#F59E0B" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.85" />`;
      gridHtml += `<text x="${Math.min(W_SVG - padR - 2, bx + 3).toFixed(1)}" y="${padT + 9}" font-size="8.5" font-weight="700" fill="#D97706">預估▶</text>`;
    }

    let shapes = "";
    if (mode === "pnl") {
      const zeroY = yAt(0);
      const bw = Math.max(3, Math.min(18, plotW / Math.max(1, pts.length) - 1.5));
      pts.forEach((p, i) => {
        const x = xAt(i) - bw / 2;
        const y = p.val >= 0 ? yAt(p.val) : zeroY;
        const h = Math.max(1.5, Math.abs(yAt(p.val) - zeroY));
        const isH = hoverIdx === i;
        shapes += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${p.val >= 0 ? "#10B981" : "#EF4444"}" opacity="${isH ? "1" : (p.fc ? "0.45" : "0.85")}" ${isH ? `stroke="var(--ink)" stroke-width="1.2"` : ""}><title>${p.ym}: NT$${CV.fmt(p.val)}</title></rect>`;
      });
    } else {
      const realIdxList = pts.map((p, i) => (!p.fc ? i : -1)).filter(i => i >= 0);
      const allPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.val).toFixed(1)}`).join(" ");
      const realPath = realIdxList.map((idx, k) => `${k === 0 ? "M" : "L"}${xAt(idx).toFixed(1)},${yAt(pts[idx].val).toFixed(1)}`).join(" ");
      if (pts.some(p => p.fc)) shapes += `<path d="${allPath}" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="4 3" />`;
      if (realIdxList.length > 1) {
        const firstR = realIdxList[0], lastR = realIdxList[realIdxList.length - 1];
        const area = `${realPath} L${xAt(lastR).toFixed(1)},${H_SVG - padB} L${xAt(firstR).toFixed(1)},${H_SVG - padB} Z`;
        shapes += `<path d="${area}" fill="var(--primary)" opacity="0.12" />`;
        shapes += `<path d="${realPath}" fill="none" stroke="var(--primary)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />`;
      }
      const dotR = pts.length <= 18 ? 3.4 : (pts.length <= 40 ? 2.2 : 1.4);
      pts.forEach((p, i) => {
        const isLast = i === pts.length - 1;
        const isH = hoverIdx === i;
        const r = isH ? 5 : (isLast ? 4 : dotR);
        shapes += `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.val).toFixed(1)}" r="${r}" fill="${isH ? "#F59E0B" : (p.fc ? "#F59E0B" : "var(--primary)")}" stroke="var(--surface)" stroke-width="${(isLast || isH) ? 1.6 : 0.7}"><title>${p.ym}${p.fc ? " (預估)" : ""}: NT$${CV.fmt(p.val)}</title></circle>`;
      });
    }

    // Active crosshair when user tapped/hovered a point
    if (hoverIdx !== null) {
      const hx = xAt(hoverIdx), hy = yAt(pts[hoverIdx].val);
      shapes += `<line x1="${hx.toFixed(1)}" y1="${padT}" x2="${hx.toFixed(1)}" y2="${H_SVG - padB}" stroke="var(--primary)" stroke-width="1" stroke-dasharray="2 2" opacity="0.75" />`;
      shapes += `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4.8" fill="none" stroke="var(--primary)" stroke-width="1.8" />`;
    }

    // Dynamic X-axis labels (up to 5 non-overlapping ticks)
    const xTickCount = pts.length <= 2 ? pts.length : Math.min(5, pts.length);
    const xTickIndices = [];
    for (let k = 0; k < xTickCount; k++) {
      const idx = xTickCount === 1 ? 0 : Math.round((k / (xTickCount - 1)) * (pts.length - 1));
      if (!xTickIndices.includes(idx)) xTickIndices.push(idx);
    }
    const xLabelsHtml = xTickIndices.map((idx, k) => {
      const anchor = k === 0 ? "start" : (k === xTickIndices.length - 1 ? "end" : "middle");
      return `<text x="${xAt(idx).toFixed(1)}" y="${H_SVG - 6}" text-anchor="${anchor}" font-size="9.5" fill="var(--muted)">${pts[idx].ym}</text>`;
    }).join("");

    const activePt = hoverIdx !== null ? pts[hoverIdx] : pts[pts.length - 1];
    const peakV = Math.max(...vals);
    const lowV = Math.min(...vals);
    const presets = [
      ["1y", "近1年"],
      ["3y", "近3年"],
      ["real", "全部歷史"],
      ...(hasForecast ? [["all", "含預估"], ["forecast", "✨預估"]] : [])
    ];
    const canZoomIn = pts.length > 4;
    const canPanL = isZoomed && sIdx > 0;
    const canPanR = isZoomed && eIdx < basePts.length - 1;
    const minimapLeftPct = basePts.length > 1 ? (sIdx / (basePts.length - 1)) * 100 : 0;
    const minimapWidthPct = basePts.length > 1 ? Math.max(6, ((eIdx - sIdx) / (basePts.length - 1)) * 100) : 100;

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:6px;">
        <div class="pill-bar" style="padding:0;gap:4px;">
          ${presets.map(([k, lbl]) => `<button type="button" class="pill sub ${pnlChartRange === k ? "active" : ""}" data-pcr="${k}" style="padding:3px 8px;font-size:11px;">${lbl}</button>`).join("")}
        </div>
        <div style="display:flex;align-items:center;gap:3px;flex-wrap:wrap;">
          ${isZoomed ? `<button type="button" class="mini-btn" data-pc-drag="${pnlChartDragMode === "pan" ? "zoom" : "pan"}" style="padding:2px 6px;font-size:10.5px;color:var(--primary);">${pnlChartDragMode === "pan" ? "✋ 拖曳平移" : "🔍 框選放大"}</button>` : ""}
          <button type="button" class="mini-btn" data-pc-act="in" ${canZoomIn ? "" : "disabled"} style="padding:2px 6px;font-size:11px;${canZoomIn ? "" : "opacity:0.4;"}">🔍+</button>
          <button type="button" class="mini-btn" data-pc-act="out" ${isZoomed ? "" : "disabled"} style="padding:2px 6px;font-size:11px;${isZoomed ? "" : "opacity:0.4;"}">🔍−</button>
          ${isZoomed ? `<button type="button" class="mini-btn" data-pc-act="left" ${canPanL ? "" : "disabled"} style="padding:2px 5px;font-size:10.5px;${canPanL ? "" : "opacity:0.4;"}">◀</button>` : ""}
          ${isZoomed ? `<button type="button" class="mini-btn" data-pc-act="right" ${canPanR ? "" : "disabled"} style="padding:2px 5px;font-size:10.5px;${canPanR ? "" : "opacity:0.4;"}">▶</button>` : ""}
          ${isZoomed ? `<button type="button" class="mini-btn" data-pc-act="reset" style="padding:2px 6px;font-size:10.5px;color:var(--rose);">↺ 重置</button>` : ""}
        </div>
      </div>
      <div id="pnlChartReadout" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px;font-size:11px;color:var(--muted);padding:0 4px 4px;">
        <span>區間 ${fmtYAxisAmt(lowV)} ～ ${fmtYAxisAmt(peakV)}${mode === "networth" ? (nwFallbackSavings ? "（暫顯示月儲蓄）" : `（${pts.length} 筆）`) : `（${pts[0].ym}～${pts[pts.length - 1].ym}）`}</span>
        <span>${hoverIdx !== null ? "📌 " : "最新 "}<b>${activePt.ym}${activePt.fc ? " 預估" : ""}</b>：<b style="color:${mode === "pnl" ? (activePt.val >= 0 ? "var(--emerald)" : "var(--rose)") : "var(--ink)"};">${mode === "pnl" && activePt.val > 0 ? "+" : ""}NT$ ${CV.fmt(activePt.val)}</b></span>
      </div>
      <svg id="pnlChartSvg" viewBox="0 0 ${W_SVG} ${H_SVG}" data-base-len="${basePts.length}" data-sidx="${sIdx}" data-eidx="${eIdx}" style="width:100%;height:auto;display:block;touch-action:none;cursor:${isZoomed && pnlChartDragMode === "pan" ? "grab" : "crosshair"};user-select:none;">
        ${gridHtml}
        ${shapes}
        <rect id="pnlChartBrush" x="0" y="${padT}" width="0" height="${plotH}" fill="var(--primary)" opacity="0.18" stroke="var(--primary)" stroke-width="1" style="display:none;pointer-events:none;" />
        ${xLabelsHtml}
      </svg>
      ${isZoomed ? `
        <div style="margin-top:4px;padding:0 4px;">
          <div style="position:relative;height:6px;background:var(--surface-soft);border-radius:999px;overflow:hidden;border:1px solid var(--border);">
            <div style="position:absolute;top:0;bottom:0;left:${minimapLeftPct.toFixed(1)}%;width:${minimapWidthPct.toFixed(1)}%;background:var(--primary);border-radius:999px;opacity:0.75;"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-top:2px;">
            <span>${basePts[0].ym}</span>
            <span>已縮放顯示 ${pts.length} / ${basePts.length} 個月（可拖曳平移或按 ↺ 重置）</span>
            <span>${basePts[basePts.length - 1].ym}</span>
          </div>
        </div>` : `<div class="small-muted" style="text-align:center;font-size:10px;margin-top:3px;">💡 可在圖表上左右拖曳框選放大指定區間，或點選任一月份檢視精確金額</div>`}`;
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
    const realCurYmChk = CV.localYm();
    if (CV.getUser() && ensuredCurMonthYm !== realCurYmChk && !W.snapshots.some(s => s.ym === realCurYmChk && !s.is_forecast) && (W.snapshots.length || W.positions.length || W.accounts.length)) {
      ensureCurrentMonthSnapshot(CV.isCloud()).catch(() => {});
    }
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
        if (pnlYearFilter === "real") return !s.is_forecast;
        if (pnlYearFilter === "forecast") return !!s.is_forecast;
        if (pnlYearFilter !== "all" && !s.ym.startsWith(pnlYearFilter)) return false;
        return true;
      });

      const realToday = CV.localToday();
      const realCurYm = CV.localYm();
      const realDay = Number(realToday.slice(8, 10)) || 1;
      const prevYm = prevYmOf(realCurYm);
      const prevSnap = W.snapshots.find(s => s.ym === prevYm && !s.is_forecast);
      const prevLocked = Boolean(prevSnap && prevSnap.details && prevSnap.details.settled_locked);

      bodyHtml = `
        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pnl-fold="pnlAnnual">
            <span style="font-size:13.5px;font-weight:800;">📆 年度損益與基準總表</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="badge badge-primary">${annualViewYear === "all" ? "歷年總覽" : `${annualViewYear}年`}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.pnlAnnual ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.pnlAnnual ? `
            <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
              <div class="pill-bar" style="padding-bottom:2px;">
                <button type="button" class="pill sub ${annualViewYear === "all" ? "active" : ""}" data-ann-yr="all">歷年總覽</button>
                ${years.map(y => `<button type="button" class="pill sub ${annualViewYear === y ? "active" : ""}" data-ann-yr="${y}">${y}年</button>`).join("")}
              </div>
              ${annCardHtml || `<div class="small-muted" style="padding:10px 0;">匯入歷史總表後自動呈現歷年年度損益與 Benchmark 對比。</div>`}
            </div>` : ""}
        </div>

        <div class="card">
          <div class="row-btns" style="margin-top:0;margin-bottom:10px;gap:8px;">
            <button id="openSnapWizardBtn" type="button" class="primary-btn" style="flex:1;padding:9px 10px;font-size:13px;">📸 月底結算精靈</button>
            ${realDay <= 10 && !prevLocked ? `<button id="openPrevMonthCloseBtn" type="button" class="ghost-btn" data-prev-ym="${prevYm}" style="flex:0 0 auto;padding:9px 11px;font-size:12.5px;border-color:var(--primary);color:var(--primary);font-weight:800;white-space:nowrap;">📸 結算上月 (${prevYm})</button>` : ""}
          </div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill sub ${pnlChartMode === "invest" ? "active" : ""}" data-pcm="invest">📈 投資總資產</button>
            <button type="button" class="pill sub ${pnlChartMode === "pnl" ? "active" : ""}" data-pcm="pnl">📊 月投資損益</button>
            <button type="button" class="pill sub ${pnlChartMode === "networth" ? "active" : ""}" data-pcm="networth">💎 淨資產</button>
          </div>
          <div class="chart-box">${buildSvgChart(sorted, pnlChartMode)}</div>
        </div>

        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pnl-fold="pnlMonthly">
            <span style="font-size:13.5px;font-weight:800;">📅 逐月損益明細（改任一月自動重算隔月）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="badge badge-primary">${sorted.length} 個月</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.pnlMonthly ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.pnlMonthly ? `
          <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
          <div class="pill-bar">
            <button type="button" class="pill sub ${pnlYearFilter === "real" ? "active" : ""}" data-pyf="real">📋 實際歷史</button>
            ${sorted.some(s => s.is_forecast) ? `<button type="button" class="pill sub ${pnlYearFilter === "forecast" ? "active" : ""}" data-pyf="forecast">✨ 預估</button>` : ""}
            ${sorted.some(s => s.is_forecast) ? `<button type="button" class="pill sub ${pnlYearFilter === "all" ? "active" : ""}" data-pyf="all">全部(含預估)</button>` : ""}
            ${years.map(y => `<button type="button" class="pill sub ${pnlYearFilter === y ? "active" : ""}" data-pyf="${y}">${y}</button>`).join("")}
            <button id="openRsuModalBtn" type="button" class="pill sub" style="color:var(--primary);border-color:var(--primary);">✨ 更新 RSU 預估</button>
          </div>
          ${list.length ? (() => {
            let sumPnl = 0, sumInc = 0, sumExp = 0, sumSettle = 0;
            list.forEach(s => {
              const d = ensureSnapDetails(s);
              const pnl = Number(s.invest_pnl_twd) || 0;
              const salSum = (Number(d.inc.salary) || 0) + (Number(d.inc.pension_match) || 0) + (Number(d.inc.rsu) || 0);
              const intSum = (Number(d.inc.int_cash) || 0) + (Number(d.inc.int_twd_cd) || 0) + (Number(d.inc.int_fx_cd) || 0) +
                             (Number(d.inc.int_twd_ins) || 0) + (Number(d.inc.int_fx_ins) || 0) + (Number(d.inc.int_card) || 0);
              const incDetailSum = salSum + intSum;
              const mInc = incDetailSum > 0 ? incDetailSum : Math.round((Number(s.income_twd) || 0) - pnl);
              const mExp = Number(s.expense_twd) || 0;
              const lPrin = (Number(d.exp.mortgage_prin) || 0) + (Number(d.exp.loan_prin) || 0);
              sumPnl += pnl;
              sumInc += mInc;
              sumExp += mExp;
              sumSettle += Math.round(mInc - (mExp - lPrin) + pnl);
            });
            const fltLbl = pnlYearFilter === "real" ? "實際歷年合計" : (pnlYearFilter === "all" ? "全部(含預估)合計" : (pnlYearFilter === "forecast" ? "✨ 預估合計" : `${pnlYearFilter} 年總損益`));
            return `
              <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:9px 10px;margin:4px 0 8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                  <span style="font-size:12px;font-weight:800;">📊 ${CV.esc(fltLbl)}（共 ${list.length} 個月）</span>
                  <b class="w-amt" style="font-size:13.5px;color:${sumPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumPnl >= 0 ? "+" : ""}NT$ ${CV.fmt(sumPnl)}</b>
                </div>
                <div class="pnl-expand-stats" style="margin-bottom:0;">
                  <div class="pnl-expand-stat">
                    <small>💰 合計總收入</small>
                    <b style="color:var(--emerald);">+NT$ ${CV.fmt(sumInc)}</b>
                  </div>
                  <div class="pnl-expand-stat">
                    <small>💸 合計總支出</small>
                    <b style="color:var(--rose);">-NT$ ${CV.fmt(sumExp)}</b>
                  </div>
                  <div class="pnl-expand-stat">
                    <small>📈 合計投資損益</small>
                    <b style="color:${sumPnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${sumPnl >= 0 ? "+" : ""}NT$ ${CV.fmt(sumPnl)}</b>
                  </div>
                  <div class="pnl-expand-stat">
                    <small>🏦 合計結算（含還本）</small>
                    <b style="color:${sumSettle >= 0 ? "var(--primary)" : "var(--rose)"};">${sumSettle >= 0 ? "+" : ""}NT$ ${CV.fmt(sumSettle)}</b>
                  </div>
                </div>
              </div>`;
          })() : ""}
          ${list.length ? list.map(s => {
            const d = ensureSnapDetails(s);
            const invTwd = snapInvestTwd(s);
            const pnl = Number(s.invest_pnl_twd) || 0;
            const nw = Number(s.net_worth) || 0;
            return `
              <details style="padding:8px 0;border-bottom:1px solid var(--border);">
                <summary style="font-size:13.5px;">
                  <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;">
                    <b style="font-variant-numeric:tabular-nums;">${CV.esc(s.ym)}</b>
                    ${s.is_forecast ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">✨ RSU預估</span>` : ""}
                    ${d.settled_locked ? `<span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">🔒 已結算</span>` : ""}
                    ${nw > 0 ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">💎 含淨值</span>` : ""}
                  </span>
                  <span class="pnl-sum-amt" style="color:${pnl >= 0 ? "var(--emerald)" : "var(--rose)"};">
                    ${pnl >= 0 ? "+" : ""}NT$ ${CV.fmt(pnl)}
                  </span>
                </summary>
                <div style="margin-top:8px;padding:9px;border-radius:10px;background:var(--surface-soft);font-size:12px;">
                  <div class="pnl-expand-stats">
                    <div class="pnl-expand-stat">
                      <small>📈 投資總資產</small>
                      <b>NT$ ${CV.fmt(invTwd)}</b>
                    </div>
                    <div class="pnl-expand-stat">
                      <small>💎 淨資產快照</small>
                      <b style="color:${nw > 0 ? "var(--primary)" : "var(--muted)"};">${nw > 0 ? `NT$ ${CV.fmt(nw)}` : "未紀錄"}</b>
                    </div>
                  </div>
                  <div style="font-weight:800;margin-bottom:4px;">📊 各項投資當月損益 (NT$)</div>
                  <div class="form-2" style="margin-bottom:8px;gap:3px 8px;">
                    <div>🇺🇸 美股：<b class="w-amt" style="color:${d.pnl.us_stock_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.us_stock_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.us_stock_twd)}</b></div>
                    <div>🏦 美債：<b class="w-amt" style="color:${d.pnl.us_bond_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.us_bond_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.us_bond_twd)}</b></div>
                    <div>🎁 RSU：<b class="w-amt" style="color:${d.pnl.rsu_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.rsu_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.rsu_twd)}</b></div>
                    <div>🇹🇼 台股：<b class="w-amt" style="color:${d.pnl.tw_stock_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.tw_stock_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.tw_stock_twd)}</b></div>
                    <div>📉 期貨：<b class="w-amt" style="color:${d.pnl.tw_futures_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.tw_futures_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.tw_futures_twd)}</b></div>
                    <div>🏢 福儲：<b class="w-amt" style="color:${d.pnl.pension_twd >= 0 ? "var(--emerald)" : "var(--rose)"};">${d.pnl.pension_twd >= 0 ? "+" : ""}${CV.fmt(d.pnl.pension_twd)}</b></div>
                  </div>
                  ${(() => {
                    const salSum = (Number(d.inc.salary) || 0) + (Number(d.inc.pension_match) || 0) + (Number(d.inc.rsu) || 0);
                    const intSum = (Number(d.inc.int_cash) || 0) + (Number(d.inc.int_twd_cd) || 0) + (Number(d.inc.int_fx_cd) || 0) +
                                   (Number(d.inc.int_twd_ins) || 0) + (Number(d.inc.int_fx_ins) || 0) + (Number(d.inc.int_card) || 0);
                    const incDetailSum = salSum + intSum;
                    const monthIncOnly = incDetailSum > 0 ? incDetailSum : Math.round((Number(s.income_twd) || 0) - pnl);
                    const monthExpTot = Number(s.expense_twd) || 0;
                    const loanPrinSum = (Number(d.exp.mortgage_prin) || 0) + (Number(d.exp.loan_prin) || 0);
                    const monthSettle = Math.round(monthIncOnly - (monthExpTot - loanPrinSum) + pnl);
                    return `
                    <div style="padding-top:7px;border-top:1px dashed var(--border);">
                      <div class="pnl-expand-stats" style="margin-bottom:5px;">
                        <div class="pnl-expand-stat">
                          <small>💰 月總收入（所有收入）</small>
                          <b style="color:var(--emerald);">+NT$ ${CV.fmt(monthIncOnly)}</b>
                        </div>
                        <div class="pnl-expand-stat">
                          <small>💸 月總支出（所有支出）</small>
                          <b style="color:var(--rose);">-NT$ ${CV.fmt(monthExpTot)}</b>
                          ${loanPrinSum > 0 ? `<div class="small-muted" style="font-size:9.5px;margin-top:1px;">含房信貸還本 NT$${CV.fmt(loanPrinSum)}</div>` : ""}
                        </div>
                        <div class="pnl-expand-stat">
                          <small>📈 投資損益（當月投資）</small>
                          <b style="color:${pnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${pnl >= 0 ? "+" : ""}NT$ ${CV.fmt(pnl)}</b>
                        </div>
                        <div class="pnl-expand-stat">
                          <small>🏦 當月結算（還本計入儲蓄）</small>
                          <b style="color:${monthSettle >= 0 ? "var(--primary)" : "var(--rose)"};">${monthSettle >= 0 ? "+" : ""}NT$ ${CV.fmt(monthSettle)}</b>
                          <div class="small-muted" style="font-size:9.5px;margin-top:1px;">收 − (支−還本) ＋ 投資</div>
                        </div>
                      </div>
                      <div class="small-muted" style="font-size:11px;">💱 結算匯率：USD ${s.fx_usd}</div>
                    </div>`;
                  })()}
                  <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:7px;">
                    <button type="button" class="mini-btn" style="color:var(--primary);" data-snap-edit="${s.id}">✏️ 編輯此月（自動連動重算）</button>
                    <button type="button" class="mini-btn" style="color:var(--rose);" data-snap-del="${s.id}">✕ 刪除</button>
                  </div>
                </div>
              </details>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:14px;">尚無快照紀錄。</div>`}
          </div>` : ""}
        </div>`;
    } else if (pnlSub === "fire") {
      // P0: FIRE Retirement Planning Dashboard (5Y / 7.5Y / 10Y Tracks vs Live Net Worth & Liquid Assets!)
      const t = computeTotals();
      const liveNwWan = Number((t.netWorth / 10000).toFixed(1));
      const liveLiqWan = Number((t.liquidAssets / 10000).toFixed(1));
      const liveMtgWan = Number((t.fixedDebt / 10000).toFixed(1));
      const liveLoanWan = Number((t.loanDebt / 10000).toFixed(1));
      const fireTx = W.transactions.find(x => x.tx_type === "fire_plan");
      const fm = (fireTx && fireTx.meta) || {};
      const quarters = Array.isArray(fm.quarters) ? fm.quarters : [];
      const plans = Array.isArray(fm.plans) ? fm.plans : [
        { key: "p5", label: "5年計畫 (40歲)", target_q: 20, target_nw_wan: 13000, target_liq_wan: 11125 },
        { key: "p75", label: "7.5年計畫 (42.5歲)", target_q: 30, target_nw_wan: 13000, target_liq_wan: 10736 },
        { key: "p10", label: "10年計畫 (45歲)", target_q: 40, target_nw_wan: 12994, target_liq_wan: 10339 }
      ];
      const today = CV.localToday();
      let curQIdx = 0;
      quarters.forEach((q, idx) => { if (q.d && q.d <= today) curQIdx = idx; });
      const curQ = quarters[curQIdx] || {};
      const isLiq = fireChartMetric === "liq";
      const curValWan = isLiq ? liveLiqWan : liveNwWan;

      let fireChartHtml = `<div class="small-muted" style="text-align:center;padding:18px;">尚未匯入退休規劃表，請點擊下方按鈕新增或編輯目標。</div>`;
      if (quarters.length >= 2) {
        const W_S = 480, H_S = 205, pL = 52, pR = 14, pT = 16, pB = 26;
        const plotW = W_S - pL - pR, plotH = H_S - pT - pB;
        const k5 = isLiq ? "p5_liq" : "p5_nw";
        const k75 = isLiq ? "p75_liq" : "p75_nw";
        const k10 = isLiq ? "p10_liq" : "p10_nw";
        const kAct = isLiq ? "act_liq" : "act_nw";
        const allVals = [curValWan];
        quarters.forEach(q => {
          [q[k5], q[k75], q[k10], q[kAct]].forEach(v => { if (Number(v) > 0) allVals.push(Number(v)); });
        });
        const { niceMin, niceMax, ticks } = calcNiceTicks(Math.min(...allVals) * 0.92, Math.max(...allVals) * 1.03, 4);
        const xAt = i => pL + (i / (quarters.length - 1)) * plotW;
        const yAt = v => pT + (1 - (v - niceMin) / (niceMax - niceMin)) * plotH;
        const pathOf = key => {
          const pts = quarters.map((q, i) => Number(q[key]) > 0 ? { i, v: Number(q[key]) } : null).filter(Boolean);
          return pts.map((p, k) => `${k === 0 ? "M" : "L"}${xAt(p.i).toFixed(1)},${yAt(p.v).toFixed(1)}`).join(" ");
        };
        const actPts = quarters.map((q, i) => Number(q[kAct]) > 0 ? { i, v: Number(q[kAct]), q: q.q, d: q.d } : null).filter(Boolean);
        let grid = `<line x1="${pL}" y1="${pT}" x2="${pL}" y2="${H_S - pB}" stroke="var(--border)" />`;
        ticks.forEach(tv => {
          const y = yAt(tv);
          grid += `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W_S - pR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" opacity="0.7" />`;
          grid += `<text x="${pL - 5}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="9" font-weight="700" fill="var(--muted)">${tv >= 10000 ? (tv / 10000).toFixed(2).replace(/\.?0+$/, "") + "億" : tv + "萬"}</text>`;
        });
        const p5Path = pathOf(k5), p75Path = pathOf(k75), p10Path = pathOf(k10);
        const actPath = actPts.map((p, k) => `${k === 0 ? "M" : "L"}${xAt(p.i).toFixed(1)},${yAt(p.v).toFixed(1)}`).join(" ");
        const xMarks = [0, 8, 20, 30, quarters.length - 1].filter((v, idx, arr) => v < quarters.length && arr.indexOf(v) === idx);
        fireChartHtml = `
          <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10.5px;color:var(--muted);margin-bottom:4px;">
            <span><b style="color:#10B981;">━━</b> 5年計畫</span>
            <span><b style="color:#2563EB;">━━</b> 7.5年計畫</span>
            <span><b style="color:#F59E0B;">┅┅</b> 10年計畫</span>
            <span><b style="color:#EF4444;">●</b> 實際進度</span>
          </div>
          <svg viewBox="0 0 ${W_S} ${H_S}" style="width:100%;height:auto;display:block;">
            ${grid}
            ${p10Path ? `<path d="${p10Path}" fill="none" stroke="#F59E0B" stroke-width="1.8" stroke-dasharray="4 3" />` : ""}
            ${p75Path ? `<path d="${p75Path}" fill="none" stroke="#2563EB" stroke-width="2" />` : ""}
            ${p5Path ? `<path d="${p5Path}" fill="none" stroke="#10B981" stroke-width="2.2" />` : ""}
            ${actPts.length > 1 ? `<path d="${actPath}" fill="none" stroke="#EF4444" stroke-width="2.6" stroke-linecap="round" />` : ""}
            ${actPts.map(p => `<circle cx="${xAt(p.i).toFixed(1)}" cy="${yAt(p.v).toFixed(1)}" r="3.4" fill="#EF4444" stroke="var(--surface)" stroke-width="1.2"><title>${p.q} (${p.d}): ${p.v}萬</title></circle>`).join("")}
            <circle cx="${xAt(Math.min(quarters.length - 1, curQIdx + 0.3)).toFixed(1)}" cy="${yAt(curValWan).toFixed(1)}" r="5" fill="#EF4444" stroke="#fff" stroke-width="1.8"><title>即時 (${today}): ${curValWan}萬</title></circle>
            ${xMarks.map((idx, k) => `<text x="${xAt(idx).toFixed(1)}" y="${H_S - 6}" text-anchor="${k === 0 ? "start" : (k === xMarks.length - 1 ? "end" : "middle")}" font-size="9" fill="var(--muted)">${quarters[idx].d.slice(0, 7)}</text>`).join("")}
          </svg>`;
      }

      const initDebtWan = quarters.length ? ((Number(quarters[0].mtg) || 0) + (Number(quarters[0].loan) || 0)) : (liveMtgWan + liveLoanWan);
      const curDebtWan = liveMtgWan + liveLoanWan;
      const debtPaidWan = Math.max(0, Number((initDebtWan - curDebtWan).toFixed(1)));
      const debtRedPct = initDebtWan > 0 ? Math.min(100, Math.max(0, (debtPaidWan / initDebtWan) * 100)) : 0;

      bodyHtml = `
        <div class="card vault-hero" style="background:linear-gradient(135deg,#0F172A,#1E3A8A 60%,#065F46);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-size:12px;opacity:0.9;font-weight:700;">🔥 FIRE 退休規劃儀表板</span>
            <button type="button" id="fireRecordQBtn" class="badge badge-glass" style="border:none;cursor:pointer;font-family:inherit;padding:4px 9px;">📝 紀錄本季檢核</button>
          </div>
          <div class="kpi-strip" style="margin:10px 0 6px;">
            <div class="hero-box">💎 即時總淨值<b>${CV.fmt(liveNwWan)} 萬</b><small style="opacity:0.8;">目標 ${CV.fmt(fm.target_nw_wan || 13000)} 萬 (${((liveNwWan / (fm.target_nw_wan || 13000)) * 100).toFixed(1)}%)</small></div>
            <div class="hero-box">💧 即時總流動資產<b style="color:#A7F3D0;">${CV.fmt(liveLiqWan)} 萬</b><small style="opacity:0.8;">檢核點：${CV.esc(curQ.q || "—")} (${CV.esc(curQ.d || today)})</small></div>
          </div>
          <div style="font-size:11px;opacity:0.88;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
            <span>🏡 剩餘房貸 ${CV.fmt(liveMtgWan)}萬・💳 信貸 ${CV.fmt(liveLoanWan)}萬</span>
            <span>已去槓桿 ${CV.fmt(debtPaidWan)}萬 (${debtRedPct.toFixed(1)}%)</span>
          </div>
        </div>

        <div class="card" style="padding:11px 13px;">
          <div class="sec-title" style="margin-bottom:8px;">
            <span>🎯 三賽道進度對比（${CV.esc(curQ.q || "即時")}）</span>
            <div style="display:flex;gap:4px;">
              <button type="button" class="pill sub ${!isLiq ? "active" : ""}" data-firem="nw" style="padding:2px 8px;font-size:11px;">總淨值</button>
              <button type="button" class="pill sub ${isLiq ? "active" : ""}" data-firem="liq" style="padding:2px 8px;font-size:11px;">流動資產</button>
            </div>
          </div>
          ${plans.map(pl => {
            const qKey = `${pl.key}_${isLiq ? "liq" : "nw"}`;
            const finalTarget = isLiq ? Number(pl.target_liq_wan) : Number(pl.target_nw_wan);
            const curPlanTarget = Number(curQ[qKey]) || 0;
            const diffWan = curPlanTarget > 0 ? Number((curValWan - curPlanTarget).toFixed(1)) : null;
            const pct = finalTarget > 0 ? Math.min(100, (curValWan / finalTarget) * 100) : 0;
            const barClr = pl.key === "p5" ? "#10B981" : (pl.key === "p75" ? "#2563EB" : "#F59E0B");
            return `
              <div style="padding:7px 9px;background:var(--surface-soft);border-radius:10px;border:1px solid var(--border);margin-bottom:7px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px;gap:6px;">
                  <b>${CV.esc(pl.label)}</b>
                  <span style="font-size:11px;font-weight:800;color:${(diffWan ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">
                    ${diffWan !== null ? `${diffWan >= 0 ? "領先" : "落後"} ${CV.fmt(Math.abs(diffWan))}萬（本季目標 ${CV.fmt(curPlanTarget)}萬）` : `終極目標 ${CV.fmt(finalTarget)}萬`}
                  </span>
                </div>
                <div class="prog-track" style="margin:0 0 3px;"><div class="prog-fill" style="width:${pct.toFixed(1)}%;background:${barClr};"></div></div>
                <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--muted);">
                  <span>目前 ${CV.fmt(curValWan)}萬 / 目標 ${CV.fmt(finalTarget)}萬</span>
                  <b>${pct.toFixed(1)}%</b>
                </div>
              </div>`;
          }).join("")}
          <div class="chart-box" style="margin-top:8px;">${fireChartHtml}</div>
        </div>

        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pnl-fold="fireTable">
            <span style="font-size:13.5px;font-weight:800;">📋 退休規劃季度檢核表（共 ${quarters.length} 季）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="small-muted" style="font-size:11.5px;">${foldPref.fireTable ? "收合" : "展開"}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.fireTable ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.fireTable ? `
            <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);overflow-x:auto;">
              <table class="ins-tbl">
                <thead><tr><th>季度</th><th>日期</th><th>歲</th><th>實際淨值</th><th>5年目標</th><th>7.5年目標</th><th>10年目標</th></tr></thead>
                <tbody>
                  ${quarters.map((q, idx) => `
                    <tr style="${idx === curQIdx ? "background:var(--primary-soft);font-weight:800;" : ""}">
                      <td><b>${CV.esc(q.q)}</b></td>
                      <td>${CV.esc(q.d)}</td>
                      <td>${q.age || ""}</td>
                      <td style="color:${Number(q.act_nw) > 0 ? "var(--primary)" : "var(--muted)"};font-weight:700;">${Number(q.act_nw) > 0 ? CV.fmt(q.act_nw) + "萬" : "—"}</td>
                      <td>${q.p5_nw ? CV.fmt(q.p5_nw) + "萬" : "—"}</td>
                      <td>${q.p75_nw ? CV.fmt(q.p75_nw) + "萬" : "—"}</td>
                      <td>${q.p10_nw ? CV.fmt(q.p10_nw) + "萬" : "—"}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>` : ""}
        </div>`;
    } else {
      // Cashflow & Cross-Bucket Transfers (Default: current month, pill-bar consistent with Monthly PnL!)
      const cfQ = cfSearchQ.trim().toLowerCase();
      const cfAll = W.transactions
        .filter(tx => tx.tx_type === "cashflow")
        .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
      const cfYearMap = new Map();
      cfAll.forEach(tx => {
        const yr = String(tx.tx_date || "").slice(0, 4);
        if (/^\d{4}$/.test(yr)) cfYearMap.set(yr, (cfYearMap.get(yr) || 0) + 1);
      });
      const cfYears = Array.from(cfYearMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
      if (cfYearFilter !== "cur_ym" && cfYearFilter !== "all" && !cfYearMap.has(cfYearFilter)) {
        cfYearFilter = "cur_ym";
        cfMonthFilter = "all";
      }

      const cfMonthMap = new Map();
      if (/^\d{4}$/.test(cfYearFilter)) {
        cfAll.forEach(tx => {
          const dt = String(tx.tx_date || "");
          if (!dt.startsWith(cfYearFilter)) return;
          const mm = dt.slice(5, 7);
          if (/^\d{2}$/.test(mm)) cfMonthMap.set(mm, (cfMonthMap.get(mm) || 0) + 1);
        });
      }
      const cfMonths = Array.from(cfMonthMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
      if (cfMonthFilter !== "all" && !cfMonthMap.has(cfMonthFilter)) cfMonthFilter = "all";

      const cfList = cfAll.filter(tx => {
        const dt = String(tx.tx_date || "");
        if (cfYearFilter === "cur_ym") {
          if (!dt.startsWith(ym)) return false;
        } else if (cfYearFilter !== "all") {
          if (dt.slice(0, 4) !== cfYearFilter) return false;
          if (cfMonthFilter !== "all" && dt.slice(5, 7) !== cfMonthFilter) return false;
        }
        if (cfBucketFilter !== "all" && tx.symbol !== cfBucketFilter && !(tx.meta && tx.meta.bucket === cfBucketFilter)) return false;
        const amt = Number(tx.amount) || 0;
        if (cfDirFilter === "in" && amt < 0) return false;
        if (cfDirFilter === "out" && amt >= 0) return false;
        if (cfQ && !`${tx.name || ""} ${tx.tx_date || ""} ${tx.broker || ""} ${tx.note || ""} ${tx.currency || ""} ${tx.amount || ""}`.toLowerCase().includes(cfQ)) return false;
        return true;
      });

      const cfHasAdvFilt = Boolean(cfSearchQ || cfBucketFilter !== "all" || cfDirFilter !== "all");
      const cfAdvCnt = (cfSearchQ ? 1 : 0) + (cfBucketFilter !== "all" ? 1 : 0) + (cfDirFilter !== "all" ? 1 : 0);
      let cfInTwd = 0, cfOutTwd = 0;
      cfList.forEach(tx => {
        const amt = Number(tx.amount) || 0;
        const twd = (tx.meta && Number(tx.meta.twd_amount)) || (tx.currency === "USD" ? Math.round(amt * (Number(tx.meta && tx.meta.fx_rate) || fxRate("USD"))) : Math.round(amt));
        if (twd >= 0) cfInTwd += twd;
        else cfOutTwd += Math.abs(twd);
      });
      const cfNetTwd = cfInTwd - cfOutTwd;
      const cfRangeLbl = cfYearFilter === "cur_ym"
        ? `${ym} 當月合計`
        : (cfYearFilter === "all"
            ? "全部歷年合計"
            : (cfMonthFilter !== "all" ? `${cfYearFilter}-${cfMonthFilter} 合計` : `${cfYearFilter} 年合計`));

      bodyHtml = `
        <div class="card" id="cfFormCard">
          <div class="sec-title">
            <span>💸 資金調度／現金流入＆流出</span>
            <div style="display:flex;gap:5px;">
              <button type="button" class="pill sub ${cfMode === "transfer" ? "active" : ""}" data-cfmode="transfer">🔁 跨桶互轉</button>
              <button type="button" class="pill sub ${cfMode === "single" ? "active" : ""}" data-cfmode="single">➕ 單邊入出金</button>
            </div>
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
              <label class="lbl">USD 匯率（預帶即期買入・可改）</label>
              <input id="cfFxInp" class="inp" type="number" step="0.001" value="${fxRate("USD")}" />
            </div>
            <div><label class="lbl">等值台幣（自動換算・可手改）</label><input id="cfTwdInp" class="inp" type="number" step="any" placeholder="自動換算" /></div>
          </div>
          <div style="margin-bottom:8px;">
            <label class="lbl">備註</label><input id="cfNoteInp" class="inp" type="text" placeholder="例：匯款買美股、債息轉買 QQQ、期貨入金" />
          </div>
          <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;margin-bottom:7px;cursor:pointer;">
            <input type="checkbox" id="cfSyncSnapChk" checked /> 同步累加至當月損益快照
          </label>
          <div id="cfSnapWarnBox" style="display:none;background:var(--gold-soft);border:1px solid color-mix(in srgb,var(--gold) 35%,transparent);border-radius:9px;padding:7px 9px;margin-bottom:8px;font-size:11.5px;line-height:1.45;"></div>
          <button id="cfSaveBtn" type="button" class="primary-btn">✅ 記錄現金流並自動重算當月損益</button>
        </div>

        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-pnl-fold="cfList">
            <span style="font-size:13.5px;font-weight:800;">📜 歷史現金流紀錄</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="badge badge-primary">${cfList.length}${cfList.length !== cfAll.length ? ` / ${cfAll.length}` : ""} 筆</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.cfList ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.cfList ? `
            <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
              <div class="pill-bar">
                <button type="button" class="pill sub ${cfYearFilter === "cur_ym" ? "active" : ""}" data-cfyf="cur_ym">📅 當月 (${CV.esc(ym)})</button>
                <button type="button" class="pill sub ${cfYearFilter === "all" ? "active" : ""}" data-cfyf="all">📋 全部</button>
                ${cfYears.map(([yr]) => `<button type="button" class="pill sub ${cfYearFilter === yr ? "active" : ""}" data-cfyf="${yr}">${yr}</button>`).join("")}
              </div>
              ${/^\d{4}$/.test(cfYearFilter) && cfMonths.length > 1 ? `
                <div class="pill-bar" style="padding-top:2px;padding-bottom:4px;">
                  <button type="button" class="pill sub ${cfMonthFilter === "all" ? "active" : ""}" data-cfmf="all">全年</button>
                  ${cfMonths.map(([mm, cnt]) => `<button type="button" class="pill sub ${cfMonthFilter === mm ? "active" : ""}" data-cfmf="${mm}">${Number(mm)}月 (${cnt})</button>`).join("")}
                </div>` : ""}
              <details ${cfHasAdvFilt ? "open" : ""} style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:6px 9px;margin:4px 0 8px;">
                <summary style="font-size:12px;font-weight:700;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
                  <span>🔍 搜尋與條件篩選${cfAdvCnt ? ` <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${cfAdvCnt}</span>` : ""}</span>
                  ${(cfHasAdvFilt || cfYearFilter !== "cur_ym") ? `<span class="small-muted" style="font-size:11px;">點此調整</span>` : ""}
                </summary>
                <div style="margin-top:7px;">
                  <div style="display:flex;gap:5px;margin-bottom:6px;align-items:center;">
                    <input id="cfSearchInp" class="inp" type="search" value="${CV.esc(cfSearchQ)}" placeholder="🔍 搜尋項目 / 備註 / 金額..." style="flex:1;padding:6px 9px;font-size:12px;" />
                    ${(cfHasAdvFilt || cfYearFilter !== "cur_ym") ? `<button type="button" id="cfClearFiltBtn" class="mini-btn" style="color:var(--rose);white-space:nowrap;">重設</button>` : ""}
                  </div>
                  <div class="pill-bar" style="padding-bottom:4px;">
                    <button type="button" class="pill sub ${cfDirFilter === "all" ? "active" : ""}" data-cfdir="all">全部流向</button>
                    <button type="button" class="pill sub ${cfDirFilter === "in" ? "active" : ""}" data-cfdir="in">➕ 僅流入</button>
                    <button type="button" class="pill sub ${cfDirFilter === "out" ? "active" : ""}" data-cfdir="out">➖ 僅流出</button>
                  </div>
                  <div class="pill-bar" style="padding-bottom:2px;">
                    <button type="button" class="pill sub ${cfBucketFilter === "all" ? "active" : ""}" data-cfbf="all">全部資產桶</button>
                    ${Object.entries(CF_BUCKETS).map(([k, v]) => `<button type="button" class="pill sub ${cfBucketFilter === k ? "active" : ""}" data-cfbf="${k}">${v.label}</button>`).join("")}
                  </div>
                </div>
              </details>
              ${cfList.length ? `
                <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:8px 10px;margin:0 0 8px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;">
                    <span style="font-size:12px;font-weight:800;">📊 ${CV.esc(cfRangeLbl)}（共 ${cfList.length} 筆）</span>
                    <b class="w-amt" style="font-size:13px;color:${cfNetTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${cfNetTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(cfNetTwd)}</b>
                  </div>
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11.5px;">
                    <div style="background:var(--surface);border-radius:8px;padding:5px 8px;display:flex;justify-content:space-between;">
                      <span class="small-muted">➕ 總流入</span>
                      <b style="color:var(--emerald);">+NT$ ${CV.fmt(cfInTwd)}</b>
                    </div>
                    <div style="background:var(--surface);border-radius:8px;padding:5px 8px;display:flex;justify-content:space-between;">
                      <span class="small-muted">➖ 總流出</span>
                      <b style="color:var(--rose);">-NT$ ${CV.fmt(cfOutTwd)}</b>
                    </div>
                  </div>
                </div>` : ""}
              ${cfList.slice(0, 80).map(tx => {
                const amt = Number(tx.amount) || 0;
                return `
                  <div class="pos-row">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:13px;">${CV.esc(tx.name)}</div>
                      <div class="small-muted">${CV.esc(tx.tx_date)}・${CV.esc(tx.broker || "")}${tx.meta && tx.meta.twd_amount && tx.currency !== "TWD" ? `・NT$${CV.fmt(tx.meta.twd_amount)}` : ""}</div>
                    </div>
                    <b style="color:${amt >= 0 ? "var(--emerald)" : "var(--rose)"};white-space:nowrap;">${amt >= 0 ? "+" : ""}${tx.currency} ${CV.fmt(amt)}</b>
                    <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                      <button type="button" class="del-btn" data-cf-clone="${tx.id}" title="一鍵複製此筆現金流">📋</button>
                      <button type="button" class="del-btn" data-cf-edit="${tx.id}" title="編輯">✏️</button>
                      <button type="button" class="del-btn" data-cf-del="${tx.id}" title="刪除">✕</button>
                    </div>
                  </div>`;
              }).join("") || `<div class="small-muted" style="text-align:center;padding:12px;">${cfYearFilter === "cur_ym" ? `${CV.esc(ym)} 尚無現金流紀錄（可點上方「📋 全部」或年份檢視歷史）。` : "尚無符合條件的現金流紀錄。"}</div>`}
            </div>` : ""}
        </div>`;
    }

    mount.innerHTML = `
      <div class="seg-tabs">
        <button type="button" class="seg-btn ${pnlSub === "summary" ? "active" : ""}" data-psub="summary">📊 損益與基準</button>
        <button type="button" class="seg-btn ${pnlSub === "cashflow" ? "active" : ""}" data-psub="cashflow">💸 資金調度</button>
        <button type="button" class="seg-btn ${pnlSub === "fire" ? "active" : ""}" data-psub="fire">🔥 退休規劃</button>
      </div>
      ${bodyHtml}
    `;

    mount.querySelectorAll("[data-psub]").forEach(b => b.addEventListener("click", () => { pnlSub = b.dataset.psub; renderPnl(); }));
    mount.querySelectorAll("[data-firem]").forEach(b => b.addEventListener("click", () => { fireChartMetric = b.dataset.firem; renderPnl(); }));
    const frBtn = document.getElementById("fireRecordQBtn");
    if (frBtn) frBtn.addEventListener("click", async () => {
      const fireTx = W.transactions.find(x => x.tx_type === "fire_plan");
      if (!fireTx || !fireTx.meta || !Array.isArray(fireTx.meta.quarters)) { CV.toast("找不到退休規劃設定"); return; }
      const tNow = computeTotals();
      const nwWan = Math.round(tNow.netWorth / 10000);
      const liqWan = Math.round(tNow.liquidAssets / 10000);
      const today = CV.localToday();
      const qs = fireTx.meta.quarters.map(q => Object.assign({}, q));
      let idx = 0;
      qs.forEach((q, i) => { if (q.d && q.d <= today) idx = i; });
      if (!confirm(`將最新即時數據寫入「${qs[idx].q} (${qs[idx].d})」檢核點？\n・總淨值：${nwWan} 萬\n・總流動資產：${liqWan} 萬`)) return;
      qs[idx].act_nw = nwWan;
      qs[idx].act_liq = liqWan;
      await upsertRow("fin_transactions", "transactions", Object.assign({}, fireTx, { meta: Object.assign({}, fireTx.meta, { quarters: qs }) }));
      CV.renderAll();
      CV.toast(`已紀錄 ${qs[idx].q} 檢核點（淨值 ${nwWan} 萬 / 流動 ${liqWan} 萬）✓`);
    });
    mount.querySelectorAll("[data-ann-yr]").forEach(b => b.addEventListener("click", () => { annualViewYear = b.dataset.annYr; renderPnl(); }));
    const oswBtn = document.getElementById("openSnapWizardBtn"); if (oswBtn) oswBtn.addEventListener("click", () => openMonthCloseWizard());
    const opmcBtn = document.getElementById("openPrevMonthCloseBtn"); if (opmcBtn) opmcBtn.addEventListener("click", () => openMonthCloseWizard(opmcBtn.dataset.prevYm));
    const osBtn = document.getElementById("openSnapModalBtn"); if (osBtn) osBtn.addEventListener("click", () => openSnapshotModal());
    const orBtn = document.getElementById("openRsuModalBtn"); if (orBtn) orBtn.addEventListener("click", openRsuModal);
    mount.querySelectorAll("[data-pcm]").forEach(b => b.addEventListener("click", () => {
      pnlChartMode = b.dataset.pcm;
      pnlChartZoom = null;
      pnlChartHoverIdx = null;
      pnlChartDragMode = "zoom";
      renderPnl();
    }));
    mount.querySelectorAll("[data-pcr]").forEach(b => b.addEventListener("click", () => {
      pnlChartRange = b.dataset.pcr;
      pnlChartZoom = null;
      pnlChartHoverIdx = null;
      pnlChartDragMode = "zoom";
      renderPnl();
    }));
    mount.querySelectorAll("[data-pc-drag]").forEach(b => b.addEventListener("click", () => {
      pnlChartDragMode = b.dataset.pcDrag;
      renderPnl();
    }));
    mount.querySelectorAll("[data-pc-act]").forEach(b => b.addEventListener("click", () => {
      const svg = document.getElementById("pnlChartSvg");
      if (!svg) return;
      const baseLen = Number(svg.dataset.baseLen) || 0;
      let sIdx = Number(svg.dataset.sidx) || 0;
      let eIdx = Number(svg.dataset.eidx) || Math.max(0, baseLen - 1);
      const span = eIdx - sIdx;
      const act = b.dataset.pcAct;
      if (act === "reset") {
        pnlChartZoom = null;
        pnlChartDragMode = "zoom";
      } else if (act === "in" && span >= 4) {
        const trim = Math.max(1, Math.floor(span * 0.22));
        sIdx = Math.min(eIdx - 3, sIdx + trim);
        eIdx = Math.max(sIdx + 3, eIdx - trim);
        pnlChartZoom = { startIdx: sIdx, endIdx: eIdx };
        pnlChartDragMode = "pan";
      } else if (act === "out") {
        const expand = Math.max(2, Math.ceil(span * 0.35));
        sIdx = Math.max(0, sIdx - expand);
        eIdx = Math.min(baseLen - 1, eIdx + expand);
        pnlChartZoom = (sIdx === 0 && eIdx === baseLen - 1) ? null : { startIdx: sIdx, endIdx: eIdx };
        if (!pnlChartZoom) pnlChartDragMode = "zoom";
      } else if (act === "left" && sIdx > 0) {
        const shift = Math.max(1, Math.round(span * 0.35));
        const d = Math.min(sIdx, shift);
        pnlChartZoom = { startIdx: sIdx - d, endIdx: eIdx - d };
      } else if (act === "right" && eIdx < baseLen - 1) {
        const shift = Math.max(1, Math.round(span * 0.35));
        const d = Math.min(baseLen - 1 - eIdx, shift);
        pnlChartZoom = { startIdx: sIdx + d, endIdx: eIdx + d };
      }
      pnlChartHoverIdx = null;
      renderPnl();
    }));
    const chartSvg = document.getElementById("pnlChartSvg");
    if (chartSvg) {
      const baseLen = Number(chartSvg.dataset.baseLen) || 0;
      const sIdx = Number(chartSvg.dataset.sidx) || 0;
      const eIdx = Number(chartSvg.dataset.eidx) || Math.max(0, baseLen - 1);
      const visLen = eIdx - sIdx + 1;
      const isZoomed = sIdx > 0 || eIdx < baseLen - 1;
      const padL = 58, padR = 14, W_SVG = 480, plotW = W_SVG - padL - padR;
      const brush = document.getElementById("pnlChartBrush");
      const toSvgX = clientX => {
        const rect = chartSvg.getBoundingClientRect();
        return ((clientX - rect.left) / Math.max(1, rect.width)) * W_SVG;
      };
      const svgXToLocalIdx = sx => {
        if (visLen <= 1) return 0;
        const t = Math.max(0, Math.min(1, (sx - padL) / plotW));
        return Math.round(t * (visLen - 1));
      };
      let dragStartSvgX = null;
      let dragging = false;
      chartSvg.addEventListener("pointerdown", e => {
        if (e.button && e.button !== 0) return;
        dragStartSvgX = toSvgX(e.clientX);
        dragging = true;
        try { chartSvg.setPointerCapture(e.pointerId); } catch {}
      });
      chartSvg.addEventListener("pointermove", e => {
        if (!dragging || dragStartSvgX === null) return;
        const curX = toSvgX(e.clientX);
        if (Math.abs(curX - dragStartSvgX) < 5) return;
        if ((!isZoomed || pnlChartDragMode === "zoom") && brush) {
          const x1 = Math.max(padL, Math.min(W_SVG - padR, Math.min(dragStartSvgX, curX)));
          const x2 = Math.max(padL, Math.min(W_SVG - padR, Math.max(dragStartSvgX, curX)));
          brush.setAttribute("x", x1.toFixed(1));
          brush.setAttribute("width", Math.max(2, x2 - x1).toFixed(1));
          brush.style.display = "block";
        }
      });
      const endDrag = e => {
        if (!dragging || dragStartSvgX === null) return;
        dragging = false;
        const endX = toSvgX(e.clientX);
        if (brush) brush.style.display = "none";
        const deltaX = endX - dragStartSvgX;
        dragStartSvgX = null;
        if (Math.abs(deltaX) < 8) {
          // Single tap / click -> inspect that month!
          const idx = svgXToLocalIdx(endX);
          pnlChartHoverIdx = (pnlChartHoverIdx === idx) ? null : idx;
          renderPnl();
          return;
        }
        if (isZoomed && pnlChartDragMode === "pan") {
          // Drag left/right to pan across timeline
          const shiftPts = Math.round((-deltaX / plotW) * Math.max(1, visLen - 1));
          if (shiftPts !== 0) {
            const span = eIdx - sIdx;
            const ns = Math.max(0, Math.min(baseLen - 1 - span, sIdx + shiftPts));
            pnlChartZoom = { startIdx: ns, endIdx: ns + span };
            pnlChartHoverIdx = null;
            renderPnl();
          }
        } else if (baseLen >= 4) {
          // Drag box -> zoom directly into selected time range!
          const i1 = svgXToLocalIdx(Math.min(endX - deltaX, endX));
          const i2 = svgXToLocalIdx(Math.max(endX - deltaX, endX));
          if (i2 - i1 >= 2) {
            pnlChartZoom = { startIdx: sIdx + i1, endIdx: sIdx + i2 };
            pnlChartDragMode = "pan";
            pnlChartHoverIdx = null;
            renderPnl();
          }
        }
      };
      chartSvg.addEventListener("pointerup", endDrag);
      chartSvg.addEventListener("pointercancel", () => { dragging = false; dragStartSvgX = null; if (brush) brush.style.display = "none"; });
      chartSvg.addEventListener("wheel", e => {
        if (baseLen < 4) return;
        e.preventDefault();
        const span = eIdx - sIdx;
        const anchorLocal = svgXToLocalIdx(toSvgX(e.clientX));
        const anchorGlobal = sIdx + anchorLocal;
        const ratio = visLen > 1 ? anchorLocal / (visLen - 1) : 0.5;
        if (e.deltaY < 0 && span > 3) {
          const newSpan = Math.max(3, Math.floor(span * 0.75));
          const ns = Math.max(0, Math.min(baseLen - 1 - newSpan, Math.round(anchorGlobal - ratio * newSpan)));
          pnlChartZoom = { startIdx: ns, endIdx: ns + newSpan };
          pnlChartDragMode = "pan";
          pnlChartHoverIdx = null;
          renderPnl();
        } else if (e.deltaY > 0 && isZoomed) {
          const newSpan = Math.min(baseLen - 1, Math.ceil(span * 1.35) + 1);
          const ns = Math.max(0, Math.min(baseLen - 1 - newSpan, Math.round(anchorGlobal - ratio * newSpan)));
          pnlChartZoom = (ns === 0 && ns + newSpan >= baseLen - 1) ? null : { startIdx: ns, endIdx: ns + newSpan };
          if (!pnlChartZoom) pnlChartDragMode = "zoom";
          pnlChartHoverIdx = null;
          renderPnl();
        }
      }, { passive: false });
    }
    mount.querySelectorAll("[data-pnl-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.pnlFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderPnl();
    }));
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
      if (!tx) return;
      const syncPnl = !(tx.meta && tx.meta.sync_pnl === false);
      if (!confirm(syncPnl ? "確定刪除此筆收支並扣回該月統計？" : "確定刪除此筆歷史匯入記帳？（不會變動已匯入的歷史月損益快照）")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const snap = syncPnl ? W.snapshots.find(s => s.ym === targetYm && !s.is_forecast) : null;
      if (tx.meta && tx.meta.cc_log_id && CV.deleteLog) {
        try { await CV.deleteLog(tx.meta.cc_log_id); } catch (e) {}
      }
      await deleteRow("fin_transactions", "transactions", tx.id);
      if (snap) {
        const d = ensureSnapDetails(snap);
        const k = tx.symbol;
        if (tx.tx_type === "income") {
          applyIncomePnlSync(d, targetYm, k, -Number(tx.amount));
        } else if (OVERWRITE_EXP_PNL_KEYS.has(k)) d.exp[k] = sumMonthBookkeeping(targetYm).exp[k];
        else d.exp[k] = Math.max(0, Math.round((Number(d.exp[k]) || 0) - Number(tx.amount)));
        await recalcAllSnapshots(true, new Set([targetYm]));
      }
      CV.renderAll(); CV.toast(syncPnl ? "已刪除並重算 ✓" : "已刪除此筆歷史記帳 ✓");
    }));

    // Cashflow Transfer Handlers (With Live USD × Editable FX Auto-Conversion!)
    mount.querySelectorAll("[data-cfmode]").forEach(b => b.addEventListener("click", () => { cfMode = b.dataset.cfmode; renderPnl(); }));
    mount.querySelectorAll("[data-cfbf]").forEach(b => b.addEventListener("click", () => { cfBucketFilter = b.dataset.cfbf; renderPnl(); }));
    const cfAmtInp = document.getElementById("cfAmtInp");
    const cfFxInp = document.getElementById("cfFxInp");
    const cfTwdInp = document.getElementById("cfTwdInp");
    const cfDateInp = document.getElementById("cfDateInp");
    const cfSyncSnapChk = document.getElementById("cfSyncSnapChk");
    const cfSnapWarnBox = document.getElementById("cfSnapWarnBox");
    function getSnapBucketCfInfo(targetYm, bucket) {
      const snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
      if (!snap || !snap.details || !snap.details.cf) return null;
      const cf = snap.details.cf;
      const map = {
        us_stock: { val: Number(cf.us_stock_usd) || 0, ccy: "USD" },
        us_bond: { val: Number(cf.us_bond_usd) || 0, ccy: "USD" },
        rsu: { val: Number(cf.rsu_usd) || 0, ccy: "USD" },
        tw_stock: { val: Number(cf.tw_stock_twd) || 0, ccy: "TWD" },
        tw_futures: { val: Number(cf.tw_futures_twd) || 0, ccy: "TWD" },
        pension: { val: Number(cf.pension_twd) || 0, ccy: "TWD" }
      };
      const info = map[bucket];
      return (info && Math.abs(info.val) >= 0.01) ? info : null;
    }
    function updateCfSnapWarn() {
      if (!cfSnapWarnBox) return;
      const dt = (cfDateInp && cfDateInp.value) || CV.localToday();
      const targetYm = dt.slice(0, 7);
      const buckets = cfMode === "transfer"
        ? [document.getElementById("cfFromBucket")?.value, document.getElementById("cfToBucket")?.value].filter(Boolean)
        : [document.getElementById("cfSingleBucket")?.value].filter(Boolean);
      const hits = buckets.map(b => {
        const info = getSnapBucketCfInfo(targetYm, b);
        if (!info) return null;
        const lbl = (CF_BUCKETS[b] && CF_BUCKETS[b].label) || b;
        return `${lbl}（${info.ccy} ${CV.fmt(info.val)}）`;
      }).filter(Boolean);
      const willSync = !cfSyncSnapChk || cfSyncSnapChk.checked;
      if (hits.length && willSync) {
        cfSnapWarnBox.style.display = "block";
        cfSnapWarnBox.innerHTML = `⚠️ <b>防重複提醒：</b>${CV.esc(targetYm)} 月損益快照目前已有 ${hits.join("、")} 現金流；若此筆已包含在該月表內（補登明細），請取消上方勾選避免 Double Count！`;
      } else {
        cfSnapWarnBox.style.display = "none";
      }
    }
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
      updateCfSnapWarn();
    }
    if (cfAmtInp) cfAmtInp.addEventListener("input", autoCalcCfTwd);
    if (cfFxInp) cfFxInp.addEventListener("input", autoCalcCfTwd);
    if (cfDateInp) cfDateInp.addEventListener("change", updateCfSnapWarn);
    if (cfSyncSnapChk) cfSyncSnapChk.addEventListener("change", updateCfSnapWarn);
    const cfFromEl = document.getElementById("cfFromBucket"); if (cfFromEl) cfFromEl.addEventListener("change", autoCalcCfTwd);
    const cfToEl = document.getElementById("cfToBucket"); if (cfToEl) cfToEl.addEventListener("change", updateCfSnapWarn);
    const cfSingleEl = document.getElementById("cfSingleBucket"); if (cfSingleEl) cfSingleEl.addEventListener("change", autoCalcCfTwd);
    updateCfSnapWarn();

    const cfSave = document.getElementById("cfSaveBtn");
    if (cfSave) cfSave.addEventListener("click", async () => {
      const dt = document.getElementById("cfDateInp").value || CV.localToday();
      const amt = Math.abs(parseFloat(document.getElementById("cfAmtInp").value) || 0);
      const fx = parseFloat(cfFxInp && cfFxInp.value) || fxRate("USD");
      const twdOverride = parseFloat(document.getElementById("cfTwdInp").value) || 0;
      const note = document.getElementById("cfNoteInp").value.trim();
      const syncSnap = !cfSyncSnapChk || cfSyncSnapChk.checked;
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
          dedup_key: `cf|${fromB}|${dt}|-${amt}|${Date.now()}`, note, meta: { bucket: fromB, twd_amount: -outTwd, fx_rate: fx, direction: "out", sync_snap: syncSnap }
        });
        await upsertRow("fin_transactions", "transactions", {
          tx_type: "cashflow", tx_date: dt, sell_date: dt, symbol: toB,
          name: `${tMeta.label} 轉入 ← ${fMeta.label}`, broker: note || "跨桶調度", currency: tMeta.ccy,
          shares: 1, price: inAmt, sell_price: 0, amount: inAmt, realized_pnl: 0, dividend: 0,
          dedup_key: `cf|${toB}|${dt}|+${inAmt}|${Date.now() + 1}`, note, meta: { bucket: toB, twd_amount: outTwd, fx_rate: fx, direction: "in", sync_snap: syncSnap }
        });
        if (syncSnap) {
          await applyCashflowToSnapshot(targetYm, fromB, -amt, -outTwd);
          await applyCashflowToSnapshot(targetYm, toB, inAmt, outTwd);
        }
        CV.renderAll();
        CV.toast(syncSnap ? `已完成雙邊調度並重算 ${targetYm} 損益 ✓` : `已補登雙邊調度明細（未重複累加月表）✓`);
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
          dedup_key: `cf|${b}|${dt}|${signed}|${Date.now()}`, note, meta: { bucket: b, twd_amount: twd, fx_rate: fx, direction: dir, sync_snap: syncSnap }
        });
        if (syncSnap) await applyCashflowToSnapshot(targetYm, b, signed, twd);
        CV.renderAll();
        CV.toast(syncSnap ? `已記錄現金流並重算 ${targetYm} 損益 ✓` : `已補登現金流明細（未重複累加月表）✓`);
      }
    });

    mount.querySelectorAll("[data-ielogf]").forEach(b => b.addEventListener("click", () => { ieLogTypeFilter = b.dataset.ielogf; renderPnl(); }));
    const ieLogS = document.getElementById("ieLogSearchInp");
    if (ieLogS) ieLogS.addEventListener("input", e => {
      ieLogSearchQ = e.target.value;
      const pos = ieLogS.selectionStart;
      renderPnl();
      const el2 = document.getElementById("ieLogSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    mount.querySelectorAll("[data-ie-clone]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.ieClone);
      if (!tx) return;
      ieMode = tx.tx_type === "income" ? "income" : "expense";
      renderPnl();
      const m = tx.meta || {};
      const catEl = document.getElementById("ieCatSel");
      const ccyEl = document.getElementById("ieCcySel");
      const fxEl = document.getElementById("ieFxInp");
      const amtEl = document.getElementById("ieAmtInp");
      const dtEl = document.getElementById("ieDateInp");
      const ntEl = document.getElementById("ieNoteInp");
      if (catEl && tx.symbol) catEl.value = tx.symbol;
      if (ccyEl && m.orig_ccy) ccyEl.value = m.orig_ccy;
      if (fxEl && m.fx_rate) fxEl.value = m.fx_rate;
      if (amtEl) amtEl.value = m.orig_amt || tx.amount || "";
      if (dtEl) dtEl.value = CV.localToday();
      if (ntEl) ntEl.value = tx.note || "";
      if (ccyEl) ccyEl.dispatchEvent(new Event("change"));
      if (amtEl) { amtEl.focus(); amtEl.scrollIntoView({ behavior: "smooth", block: "center" }); }
      CV.toast(`已複製「${tx.name}」至收支表單，請確認日期與金額後送出 ✓`);
    }));

    mount.querySelectorAll("[data-cfdir]").forEach(b => b.addEventListener("click", () => { cfDirFilter = b.dataset.cfdir; renderPnl(); }));
    mount.querySelectorAll("[data-cfyf]").forEach(b => b.addEventListener("click", () => {
      cfYearFilter = b.dataset.cfyf;
      cfMonthFilter = "all";
      renderPnl();
    }));
    mount.querySelectorAll("[data-cfmf]").forEach(b => b.addEventListener("click", () => {
      cfMonthFilter = b.dataset.cfmf;
      renderPnl();
    }));
    const cfS = document.getElementById("cfSearchInp");
    if (cfS) cfS.addEventListener("input", e => {
      cfSearchQ = e.target.value;
      const pos = cfS.selectionStart;
      renderPnl();
      const el2 = document.getElementById("cfSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    const cfClr = document.getElementById("cfClearFiltBtn");
    if (cfClr) cfClr.addEventListener("click", () => { cfSearchQ = ""; cfYearFilter = "cur_ym"; cfMonthFilter = "all"; cfBucketFilter = "all"; cfDirFilter = "all"; renderPnl(); });

    mount.querySelectorAll("[data-cf-clone]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cfClone);
      if (!tx) return;
      const m = tx.meta || {};
      const bucket = m.bucket || tx.symbol || "us_stock";
      const amt = Number(tx.amount) || 0;
      const dir = amt < 0 ? "out" : "in";
      const fxVal = Number(m.fx_rate) || fxRate("USD");
      const twdVal = Math.abs(Number(m.twd_amount) || (tx.currency === "USD" ? Math.round(Math.abs(amt) * fxVal) : Math.abs(amt)));
      cfMode = "single";
      renderPnl();
      const bEl = document.getElementById("cfSingleBucket");
      const dEl = document.getElementById("cfSingleDir");
      const dtEl = document.getElementById("cfDateInp");
      const aEl = document.getElementById("cfAmtInp");
      const fEl = document.getElementById("cfFxInp");
      const tEl = document.getElementById("cfTwdInp");
      const nEl = document.getElementById("cfNoteInp");
      if (bEl && CF_BUCKETS[bucket]) bEl.value = bucket;
      if (dEl) dEl.value = dir;
      if (dtEl) dtEl.value = CV.localToday();
      if (aEl) aEl.value = Math.abs(amt) || "";
      if (fEl) fEl.value = fxVal;
      if (tEl) tEl.value = twdVal || "";
      if (nEl) nEl.value = tx.note || tx.broker || "";
      if (bEl) bEl.dispatchEvent(new Event("change"));
      const formCard = document.getElementById("cfFormCard");
      if (formCard) formCard.scrollIntoView({ behavior: "smooth", block: "start" });
      CV.toast(`已一鍵複製「${tx.name}」至表單，請確認日期與金額後送出 ✓`);
    }));

    mount.querySelectorAll("[data-cf-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cfEdit);
      if (tx) openEditCashflowModal(tx);
    }));

    mount.querySelectorAll("[data-cf-del]").forEach(b => b.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === b.dataset.cfDel);
      if (!tx) return;
      const wasSynced = !(tx.meta && tx.meta.sync_snap === false);
      if (!confirm(wasSynced ? "確定刪除此筆現金流並重算對應月份損益？" : "確定刪除此筆補登現金流（不動月損益快照）？")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const bucket = (tx.meta && tx.meta.bucket) || tx.symbol;
      const amt = Number(tx.amount) || 0;
      const twd = (tx.meta && Number(tx.meta.twd_amount)) || (tx.currency === "USD" ? Math.round(amt * (Number(tx.meta && tx.meta.fx_rate) || fxRate("USD"))) : amt);
      await deleteRow("fin_transactions", "transactions", tx.id);
      if (wasSynced) await applyCashflowToSnapshot(targetYm, bucket, -amt, -twd);
      CV.renderAll(); CV.toast(wasSynced ? "已刪除並重算損益 ✓" : "已刪除補登現金流 ✓");
    }));
  }

  // ---- View 4 Sub-Tab 3: Monthly Credit Card & Loan Bills (#walletBillsPanel) ----
  // ---- Credit Card Bill Templates & Taiwan Business-Day Date Engine ----
  // Verified Taiwan official bank/public holidays (行政院人事行政總處 114–117 年辦公日曆表)
  const TW_BANK_HOLIDAYS = new Set([
    // 2025 (114年)
    "2025-01-01",
    "2025-01-27", "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31",
    "2025-02-28",
    "2025-04-03", "2025-04-04",
    "2025-05-01",
    "2025-05-30",
    "2025-09-29",
    "2025-10-06", "2025-10-10", "2025-10-24",
    "2025-12-25",
    // 2026 (115年) — 0 補班
    "2026-01-01",
    "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
    "2026-02-27",
    "2026-04-03", "2026-04-06",
    "2026-05-01",
    "2026-06-19",
    "2026-09-25", "2026-09-28",
    "2026-10-09", "2026-10-26",
    "2026-12-25",
    // 2027 (116年) — 0 補班
    "2027-01-01",
    "2027-02-04", "2027-02-05", "2027-02-08", "2027-02-09", "2027-02-10",
    "2027-03-01",
    "2027-04-05", "2027-04-06",
    "2027-04-30",
    "2027-06-09",
    "2027-09-15", "2027-09-28",
    "2027-10-11", "2027-10-25",
    "2027-12-24", "2027-12-31",
    // 2028 (117年) — 主要國定假日
    "2028-01-25", "2028-01-26", "2028-01-27", "2028-01-28", "2028-01-31",
    "2028-02-28",
    "2028-04-03", "2028-04-04",
    "2028-05-01",
    "2028-05-29",
    "2028-09-28",
    "2028-10-03", "2028-10-10", "2028-10-25",
    "2028-12-25"
  ]);
  const TW_MAKEUP_WORKDAYS = new Set(["2025-02-08"]);
  const TW_SOLAR_FIXED_MDS = new Set(["01-01", "02-28", "04-04", "04-05", "05-01", "09-28", "10-10", "10-25", "12-25"]);
  const DOW_ZH = ["日", "一", "二", "三", "四", "五", "六"];
  const BILL_RULE_LABELS = {
    prev_biz: "遇假日提前營業日",
    next_biz: "遇假日延後營業日",
    fixed: "固定該日（不調整）"
  };
  const BILL_RULE_SHORT = {
    prev_biz: "假日提前",
    next_biz: "假日延後",
    fixed: "固定"
  };

  function pad2(n) { return String(n).padStart(2, "0"); }

  function daysInYm(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function addMonthsToYm(ym, offset) {
    const [y, m] = String(ym || "").split("-").map(Number);
    if (!y || !m) return String(ym || "");
    const d = new Date(Date.UTC(y, (m - 1) + (Number(offset) || 0), 1));
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
  }

  function shiftYmdDays(ymdStr, deltaDays) {
    const [y, m, d] = String(ymdStr || "").split("-").map(Number);
    if (!y || !m || !d) return String(ymdStr || "");
    const dt = new Date(Date.UTC(y, m - 1, d + (Number(deltaDays) || 0)));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function getYmdDow(ymdStr) {
    const [y, m, d] = String(ymdStr || "").split("-").map(Number);
    if (!y || !m || !d) return 0;
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }

  function isTwNonBizDay(ymdStr) {
    if (!ymdStr || !/^\d{4}-\d{2}-\d{2}$/.test(ymdStr)) return false;
    if (TW_MAKEUP_WORKDAYS.has(ymdStr)) return false;
    const dow = getYmdDow(ymdStr);
    if (dow === 0 || dow === 6) return true;
    if (TW_BANK_HOLIDAYS.has(ymdStr)) return true;
    const yr = Number(ymdStr.slice(0, 4));
    if (yr > 2028 && TW_SOLAR_FIXED_MDS.has(ymdStr.slice(5))) return true;
    return false;
  }

  function calcBillRuleDate(targetYm, dayOfMonth, rule, monthOffset) {
    const dayNum = Math.max(1, Math.min(31, Math.round(Number(dayOfMonth) || 0)));
    if (!targetYm || !dayNum) return { date: "", rawDate: "", shifted: false, rule: rule || "fixed", dow: "" };
    const baseYm = addMonthsToYm(targetYm, Number(monthOffset) || 0);
    const [y, m] = baseYm.split("-").map(Number);
    const clamped = Math.min(dayNum, daysInYm(y, m));
    const rawDate = `${y}-${pad2(m)}-${pad2(clamped)}`;
    const effRule = (rule === "prev_biz" || rule === "next_biz" || rule === "fixed") ? rule : "fixed";
    let cur = rawDate;
    if (effRule === "prev_biz") {
      let guard = 0;
      while (isTwNonBizDay(cur) && guard < 15) {
        cur = shiftYmdDays(cur, -1);
        guard += 1;
      }
    } else if (effRule === "next_biz") {
      let guard = 0;
      while (isTwNonBizDay(cur) && guard < 15) {
        cur = shiftYmdDays(cur, 1);
        guard += 1;
      }
    }
    return {
      date: cur,
      rawDate,
      shifted: cur !== rawDate,
      rule: effRule,
      dow: DOW_ZH[getYmdDow(cur)] || ""
    };
  }

  function resolveBillTplDatesForYm(tpl, targetYm) {
    const sDay = Number(tpl && tpl.stmt_day) || 0;
    const dDay = Number(tpl && tpl.due_day) || 0;
    const rawOff = tpl ? tpl.stmt_offset : "auto";
    const stmtOffset = (rawOff === -1 || rawOff === "-1")
      ? -1
      : ((rawOff === 0 || rawOff === "0") ? 0 : (sDay > 0 && dDay > 0 && sDay > dDay ? -1 : 0));
    const stmt = sDay > 0
      ? calcBillRuleDate(targetYm, sDay, tpl.stmt_rule || "prev_biz", stmtOffset)
      : { date: "", rawDate: "", shifted: false, rule: tpl.stmt_rule || "prev_biz", dow: "" };
    const due = dDay > 0
      ? calcBillRuleDate(targetYm, dDay, tpl.due_rule || "next_biz", 0)
      : { date: "", rawDate: "", shifted: false, rule: tpl.due_rule || "next_biz", dow: "" };
    return { stmt, due, stmtOffset };
  }

  function billCardKey(bank, cardName) {
    return `${String(bank || "").trim().toLowerCase()}|${String(cardName || "").trim().toLowerCase()}`;
  }

  function parseBillTplTx(tx) {
    const m = (tx && tx.meta) || {};
    const bank = String(m.bank || tx.broker || "").trim();
    const escBank = bank.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const cardName = String(m.card_name || "").trim() || String(tx.name || "").replace(new RegExp(`^${escBank}\\s*`), "").trim();
    const stmtDay = Number(m.stmt_day) || 0;
    const dueDay = Number(m.due_day) || 0;
    const stmtOffset = (m.stmt_offset === -1 || m.stmt_offset === 0) ? m.stmt_offset : "auto";
    const stmtRule = ["prev_biz", "next_biz", "fixed"].includes(m.stmt_rule) ? m.stmt_rule : "prev_biz";
    const dueRule = ["prev_biz", "next_biz", "fixed"].includes(m.due_rule) ? m.due_rule : "next_biz";
    const defAmt = Number(m.default_amount ?? tx.amount) || 0;
    return {
      id: tx.id,
      bank,
      card_name: cardName,
      autopay: m.autopay !== false,
      stmt_day: stmtDay,
      stmt_offset: stmtOffset,
      stmt_rule: stmtRule,
      due_day: dueDay,
      due_rule: dueRule,
      default_amount: defAmt,
      active: m.active !== false,
      sort_order: Number(m.sort_order) || 0,
      note: String(m.note || tx.note || ""),
      _tx: tx
    };
  }

  function inferBillTemplatesFromBills() {
    if (!W.bills.length) return [];
    const yms = Array.from(new Set(W.bills.map(b => b.ym).filter(Boolean))).sort();
    if (!yms.length) return [];
    const countByYm = new Map(yms.map(y => [y, W.bills.filter(b => b.ym === y).length]));
    const maxCnt = Math.max(...Array.from(countByYm.values()), 1);
    const baseYm = [...yms].reverse().find(y => (countByYm.get(y) || 0) >= Math.ceil(maxCnt * 0.6)) || yms[yms.length - 1];
    const baseIdx = yms.indexOf(baseYm);
    const recentYms = new Set(yms.slice(Math.max(0, baseIdx - 3), baseIdx + 1));
    const latestList = W.bills
      .filter(b => b.ym === baseYm)
      .sort((a, b) => (a.sort_order - b.sort_order) || (a.due_date || "").localeCompare(b.due_date || ""));

    const historyByKey = new Map();
    W.bills.forEach(b => {
      if (!recentYms.has(b.ym)) return;
      const k = billCardKey(b.bank, b.card_name);
      if (!historyByKey.has(k)) historyByKey.set(k, []);
      historyByKey.get(k).push(b);
    });

    function pickModeDay(samples, field) {
      const counts = new Map();
      let allMonthEnd = true;
      let validCnt = 0;
      samples.forEach(s => {
        const dt = String(s[field] || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return;
        validCnt += 1;
        const [yy, mm, dd] = dt.split("-").map(Number);
        if (dd < daysInYm(yy, mm)) allMonthEnd = false;
        counts.set(dd, (counts.get(dd) || 0) + 1);
      });
      if (!validCnt) return 0;
      if (allMonthEnd && validCnt >= 2) return 31;
      // Pick most frequent day (tie-break: earliest/smallest day, which tends to be the unshifted base day for due_date)
      let bestDay = 0, bestCnt = -1;
      counts.forEach((cnt, d) => {
        if (cnt > bestCnt || (cnt === bestCnt && d < bestDay)) {
          bestCnt = cnt;
          bestDay = d;
        }
      });
      return bestDay;
    }

    return latestList.map((b, idx) => {
      const k = billCardKey(b.bank, b.card_name);
      const samples = historyByKey.get(k) || [b];
      const stmtDay = pickModeDay(samples, "statement_date");
      const dueDay = pickModeDay(samples, "due_date");
      const isSameDayLoan = b.statement_date && b.due_date && b.statement_date === b.due_date;
      const prevCnt = samples.filter(s => s.statement_date && s.ym && s.statement_date.slice(0, 7) < s.ym).length;
      const sameCnt = samples.filter(s => s.statement_date && s.ym && s.statement_date.slice(0, 7) === s.ym).length;
      const stmtOffset = (prevCnt > sameCnt) ? -1 : ((sameCnt > prevCnt) ? 0 : "auto");
      const isLoan = /房貸|信貸/.test(b.card_name || "");
      return {
        id: `inferred-${idx + 1}-${k}`,
        bank: b.bank,
        card_name: b.card_name,
        autopay: Boolean(b.autopay),
        stmt_day: stmtDay,
        stmt_offset: stmtOffset,
        stmt_rule: isSameDayLoan ? "next_biz" : "prev_biz",
        due_day: dueDay,
        due_rule: "next_biz",
        default_amount: isLoan ? (Number(b.amount) || 0) : 0,
        active: true,
        sort_order: Number(b.sort_order) || (idx + 1),
        note: "",
        _inferred: true
      };
    });
  }

  function getBillTemplates(opts = {}) {
    const raw = W.transactions.filter(tx => tx.tx_type === "bill_tpl");
    if (raw.length) {
      let list = raw.map(parseBillTplTx);
      if (!opts.includeInactive) list = list.filter(t => t.active !== false);
      list.sort((a, b) => (a.due_day || 99) - (b.due_day || 99) || (a.sort_order - b.sort_order) || a.bank.localeCompare(b.bank));
      return { isSeeded: true, list };
    }
    const inferred = inferBillTemplatesFromBills();
    inferred.sort((a, b) => (a.due_day || 99) - (b.due_day || 99) || (a.sort_order - b.sort_order));
    return { isSeeded: false, list: inferred };
  }

  function buildDupCcBankSet(tpls) {
    const counts = new Map();
    (tpls || []).forEach(t => {
      if (!isCreditCardBill(t)) return;
      const nk = normBankName(t.bank);
      if (!nk) return;
      counts.set(nk, (counts.get(nk) || 0) + 1);
    });
    const dup = new Set();
    counts.forEach((v, k) => { if (v > 1) dup.add(k); });
    return dup;
  }

  function findMatchingBillForTpl(monthBills, tpl, dupCcBanks, oldKey) {
    if (!tpl) return null;
    const newKey = billCardKey(tpl.bank, tpl.card_name);
    let hit = (monthBills || []).find(b => {
      const bk = billCardKey(b.bank, b.card_name);
      return bk === newKey || (oldKey && bk === oldKey);
    });
    if (hit) return hit;
    if (isCreditCardBill(tpl)) {
      const nk = normBankName(tpl.bank);
      if (nk && !(dupCcBanks && dupCcBanks.has(nk))) {
        hit = (monthBills || []).find(b => isCreditCardBill(b) && normBankName(b.bank) === nk);
      }
    }
    return hit || null;
  }

  function buildBillTplTxRow(tpl, existingTx) {
    const bank = String(tpl.bank || "").trim();
    const cardName = String(tpl.card_name || "").trim();
    const key = `${bank}|${cardName}`;
    return Object.assign({}, existingTx || {
      id: CV.uuid(),
      tx_type: "bill_tpl",
      currency: "TWD",
      shares: 1,
      price: 0,
      tx_date: CV.localToday()
    }, {
      symbol: key,
      name: `${bank} ${cardName}`.trim(),
      broker: bank,
      amount: Number(tpl.default_amount) || 0,
      note: String(tpl.note || ""),
      dedup_key: `bill_tpl|${billCardKey(bank, cardName)}`,
      meta: {
        bank,
        card_name: cardName,
        autopay: tpl.autopay !== false,
        stmt_day: Number(tpl.stmt_day) || 0,
        stmt_offset: (tpl.stmt_offset === -1 || tpl.stmt_offset === 0) ? tpl.stmt_offset : "auto",
        stmt_rule: ["prev_biz", "next_biz", "fixed"].includes(tpl.stmt_rule) ? tpl.stmt_rule : "prev_biz",
        due_day: Number(tpl.due_day) || 0,
        due_rule: ["prev_biz", "next_biz", "fixed"].includes(tpl.due_rule) ? tpl.due_rule : "next_biz",
        default_amount: Number(tpl.default_amount) || 0,
        active: tpl.active !== false,
        sort_order: Number(tpl.sort_order) || 0,
        note: String(tpl.note || "")
      }
    });
  }

  async function ensureBillTemplatesSeeded() {
    if (W.transactions.some(tx => tx.tx_type === "bill_tpl")) return;
    const inferred = inferBillTemplatesFromBills();
    if (!inferred.length) return;
    const rows = [];
    for (const tpl of inferred) {
      const row = buildBillTplTxRow(tpl, null);
      await upsertRow("fin_transactions", "transactions", row, undefined, { skipSave: true, localOnly: true });
      rows.push(row);
    }
    saveW();
    if (CV.isCloud() && rows.length) await batchUpsert("fin_transactions", rows);
  }

  async function generateBillsForMonth(targetYm) {
    const { list: activeTpls } = getBillTemplates({ includeInactive: false });
    if (!activeTpls.length) return { created: [], skipped: 0, totalActive: 0 };
    const monthBills = W.bills.filter(b => b.ym === targetYm);
    const dupCcBanks = buildDupCcBankSet(activeTpls);
    const u = CV.getUser();
    const created = [];
    let skipped = 0;
    activeTpls.forEach((tpl, idx) => {
      if (findMatchingBillForTpl(monthBills, tpl, dupCcBanks)) { skipped += 1; return; }
      const { stmt, due } = resolveBillTplDatesForYm(tpl, targetYm);
      const defAmt = Number(tpl.default_amount) || 0;
      created.push({
        id: CV.uuid(),
        owner_id: u ? u.id : "local",
        ym: targetYm,
        bank: tpl.bank,
        card_name: tpl.card_name,
        autopay: tpl.autopay !== false,
        amount: defAmt,
        paid_amount: 0,
        prepaid_amount: 0,
        unpaid_amount: defAmt,
        statement_date: stmt.date || "",
        due_date: due.date || "",
        paid_date: "",
        note: tpl.note || "",
        sort_order: tpl.sort_order || (idx + 1)
      });
    });
    if (created.length) {
      W.bills.push(...created);
      saveW();
      if (CV.isCloud()) await batchUpsert("fin_monthly_bills", created);
    }
    return { created, skipped, totalActive: activeTpls.length };
  }

  async function syncTemplateToMonths(tpl, oldKey, fromYm, { addMissing = true, updateUnpaid = true } = {}) {
    const yms = Array.from(new Set(W.bills.map(b => b.ym).filter(y => y && y >= fromYm))).sort();
    if (!yms.length) return { added: 0, updated: 0 };
    const { list: activeTpls } = getBillTemplates({ includeInactive: false });
    const dupCcBanks = buildDupCcBankSet(activeTpls);
    const u = CV.getUser();
    const dirty = [];
    let added = 0, updated = 0;
    yms.forEach(y => {
      const monthBills = W.bills.filter(b => b.ym === y);
      const match = findMatchingBillForTpl(monthBills, tpl, dupCcBanks, oldKey);
      const { stmt, due } = resolveBillTplDatesForYm(tpl, y);
      if (!match && addMissing) {
        const defAmt = Number(tpl.default_amount) || 0;
        const row = {
          id: CV.uuid(),
          owner_id: u ? u.id : "local",
          ym: y,
          bank: tpl.bank,
          card_name: tpl.card_name,
          autopay: tpl.autopay !== false,
          amount: defAmt,
          paid_amount: 0,
          prepaid_amount: 0,
          unpaid_amount: defAmt,
          statement_date: stmt.date || "",
          due_date: due.date || "",
          paid_date: "",
          note: tpl.note || "",
          sort_order: tpl.sort_order || (monthBills.length + 1)
        };
        W.bills.push(row);
        dirty.push(row);
        added += 1;
      } else if (match && updateUnpaid && !isBillSettled(match)) {
        const nextAmt = (Number(match.amount) === 0 && Number(tpl.default_amount) > 0) ? Number(tpl.default_amount) : Number(match.amount);
        const nextUnpaid = Math.max(0, nextAmt - (Number(match.paid_amount) || 0) - (Number(match.prepaid_amount) || 0));
        const nextRow = Object.assign({}, match, {
          bank: tpl.bank,
          card_name: tpl.card_name,
          autopay: tpl.autopay !== false,
          statement_date: stmt.date || match.statement_date || "",
          due_date: due.date || match.due_date || "",
          amount: nextAmt,
          unpaid_amount: nextUnpaid
        });
        const idx = W.bills.findIndex(x => x.id === match.id);
        if (idx >= 0) W.bills[idx] = nextRow;
        dirty.push(nextRow);
        updated += 1;
      }
    });
    if (dirty.length) {
      saveW();
      if (CV.isCloud()) await batchUpsert("fin_monthly_bills", dirty);
    }
    return { added, updated };
  }

  function normBankName(name) {
    if (typeof CV !== "undefined" && CV && typeof CV.normBankName === "function") return CV.normBankName(name);
    let s = String(name || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!s) return "";
    s = s.replace(/國際商業銀行|商業銀行|儲蓄銀行|商銀|銀行|信用卡/g, "");
    if (/^(台北)?富邦/.test(s)) return "富邦";
    if (/^國泰(世華)?/.test(s)) return "國泰";
    if (/^(中國信託|中信)/.test(s)) return "中信";
    if (/^(匯豐|滙豐|hsbc)/.test(s)) return "匯豐";
    if (/^第一/.test(s)) return "第一";
    if (/^彰(化|銀)/.test(s)) return "彰銀";
    if (/^合(作金庫|庫)/.test(s)) return "合庫";
    if (/^兆豐/.test(s)) return "兆豐";
    if (/^華南/.test(s)) return "華南";
    if (/^玉山/.test(s)) return "玉山";
    if (/^台新/.test(s)) return "台新";
    if (/^台中/.test(s)) return "台中";
    if (/^(台灣|臺灣|台銀)/.test(s)) return "台銀";
    if (/^(土地|土銀)/.test(s)) return "土銀";
    if (/^永豐/.test(s)) return "永豐";
    if (/^聯邦/.test(s)) return "聯邦";
    if (/^渣打/.test(s)) return "渣打";
    if (/^(星展|dbs)/.test(s)) return "星展";
    if (/^遠東/.test(s)) return "遠東";
    if (/^凱基/.test(s)) return "凱基";
    if (/^新光/.test(s)) return "新光";
    if (/^樂天/.test(s)) return "樂天";
    if (/^將來/.test(s)) return "將來";
    if (/^(linebank|連線)/.test(s)) return "連線";
    if (/^上海/.test(s)) return "上海";
    if (/^元大/.test(s)) return "元大";
    if (/^(美國運通|amex)/.test(s)) return "美國運通";
    return s;
  }

  function getBillCategoryLabel(b) {
    if (!b) return "信用卡帳單";
    const meta = (CV.getMeta && b.note) ? CV.getMeta(b) : {};
    if (meta && meta.bill_cat && String(meta.bill_cat).trim()) return String(meta.bill_cat).trim();
    const cn = String(b.card_name || "").trim();
    if (!cn) return "信用卡帳單";
    if (/房貸/.test(cn)) return "房貸";
    if (/信貸/.test(cn)) return "信貸";
    if (/車貸|貸款/.test(cn)) return "貸款";
    if (/保費|保險/.test(cn)) return "保費";
    if (/水電|電信|網路|管理費|分期|稅/.test(cn)) return cn;
    return "信用卡帳單";
  }

  function isCreditCardBill(b) {
    return getBillCategoryLabel(b) === "信用卡帳單";
  }

  function buildDupBankCatSet(bills) {
    const counts = new Map();
    (bills || []).forEach(b => {
      const k = `${normBankName(b.bank)}|${getBillCategoryLabel(b)}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    const dup = new Set();
    counts.forEach((v, k) => { if (v > 1) dup.add(k); });
    return dup;
  }

  function formatBillDisplayTitle(b, dupBankCatSet) {
    if (!b) return "";
    const bank = String(b.bank || "").trim();
    const cat = getBillCategoryLabel(b);
    const base = `${bank} ${cat}`.trim();
    if (dupBankCatSet && dupBankCatSet.has(`${normBankName(bank)}|${cat}`)) {
      const rawCn = String(b.card_name || "").trim();
      if (rawCn && rawCn !== cat) return `${base}（${rawCn}）`;
    }
    return base;
  }

  function isValidBankNameW(raw) {
    if (typeof CV !== "undefined" && CV && typeof CV.isValidBankName === "function") return CV.isValidBankName(raw);
    const s = String(raw || "").trim();
    if (!s) return false;
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) return false;
    if (/\d{2}:\d{2}(:\d{2})?/.test(s)) return false;
    if (/^\d+(\.\d+)?$/.test(s)) return false;
    return true;
  }

  function getBankBillOptions() {
    const { list: activeTpls } = getBillTemplates({ includeInactive: false });
    const out = [];
    const seen = new Set();
    const pushItem = (bank, stmtDay, dueDay, autopay) => {
      const bName = String(bank || "").trim();
      if (!isValidBankNameW(bName)) return;
      const nk = normBankName(bName);
      if (!nk || seen.has(nk)) return;
      seen.add(nk);
      out.push({
        bank: bName,
        normKey: nk,
        stmt_day: Number(stmtDay) || 0,
        due_day: Number(dueDay) || 0,
        autopay: autopay !== false
      });
    };
    activeTpls.filter(isCreditCardBill).forEach(t => {
      pushItem(t.bank, t.stmt_day, t.due_day, t.autopay);
    });
    // Only fall back to latest month's bills if no active credit card templates exist (never sweep stale 2019/2023 garbage rows!)
    if (!out.length && (W.bills || []).length) {
      const yms = Array.from(new Set(W.bills.map(b => b.ym).filter(Boolean))).sort();
      const latestYm = yms[yms.length - 1];
      W.bills.filter(b => b.ym === latestYm && isCreditCardBill(b)).forEach(b => {
        const sDay = b.statement_date && /^\d{4}-\d{2}-\d{2}$/.test(b.statement_date)
          ? parseInt(b.statement_date.slice(8, 10), 10) || 0 : 0;
        const dDay = b.due_date && /^\d{4}-\d{2}-\d{2}$/.test(b.due_date)
          ? parseInt(b.due_date.slice(8, 10), 10) || 0 : 0;
        pushItem(b.bank, sDay, dDay, b.autopay);
      });
    }
    return out;
  }

  function getBankWalletCards(bank) {
    const bankKey = normBankName(bank);
    if (!bankKey) return [];
    const walletCards = (CV.getStore && CV.getStore() && Array.isArray(CV.getStore().cards)) ? CV.getStore().cards : [];
    return walletCards
      .filter(c => c && c.name && normBankName(c.bank) === bankKey)
      .slice()
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
  }

  function getBillCardItems(b) {
    const meta = (CV.getMeta && b && b.note) ? CV.getMeta(b) : {};
    const arr = Array.isArray(meta && meta.card_items) ? meta.card_items : [];
    return arr
      .filter(x => x && typeof x === "object")
      .map(x => ({
        card_id: String(x.card_id || "").trim(),
        name: String(x.name || "").trim(),
        amount: (x.amount === "" || x.amount === null || x.amount === undefined)
          ? ""
          : (Number.isFinite(Number(x.amount)) ? Number(x.amount) : "")
      }))
      .filter(x => x.name || x.amount !== "");
  }

  function getBankBillCardRows(b) {
    const saved = getBillCardItems(b);
    const walletCards = getBankWalletCards(b && b.bank);
    const usedSavedIdx = new Set();
    const out = [];

    // 1. Wallet cards in exact Wallet sort_order (matched by card_id first, then name)
    walletCards.forEach(c => {
      const cName = String(c.name || "").trim();
      const cNameLow = cName.toLowerCase();
      let hitIdx = saved.findIndex((s, i) => !usedSavedIdx.has(i) && s.card_id && s.card_id === c.id);
      if (hitIdx < 0) {
        hitIdx = saved.findIndex((s, i) => !usedSavedIdx.has(i) && s.name.toLowerCase() === cNameLow);
      }
      let amt = "";
      if (hitIdx >= 0) {
        usedSavedIdx.add(hitIdx);
        amt = saved[hitIdx].amount;
      }
      out.push({ card_id: c.id, name: cName, amount: amt, fromWallet: true });
    });

    // 2. Any extra/historical saved items not currently in Wallet
    saved.forEach((s, i) => {
      if (usedSavedIdx.has(i)) return;
      out.push({ card_id: s.card_id || "", name: s.name, amount: s.amount, fromWallet: false });
    });

    // 3. Fallback when bank has neither Wallet cards nor saved breakdown
    if (!out.length) {
      const rawCn = String((b && b.card_name) || "").trim();
      out.push({ card_id: "", name: (rawCn && rawCn !== "信用卡帳單") ? rawCn : "", amount: "", fromWallet: false });
    }
    return out;
  }

  function setBillCardItemsNote(rawNote, cardItems) {
    const plain = CV.plainNote ? CV.plainNote(rawNote) : String(rawNote || "").trim();
    const prevMeta = (CV.getMeta && rawNote) ? Object.assign({}, CV.getMeta({ note: rawNote })) : {};
    const cleanItems = (Array.isArray(cardItems) ? cardItems : [])
      .map(x => {
        const item = {
          name: String((x && x.name) || "").trim(),
          amount: (x && x.amount !== "" && x.amount !== null && x.amount !== undefined && Number.isFinite(Number(x.amount)))
            ? Number(x.amount)
            : ""
        };
        if (x && x.card_id && String(x.card_id).trim()) item.card_id = String(x.card_id).trim();
        return item;
      })
      .filter(x => x.name && x.amount !== "");
    if (cleanItems.length) {
      prevMeta.card_items = cleanItems;
    } else {
      delete prevMeta.card_items;
    }
    return CV.joinMeta ? CV.joinMeta(plain, prevMeta) : plain;
  }

  function isBillSettled(b) {
    if (!b) return false;
    const amt = Number(b.amount) || 0;
    const unpaid = Math.max(0, Number(b.unpaid_amount) || 0);
    if (amt > 0) return unpaid <= 0;
    return Boolean(b.paid_date && String(b.paid_date).trim() !== "");
  }

  function renderBillsPanel() {
    const box = document.getElementById("walletBillsPanel");
    if (!box) return;
    const ym = CV.getUi().ym;
    const list = W.bills.filter(b => b.ym === ym).sort((a, b) => (a.due_date || "").localeCompare(b.due_date || "") || (a.sort_order - b.sort_order));
    const totAmt = list.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const totPaid = list.reduce((s, b) => s + (Number(b.paid_amount) || 0) + (Number(b.prepaid_amount) || 0), 0);
    const totUnpaid = list.reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);
    const unpaidCnt = list.filter(b => !isBillSettled(b)).length;
    const paidCnt = list.length - unpaidCnt;
    const { list: activeTpls } = getBillTemplates({ includeInactive: false });
    const dupCcBanks = buildDupCcBankSet(activeTpls);
    const missingFromTplCnt = activeTpls.filter(t => !findMatchingBillForTpl(list, t, dupCcBanks)).length;
    const dupBankCatSet = buildDupBankCatSet(list);
    const bq = billSearchQ.trim().toLowerCase();
    const filtBills = list.filter(b => {
      const isPaid = isBillSettled(b);
      if (billStatusFilter === "unpaid" && isPaid) return false;
      if (billStatusFilter === "paid" && !isPaid) return false;
      if (bq) {
        const plainNt = CV.plainNote ? CV.plainNote(b.note) : (b.note || "");
        const cardNames = (isCreditCardBill(b) ? getBankBillCardRows(b) : getBillCardItems(b)).map(x => x.name).join(" ");
        const hay = `${b.bank || ""} ${b.card_name || ""} ${getBillCategoryLabel(b)} ${plainNt} ${cardNames} ${b.due_date || ""}`.toLowerCase();
        if (!hay.includes(bq)) return false;
      }
      return true;
    });

    const today = CV.localToday();
    const renderBillRow = b => {
      const isPaid = isBillSettled(b);
      const isCc = isCreditCardBill(b);
      const amt = Number(b.amount) || 0;
      const unpaid = Math.max(0, Number(b.unpaid_amount) || 0);
      const dueDd = b.due_date ? daysBetween(today, b.due_date) : null;
      const plainNt = CV.plainNote ? CV.plainNote(b.note) : (b.note || "");
      const walletBankCards = isCc ? getBankWalletCards(b.bank) : [];
      const syncedCardRows = isCc ? getBankBillCardRows(b) : [];
      const filledCards = syncedCardRows.filter(x => x.name && x.amount !== "" && Number(x.amount) !== 0);
      const isExpCards = expandedBillIds.has(b.id);
      const dispTitle = formatBillDisplayTitle(b, dupBankCatSet);

      let duePill = "";
      if (b.due_date) {
        const md = b.due_date.slice(5).replace("-", "/");
        if (!isPaid && amt > 0 && dueDd !== null && dueDd < 0) {
          duePill = `<span class="badge badge-rose" style="font-size:10px;padding:1px 6px;">⚠️ 逾期${Math.abs(dueDd)}天・${md}</span>`;
        } else if (!isPaid && amt > 0 && dueDd !== null && dueDd <= 7) {
          duePill = `<span class="badge badge-rose" style="font-size:10px;padding:1px 6px;">📅 ${md} 繳（剩${dueDd}天）</span>`;
        } else if (!isPaid) {
          duePill = `<span class="badge badge-gold" style="font-size:10px;padding:1px 6px;">📅 ${md} 繳</span>`;
        } else {
          duePill = `<span style="font-size:10px;padding:1px 6px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-weight:700;">${md} 繳</span>`;
        }
      }
      if (editingBillId === b.id) {
        return `
          <div class="inline-edit" style="margin-bottom:8px;">
            <div class="form-2">
              <div><label class="lbl">銀行</label><input id="ebillBank" class="inp" type="text" value="${CV.esc(b.bank)}" /></div>
              <div>
                <label class="lbl">帳單類別</label>
                <input id="ebillCard" class="inp" type="text" value="${CV.esc(b.card_name)}" placeholder="信用卡帳單 / 房貸 / 信貸" />
              </div>
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin:-2px 0 7px;">
              ${["信用卡帳單", "房貸", "信貸"].map(cat => `<button type="button" class="mini-btn" data-ebill-cat="${cat}" style="padding:1px 7px;font-size:10.5px;">${cat}</button>`).join("")}
            </div>
            <div class="form-2">
              <div><label class="lbl">帳單總額（手填）</label><input id="ebillAmt" class="inp" type="number" value="${b.amount}" /></div>
              <div><label class="lbl">已繳金額</label><input id="ebillPaid" class="inp" type="number" value="${b.paid_amount}" /></div>
            </div>
            <div class="form-2">
              <div><label class="lbl">結帳日</label><input id="ebillStmt" class="inp" type="date" value="${CV.esc(b.statement_date || "")}" /></div>
              <div><label class="lbl">繳款截止日</label><input id="ebillDue" class="inp" type="date" value="${CV.esc(b.due_date || "")}" /></div>
            </div>
            <div class="form-2" style="align-items:center;">
              <div><label class="lbl">備註</label><input id="ebillNote" class="inp" type="text" value="${CV.esc(plainNt)}" /></div>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin-top:16px;cursor:pointer;">
                <input id="ebillAutopay" type="checkbox" ${b.autopay ? "checked" : ""} /> 自動扣繳
              </label>
            </div>
            <div class="row-btns">
              <button type="button" class="primary-btn" style="flex:1;" data-ebill-save="${b.id}">💾 儲存</button>
              <button type="button" class="ghost-btn" data-ebill-cancel>取消</button>
              <button type="button" class="mini-btn" style="color:var(--rose);" data-ebill-del="${b.id}">刪除</button>
            </div>
          </div>`;
      }
      const subParts = [];
      if (b.statement_date) subParts.push(`結帳 ${b.statement_date.slice(5).replace("-", "/")}`);
      if (unpaid > 0 && unpaid !== amt) subParts.push(`<b style="color:var(--rose);">尚欠 $${CV.fmt(unpaid)}</b>`);
      else if (unpaid > 0) subParts.push(`<b style="color:var(--rose);">尚未繳款</b>`);
      else if (isPaid && amt > 0) subParts.push(`<span style="color:var(--emerald);font-weight:700;">已繳清</span>`);
      else if (isPaid) subParts.push(`<span style="color:var(--emerald);font-weight:700;">已確認 $0 繳清</span>`);
      else subParts.push(`<span style="color:var(--gold);font-weight:700;">未出帳／待確認</span>`);
      if (plainNt) subParts.push(CV.esc(plainNt));

      let cardsDrawerHtml = "";
      if (isCc && isExpCards) {
        const cardRows = syncedCardRows;
        const refSum = cardRows.reduce((s, x) => s + (x.amount !== "" ? (Number(x.amount) || 0) : 0), 0);
        const syncTag = walletBankCards.length
          ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 6px;">🔗 同步卡夾 ${walletBankCards.length} 張</span>`
          : `<span class="small-muted" style="font-size:10px;">尚未在卡夾建卡</span>`;
        cardsDrawerHtml = `
          <div class="bill-cards-drawer" data-bc-box="${b.id}" style="margin:6px 0 4px;padding:9px 10px;border-radius:10px;background:var(--surface-soft);border:1px solid var(--border);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span style="font-size:11.5px;font-weight:800;color:var(--primary);">💳 各卡消費明細</span>
                ${syncTag}
              </div>
              <button type="button" class="mini-btn" data-bc-add="${b.id}" style="padding:1px 7px;font-size:10.5px;color:var(--primary);">＋ 新增卡別</button>
            </div>
            <div class="bc-rows-wrap" data-bc-rows="${b.id}" style="display:flex;flex-direction:column;gap:5px;margin-bottom:7px;">
              ${cardRows.map(cr => cr.fromWallet ? `
                <div class="bc-item-row" data-bc-card-id="${CV.esc(cr.card_id)}" data-bc-from-wallet="1" style="display:flex;gap:6px;align-items:center;">
                  <div style="flex:1.35;min-width:0;display:flex;align-items:center;gap:5px;padding:5px 8px;border-radius:8px;background:var(--surface);border:1px solid var(--border);">
                    <span style="font-size:10px;color:var(--primary);flex-shrink:0;" title="同步自卡夾">🔗</span>
                    <span class="bc-name-lbl" style="font-size:12px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${CV.esc(cr.name)}</span>
                    <input type="hidden" class="bc-name" value="${CV.esc(cr.name)}" />
                  </div>
                  <input type="number" step="1" class="inp bc-amt" value="${cr.amount === "" ? "" : cr.amount}" placeholder="選填金額" style="flex:1;padding:5px 8px;font-size:12px;" />
                </div>` : `
                <div class="bc-item-row" data-bc-card-id="${CV.esc(cr.card_id || "")}" style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
                  <input type="text" class="inp bc-name" value="${CV.esc(cr.name)}" placeholder="卡別名稱（例：Unicard）" style="flex:1.25;min-width:110px;padding:5px 8px;font-size:12px;" />
                  <input type="number" step="1" class="inp bc-amt" value="${cr.amount === "" ? "" : cr.amount}" placeholder="選填金額" style="flex:0.9;min-width:80px;padding:5px 8px;font-size:12px;" />
                  <label style="display:flex;align-items:center;gap:3px;font-size:10.5px;color:var(--muted);cursor:pointer;white-space:nowrap;" title="儲存時同步新增至卡夾">
                    <input type="checkbox" class="bc-sync-wallet" />卡夾
                  </label>
                  <button type="button" class="del-btn bc-del" title="移除" style="padding:2px 5px;font-size:12px;">✕</button>
                </div>`).join("")}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--muted);padding:4px 0 7px;border-top:1px dashed var(--border);">
              <span>各卡小計（僅供參考，不覆寫總額）</span>
              <b data-bc-refsum="${b.id}" style="color:var(--ink);">NT$ ${CV.fmt(refSum)}</b>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <div style="flex:1;">
                <label class="lbl" style="margin-bottom:2px;">帳單總額 NT$（手填）</label>
                <input type="number" step="1" class="inp" data-bc-total="${b.id}" value="${amt}" style="padding:6px 8px;font-size:12.5px;font-weight:800;" />
              </div>
              <button type="button" class="primary-btn" data-bc-save="${b.id}" style="flex:0 0 auto;width:auto;padding:8px 13px;font-size:12px;margin-top:16px;white-space:nowrap;">💾 儲存</button>
            </div>
          </div>`;
      }

      const cardsBtnLabel = walletBankCards.length
        ? (filledCards.length ? `各卡明細 (${filledCards.length}/${walletBankCards.length}張)` : `各卡消費（卡夾 ${walletBankCards.length} 張）`)
        : (filledCards.length ? `各卡明細 (${filledCards.length}張)` : "各卡消費");

      return `
        <div style="border-bottom:1px solid var(--border);padding:8px 0;">
          <div class="pos-row" style="align-items:flex-start;gap:8px;padding:0;border-bottom:none;">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span style="font-weight:800;font-size:13.5px;${isPaid ? "text-decoration:line-through;color:var(--muted);" : ""}">${CV.esc(dispTitle)}</span>
                ${b.autopay ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自扣</span>` : ""}
                ${duePill}
              </div>
              <div class="small-muted" style="margin-top:3px;">${subParts.join("・") || "—"}</div>
              ${isCc ? `
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;">
                  <button type="button" class="mini-btn" data-bill-cards-toggle="${b.id}" style="padding:1px 7px;font-size:10.5px;${isExpCards || filledCards.length ? "color:var(--primary);" : ""}">
                    💳 ${cardsBtnLabel} ${isExpCards ? "▴" : "▾"}
                  </button>
                  ${!isExpCards && filledCards.length ? `<span class="small-muted" style="font-size:10.5px;">${filledCards.map(x => `${CV.esc(x.name)} $${CV.fmt(x.amount)}`).join("・")}</span>` : ""}
                </div>` : ""}
            </div>
            <div style="display:flex;align-items:flex-start;gap:6px;flex-shrink:0;">
              <div style="text-align:right;min-width:74px;">
                <div style="font-weight:800;font-size:14px;font-variant-numeric:tabular-nums;line-height:1.25;color:${unpaid > 0 ? "var(--rose)" : (amt > 0 ? "var(--ink)" : "var(--muted)")};">$${CV.fmt(amt)}</div>
                <div style="margin-top:4px;">
                  <button type="button" class="mini-btn" data-bill-toggle="${b.id}" style="padding:2px 7px;font-size:10.5px;font-weight:700;${isPaid ? "color:var(--muted);" : "background:var(--emerald-soft,rgba(16,185,129,.12));color:var(--emerald);"}">${isPaid ? "↺ 未繳清" : "✅ 已繳清"}</button>
                </div>
              </div>
              <button type="button" class="del-btn" data-ebill-edit="${b.id}" style="margin-top:-1px;" title="編輯帳單">✏️</button>
            </div>
          </div>
          ${cardsDrawerHtml}
        </div>`;
    };

    let billsBodyHtml = "";
    if (!filtBills.length) {
      billsBodyHtml = `<div class="small-muted" style="text-align:center;padding:16px;">${list.length ? "查無符合篩選條件的帳單。" : `${CV.esc(ym)} 尚無帳單紀錄，請點「📋 依清單產生本月」。`}</div>`;
    } else if (billStatusFilter === "all" && !bq) {
      const pendingBills = filtBills.filter(b => !isBillSettled(b));
      const settledBills = filtBills.filter(b => isBillSettled(b));
      const settledAmtSum = settledBills.reduce((s, b) => s + (Number(b.amount) || 0), 0);
      const settledZeroCnt = settledBills.filter(b => (Number(b.amount) || 0) === 0).length;
      const settledBadgeTxt = settledAmtSum > 0
        ? `NT$ ${CV.fmt(settledAmtSum)}${settledZeroCnt ? `・$0×${settledZeroCnt}` : ""}`
        : `已確認 $0（${settledZeroCnt} 筆）`;
      billsBodyHtml = `
        ${pendingBills.length ? pendingBills.map(renderBillRow).join("") : `<div style="text-align:center;padding:12px 6px;color:var(--emerald);font-weight:800;font-size:12.5px;">🎉 本月帳單已全數繳清／確認完成！</div>`}
        ${settledBills.length ? `
          <div style="margin-top:10px;border:1px solid var(--border);border-radius:11px;padding:8px 10px;background:var(--surface-soft);">
            <button type="button" class="fold-hdr-btn" data-bills-fold="billsSettled">
              <span style="font-size:12.5px;font-weight:800;color:var(--emerald);">✅ 已繳清／已確認 $0（${settledBills.length} 筆）</span>
              <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <span class="badge badge-emerald" style="font-size:10px;">${settledBadgeTxt}</span>
                <span style="color:var(--muted);font-size:12px;">${foldPref.billsSettled ? "▴" : "▾"}</span>
              </span>
            </button>
            ${foldPref.billsSettled ? `
              <div style="margin-top:6px;padding-top:4px;border-top:1px dashed var(--border);">
                ${settledBills.map(renderBillRow).join("")}
              </div>` : ""}
          </div>` : ""}`;
    } else {
      billsBodyHtml = filtBills.map(renderBillRow).join("");
    }

    box.innerHTML = `
      <div class="card">
        <div class="sec-title">
          <span>🧾 ${CV.esc(ym)} 月帳單總表</span>
          <span class="badge ${totUnpaid > 0 ? "badge-rose" : (unpaidCnt > 0 ? "badge-gold" : "badge-emerald")}">${totUnpaid > 0 ? `尚欠 NT$${CV.fmt(totUnpaid)}` : (unpaidCnt > 0 ? `待確認 ${unpaidCnt} 筆` : "已全數繳清 ✓")}</span>
        </div>
        <div class="roi-grid">
          <div class="roi-box"><small>本月應繳</small><b>NT$ ${CV.fmt(totAmt)}</b></div>
          <div class="roi-box"><small>已繳／溢繳</small><b style="color:var(--emerald);">NT$ ${CV.fmt(totPaid)}</b></div>
          <div class="roi-box"><small>尚欠（入負債）</small><b style="color:${totUnpaid > 0 ? "var(--rose)" : "var(--emerald)"};">NT$ ${CV.fmt(totUnpaid)}</b></div>
        </div>
        <div class="row-btns" style="flex-wrap:wrap;">
          <button id="openAddBillBtn" type="button" class="ghost-btn" style="flex:1;min-width:110px;">➕ 新增帳單</button>
          <button id="generateBillsBtn" type="button" class="ghost-btn" style="flex:1;min-width:128px;">${list.length && missingFromTplCnt > 0 ? `📋 補齊本月 (${missingFromTplCnt})` : "📋 依清單產生本月"}</button>
          <button id="manageBillTplsBtn" type="button" class="ghost-btn" style="flex:1;min-width:128px;color:var(--primary);border-color:var(--primary);">⚙️ 管理銀行帳單 (${activeTpls.length})</button>
        </div>
      </div>

      <div class="card" style="padding:11px 13px;">
        <button type="button" class="fold-hdr-btn" data-bills-fold="billsList">
          <span style="font-size:13.5px;font-weight:800;">📋 ${CV.esc(ym)} 帳單明細（${filtBills.length}${filtBills.length !== list.length ? ` / ${list.length}` : ""} 筆）</span>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="small-muted" style="font-size:11.5px;">${foldPref.billsList ? "收合" : "展開"}</span>
            <span style="color:var(--muted);font-size:12px;">${foldPref.billsList ? "▴" : "▾"}</span>
          </span>
        </button>
        ${foldPref.billsList ? `
        <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
        ${list.length ? `
          <div style="display:flex;gap:5px;margin-bottom:6px;align-items:center;">
            <input id="billSearchInp" class="inp" type="search" value="${CV.esc(billSearchQ)}" placeholder="🔍 搜尋銀行 / 類別 / 卡別 / 備註..." style="flex:1;padding:6px 9px;font-size:12px;" />
            ${(billSearchQ || billStatusFilter !== "all") ? `<button type="button" id="billClearFiltBtn" class="mini-btn" style="color:var(--rose);">清除</button>` : ""}
          </div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill sub ${billStatusFilter === "all" ? "active" : ""}" data-billf="all">全部 (${list.length})</button>
            <button type="button" class="pill sub ${billStatusFilter === "unpaid" ? "active" : ""}" data-billf="unpaid">🔴 未繳／待確認 (${unpaidCnt})</button>
            <button type="button" class="pill sub ${billStatusFilter === "paid" ? "active" : ""}" data-billf="paid">✅ 已繳清 (${paidCnt})</button>
          </div>` : ""}
        ${billsBodyHtml}
        </div>` : ""}
      </div>
    `;

    box.querySelectorAll("[data-bills-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.billsFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderBillsPanel();
    }));
    box.querySelectorAll("[data-billf]").forEach(b => b.addEventListener("click", () => { billStatusFilter = b.dataset.billf; renderBillsPanel(); }));
    const billS = document.getElementById("billSearchInp");
    if (billS) billS.addEventListener("input", e => {
      billSearchQ = e.target.value;
      const pos = billS.selectionStart;
      renderBillsPanel();
      const el2 = document.getElementById("billSearchInp");
      if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
    });
    const billClr = document.getElementById("billClearFiltBtn");
    if (billClr) billClr.addEventListener("click", () => { billSearchQ = ""; billStatusFilter = "all"; renderBillsPanel(); });
    document.getElementById("openAddBillBtn").addEventListener("click", openAddBillModal);
    document.getElementById("manageBillTplsBtn").addEventListener("click", () => openBillTemplateManagerModal());
    document.getElementById("generateBillsBtn").addEventListener("click", async () => {
      const btn = document.getElementById("generateBillsBtn");
      const prevTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "⏳ 產生中...";
      try {
        const res = await generateBillsForMonth(ym);
        if (!res.totalActive) {
          CV.toast("目前銀行帳單清單是空的，請先點「⚙️ 管理銀行帳單」新增！");
        } else if (!res.created.length) {
          CV.toast(`${ym} 已包含清單中全部 ${res.totalActive} 筆銀行帳單（無須重複建立）`);
        } else {
          CV.renderAll();
          CV.toast(`已依清單與營業日規則產生 ${res.created.length} 筆 ${ym} 帳單${res.skipped ? `（保留既有 ${res.skipped} 筆）` : ""} ✓`);
        }
      } catch (err) {
        console.error("Generate bills failed:", err);
        CV.toast(`⚠️ 產生帳單失敗：${err && err.message ? err.message : err}`);
      } finally {
        if (document.getElementById("generateBillsBtn")) {
          document.getElementById("generateBillsBtn").disabled = false;
          document.getElementById("generateBillsBtn").textContent = prevTxt;
        }
      }
    });

    // Per-bank expandable multi-card breakdown handlers (manual total never overwritten!)
    const bindBcDrawerEvents = (billId) => {
      const drawer = box.querySelector(`[data-bc-box="${billId}"]`);
      if (!drawer) return;
      const updateRefSum = () => {
        const rows = drawer.querySelectorAll(".bc-item-row");
        let sum = 0;
        rows.forEach(r => {
          const v = parseFloat(r.querySelector(".bc-amt").value);
          if (Number.isFinite(v)) sum += v;
        });
        const refEl = drawer.querySelector(`[data-bc-refsum="${billId}"]`);
        if (refEl) refEl.textContent = `NT$ ${CV.fmt(sum)}`;
      };
      drawer.addEventListener("input", e => {
        if (e.target && e.target.classList.contains("bc-amt")) updateRefSum();
      });
      drawer.addEventListener("click", e => {
        const delBtn = e.target && e.target.closest ? e.target.closest(".bc-del") : null;
        if (delBtn) {
          const row = delBtn.closest(".bc-item-row");
          if (row) row.remove();
          updateRefSum();
        }
      });
    };

    box.querySelectorAll("[data-bill-cards-toggle]").forEach(btn => btn.addEventListener("click", () => {
      const id = btn.dataset.billCardsToggle;
      if (expandedBillIds.has(id)) expandedBillIds.delete(id);
      else expandedBillIds.add(id);
      renderBillsPanel();
    }));

    box.querySelectorAll("[data-bc-box]").forEach(el => bindBcDrawerEvents(el.dataset.bcBox));

    box.querySelectorAll("[data-bc-add]").forEach(btn => btn.addEventListener("click", () => {
      const billId = btn.dataset.bcAdd;
      const wrap = box.querySelector(`[data-bc-rows="${billId}"]`);
      if (!wrap) return;
      const row = document.createElement("div");
      row.className = "bc-item-row";
      row.style.cssText = "display:flex;gap:5px;align-items:center;flex-wrap:wrap;";
      row.innerHTML = `
        <input type="text" class="inp bc-name" value="" placeholder="卡別名稱（例：Unicard）" style="flex:1.25;min-width:110px;padding:5px 8px;font-size:12px;" />
        <input type="number" step="1" class="inp bc-amt" value="" placeholder="選填金額" style="flex:0.9;min-width:80px;padding:5px 8px;font-size:12px;" />
        <label style="display:flex;align-items:center;gap:3px;font-size:10.5px;color:var(--primary);cursor:pointer;white-space:nowrap;" title="儲存時同步新增至卡夾">
          <input type="checkbox" class="bc-sync-wallet" checked />卡夾
        </label>
        <button type="button" class="del-btn bc-del" title="移除" style="padding:2px 5px;font-size:12px;">✕</button>`;
      wrap.appendChild(row);
      const inp = row.querySelector(".bc-name");
      if (inp) inp.focus();
    }));

    box.querySelectorAll("[data-bc-save]").forEach(btn => btn.addEventListener("click", async () => {
      const billId = btn.dataset.bcSave;
      const item = W.bills.find(x => x.id === billId);
      const drawer = box.querySelector(`[data-bc-box="${billId}"]`);
      if (!item || !drawer) return;
      const billOpts = getBankBillOptions();
      const bankOpt = billOpts.find(x => x.normKey === normBankName(item.bank));
      const stmtDayFallback = (bankOpt && bankOpt.stmt_day)
        || (item.statement_date && /^\d{4}-\d{2}-\d{2}$/.test(item.statement_date) ? parseInt(item.statement_date.slice(8, 10), 10) : 15);
      const dueDayFallback = (bankOpt && bankOpt.due_day)
        || (item.due_date && /^\d{4}-\d{2}-\d{2}$/.test(item.due_date) ? parseInt(item.due_date.slice(8, 10), 10) : 0);

      const cardItems = [];
      let syncedNewCards = 0;
      const rowEls = Array.from(drawer.querySelectorAll(".bc-item-row"));
      for (const r of rowEls) {
        const name = (r.querySelector(".bc-name").value || "").trim();
        const rawAmt = (r.querySelector(".bc-amt").value || "").trim();
        if (!name && !rawAmt) continue;
        let cardId = String(r.dataset.bcCardId || "").trim();
        const syncChk = r.querySelector(".bc-sync-wallet");
        if (name && syncChk && syncChk.checked && CV.addCardQuick) {
          const created = await CV.addCardQuick({
            bank: item.bank,
            name,
            statement_day: stmtDayFallback,
            due_day: dueDayFallback
          });
          if (created && created.id) {
            cardId = created.id;
            syncedNewCards += 1;
          }
        }
        const amtNum = rawAmt === "" ? "" : (Number.isFinite(parseFloat(rawAmt)) ? parseFloat(rawAmt) : "");
        if (name && amtNum !== "") {
          const entry = { name, amount: amtNum };
          if (cardId) entry.card_id = cardId;
          cardItems.push(entry);
        }
      }
      const totalInp = drawer.querySelector(`[data-bc-total="${billId}"]`);
      const manualAmt = totalInp ? (parseFloat(totalInp.value) || 0) : (Number(item.amount) || 0);
      const paid = Number(item.paid_amount) || 0;
      const newUnpaid = Math.max(0, manualAmt - paid - (Number(item.prepaid_amount) || 0));
      const nextPaidDate = manualAmt > 0
        ? (newUnpaid <= 0 ? (item.paid_date || CV.localToday()) : "")
        : (item.paid_date || "");
      const nextNote = setBillCardItemsNote(item.note, cardItems);
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, item, {
        amount: manualAmt,
        unpaid_amount: newUnpaid,
        paid_date: nextPaidDate,
        note: nextNote
      }));
      CV.renderAll();
      CV.toast(`已儲存「${formatBillDisplayTitle(item)}」明細與帳單總額 NT$${CV.fmt(manualAmt)}${syncedNewCards ? `（並同步新增 ${syncedNewCards} 張卡至卡夾）` : ""} ✓`);
    }));

    box.querySelectorAll("[data-bill-toggle]").forEach(btn => btn.addEventListener("click", async () => {
      const b = W.bills.find(x => x.id === btn.dataset.billToggle);
      if (!b) return;
      const markPaid = !isBillSettled(b);
      const amt = Number(b.amount) || 0;
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, b, {
        paid_amount: markPaid ? amt : 0,
        unpaid_amount: markPaid ? 0 : Math.max(0, amt - (b.prepaid_amount || 0)),
        paid_date: markPaid ? CV.localToday() : ""
      }));
      CV.renderAll();
      const lbl = formatBillDisplayTitle(b);
      CV.toast(markPaid
        ? (amt > 0 ? `${lbl} 已標記繳清 ✓` : `${lbl} 已確認 $0 繳清 ✓`)
        : `${lbl} 已改回未繳清`);
    }));
    box.querySelectorAll("[data-ebill-edit]").forEach(b => b.addEventListener("click", () => { editingBillId = b.dataset.ebillEdit; renderBillsPanel(); }));
    box.querySelectorAll("[data-ebill-cancel]").forEach(b => b.addEventListener("click", () => { editingBillId = null; renderBillsPanel(); }));
    box.querySelectorAll("[data-ebill-cat]").forEach(b => b.addEventListener("click", () => {
      const inp = document.getElementById("ebillCard");
      if (inp) inp.value = b.dataset.ebillCat;
    }));
    box.querySelectorAll("[data-ebill-save]").forEach(b => b.addEventListener("click", async () => {
      const item = W.bills.find(x => x.id === b.dataset.ebillSave);
      if (!item) return;
      const amt = parseFloat(document.getElementById("ebillAmt").value) || 0;
      const paid = parseFloat(document.getElementById("ebillPaid").value) || 0;
      const newUnpaid = Math.max(0, amt - paid - (item.prepaid_amount || 0));
      const nextPaidDate = amt > 0
        ? (newUnpaid <= 0 ? (item.paid_date || CV.localToday()) : "")
        : (item.paid_date || "");
      const prevMeta = (CV.getMeta && item.note) ? CV.getMeta(item) : {};
      const nextNote = CV.joinMeta ? CV.joinMeta(document.getElementById("ebillNote").value.trim(), prevMeta) : document.getElementById("ebillNote").value.trim();
      await upsertRow("fin_monthly_bills", "bills", Object.assign({}, item, {
        bank: document.getElementById("ebillBank").value.trim(),
        card_name: document.getElementById("ebillCard").value.trim(),
        autopay: document.getElementById("ebillAutopay").checked,
        amount: amt, paid_amount: paid, unpaid_amount: newUnpaid, paid_date: nextPaidDate,
        statement_date: document.getElementById("ebillStmt").value,
        due_date: document.getElementById("ebillDue").value,
        note: nextNote
      }));
      editingBillId = null; CV.renderAll(); CV.toast("已更新帳單 ✓");
    }));
    box.querySelectorAll("[data-ebill-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆帳單？（若要未來月份也不再出現，請在「⚙️ 管理銀行帳單」移除）")) return;
      await deleteRow("fin_monthly_bills", "bills", b.dataset.ebillDel);
      editingBillId = null; CV.renderAll(); CV.toast("已刪除帳單");
    }));
  }

  function openBillTemplateManagerModal(editTplId) {
    const curYm = CV.getUi().ym;
    let formMode = editTplId ? "edit" : "list"; // "list" | "add" | "edit"
    let editingId = editTplId || null;

    function renderManager() {
      const { isSeeded, list: allTpls } = getBillTemplates({ includeInactive: true });
      const activeTpls = allTpls.filter(t => t.active !== false);
      const inactiveTpls = allTpls.filter(t => t.active === false);
      const dupTplSet = buildDupBankCatSet(activeTpls);
      document.getElementById("waTitle").textContent = "⚙️ 管理銀行帳單與結帳／繳款規則";

      if (formMode === "add" || formMode === "edit") {
        const curTpl = formMode === "edit"
          ? allTpls.find(t => t.id === editingId)
          : {
            bank: "", card_name: "信用卡帳單", autopay: true,
            stmt_day: 25, stmt_offset: "auto", stmt_rule: "prev_biz",
            due_day: 10, due_rule: "next_biz",
            default_amount: 0, note: ""
          };
        if (!curTpl) { formMode = "list"; renderManager(); return; }

        const walletCards = (CV.getStore && CV.getStore() && Array.isArray(CV.getStore().cards)) ? CV.getStore().cards : [];
        const existingCcBanks = new Set(activeTpls.filter(t => isCreditCardBill(t)).map(t => normBankName(t.bank)));
        const seenQuickBanks = new Set();
        const importableWalletCards = formMode === "add"
          ? walletCards.filter(c => {
            const bk = normBankName(c && c.bank);
            if (!bk || existingCcBanks.has(bk) || seenQuickBanks.has(bk)) return false;
            seenQuickBanks.add(bk);
            return true;
          })
          : [];

        const futureYms = Array.from(new Set(W.bills.map(b => b.ym).filter(y => y && y >= curYm))).sort();
        const futureHint = futureYms.length ? futureYms.join("、") : curYm;

        document.getElementById("waBody").innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <b style="font-size:13.5px;">${formMode === "add" ? "➕ 新增銀行帳單項目" : `✏️ 編輯：${CV.esc(formatBillDisplayTitle(curTpl, dupTplSet))}`}</b>
            <button id="btBackListBtn" type="button" class="mini-btn">← 返回清單</button>
          </div>
          ${importableWalletCards.length ? `
            <div style="margin-bottom:8px;padding:7px 9px;border-radius:9px;background:var(--surface-soft);border:1px solid var(--border);">
              <label class="lbl" style="margin-bottom:3px;">💳 快速從卡夾帶入銀行（可選）</label>
              <select id="btWalletQuickSel" class="sel" style="padding:5px 8px;font-size:12px;">
                <option value="">— 手動輸入或選擇卡夾中的銀行 —</option>
                ${importableWalletCards.map(c => `<option value="${CV.esc(c.id)}">${CV.esc(c.bank)} 信用卡帳單（結帳 ${c.statement_day || 15}日）</option>`).join("")}
              </select>
            </div>` : ""}
          <div class="form-2">
            <div><label class="lbl">銀行 *</label><input id="btBank" class="inp" type="text" value="${CV.esc(curTpl.bank)}" placeholder="例：華南" /></div>
            <div><label class="lbl">帳單類別 *</label><input id="btCard" class="inp" type="text" value="${CV.esc(curTpl.card_name)}" placeholder="例：信用卡帳單、信貸、房貸" /></div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin:-2px 0 8px;">
            ${["信用卡帳單", "房貸", "信貸", "保費"].map(cat => `<button type="button" class="mini-btn" data-bt-cat="${cat}" style="padding:2px 8px;font-size:11px;">${cat}</button>`).join("")}
          </div>
          <div class="form-2" style="align-items:center;">
            <div><label class="lbl">每月固定金額 NT$（信用卡填 0）</label><input id="btDefAmt" class="inp" type="number" step="1" min="0" value="${Number(curTpl.default_amount) || 0}" /></div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin-top:16px;cursor:pointer;">
              <input id="btAutopay" type="checkbox" ${curTpl.autopay !== false ? "checked" : ""} /> 自動扣繳（自扣）
            </label>
          </div>
          <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 10px;margin-bottom:8px;">
            <div style="font-size:12px;font-weight:800;margin-bottom:6px;color:var(--primary);">📆 結帳日設定（月底填 31）</div>
            <div class="form-2">
              <div><label class="lbl">每月結帳日（1–31）</label><input id="btStmtDay" class="inp" type="number" min="0" max="31" value="${curTpl.stmt_day || ""}" placeholder="例：25（月底填31）" /></div>
              <div>
                <label class="lbl">結帳所屬月份</label>
                <select id="btStmtOff" class="sel">
                  <option value="auto" ${curTpl.stmt_offset === "auto" ? "selected" : ""}>自動（結帳日＞繳款日＝上月）</option>
                  <option value="-1" ${curTpl.stmt_offset === -1 ? "selected" : ""}>上個月結帳</option>
                  <option value="0" ${curTpl.stmt_offset === 0 ? "selected" : ""}>當月結帳</option>
                </select>
              </div>
            </div>
            <div>
              <label class="lbl">結帳日遇假日規則</label>
              <select id="btStmtRule" class="sel">
                <option value="prev_biz" ${curTpl.stmt_rule === "prev_biz" ? "selected" : ""}>遇假日提前至前一營業日（預設）</option>
                <option value="fixed" ${curTpl.stmt_rule === "fixed" ? "selected" : ""}>固定該日（不調整）</option>
                <option value="next_biz" ${curTpl.stmt_rule === "next_biz" ? "selected" : ""}>遇假日延後至次一營業日</option>
              </select>
            </div>
          </div>
          <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 10px;margin-bottom:8px;">
            <div style="font-size:12px;font-weight:800;margin-bottom:6px;color:var(--gold);">💳 繳款截止日設定（月底填 31）</div>
            <div class="form-2">
              <div><label class="lbl">每月繳款日（1–31）*</label><input id="btDueDay" class="inp" type="number" min="1" max="31" value="${curTpl.due_day || ""}" placeholder="例：10（月底填31）" /></div>
              <div>
                <label class="lbl">繳款日遇假日規則</label>
                <select id="btDueRule" class="sel">
                  <option value="next_biz" ${curTpl.due_rule === "next_biz" ? "selected" : ""}>遇假日延後至次一營業日（預設）</option>
                  <option value="fixed" ${curTpl.due_rule === "fixed" ? "selected" : ""}>固定該日（不調整）</option>
                  <option value="prev_biz" ${curTpl.due_rule === "prev_biz" ? "selected" : ""}>遇假日提前至前一營業日</option>
                </select>
              </div>
            </div>
          </div>
          <div id="btPreviewBox" style="background:var(--surface-2,var(--surface-soft));border:1px solid var(--border);border-radius:10px;padding:8px 10px;font-size:11.5px;margin-bottom:8px;"></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:10px;cursor:pointer;">
            <input id="btSyncFuture" type="checkbox" checked />
            <span><b>同步套用至未繳與未來月份</b>（${CV.esc(futureHint)}）</span>
          </label>
          <button id="btSaveBtn" type="button" class="primary-btn">💾 儲存銀行帳單設定</button>
        `;

        document.querySelectorAll("[data-bt-cat]").forEach(btn => btn.addEventListener("click", () => {
          const inp = document.getElementById("btCard");
          if (inp) inp.value = btn.dataset.btCat;
        }));

        function readFormDraft() {
          const offVal = document.getElementById("btStmtOff").value;
          return {
            bank: document.getElementById("btBank").value.trim(),
            card_name: document.getElementById("btCard").value.trim(),
            autopay: document.getElementById("btAutopay").checked,
            default_amount: Math.max(0, parseFloat(document.getElementById("btDefAmt").value) || 0),
            stmt_day: Math.max(0, Math.min(31, parseInt(document.getElementById("btStmtDay").value, 10) || 0)),
            stmt_offset: offVal === "-1" ? -1 : (offVal === "0" ? 0 : "auto"),
            stmt_rule: document.getElementById("btStmtRule").value,
            due_day: Math.max(0, Math.min(31, parseInt(document.getElementById("btDueDay").value, 10) || 0)),
            due_rule: document.getElementById("btDueRule").value
          };
        }

        function updateFormPreview() {
          const draft = readFormDraft();
          const pBox = document.getElementById("btPreviewBox");
          if (!pBox) return;
          if (!draft.stmt_day && !draft.due_day) {
            pBox.innerHTML = `<span class="small-muted">請輸入結帳日與繳款日以預覽未來 3 個月實際日期。</span>`;
            return;
          }
          const months = [0, 1, 2].map(off => addMonthsToYm(curYm, off));
          pBox.innerHTML = `
            <div style="font-weight:800;margin-bottom:4px;">📅 未來 3 個月實際結帳／繳款日預覽（含台灣國定假日）</div>
            ${months.map(mYm => {
              const { stmt, due } = resolveBillTplDatesForYm(draft, mYm);
              const sTxt = stmt.date
                ? `${stmt.date.slice(5).replace("-", "/")}(${stmt.dow})${stmt.shifted ? ` <span class="badge badge-primary" style="font-size:9.5px;padding:0 5px;">${stmt.rule === "prev_biz" ? "提前" : "延後"}←${stmt.rawDate.slice(8)}日</span>` : ""}`
                : "—";
              const dTxt = due.date
                ? `${due.date.slice(5).replace("-", "/")}(${due.dow})${due.shifted ? ` <span class="badge badge-gold" style="font-size:9.5px;padding:0 5px;">${due.rule === "next_biz" ? "延後" : "提前"}←${due.rawDate.slice(8)}日</span>` : ""}`
                : "—";
              return `<div class="tl-row" style="padding:2px 0;font-size:11.5px;">
                <b>${CV.esc(mYm)} 帳單</b>
                <span>結帳 ${sTxt} → 繳款 <b>${dTxt}</b></span>
              </div>`;
            }).join("")}
          `;
        }

        const quickSel = document.getElementById("btWalletQuickSel");
        if (quickSel) quickSel.addEventListener("change", () => {
          const c = walletCards.find(x => x.id === quickSel.value);
          if (!c) return;
          const meta = CV.getMeta ? CV.getMeta(c) : {};
          document.getElementById("btBank").value = c.bank || "";
          document.getElementById("btCard").value = "信用卡帳單";
          if (c.statement_day) document.getElementById("btStmtDay").value = c.statement_day;
          if (meta.due_day) document.getElementById("btDueDay").value = meta.due_day;
          else if (c.statement_day) document.getElementById("btDueDay").value = ((Number(c.statement_day) + 14) % 28) + 1;
          updateFormPreview();
        });

        ["btStmtDay", "btStmtOff", "btStmtRule", "btDueDay", "btDueRule"].forEach(id => {
          const el = document.getElementById(id);
          if (el) { el.addEventListener("input", updateFormPreview); el.addEventListener("change", updateFormPreview); }
        });
        updateFormPreview();

        document.getElementById("btBackListBtn").addEventListener("click", () => { formMode = "list"; editingId = null; renderManager(); });
        document.getElementById("btSaveBtn").addEventListener("click", async () => {
          const btn = document.getElementById("btSaveBtn");
          const draft = readFormDraft();
          if (!draft.bank || !draft.card_name) { CV.toast("請填寫銀行與帳單類別"); return; }
          if (!draft.due_day) { CV.toast("請輸入每月繳款日（1–31）"); return; }

          btn.disabled = true;
          btn.textContent = "⏳ 儲存中...";
          try {
            await ensureBillTemplatesSeeded();
            const existingTxs = W.transactions.filter(tx => tx.tx_type === "bill_tpl");
            let targetTx = null;
            let oldKey = "";
            if (formMode === "edit") {
              oldKey = billCardKey(curTpl.bank, curTpl.card_name);
              targetTx = existingTxs.find(tx => tx.id === curTpl.id) || existingTxs.find(tx => billCardKey((tx.meta && tx.meta.bank) || tx.broker, (tx.meta && tx.meta.card_name) || "") === oldKey);
            } else {
              const dupTx = existingTxs.find(tx => billCardKey((tx.meta && tx.meta.bank) || tx.broker, (tx.meta && tx.meta.card_name) || "") === billCardKey(draft.bank, draft.card_name));
              if (dupTx) targetTx = dupTx;
            }
            const nextOrder = targetTx && targetTx.meta && targetTx.meta.sort_order
              ? targetTx.meta.sort_order
              : (existingTxs.length + 1);
            const fullTpl = Object.assign({}, draft, { active: true, sort_order: nextOrder, note: (curTpl && curTpl.note) || "" });
            const row = buildBillTplTxRow(fullTpl, targetTx);
            await upsertRow("fin_transactions", "transactions", row);

            let syncMsg = "";
            const syncParts = [];
            if (document.getElementById("btSyncFuture").checked) {
              const sRes = await syncTemplateToMonths(fullTpl, oldKey, curYm, {
                addMissing: formMode === "add",
                updateUnpaid: true
              });
              if (sRes.added) syncParts.push(`新增至 ${sRes.added} 個月份`);
              if (sRes.updated) syncParts.push(`更新 ${sRes.updated} 筆未繳帳單日期`);
            }
            if (isCreditCardBill(fullTpl) && fullTpl.stmt_day > 0 && CV.syncCardsStatementDaysFromBills) {
              const cRes = await CV.syncCardsStatementDaysFromBills({ onlyBankNorm: normBankName(fullTpl.bank), silent: true });
              if (cRes && cRes.updated) syncParts.push(`同步 ${cRes.updated} 張卡夾結帳日`);
            }
            if (syncParts.length) syncMsg = `（已同步：${syncParts.join("、")}）`;

            formMode = "list";
            editingId = null;
            CV.renderAll();
            renderManager();
            CV.toast(`已儲存「${formatBillDisplayTitle(draft)}」${syncMsg} ✓`);
          } catch (err) {
            console.error("Save bill template failed:", err);
            CV.toast(`⚠️ 儲存失敗：${err && err.message ? err.message : err}`);
            btn.disabled = false;
            btn.textContent = "💾 儲存銀行帳單設定";
          }
        });
        return;
      }

      // ---- List Mode ----
      document.getElementById("waBody").innerHTML = `
        <div class="row-btns" style="margin-bottom:9px;">
          <button id="btAddNewBtn" type="button" class="primary-btn" style="flex:1;padding:8px 10px;font-size:12.5px;">➕ 新增銀行帳單</button>
          <button id="btRecalcCurYmBtn" type="button" class="ghost-btn" style="padding:8px 10px;font-size:12px;">🔄 重算 ${CV.esc(curYm)} 日期</button>
        </div>
        <div id="btListWrap" style="max-height:330px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;">
          ${activeTpls.length ? activeTpls.map(t => {
            const { stmt, due, stmtOffset } = resolveBillTplDatesForYm(t, curYm);
            const sDayLbl = t.stmt_day ? `${stmtOffset === -1 ? "上月" : "當月"}${t.stmt_day === 31 ? "月底" : `${t.stmt_day}日`}` : "未設";
            const dDayLbl = t.due_day ? `當月${t.due_day === 31 ? "月底" : `${t.due_day}日`}` : "未設";
            const sRuleTag = BILL_RULE_SHORT[t.stmt_rule] || "提前";
            const dRuleTag = BILL_RULE_SHORT[t.due_rule] || "延後";
            const previewCur = `${stmt.date ? `結 ${stmt.date.slice(5).replace("-", "/")}(${stmt.dow})` : ""}${stmt.date && due.date ? " → " : ""}${due.date ? `繳 ${due.date.slice(5).replace("-", "/")}(${due.dow})` : ""}`;
            return `
              <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                  <div style="min-width:0;">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <b style="font-size:13px;">${CV.esc(formatBillDisplayTitle(t, dupTplSet))}</b>
                      ${t.autopay ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自扣</span>` : ""}
                      ${Number(t.default_amount) > 0 ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">固定 $${CV.fmt(t.default_amount)}</span>` : ""}
                    </div>
                    <div class="small-muted" style="font-size:11px;margin-top:3px;">
                      結帳：<b>${sDayLbl}</b>（${sRuleTag}）・繳款：<b>${dDayLbl}</b>（${dRuleTag}）
                    </div>
                    ${previewCur ? `<div style="font-size:11px;margin-top:2px;color:var(--primary);font-weight:700;">${CV.esc(curYm)} 試算：${previewCur}</div>` : ""}
                  </div>
                  <div style="display:flex;gap:4px;flex-shrink:0;">
                    <button type="button" class="mini-btn" data-bt-edit="${CV.esc(t.id)}" style="padding:4px 7px;font-size:11px;">✏️</button>
                    <button type="button" class="mini-btn" data-bt-del="${CV.esc(t.id)}" style="padding:4px 7px;font-size:11px;color:var(--rose);">🗑️</button>
                  </div>
                </div>
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:18px;">清單目前沒有銀行帳單，請點上方「➕ 新增銀行帳單」。</div>`}
        </div>
        ${inactiveTpls.length ? `
          <details style="margin-top:9px;padding-top:8px;border-top:1px solid var(--border);">
            <summary style="cursor:pointer;font-size:11.5px;font-weight:700;color:var(--muted);">已移除／停用項目 (${inactiveTpls.length})</summary>
            <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px;">
              ${inactiveTpls.map(t => `
                <div class="tl-row" style="padding:5px 8px;background:var(--surface-soft);border-radius:8px;font-size:12px;">
                  <span style="color:var(--muted);text-decoration:line-through;">${CV.esc(formatBillDisplayTitle(t))}</span>
                  <button type="button" class="mini-btn" data-bt-restore="${CV.esc(t.id)}" style="color:var(--emerald);padding:3px 7px;font-size:11px;">↩️ 恢復</button>
                </div>`).join("")}
            </div>
          </details>` : ""}
      `;

      document.getElementById("btAddNewBtn").addEventListener("click", () => {
        formMode = "add";
        editingId = null;
        renderManager();
      });

      document.getElementById("btRecalcCurYmBtn").addEventListener("click", async () => {
        const curMonthBills = W.bills.filter(b => b.ym === curYm && !isBillSettled(b));
        if (!curMonthBills.length) {
          CV.toast(`${curYm} 沒有未繳清的帳單可重算日期`);
          return;
        }
        if (!confirm(`確定依銀行帳單清單的結帳／繳款假日規則，重新計算 ${curYm} 尚未繳清帳單的結帳日與繳款截止日？\n（已繳清的帳單不受影響）`)) return;
        const tplByKey = new Map(activeTpls.map(t => [billCardKey(t.bank, t.card_name), t]));
        const dupCcBanks = buildDupCcBankSet(activeTpls);
        const tplByCcBank = new Map();
        activeTpls.forEach(t => {
          if (!isCreditCardBill(t)) return;
          const nk = normBankName(t.bank);
          if (nk && !dupCcBanks.has(nk)) tplByCcBank.set(nk, t);
        });
        const dirty = [];
        curMonthBills.forEach(b => {
          let tpl = tplByKey.get(billCardKey(b.bank, b.card_name));
          if (!tpl && isCreditCardBill(b)) tpl = tplByCcBank.get(normBankName(b.bank));
          if (!tpl) return;
          const { stmt, due } = resolveBillTplDatesForYm(tpl, curYm);
          const nextStmt = stmt.date || b.statement_date || "";
          const nextDue = due.date || b.due_date || "";
          if (nextStmt !== b.statement_date || nextDue !== b.due_date) {
            const nextRow = Object.assign({}, b, { statement_date: nextStmt, due_date: nextDue });
            const idx = W.bills.findIndex(x => x.id === b.id);
            if (idx >= 0) W.bills[idx] = nextRow;
            dirty.push(nextRow);
          }
        });
        if (!dirty.length) {
          CV.toast(`${curYm} 所有未繳帳單日期皆已符合目前規則 ✓`);
          return;
        }
        saveW();
        if (CV.isCloud()) await batchUpsert("fin_monthly_bills", dirty);
        CV.renderAll();
        CV.toast(`已依營業日規則更新 ${dirty.length} 筆 ${curYm} 帳單日期 ✓`);
      });

      document.querySelectorAll("[data-bt-edit]").forEach(btn => btn.addEventListener("click", () => {
        formMode = "edit";
        editingId = btn.dataset.btEdit;
        renderManager();
      }));

      document.querySelectorAll("[data-bt-del]").forEach(btn => btn.addEventListener("click", async () => {
        const tpl = activeTpls.find(t => t.id === btn.dataset.btDel);
        if (!tpl) return;
        const tplTitle = formatBillDisplayTitle(tpl, dupTplSet);
        const tKey = billCardKey(tpl.bank, tpl.card_name);
        const removableFutureBills = W.bills.filter(b =>
          b.ym >= curYm &&
          billCardKey(b.bank, b.card_name) === tKey &&
          Number(b.amount) === 0 &&
          Number(b.paid_amount) === 0 &&
          !isBillSettled(b)
        );
        const extraHint = removableFutureBills.length
          ? `\n\n偵測到 ${curYm} 起共有 ${removableFutureBills.length} 筆尚未入帳（$0）的空帳單（${Array.from(new Set(removableFutureBills.map(x => x.ym))).sort().join("、")}），將一併移除（歷史或已有金額的帳單會完整保留）。`
          : "\n\n（歷史帳單會完整保留，之後產生的月份將不再列出此項）";
        if (!confirm(`確定從銀行帳單清單移除「${tplTitle}」？${extraHint}`)) return;

        btn.disabled = true;
        try {
          await ensureBillTemplatesSeeded();
          const tx = W.transactions.find(x => x.tx_type === "bill_tpl" && (x.id === tpl.id || billCardKey((x.meta && x.meta.bank) || x.broker, (x.meta && x.meta.card_name) || "") === tKey));
          if (tx) {
            const nextRow = buildBillTplTxRow(Object.assign({}, parseBillTplTx(tx), { active: false }), tx);
            await upsertRow("fin_transactions", "transactions", nextRow);
          }
          if (removableFutureBills.length) {
            const delIds = removableFutureBills.map(x => x.id);
            const delSet = new Set(delIds);
            W.bills = W.bills.filter(b => !delSet.has(b.id));
            saveW();
            if (CV.isCloud()) {
              const { error } = await CV.getSb().from("fin_monthly_bills").delete().in("id", delIds);
              if (error) throw error;
            }
          }
          CV.renderAll();
          renderManager();
          CV.toast(`已移除「${tplTitle}」${removableFutureBills.length ? `並清理 ${removableFutureBills.length} 筆未來空帳單` : ""} ✓`);
        } catch (err) {
          console.error("Remove bill template failed:", err);
          CV.toast(`⚠️ 移除失敗：${err && err.message ? err.message : err}`);
          btn.disabled = false;
        }
      }));

      document.querySelectorAll("[data-bt-restore]").forEach(btn => btn.addEventListener("click", async () => {
        const tpl = inactiveTpls.find(t => t.id === btn.dataset.btRestore);
        if (!tpl || !tpl._tx) return;
        const nextRow = buildBillTplTxRow(Object.assign({}, tpl, { active: true }), tpl._tx);
        await upsertRow("fin_transactions", "transactions", nextRow);
        CV.renderAll();
        renderManager();
        CV.toast(`已恢復「${formatBillDisplayTitle(tpl)}」至銀行帳單清單 ✓`);
      }));
    }

    renderManager();
    wAddModal.classList.add("open");
  }

  // ---- Modals Mount ----
  const modalsMount = document.getElementById("wealthModalsMount");
  modalsMount.innerHTML = `
    <!-- 1. Batch Paste Table / CSV / JSON Importer -->
    <div id="wPasteModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">📋 批次貼上匯入 (Tab / CSV / JSON)</span>
          <button id="wpCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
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
          <span style="font-size:15.5px;font-weight:800;">📸 建立／更新月損益快照</span>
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
          <span style="font-size:11.5px;font-weight:800;">💸 本月淨匯入／匯出</span>
          <button type="button" id="wsPullCfBtn" class="mini-btn" style="color:var(--primary);font-size:10.5px;">🔄 帶入資金調度</button>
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
        <button id="wsCommitBtn" type="button" class="primary-btn">✅ 儲存並重算本月＆隔月損益</button>
      </div>
    </div>

    <!-- 3. RSU Forecast Generator Modal (Grant Schedule Based, 100% Tax-Free!) -->
    <div id="wRsuModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box" style="max-width:480px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">✨ RSU 歸屬排程＆預估</span>
          <button id="wrCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div class="form-2">
          <div><label class="lbl">預估起始月份</label><input id="wrStartYm" class="inp" type="month" /></div>
          <div><label class="lbl">預估結束月份</label><input id="wrEndYm" class="inp" type="month" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">預估 GOOG 股價 (USD)</label><input id="wrPrice" class="inp" type="number" step="0.01" value="264.8" /></div>
          <div><label class="lbl">預估匯率 (USD → TWD)</label><input id="wrFx" class="inp" type="number" step="0.001" value="33.071" /></div>
        </div>
        <div id="wrBodyMount"></div>
        <div class="row-btns" style="margin-top:10px;">
          <button id="wrCommitBtn" type="button" class="primary-btn" style="flex:1;">✨ 產生／更新未來預估月表</button>
          <button id="wrClearFcBtn" type="button" class="mini-btn" style="color:var(--rose);padding:8px 10px;">🗑️ 清除預估</button>
        </div>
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

  // ---- Dedicated Cashflow (出入金／資金調度) Editor Modal ----
  function openEditCashflowModal(tx, isCloneNew = false) {
    const isNew = !tx || isCloneNew;
    const m = (tx && tx.meta) ? tx.meta : {};
    const initBucket = (m.bucket && CF_BUCKETS[m.bucket]) ? m.bucket : (tx && CF_BUCKETS[tx.symbol] ? tx.symbol : "us_stock");
    const initAmtRaw = tx ? Number(tx.amount) || 0 : 0;
    const initDir = (m.direction === "out" || initAmtRaw < 0) ? "out" : "in";
    const initAbsAmt = Math.abs(initAmtRaw);
    const initCcy = (CF_BUCKETS[initBucket] && CF_BUCKETS[initBucket].ccy) || (tx && tx.currency) || "USD";
    const initTwdAbs = Math.abs(Number(m.twd_amount) || 0);
    const initFx = Number(m.fx_rate) || (initCcy === "USD" && initAbsAmt > 0 && initTwdAbs > 0
      ? Number((initTwdAbs / initAbsAmt).toFixed(4))
      : fxRate("USD"));
    const initTwdDisp = initTwdAbs > 0 ? Math.round(initTwdAbs) : (initCcy === "USD" ? Math.round(initAbsAmt * initFx) : Math.round(initAbsAmt));
    const initDate = isNew ? CV.localToday() : ((tx && tx.tx_date) || CV.localToday());
    const initName = (tx && tx.name) || `${CF_BUCKETS[initBucket].label} ${initDir === "in" ? "入金" : "出金"}`;
    const initNote = (tx && (tx.note || tx.broker)) || "";

    document.getElementById("waTitle").textContent = isNew ? "💸 新增出入金／資金調度" : "✏️ 編輯出入金／現金流";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div>
          <label class="lbl">所屬投資項目（資產桶）</label>
          <select id="ecfBucket" class="sel">
            ${Object.entries(CF_BUCKETS).map(([k, v]) => `<option value="${k}" ${k === initBucket ? "selected" : ""}>${v.label} (${v.ccy})</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="lbl">流向</label>
          <select id="ecfDir" class="sel">
            <option value="in" ${initDir === "in" ? "selected" : ""}>➕ 現金流入（入金）</option>
            <option value="out" ${initDir === "out" ? "selected" : ""}>➖ 現金流出（出金／轉出）</option>
          </select>
        </div>
      </div>
      <div class="form-2">
        <div><label class="lbl">日期</label><input id="ecfDate" class="inp" type="date" value="${CV.esc(initDate)}" /></div>
        <div><label class="lbl" id="ecfAmtLbl">金額 (${initCcy}) *</label><input id="ecfAmt" class="inp" type="number" step="any" min="0" value="${initAbsAmt || ""}" placeholder="請輸入正數金額" /></div>
      </div>
      <div id="ecfFxRow" class="form-2" style="display:${initCcy === "USD" ? "grid" : "none"};">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;">
            <span>USD 匯率</span>
            <button type="button" id="ecfLiveFxBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">套用 ${fxRate("USD")}</button>
          </label>
          <input id="ecfFx" class="inp" type="number" step="0.0001" value="${initFx}" />
        </div>
        <div>
          <label class="lbl">等值台幣 (NT$，可手改)</label>
          <input id="ecfTwd" class="inp" type="number" step="any" value="${initTwdDisp || ""}" />
        </div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">名稱／標題</label>
        <input id="ecfName" class="inp" type="text" value="${CV.esc(initName)}" placeholder="例：美股 RSU 入金 (Google RSU)" />
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">備註／來源說明</label>
        <input id="ecfNote" class="inp" type="text" value="${CV.esc(initNote)}" placeholder="例：Google RSU、銀行匯款、美債配息轉買美股" />
      </div>
      <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;margin-bottom:8px;cursor:pointer;">
        <input type="checkbox" id="ecfSyncSnapChk" ${m.sync_snap === false ? "" : "checked"} /> 同步更新對應月份損益快照（僅改明細文字或補登歷史請取消勾選）
      </label>
      <div id="ecfPreview" style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin-bottom:10px;font-size:12px;"></div>
      <div class="row-btns">
        <button id="ecfSaveBtn" type="button" class="primary-btn" style="flex:1;">💾 ${isNew ? "新增並重算損益" : "儲存修改並重算損益"}</button>
        ${!isNew ? `<button id="ecfDelBtn" type="button" class="mini-btn" style="color:var(--rose);padding:8px 12px;">🗑️ 刪除</button>` : ""}
      </div>
    `;

    const bEl = document.getElementById("ecfBucket");
    const dEl = document.getElementById("ecfDir");
    const dtEl = document.getElementById("ecfDate");
    const aEl = document.getElementById("ecfAmt");
    const fxRow = document.getElementById("ecfFxRow");
    const fxEl = document.getElementById("ecfFx");
    const twdEl = document.getElementById("ecfTwd");
    const nmEl = document.getElementById("ecfName");
    const ntEl = document.getElementById("ecfNote");
    const pvEl = document.getElementById("ecfPreview");
    const amtLbl = document.getElementById("ecfAmtLbl");
    let userEditedName = false;
    nmEl.addEventListener("input", () => { userEditedName = true; });

    function refreshEcfUi(recalcTwd = false) {
      const bk = bEl.value;
      const meta = CF_BUCKETS[bk] || { label: bk, ccy: "TWD" };
      const ccy = meta.ccy;
      const dir = dEl.value;
      const absA = Math.abs(parseFloat(aEl.value) || 0);
      const fx = parseFloat(fxEl.value) || fxRate("USD");
      fxRow.style.display = ccy === "USD" ? "grid" : "none";
      amtLbl.textContent = `金額 (${ccy}) *`;
      if (recalcTwd) {
        twdEl.value = absA > 0 ? (ccy === "USD" ? Math.round(absA * fx) : Math.round(absA)) : "";
      }
      const absTwd = ccy === "USD" ? (Math.abs(parseFloat(twdEl.value) || 0) || Math.round(absA * fx)) : Math.round(absA);
      const sign = dir === "out" ? "−" : "+";
      const clr = dir === "out" ? "var(--rose)" : "var(--emerald)";
      pvEl.innerHTML = `預覽：<b>${meta.label}</b> <b class="w-amt" style="color:${clr};">${sign}${ccy} ${CV.fmt(absA)}</b>${ccy === "USD" ? `（等值 <b class="w-amt">NT$ ${CV.fmt(absTwd)}</b>）` : ""}｜套用至 <b>${CV.esc((dtEl.value || "").slice(0, 7))}</b> 月損益`;
    }
    bEl.addEventListener("change", () => {
      if (!userEditedName) {
        const meta = CF_BUCKETS[bEl.value] || { label: bEl.value };
        const cleanLbl = meta.label.replace(/^\S+\s+/, "");
        const noteTrim = ntEl.value.trim();
        nmEl.value = `${cleanLbl}${dEl.value === "in" ? "入金" : "出金"}${noteTrim ? ` (${noteTrim})` : ""}`;
      }
      refreshEcfUi(true);
    });
    dEl.addEventListener("change", () => {
      if (!userEditedName) {
        const meta = CF_BUCKETS[bEl.value] || { label: bEl.value };
        const cleanLbl = meta.label.replace(/^\S+\s+/, "");
        const noteTrim = ntEl.value.trim();
        nmEl.value = `${cleanLbl}${dEl.value === "in" ? "入金" : "出金"}${noteTrim ? ` (${noteTrim})` : ""}`;
      }
      refreshEcfUi(false);
    });
    aEl.addEventListener("input", () => refreshEcfUi(true));
    fxEl.addEventListener("input", () => refreshEcfUi(true));
    twdEl.addEventListener("input", () => refreshEcfUi(false));
    dtEl.addEventListener("change", () => refreshEcfUi(false));
    const liveFxBtn = document.getElementById("ecfLiveFxBtn");
    if (liveFxBtn) liveFxBtn.addEventListener("click", () => {
      fxEl.value = fxRate("USD");
      refreshEcfUi(true);
      CV.toast(`已套用最新匯率 USD ${fxRate("USD")}`);
    });
    refreshEcfUi(false);

    document.getElementById("ecfSaveBtn").addEventListener("click", async () => {
      const newBucket = bEl.value;
      const bMeta = CF_BUCKETS[newBucket] || { label: newBucket, ccy: "TWD" };
      const newCcy = bMeta.ccy;
      const newDir = dEl.value;
      const newDt = dtEl.value || CV.localToday();
      const absAmt = Math.abs(parseFloat(aEl.value) || 0);
      if (absAmt <= 0) { CV.toast("請輸入大於 0 的金額"); return; }
      const newFx = newCcy === "USD" ? (parseFloat(fxEl.value) || fxRate("USD")) : 1;
      const absTwd = newCcy === "USD" ? (Math.abs(parseFloat(twdEl.value) || 0) || Math.round(absAmt * newFx)) : Math.round(absAmt);
      const signedAmt = newDir === "out" ? -absAmt : absAmt;
      const signedTwd = newDir === "out" ? -absTwd : absTwd;
      const newName = nmEl.value.trim() || `${bMeta.label} ${newDir === "in" ? "入金" : "出金"}`;
      const newNote = ntEl.value.trim();
      const newYm = newDt.slice(0, 7);
      const syncSnapEl = document.getElementById("ecfSyncSnapChk");
      const syncSnap = !syncSnapEl || syncSnapEl.checked;

      // If editing an existing record and syncing snapshot, reverse old cashflow contribution first
      if (syncSnap && !isNew && tx && !(tx.meta && tx.meta.sync_snap === false)) {
        const oldYm = (tx.tx_date || "").slice(0, 7);
        const oldBucket = (tx.meta && tx.meta.bucket) || tx.symbol;
        const oldAmt = Number(tx.amount) || 0;
        const oldTwd = (tx.meta && Number(tx.meta.twd_amount)) || (tx.currency === "USD" ? Math.round(oldAmt * (Number(tx.meta && tx.meta.fx_rate) || fxRate("USD"))) : oldAmt);
        await applyCashflowToSnapshot(oldYm, oldBucket, -oldAmt, -oldTwd);
      }

      const row = Object.assign(!isNew && tx ? tx : {}, {
        id: (!isNew && tx) ? tx.id : CV.uuid(),
        tx_type: "cashflow",
        tx_date: newDt,
        sell_date: newDt,
        symbol: newBucket,
        name: newName,
        broker: newNote || (tx && tx.broker) || "資金調度",
        currency: newCcy,
        shares: 1,
        price: signedAmt,
        sell_price: 0,
        amount: signedAmt,
        realized_pnl: 0,
        dividend: 0,
        dedup_key: (!isNew && tx && tx.dedup_key) ? tx.dedup_key : `cf|${newBucket}|${newDt}|${signedAmt}|${Date.now()}`,
        note: newNote,
        meta: Object.assign({}, (!isNew && tx && tx.meta) ? tx.meta : {}, {
          bucket: newBucket,
          direction: newDir,
          twd_amount: signedTwd,
          fx_rate: newFx,
          sync_snap: syncSnap
        })
      });
      await upsertRow("fin_transactions", "transactions", row);
      if (syncSnap) await applyCashflowToSnapshot(newYm, newBucket, signedAmt, signedTwd);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(syncSnap
        ? (isNew ? `已新增「${newName}」並重算 ${newYm} 損益 ✓` : `已更新「${newName}」並同步重算損益 ✓`)
        : `已儲存「${newName}」（未更動月損益快照）✓`);
    });

    const delBtn = document.getElementById("ecfDelBtn");
    if (delBtn && tx) delBtn.addEventListener("click", async () => {
      const wasSynced = !(tx.meta && tx.meta.sync_snap === false);
      if (!confirm(wasSynced ? `確定刪除現金流「${tx.name}」並重算對應月份損益？` : `確定刪除補登現金流「${tx.name}」（不動月損益快照）？`)) return;
      const oldYm = (tx.tx_date || "").slice(0, 7);
      const oldBucket = (tx.meta && tx.meta.bucket) || tx.symbol;
      const oldAmt = Number(tx.amount) || 0;
      const oldTwd = (tx.meta && Number(tx.meta.twd_amount)) || (tx.currency === "USD" ? Math.round(oldAmt * (Number(tx.meta && tx.meta.fx_rate) || fxRate("USD"))) : oldAmt);
      await deleteRow("fin_transactions", "transactions", tx.id);
      if (wasSynced) await applyCashflowToSnapshot(oldYm, oldBucket, -oldAmt, -oldTwd);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast("已刪除現金流並重算損益 ✓");
    });

    wAddModal.classList.add("open");
  }

  function cloneTxForPrefill(tx) {
    const cleanMeta = Object.assign({}, tx.meta || {});
    [
      "coupon_logs", "rolled_from", "rolled_to", "rolled_date",
      "rolled_from_label", "rolled_to_label", "rolled_from_pnl",
      "roll_chain_pnl", "roll_count", "net_roll_cash",
      "quote_source", "quote_bid", "quote_ask", "quote_occ", "quote_updated_at"
    ].forEach(k => delete cleanMeta[k]);
    return {
      tx_type: tx.tx_type,
      tx_date: CV.localToday(),
      sell_date: "",
      symbol: tx.symbol || "",
      name: tx.name || "",
      broker: tx.broker || "",
      currency: tx.currency || "USD",
      shares: tx.shares ?? 1,
      price: tx.price ?? 0,
      sell_price: 0,
      amount: tx.amount ?? 0,
      realized_pnl: 0,
      dividend: tx.tx_type === "dividend" ? (tx.dividend || tx.amount || 0) : 0,
      note: tx.note || "",
      meta: cleanMeta
    };
  }

  function calcRollExpDate(baseYmd, mode) {
    const ref = (baseYmd && baseYmd.length >= 10) ? baseYmd.slice(0, 10) : CV.localToday();
    const [y, m, d] = ref.split("-").map(Number);
    if (!y || !m || !d) return CV.localToday();
    const fmtUtc = (dt) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    if (mode === "+1w" || mode === "+2w" || mode === "+4w") {
      const addDays = mode === "+1w" ? 7 : (mode === "+2w" ? 14 : 28);
      return fmtUtc(new Date(Date.UTC(y, m - 1, d + addDays)));
    }
    if (mode === "next_3fri") {
      const ny = m === 12 ? y + 1 : y;
      const nm = m === 12 ? 1 : m + 1;
      const firstDow = new Date(Date.UTC(ny, nm - 1, 1)).getUTCDay();
      const thirdFri = 1 + ((5 - firstDow + 7) % 7) + 14;
      return `${ny}-${String(nm).padStart(2, "0")}-${String(thirdFri).padStart(2, "0")}`;
    }
    return ref;
  }

  // ---- Option Roll Position Modal (Close Old Leg + Open New Leg + Live P&L / Net Credit Preview) ----
  function openRollOptionModal(tx, prefill = {}) {
    if (!tx || tx.tx_type !== "option") return;
    const m = tx.meta || {};
    const sym = String(tx.symbol || "").trim().toUpperCase();
    const oldSide = m.side || (/\bbuy\b/i.test(tx.name || "") ? "buy" : "sell");
    const oldOptType = m.opt_type || (/\bput\b/i.test(tx.name || "") ? "put" : "call");
    const oldStrike = Number(m.strike) || 0;
    const oldExp = m.exp_date || "";
    const oldContracts = Math.max(0, Number(tx.shares) || 1);
    const oldBuyPx = m.buy_price !== undefined ? Number(m.buy_price) : (Number(tx.price) || 0);
    const oldSellPx = m.sell_price !== undefined ? Number(m.sell_price) : (Number(tx.sell_price) || 0);
    const oldOpenPx = oldSide === "sell" ? oldSellPx : oldBuyPx;
    const initClosePx = prefill.closePx !== undefined ? Number(prefill.closePx) : (oldSide === "sell" ? oldBuyPx : oldSellPx);
    const initFeeDisc = prefill.feeDiscount !== undefined ? Number(prefill.feeDiscount) : (Number(m.fee_discount) || 0);
    const oldPremStored = (prefill.premiumOverride !== undefined && prefill.premiumOverride !== null)
      ? Number(prefill.premiumOverride)
      : ((m.premium !== undefined && m.premium !== null) ? Number(m.premium) : (Number(tx.amount) || null));
    const initRollDate = prefill.rollDate || CV.localToday();
    const expBase = (oldExp && oldExp >= initRollDate) ? oldExp : initRollDate;
    const initNewExp = calcRollExpDate(expBase, "next_3fri");
    const priorChainPnl = Number(m.roll_chain_pnl) || 0;
    const priorRollCount = Number(m.roll_count) || 0;
    const oldInitOm = calcOptionMetrics({
      side: oldSide, optType: oldOptType, contracts: oldContracts,
      buyPrice: oldBuyPx, sellPrice: oldSellPx, feeDiscount: initFeeDisc,
      isOpen: true, expired: false, premiumOverride: oldPremStored
    });

    document.getElementById("waTitle").textContent = `🔄 選擇權轉倉 (Roll)：${sym} ${oldSide} ${oldOptType}${oldStrike ? ` $${oldStrike}` : ""}`;
    document.getElementById("waBody").innerHTML = `
      <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:9px;line-height:1.55;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <b>📌 原持有部位：${CV.esc(sym)} ${oldSide} ${oldOptType}${oldStrike ? ` $${oldStrike}` : ""}（${oldContracts} 口）</b>
          <button type="button" id="roBackEditBtn" class="mini-btn" style="padding:1px 7px;font-size:10.5px;">← 返回編輯</button>
        </div>
        <div class="small-muted" style="margin-top:2px;">
          開倉 ${CV.esc(tx.tx_date)}${oldExp ? `・原到期 ${CV.esc(oldExp)}` : ""}・原開倉價 $${oldOpenPx}・原權利金 <b style="color:var(--ink);">${oldInitOm.premium >= 0 ? "+" : ""}USD ${CV.fmt(oldInitOm.premium)}</b>・${CV.esc(tx.broker || "嘉信")}
        </div>
        ${priorRollCount > 0 ? `<div style="font-size:11px;color:var(--primary);font-weight:700;margin-top:2px;">🔄 此部位已歷經 ${priorRollCount} 次轉倉・前期累計已實現損益 ${priorChainPnl >= 0 ? "+" : ""}USD ${CV.fmt(priorChainPnl)}</div>` : ""}
      </div>

      <div style="font-size:12px;font-weight:800;color:var(--rose);margin-bottom:6px;">① 🏁 平倉舊部位（Close Old Position）</div>
      <div class="form-2">
        <div><label class="lbl">轉倉／平倉日期 *</label><input id="roDate" class="inp" type="date" value="${CV.esc(initRollDate)}" /></div>
        <div>
          <label class="lbl">${oldSide === "sell" ? "舊部位平倉買回價 BTC (USD) *" : "舊部位平倉賣出價 STC (USD) *"}</label>
          <input id="roClosePx" class="inp" type="number" step="any" min="0" value="${initClosePx}" placeholder="例：2.35" />
        </div>
      </div>
      <div class="form-2" style="align-items:center;">
        <div><label class="lbl">舊部位平倉手續費折扣（USD/口）</label><input id="roOldFeeDisc" class="inp" type="number" step="0.01" value="${initFeeDisc}" /></div>
        <div style="padding-top:14px;">
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="roOldExpChk" /> 到期歸零結算（免舊部位平倉費）
          </label>
        </div>
      </div>

      <div style="font-size:12px;font-weight:800;color:var(--emerald);margin:8px 0 6px;padding-top:8px;border-top:1px dashed var(--border);">② ⚡ 開倉新部位（Open New Position）</div>
      <div style="margin-bottom:8px;">
        <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px;">
          <span>新到期日 (New Exp) *</span>
          <span style="display:inline-flex;gap:3px;flex-wrap:wrap;">
            <button type="button" class="mini-btn" data-ro-exp="+1w" style="padding:0 5px;font-size:10px;color:var(--primary);">+1週</button>
            <button type="button" class="mini-btn" data-ro-exp="+2w" style="padding:0 5px;font-size:10px;color:var(--primary);">+2週</button>
            <button type="button" class="mini-btn" data-ro-exp="+4w" style="padding:0 5px;font-size:10px;color:var(--primary);">+4週</button>
            <button type="button" class="mini-btn" data-ro-exp="next_3fri" style="padding:0 5px;font-size:10px;color:var(--primary);">下月第3週五</button>
          </span>
        </label>
        <input id="roNewExp" class="inp" type="date" value="${CV.esc(initNewExp)}" />
      </div>
      <div class="form-2">
        <div><label class="lbl">新履約價 Strike (USD)</label><input id="roNewStrike" class="inp" type="number" step="any" value="${oldStrike || ""}" placeholder="例：${oldStrike || 500}" /></div>
        <div><label class="lbl" id="roNewOpenPxLbl">${oldSide === "sell" ? "新賣出開倉價 STO (USD) *" : "新買入開倉價 BTO (USD) *"}</label><input id="roNewOpenPx" class="inp" type="number" step="any" min="0" value="" placeholder="請輸入新開倉價" /></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl">新部位方向 (Side)</label>
          <select id="roNewSide" class="sel">
            <option value="sell" ${oldSide === "sell" ? "selected" : ""}>🔴 sell（賣出・收權利金）</option>
            <option value="buy" ${oldSide === "buy" ? "selected" : ""}>🟢 buy（買入・付權利金）</option>
          </select>
        </div>
        <div>
          <label class="lbl">Put / Call</label>
          <select id="roNewType" class="sel">
            <option value="call" ${oldOptType === "call" ? "selected" : ""}>📈 call（買權）</option>
            <option value="put" ${oldOptType === "put" ? "selected" : ""}>📉 put（賣權）</option>
          </select>
        </div>
      </div>
      <div class="form-2">
        <div><label class="lbl">新部位口數（1口＝100股）</label><input id="roNewContracts" class="inp" type="number" step="any" min="0.01" value="${oldContracts}" /></div>
        <div><label class="lbl">新部位手續費折扣（USD/口）</label><input id="roNewFeeDisc" class="inp" type="number" step="0.01" value="${initFeeDisc}" /></div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">新部位備註（選填・留空自動帶入轉倉摘要）</label>
        <input id="roNote" class="inp" type="text" placeholder="例：Roll out & down 收取額外時間價值" />
      </div>
      <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;margin-bottom:9px;cursor:pointer;font-weight:700;">
        <input type="checkbox" id="roInitMktChk" checked /> 新部位初始市價帶入開倉價（未抓即時報價前避免高估未實現損益）
      </label>

      <div id="roSummaryBox" style="background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:10px 11px;margin-bottom:10px;font-size:12px;line-height:1.58;"></div>

      <div class="row-btns">
        <button id="roCommitBtn" type="button" class="primary-btn" style="flex:1;">🔄 確認轉倉（平倉舊部位＋開倉新部位）</button>
      </div>`;

    function readRollState() {
      const rollDate = document.getElementById("roDate").value || CV.localToday();
      const oldExpired = document.getElementById("roOldExpChk").checked;
      const closePx = oldExpired ? 0 : (parseFloat(document.getElementById("roClosePx").value) || 0);
      const oldFeeDisc = parseFloat(document.getElementById("roOldFeeDisc").value) || 0;
      const newExp = document.getElementById("roNewExp").value || "";
      const newStrike = parseFloat(document.getElementById("roNewStrike").value) || 0;
      const newOpenPx = parseFloat(document.getElementById("roNewOpenPx").value) || 0;
      const newSide = document.getElementById("roNewSide").value;
      const newOptType = document.getElementById("roNewType").value;
      const newContracts = parseFloat(document.getElementById("roNewContracts").value) || 0;
      const newFeeDisc = parseFloat(document.getElementById("roNewFeeDisc").value) || 0;
      const initMktAsOpen = document.getElementById("roInitMktChk").checked;
      const customNote = document.getElementById("roNote").value.trim();

      const oldCloseBuyPx = oldSide === "sell" ? closePx : oldBuyPx;
      const oldCloseSellPx = oldSide === "buy" ? closePx : oldSellPx;
      const oldOm = calcOptionMetrics({
        side: oldSide, optType: oldOptType, contracts: oldContracts,
        buyPrice: oldCloseBuyPx, sellPrice: oldCloseSellPx, feeDiscount: oldFeeDisc,
        isOpen: false, expired: oldExpired, premiumOverride: oldPremStored
      });

      const newBuyPx = newSide === "buy" ? newOpenPx : (initMktAsOpen ? newOpenPx : 0);
      const newSellPx = newSide === "sell" ? newOpenPx : (initMktAsOpen ? newOpenPx : 0);
      const newOm = calcOptionMetrics({
        side: newSide, optType: newOptType, contracts: newContracts,
        buyPrice: newBuyPx, sellPrice: newSellPx, feeDiscount: newFeeDisc,
        isOpen: true, expired: false
      });

      const oldCloseFee = oldExpired ? 0 : Number((oldOm.feePer * oldContracts).toFixed(2));
      const newOpenFee = Number((newOm.feePer * newContracts).toFixed(2));
      const totalRollFees = Number((oldCloseFee + newOpenFee).toFixed(2));
      const netRollCash = Number((oldOm.closeVal + newOm.premium).toFixed(2));
      const combinedIfExpireZero = Number((oldOm.pnl + newOm.premium).toFixed(2));
      const chainRealizedAfter = Number((priorChainPnl + oldOm.pnl).toFixed(2));
      const perShareNet = (newSide === oldSide && newContracts === oldContracts && newOpenPx > 0)
        ? Number((oldSide === "sell" ? (newOpenPx - closePx) : (closePx - newOpenPx)).toFixed(4))
        : null;

      return {
        rollDate, oldExpired, closePx, oldFeeDisc, newExp, newStrike, newOpenPx,
        newSide, newOptType, newContracts, newFeeDisc, initMktAsOpen, customNote,
        oldCloseBuyPx, oldCloseSellPx, oldOm, newBuyPx, newSellPx, newOm,
        oldCloseFee, newOpenFee, totalRollFees, netRollCash, combinedIfExpireZero,
        chainRealizedAfter, perShareNet
      };
    }

    function refreshRollPreview() {
      const s = readRollState();
      const openLbl = document.getElementById("roNewOpenPxLbl");
      if (openLbl) openLbl.textContent = s.newSide === "sell" ? "新賣出開倉價 STO (USD) *" : "新買入開倉價 BTO (USD) *";
      const fx = fxRate("USD");
      const oldRet = Math.abs(s.oldOm.premium) > 0 ? s.oldOm.pnl / Math.abs(s.oldOm.premium) : null;
      const netTag = s.netRollCash >= 0 ? "Net Credit 淨收入" : "Net Debit 淨支出";
      const netColor = s.netRollCash >= 0 ? "var(--emerald)" : "var(--rose)";
      const box = document.getElementById("roSummaryBox");
      if (!box) return;
      box.innerHTML = `
        <div style="font-weight:800;margin-bottom:4px;color:var(--ink);">📊 轉倉損益與現金流試算</div>
        <div style="display:flex;justify-content:space-between;gap:8px;">
          <span>🏁 舊部位平倉價值（${s.oldExpired ? "到期免費" : `含費 $${s.oldCloseFee.toFixed(2)}`}）</span>
          <b style="color:${s.oldOm.closeVal >= 0 ? "var(--emerald)" : "var(--rose)"};">${s.oldOm.closeVal >= 0 ? "+" : ""}USD ${CV.fmt(s.oldOm.closeVal)}</b>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;">
          <span><b>📈 舊部位已實現損益${oldRet !== null ? ` (${fmtPct(oldRet, 1)})` : ""}</b></span>
          <b style="color:${s.oldOm.pnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${s.oldOm.pnl >= 0 ? "+" : ""}USD ${CV.fmt(s.oldOm.pnl)} <small style="font-weight:600;opacity:0.85;">(≈NT$${CV.fmt(s.oldOm.pnl * fx)})</small></b>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);">
          <span>⚡ 新部位開倉權利金（含費 $${s.newOpenFee.toFixed(2)}）</span>
          <b style="color:${s.newOm.premium >= 0 ? "var(--emerald)" : "var(--rose)"};">${s.newOpenPx > 0 ? `${s.newOm.premium >= 0 ? "+" : ""}USD ${CV.fmt(s.newOm.premium)}` : "待填新開倉價"}</b>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);font-size:13px;">
          <span><b>💱 本次轉倉淨現金流（${netTag}）</b></span>
          <b style="color:${netColor};">${s.newOpenPx > 0 ? `${s.netRollCash >= 0 ? "+" : ""}USD ${CV.fmt(s.netRollCash)}` : "—"}</b>
        </div>
        ${s.newOpenPx > 0 ? `
          <div class="small-muted" style="display:flex;justify-content:space-between;gap:8px;font-size:11px;">
            <span>${s.perShareNet !== null ? `每股淨價差 ${s.perShareNet >= 0 ? "+" : ""}$${s.perShareNet}・` : ""}雙邊手續費合計 $${s.totalRollFees.toFixed(2)}</span>
            <span>≈ NT$ ${CV.fmt(s.netRollCash * fx)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);">
            <span>🎯 舊平倉損益 ＋ 新權利金${s.newSide === "sell" ? "（若新單到期歸零）" : ""}</span>
            <b style="color:${s.combinedIfExpireZero >= 0 ? "var(--emerald)" : "var(--rose)"};">${s.combinedIfExpireZero >= 0 ? "+" : ""}USD ${CV.fmt(s.combinedIfExpireZero)} <small style="font-weight:600;opacity:0.85;">(≈NT$${CV.fmt(s.combinedIfExpireZero * fx)})</small></b>
          </div>` : ""}
        ${priorRollCount > 0 ? `
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:2px;font-size:11.5px;color:var(--primary);">
            <span>🔗 轉倉鏈累計已實現損益（第 ${priorRollCount + 1} 次）</span>
            <b>${s.chainRealizedAfter >= 0 ? "+" : ""}USD ${CV.fmt(s.chainRealizedAfter)}</b>
          </div>` : ""}
        <div class="small-muted" style="margin-top:5px;padding-top:5px;border-top:1px solid color-mix(in srgb,var(--primary) 20%,transparent);font-size:11px;">
          將同時寫入：① 舊單結案（${CV.esc(s.rollDate)} 已平倉） ② 新單開倉（${CV.esc(s.rollDate)} → 到期 ${CV.esc(s.newExp || "未選")}・${s.newSide} ${s.newOptType}${s.newStrike ? ` $${s.newStrike}` : ""} × ${s.newContracts}口）
        </div>`;
    }

    document.getElementById("roBackEditBtn").addEventListener("click", () => openEditOptionModal(tx, false));
    document.querySelectorAll("[data-ro-exp]").forEach(btn => btn.addEventListener("click", () => {
      const curRollDt = document.getElementById("roDate").value || CV.localToday();
      const base = (oldExp && oldExp >= curRollDt) ? oldExp : curRollDt;
      document.getElementById("roNewExp").value = calcRollExpDate(base, btn.dataset.roExp);
      refreshRollPreview();
    }));
    document.getElementById("roOldExpChk").addEventListener("change", (e) => {
      if (e.target.checked) document.getElementById("roClosePx").value = 0;
      refreshRollPreview();
    });
    ["roDate", "roClosePx", "roOldFeeDisc", "roOldExpChk", "roNewExp", "roNewStrike", "roNewOpenPx", "roNewSide", "roNewType", "roNewContracts", "roNewFeeDisc", "roInitMktChk"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", refreshRollPreview);
      if (el) el.addEventListener("change", refreshRollPreview);
    });
    refreshRollPreview();

    document.getElementById("roCommitBtn").addEventListener("click", async () => {
      const s = readRollState();
      if (!s.newExp) { CV.toast("請選擇新部位到期日"); return; }
      if (!(s.newContracts > 0)) { CV.toast("新部位口數必須大於 0"); return; }
      if (s.closePx < 0) { CV.toast("舊部位平倉價不可為負數"); return; }
      if (!(s.newOpenPx > 0)) { CV.toast("請輸入新部位開倉價格"); return; }
      if (s.newExp === oldExp && s.newStrike === oldStrike && s.newSide === oldSide && s.newOptType === oldOptType) {
        if (!confirm("新部位的到期日、履約價與方向皆與舊部位相同，確定仍要執行轉倉？")) return;
      }

      const btn = document.getElementById("roCommitBtn");
      btn.disabled = true;
      btn.textContent = "⏳ 轉倉儲存中...";
      try {
        const newId = CV.uuid();
        const newName = `${sym} ${s.newSide} ${s.newOptType}${s.newStrike ? ` $${s.newStrike}` : ""}`;
        const rollToTag = `轉倉至 ${s.newExp}${s.newStrike ? ` $${s.newStrike}` : ""}`;
        const rollFromTag = `轉倉自 ${oldExp || tx.tx_date}${oldStrike ? ` $${oldStrike}` : ""}（原平倉損益 ${s.oldOm.pnl >= 0 ? "+" : ""}$${CV.fmt(s.oldOm.pnl)}）`;
        const oldNoteParts = [tx.note && tx.note.trim(), rollToTag].filter(Boolean);
        const newNote = s.customNote ? `${rollFromTag}・${s.customNote}` : rollFromTag;

        const closedOldRow = Object.assign({}, tx, {
          sell_date: s.rollDate,
          price: s.oldCloseBuyPx,
          sell_price: s.oldCloseSellPx,
          amount: s.oldOm.premium,
          realized_pnl: s.oldOm.pnl,
          note: oldNoteParts.join("・"),
          meta: Object.assign({}, m, {
            side: oldSide,
            opt_type: oldOptType,
            strike: oldStrike,
            exp_date: oldExp,
            buy_price: s.oldCloseBuyPx,
            sell_price: s.oldCloseSellPx,
            premium: s.oldOm.premium,
            open_val: 0,
            close_val: s.oldOm.closeVal,
            fee_discount: s.oldFeeDisc,
            expired: s.oldExpired,
            rolled_to: newId,
            rolled_date: s.rollDate,
            rolled_to_label: `${s.newExp} ${s.newSide} ${s.newOptType}${s.newStrike ? ` $${s.newStrike}` : ""}`,
            net_roll_cash: s.netRollCash
          })
        });

        const newOpenRow = {
          id: newId,
          tx_type: "option",
          tx_date: s.rollDate,
          sell_date: null,
          symbol: sym,
          name: newName,
          broker: tx.broker || "嘉信",
          currency: "USD",
          shares: s.newContracts,
          price: s.newBuyPx,
          sell_price: s.newSellPx,
          amount: s.newOm.premium,
          realized_pnl: 0,
          dividend: 0,
          dedup_key: `opt|${sym}|${s.rollDate}|${s.newStrike}|${s.newContracts}|roll_${Date.now()}`,
          note: newNote,
          meta: {
            side: s.newSide,
            opt_type: s.newOptType,
            strike: s.newStrike,
            exp_date: s.newExp,
            buy_price: s.newBuyPx,
            sell_price: s.newSellPx,
            premium: s.newOm.premium,
            open_val: s.newOm.openVal,
            close_val: 0,
            fee_discount: s.newFeeDisc,
            expired: false,
            quote_symbol: m.quote_symbol || "",
            manual_price: false,
            rolled_from: tx.id,
            rolled_date: s.rollDate,
            rolled_from_label: `${oldExp || tx.tx_date} ${oldSide} ${oldOptType}${oldStrike ? ` $${oldStrike}` : ""}`,
            rolled_from_pnl: s.oldOm.pnl,
            roll_chain_pnl: s.chainRealizedAfter,
            roll_count: priorRollCount + 1,
            net_roll_cash: s.netRollCash
          }
        };

        await upsertRow("fin_transactions", "transactions", closedOldRow);
        await upsertRow("fin_transactions", "transactions", newOpenRow);
        wAddModal.classList.remove("open");
        CV.renderAll();
        CV.toast(`已完成轉倉至 ${s.newExp}${s.newStrike ? ` $${s.newStrike}` : ""}！舊單損益 ${s.oldOm.pnl >= 0 ? "+" : ""}USD ${CV.fmt(s.oldOm.pnl)}・淨現金流 ${s.netRollCash >= 0 ? "+" : ""}USD ${CV.fmt(s.netRollCash)} ✓`);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "🔄 確認轉倉（平倉舊部位＋開倉新部位）";
        CV.toast("轉倉儲存失敗：" + (err && err.message ? err.message : err));
      }
    });
    wAddModal.classList.add("open");
  }

  // ---- Time Deposit (TWD / FX CD) Rollover Helpers & Modal ----
  function addCdTenorDate(baseYmd, mode) {
    const ref = (baseYmd && String(baseYmd).length >= 10) ? String(baseYmd).slice(0, 10) : CV.localToday();
    const [y, m, d] = ref.split("-").map(Number);
    if (!y || !m || !d) return CV.localToday();
    const fmtUtc = (dt) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    const mDay = String(mode || "").match(/^\+?(\d+)d$/i);
    if (mDay) {
      const addD = parseInt(mDay[1], 10) || 0;
      return fmtUtc(new Date(Date.UTC(y, m - 1, d + addD)));
    }
    const mMon = String(mode || "").match(/^\+?(\d+)m$/i);
    if (mMon) {
      const addM = parseInt(mMon[1], 10) || 0;
      const targetIdx = (m - 1) + addM;
      const ny = y + Math.floor(targetIdx / 12);
      const nm = ((targetIdx % 12) + 12) % 12;
      const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
      return fmtUtc(new Date(Date.UTC(ny, nm, Math.min(d, lastDay))));
    }
    return ref;
  }

  function inferCdTenorMode(startDate, matDate) {
    if (!startDate || !matDate) return "+3m";
    const days = daysBetween(startDate, matDate);
    if (!(days > 0)) return "+3m";
    if (days <= 21) return "+14d";
    if (days <= 45) return "+1m";
    if (days <= 120) return "+3m";
    if (days <= 220) return "+6m";
    if (days <= 310) return "+9m";
    return "+12m";
  }

  function calcCdExpectedInterest(principal, annualRate, startDate, endDate, isFx) {
    const p = Math.max(0, Number(principal) || 0);
    const r = Math.max(0, Number(annualRate) || 0);
    const days = (startDate && endDate) ? Math.max(0, daysBetween(startDate, endDate)) : 0;
    const raw = p * r * days / 365;
    return isFx ? Number(raw.toFixed(2)) : Math.round(raw);
  }

  function calcCdRolloverMetrics(cfg) {
    const isFx = !!cfg.isFx;
    const dec = isFx ? 2 : 0;
    const roundNat = v => isFx ? Number((Number(v) || 0).toFixed(2)) : Math.round(Number(v) || 0);
    const oldPrincipal = Math.max(0, Number(cfg.oldPrincipal) || 0);
    const oldInterest = Math.max(0, Number(cfg.oldInterest) || 0);
    const oldMaturityNative = roundNat(oldPrincipal + oldInterest);
    const oldStartDate = cfg.oldStartDate || "";
    const settleDate = cfg.settleDate || "";
    const oldDays = (oldStartDate && settleDate) ? Math.max(0, daysBetween(oldStartDate, settleDate)) : 0;

    const effOldEntryFx = isFx ? (Number(cfg.oldEntryFx) > 0 ? Number(cfg.oldEntryFx) : 1) : 1;
    const effSettleFx = isFx ? (Number(cfg.settleFx) > 0 ? Number(cfg.settleFx) : effOldEntryFx) : 1;
    const origCostTwd = isFx
      ? (Number(cfg.oldOrigCostTwd) > 0 ? Number(cfg.oldOrigCostTwd) : Math.round(oldPrincipal * effOldEntryFx))
      : Math.round(oldPrincipal);
    const oldMaturityTwd = isFx ? (oldMaturityNative * effSettleFx) : oldMaturityNative;
    const interestTwd = isFx ? (oldInterest * effSettleFx) : oldInterest;
    const fxPnlTwd = isFx ? (oldPrincipal * effSettleFx - origCostTwd) : 0;
    const pnlTwd = isFx ? (oldMaturityTwd - origCostTwd) : oldInterest;

    const nativeRet = oldPrincipal > 0 ? (oldInterest / oldPrincipal) : null;
    const twdRet = origCostTwd > 0 ? (pnlTwd / origCostTwd) : null;
    const oldIrrTwd = (origCostTwd > 0 && oldMaturityTwd > 0 && oldDays >= 1)
      ? computeXirr([{ date: oldStartDate, amount: -origCostTwd }, { date: settleDate, amount: oldMaturityTwd }])
      : null;
    const oldIrrNative = (oldPrincipal > 0 && oldMaturityNative > 0 && oldDays >= 1)
      ? computeXirr([{ date: oldStartDate, amount: -oldPrincipal }, { date: settleDate, amount: oldMaturityNative }])
      : null;

    const newPrincipal = Math.max(0, Number(cfg.newPrincipal) || 0);
    const newStartDate = cfg.newStartDate || settleDate;
    const newMatDate = cfg.newMatDate || "";
    const newDays = (newStartDate && newMatDate) ? Math.max(0, daysBetween(newStartDate, newMatDate)) : 0;
    const newRate = Math.max(0, Number(cfg.newRate) || 0);
    const effNewEntryFx = isFx ? (Number(cfg.newEntryFx) > 0 ? Number(cfg.newEntryFx) : effSettleFx) : 1;
    const newOrigCostTwd = isFx
      ? (Number(cfg.newOrigCostTwdOverride) > 0 ? Math.round(Number(cfg.newOrigCostTwdOverride)) : Math.round(newPrincipal * effNewEntryFx))
      : Math.round(newPrincipal);
    const newExpectedInterest = calcCdExpectedInterest(newPrincipal, newRate, newStartDate, newMatDate, isFx);
    const newExpectedMaturityNative = roundNat(newPrincipal + newExpectedInterest);
    const cashDiffNative = roundNat(oldMaturityNative - newPrincipal);
    const cashDiffTwd = Math.round(cashDiffNative * effSettleFx);
    const chainRealizedPnlTwd = Math.round((Number(cfg.priorChainPnlTwd) || 0) + pnlTwd);

    return {
      isFx, dec,
      oldPrincipal, oldInterest, oldMaturityNative, oldDays,
      effOldEntryFx, effSettleFx,
      origCostTwd: Math.round(origCostTwd),
      oldMaturityTwd: Math.round(oldMaturityTwd),
      interestTwd: Math.round(interestTwd),
      fxPnlTwd: Math.round(fxPnlTwd),
      pnlTwd: Math.round(pnlTwd),
      nativeRet, twdRet, oldIrrTwd, oldIrrNative,
      newPrincipal, newStartDate, newMatDate, newDays, newRate,
      effNewEntryFx, newOrigCostTwd,
      newExpectedInterest, newExpectedMaturityNative,
      cashDiffNative, cashDiffTwd, chainRealizedPnlTwd
    };
  }

  function openRollCdModal(target = {}) {
    const oldAcct = target.acct || (target.tx ? findMatchingCdAccountForTx(target.tx) : null);
    const oldTx = target.tx || (target.acct ? findMatchingCdTxForAccount(target.acct) : null);
    if (!oldAcct && !oldTx) return;

    const cdType = (oldTx && (oldTx.tx_type === "fx_cd" || oldTx.tx_type === "twd_cd"))
      ? oldTx.tx_type
      : ((oldAcct && (oldAcct.acct_type === "fx_cd" || oldAcct.acct_type === "twd_cd")) ? oldAcct.acct_type : "twd_cd");
    const ccy = String((oldTx && oldTx.currency) || (oldAcct && oldAcct.currency) || (cdType === "fx_cd" ? "USD" : "TWD")).toUpperCase();
    const isFx = cdType === "fx_cd" || ccy !== "TWD";
    const tm = (oldTx && oldTx.meta) || {};
    const am = (oldAcct && oldAcct.meta) || {};

    const oldName = (oldAcct && oldAcct.name) || (oldTx && (oldTx.name || oldTx.symbol)) || (isFx ? `${ccy} 外幣定存` : "台幣定存");
    const oldBroker = (oldAcct && oldAcct.institution) || (oldTx && oldTx.broker) || "";
    const oldSymbol = (oldTx && oldTx.symbol) || (isFx ? `${ccy}-CD` : "TWD-CD");
    const oldPrincipal = Number((oldTx && oldTx.amount) || (oldAcct && oldAcct.balance) || 0);
    const oldStartDate = String((oldTx && oldTx.tx_date) || am.start_date || CV.localToday()).slice(0, 10);
    const oldMatDate = String(tm.maturity_date || am.maturity_date || CV.localToday()).slice(0, 10);
    const oldRate = Number((oldAcct && oldAcct.rate) || tm.rate || 0);
    const liveFx = isFx ? fxRate(ccy) : 1;
    const storedOrigTwd = Number(tm.orig_cost_twd || am.orig_cost_twd || 0);
    const initOldEntryFx = isFx
      ? (Number(tm.fx_rate || am.fx_rate) || (storedOrigTwd > 0 && oldPrincipal > 0 ? Number((storedOrigTwd / oldPrincipal).toFixed(4)) : liveFx))
      : 1;
    const initSettleDate = oldMatDate || CV.localToday();
    const initOldInt = Number(oldTx && oldTx.dividend) > 0
      ? Number(oldTx.dividend)
      : (Number(am.expected_interest || tm.expected_interest) > 0
        ? Number(am.expected_interest || tm.expected_interest)
        : calcCdExpectedInterest(oldPrincipal, oldRate, oldStartDate, initSettleDate, isFx));
    const initTenor = inferCdTenorMode(oldStartDate, oldMatDate);
    const initNewStart = initSettleDate;
    const initNewMat = addCdTenorDate(initNewStart, initTenor);
    const initNewPrincipal = isFx ? Number((oldPrincipal + initOldInt).toFixed(2)) : Math.round(oldPrincipal + initOldInt);
    const priorRollCount = Number(tm.roll_count || am.roll_count || 0);
    const priorChainPnlTwd = Number(tm.roll_chain_pnl_twd || am.roll_chain_pnl_twd || 0);
    const initOrigTwdDisplay = isFx ? (storedOrigTwd > 0 ? Math.round(storedOrigTwd) : Math.round(oldPrincipal * initOldEntryFx)) : Math.round(oldPrincipal);

    let rollMode = "principal_plus_interest";
    let activeTenor = initTenor;
    let userEditedNewStart = false;
    let userEditedNewMat = false;
    let userEditedOldEntryFx = false;
    let userEditedNewEntryFx = false;
    let userEditedNewOrigTwd = false;

    document.getElementById("waTitle").textContent = `🔄 定存一鍵轉期：${oldName}`;
    document.getElementById("waBody").innerHTML = `
      <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:9px;line-height:1.55;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <b>${isFx ? "💱" : "🏦"} 原定存：${CV.esc(oldName)}（${ccy} ${CV.fmt(oldPrincipal)}）</b>
          ${target.fromTxModal && oldTx ? `<button type="button" id="rcBackEditBtn" class="mini-btn" style="padding:1px 7px;font-size:10.5px;">← 返回編輯</button>` : ""}
        </div>
        <div class="small-muted" style="margin-top:2px;">
          原期間 ${CV.esc(oldStartDate)} → ${CV.esc(oldMatDate)}・原年利率 <b>${(oldRate * 100).toFixed(2)}%</b>${oldBroker ? `・${CV.esc(oldBroker)}` : ""}
        </div>
        ${isFx ? `<div class="small-muted" style="margin-top:1px;">原進場匯率 <b>${initOldEntryFx}</b>・原台幣成本 <b style="color:var(--ink);">NT$ ${CV.fmt(initOrigTwdDisplay)}</b></div>` : ""}
        ${priorRollCount > 0 ? `<div style="font-size:11px;color:var(--primary);font-weight:700;margin-top:2px;">🔄 此定存已歷經 ${priorRollCount} 次轉期・前期累計已實現損益 ${priorChainPnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(priorChainPnlTwd)}</div>` : ""}
      </div>

      <div style="font-size:12px;font-weight:800;color:var(--rose);margin-bottom:6px;">① 🏁 結算本期定存（本金＋利息${isFx ? "＋匯率" : ""}）</div>
      <div class="form-2">
        <div><label class="lbl">本期到期／結算日 *</label><input id="rcSettleDate" class="inp" type="date" value="${CV.esc(initSettleDate)}" /></div>
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
            <span>本期實際利息 (${ccy}) *</span>
            <button type="button" id="rcCalcOldIntBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🧮 利率試算</button>
          </label>
          <input id="rcOldInt" class="inp" type="number" step="any" min="0" value="${initOldInt}" />
        </div>
      </div>
      ${isFx ? `
        <div class="form-2">
          <div>
            <label class="lbl">本期原進場匯率</label>
            <input id="rcOldEntryFx" class="inp" type="number" step="0.0001" min="0.0001" value="${initOldEntryFx}" />
          </div>
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
              <span>本期結算匯率 *</span>
              <button type="button" id="rcLiveSettleFxBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">即期 ${liveFx}</button>
            </label>
            <input id="rcSettleFx" class="inp" type="number" step="0.0001" min="0.0001" value="${liveFx}" />
          </div>
        </div>` : ""}

      <div style="font-size:12px;font-weight:800;color:var(--emerald);margin:8px 0 6px;padding-top:8px;border-top:1px dashed var(--border);">② ⚡ 設定新一期定存（起迄日・利率${isFx ? "・匯率" : ""}）</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:7px;">
        <button type="button" class="pill sub active" data-rc-mode="principal_plus_interest" style="font-size:11px;padding:4px 9px;">💰 本息續存</button>
        <button type="button" class="pill sub" data-rc-mode="principal_only" style="font-size:11px;padding:4px 9px;">🏦 僅本金續存</button>
        <button type="button" class="pill sub" data-rc-mode="custom" style="font-size:11px;padding:4px 9px;">✏️ 自訂新本金</button>
      </div>
      <div class="form-2">
        <div><label class="lbl">新期本金 (${ccy}) *</label><input id="rcNewPrincipal" class="inp" type="number" step="any" min="0" value="${initNewPrincipal}" /></div>
        <div><label class="lbl">新期年利率 (%) *</label><input id="rcNewRatePct" class="inp" type="number" step="0.01" min="0" value="${Number((oldRate * 100).toFixed(4))}" placeholder="例：4.25" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">新期起息日 *</label><input id="rcNewStart" class="inp" type="date" value="${CV.esc(initNewStart)}" /></div>
        <div><label class="lbl">新期到期日 *</label><input id="rcNewMat" class="inp" type="date" value="${CV.esc(initNewMat)}" /></div>
      </div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;margin:-2px 0 8px;">
        <span class="small-muted" style="font-size:10.5px;align-self:center;margin-right:2px;">快選存期：</span>
        ${[["+14d", "14天"], ["+1m", "1個月"], ["+3m", "3個月"], ["+6m", "6個月"], ["+9m", "9個月"], ["+12m", "1年"]].map(([k, lbl]) =>
          `<button type="button" class="mini-btn" data-rc-tenor="${k}" style="padding:1px 6px;font-size:10.5px;color:var(--primary);${k === initTenor ? "background:var(--primary-soft);font-weight:800;" : ""}">${lbl}</button>`
        ).join("")}
      </div>
      ${isFx ? `
        <div class="form-2">
          <div>
            <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;gap:3px;flex-wrap:wrap;">
              <span>新期匯率 *</span>
              <span style="display:inline-flex;gap:2px;">
                <button type="button" id="rcNewFxSameBtn" class="mini-btn" style="padding:0 4px;font-size:9.5px;color:var(--primary);">同結算</button>
                <button type="button" id="rcNewFxLiveBtn" class="mini-btn" style="padding:0 4px;font-size:9.5px;">即期</button>
                <button type="button" id="rcNewFxOrigBtn" class="mini-btn" style="padding:0 4px;font-size:9.5px;">原匯率</button>
              </span>
            </label>
            <input id="rcNewEntryFx" class="inp" type="number" step="0.0001" min="0.0001" value="${liveFx}" />
          </div>
          <div>
            <label class="lbl">新期台幣成本 (NT$)</label>
            <input id="rcNewOrigTwd" class="inp" type="number" step="1" min="0" value="${Math.round(initNewPrincipal * liveFx)}" />
          </div>
        </div>` : ""}
      <div class="form-2">
        <div><label class="lbl">新期定存名稱</label><input id="rcNewName" class="inp" type="text" value="${CV.esc(oldName)}" /></div>
        <div><label class="lbl">銀行／機構</label><input id="rcNewBroker" class="inp" type="text" value="${CV.esc(oldBroker)}" /></div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">備註（選填・留空自動帶入轉期摘要）</label>
        <input id="rcNote" class="inp" type="text" placeholder="例：到期本息自動轉期優利定存" />
      </div>

      <div id="rcSummaryBox" style="background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:10px 11px;margin-bottom:8px;font-size:12px;line-height:1.58;"></div>

      <label style="font-size:11.5px;display:flex;align-items:flex-start;gap:6px;margin-bottom:10px;cursor:pointer;font-weight:700;">
        <input type="checkbox" id="rcSyncBkChk" style="margin-top:2px;" />
        <span id="rcSyncBkLbl">📒 同步將本期定存利息寫入「記帳簿」與「月損益」（避免漏記利息收入）</span>
      </label>

      <div class="row-btns">
        <button id="rcCommitBtn" type="button" class="primary-btn" style="flex:1;">🔄 確認轉期（結算本期損益＋開立新一期）</button>
      </div>`;

    function setRollModeUi(mode) {
      rollMode = mode;
      document.querySelectorAll("[data-rc-mode]").forEach(b => b.classList.toggle("active", b.dataset.rcMode === mode));
    }

    function syncPrincipalFromMode() {
      const oldInt = Math.max(0, parseFloat(document.getElementById("rcOldInt").value) || 0);
      const npEl = document.getElementById("rcNewPrincipal");
      if (rollMode === "principal_plus_interest") {
        npEl.value = isFx ? Number((oldPrincipal + oldInt).toFixed(2)) : Math.round(oldPrincipal + oldInt);
        userEditedNewOrigTwd = false;
      } else if (rollMode === "principal_only") {
        npEl.value = isFx ? Number(oldPrincipal.toFixed(2)) : Math.round(oldPrincipal);
        userEditedNewOrigTwd = false;
      }
    }

    function readCdRollState() {
      const settleDate = document.getElementById("rcSettleDate").value || CV.localToday();
      const oldInterest = Math.max(0, parseFloat(document.getElementById("rcOldInt").value) || 0);
      const oldEntryFx = isFx ? (parseFloat(document.getElementById("rcOldEntryFx").value) || liveFx) : 1;
      const settleFx = isFx ? (parseFloat(document.getElementById("rcSettleFx").value) || liveFx) : 1;
      const newPrincipal = Math.max(0, parseFloat(document.getElementById("rcNewPrincipal").value) || 0);
      const newRatePct = Math.max(0, parseFloat(document.getElementById("rcNewRatePct").value) || 0);
      const newRate = Number((newRatePct / 100).toFixed(6));
      const newStartDate = document.getElementById("rcNewStart").value || settleDate;
      const newMatDate = document.getElementById("rcNewMat").value || "";
      const newEntryFx = isFx ? (parseFloat(document.getElementById("rcNewEntryFx").value) || settleFx) : 1;
      const newOrigTwdEl = document.getElementById("rcNewOrigTwd");
      if (isFx && newOrigTwdEl && !userEditedNewOrigTwd) {
        newOrigTwdEl.value = Math.round(newPrincipal * newEntryFx);
      }
      const newOrigCostTwdOverride = (isFx && newOrigTwdEl && userEditedNewOrigTwd) ? (parseFloat(newOrigTwdEl.value) || 0) : null;
      const oldOrigCostTwd = (isFx && !userEditedOldEntryFx && storedOrigTwd > 0) ? storedOrigTwd : Math.round(oldPrincipal * oldEntryFx);
      const newName = document.getElementById("rcNewName").value.trim() || oldName;
      const newBroker = document.getElementById("rcNewBroker").value.trim();
      const customNote = document.getElementById("rcNote").value.trim();
      const syncBk = document.getElementById("rcSyncBkChk").checked;

      const calc = calcCdRolloverMetrics({
        isFx, oldPrincipal, oldStartDate, settleDate, oldInterest,
        oldEntryFx, oldOrigCostTwd, settleFx,
        newPrincipal, newStartDate, newMatDate, newRate,
        newEntryFx, newOrigCostTwdOverride, priorChainPnlTwd
      });
      return {
        settleDate, oldInterest, oldEntryFx, settleFx,
        newPrincipal, newRatePct, newRate, newStartDate, newMatDate,
        newEntryFx, newName, newBroker, customNote, syncBk, rollMode, calc
      };
    }

    function refreshCdRollPreview() {
      const s = readCdRollState();
      const c = s.calc;
      const box = document.getElementById("rcSummaryBox");
      const bkLbl = document.getElementById("rcSyncBkLbl");
      if (bkLbl) {
        bkLbl.textContent = `📒 同步將本期定存利息（NT$ ${CV.fmt(c.interestTwd)}）寫入「記帳簿」與「月損益」（${s.settleDate.slice(0, 7)}）`;
      }
      if (!box) return;
      const cashDiffNote = Math.abs(c.cashDiffNative) > (isFx ? 0.01 : 0.5)
        ? (c.cashDiffNative > 0
          ? `💵 本次領回活存：<b>${ccy} ${CV.fmt(c.cashDiffNative)}</b>${isFx ? `（≈ NT$ ${CV.fmt(c.cashDiffTwd)}）` : ""}`
          : `➕ 本次額外增存本金：<b>${ccy} ${CV.fmt(Math.abs(c.cashDiffNative))}</b>${isFx ? `（≈ NT$ ${CV.fmt(Math.abs(c.cashDiffTwd))}）` : ""}`)
        : `🔁 完整本息續存（無額外現金進出）`;

      box.innerHTML = `
        <div style="font-weight:800;margin-bottom:4px;color:var(--ink);">📊 本期定存結算損益試算（持有 ${c.oldDays} 天）</div>
        <div style="display:flex;justify-content:space-between;gap:8px;">
          <span>🏁 本期到期本息（本金 ${CV.fmt(c.oldPrincipal)} ＋ 息 ${CV.fmt(c.oldInterest)}）</span>
          <b>${ccy} ${CV.fmt(c.oldMaturityNative)}</b>
        </div>
        ${isFx ? `
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;">
            <span class="small-muted">原台幣成本（匯率 ${c.effOldEntryFx}）→ 到期換算（匯率 ${c.effSettleFx}）</span>
            <span>NT$ ${CV.fmt(c.origCostTwd)} → <b>NT$ ${CV.fmt(c.oldMaturityTwd)}</b></span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;">
            <span>💵 利息損益（${ccy} ${CV.fmt(c.oldInterest)} × ${c.effSettleFx}）</span>
            <b style="color:var(--emerald);">+NT$ ${CV.fmt(c.interestTwd)}</b>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;">
            <span>💱 匯兌損益（本金匯差 ${c.effOldEntryFx} → ${c.effSettleFx}）</span>
            <b style="color:${c.fxPnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${c.fxPnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(c.fxPnlTwd)}</b>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);font-size:13px;">
            <span><b>📈 本期含息含匯總損益${c.twdRet !== null ? ` (${fmtPct(c.twdRet, 2)})` : ""}</b></span>
            <b style="color:${c.pnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${c.pnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(c.pnlTwd)}</b>
          </div>
          <div class="small-muted" style="display:flex;justify-content:space-between;gap:8px;font-size:11px;">
            <span>原幣報酬 ${fmtPct(c.nativeRet, 2)}${c.oldIrrNative !== null ? `・原幣年化 ${fmtPct(c.oldIrrNative, 2)}` : ""}</span>
            <span>${c.oldIrrTwd !== null ? `台幣實質 IRR <b style="color:${c.oldIrrTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtPct(c.oldIrrTwd, 2)}</b>` : ""}</span>
          </div>
        ` : `
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);font-size:13px;">
            <span><b>📈 本期已實現利息損益${c.nativeRet !== null ? ` (${fmtPct(c.nativeRet, 2)})` : ""}</b></span>
            <b style="color:${c.pnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${c.pnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(c.pnlTwd)}</b>
          </div>
          ${c.oldIrrNative !== null ? `<div class="small-muted" style="text-align:right;font-size:11px;">實質年化 IRR <b style="color:var(--emerald);">${fmtPct(c.oldIrrNative, 2)}</b></div>` : ""}
        `}

        <div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);">
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <span>⚡ 新一期本金（${CV.esc(s.newStartDate)} → ${CV.esc(s.newMatDate || "未選")}・${c.newDays}天）</span>
            <b>${ccy} ${CV.fmt(c.newPrincipal)}</b>
          </div>
          ${isFx ? `
            <div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;">
              <span class="small-muted">新期進場匯率 ${c.effNewEntryFx}・新期台幣成本</span>
              <b>NT$ ${CV.fmt(c.newOrigCostTwd)}</b>
            </div>` : ""}
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;">
            <span>🎯 預估新期到期息（年利率 ${s.newRatePct.toFixed(2)}%）</span>
            <b style="color:var(--emerald);">+${ccy} ${CV.fmt(c.newExpectedInterest)}${isFx ? ` (≈NT$${CV.fmt(Math.round(c.newExpectedInterest * c.effNewEntryFx))})` : ""}</b>
          </div>
          <div class="small-muted" style="font-size:11px;margin-top:2px;">${cashDiffNote}</div>
        </div>
        ${priorRollCount > 0 ? `
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);font-size:11.5px;color:var(--primary);">
            <span>🔗 轉期鏈累計已實現損益（第 ${priorRollCount + 1} 次）</span>
            <b>${c.chainRealizedPnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(c.chainRealizedPnlTwd)}</b>
          </div>` : ""}
        <div class="small-muted" style="margin-top:5px;padding-top:5px;border-top:1px solid color-mix(in srgb,var(--primary) 20%,transparent);font-size:11px;">
          將同步更新：①「交易明細」結算本期並開立新一期 ②「現金負債」更新為新一期定存（${CV.esc(s.newStartDate)} → ${CV.esc(s.newMatDate || "未選")}）
        </div>`;
    }

    const backBtn = document.getElementById("rcBackEditBtn");
    if (backBtn && oldTx) backBtn.addEventListener("click", () => openEditTxModal(oldTx, false));

    document.getElementById("rcCalcOldIntBtn").addEventListener("click", () => {
      const sd = document.getElementById("rcSettleDate").value || CV.localToday();
      const est = calcCdExpectedInterest(oldPrincipal, oldRate, oldStartDate, sd, isFx);
      document.getElementById("rcOldInt").value = est;
      syncPrincipalFromMode();
      refreshCdRollPreview();
      CV.toast(`已依原利率 ${(oldRate * 100).toFixed(2)}%（${daysBetween(oldStartDate, sd)}天）試算利息 ${ccy} ${CV.fmt(est)} ✓`);
    });

    document.getElementById("rcSettleDate").addEventListener("change", e => {
      const sd = e.target.value;
      if (sd && !userEditedNewStart) {
        document.getElementById("rcNewStart").value = sd;
        if (!userEditedNewMat) {
          document.getElementById("rcNewMat").value = addCdTenorDate(sd, activeTenor);
        }
      }
      refreshCdRollPreview();
    });

    document.getElementById("rcNewStart").addEventListener("change", e => {
      userEditedNewStart = true;
      if (e.target.value && !userEditedNewMat) {
        document.getElementById("rcNewMat").value = addCdTenorDate(e.target.value, activeTenor);
      }
      refreshCdRollPreview();
    });
    document.getElementById("rcNewMat").addEventListener("change", () => { userEditedNewMat = true; refreshCdRollPreview(); });

    document.querySelectorAll("[data-rc-mode]").forEach(btn => btn.addEventListener("click", () => {
      setRollModeUi(btn.dataset.rcMode);
      syncPrincipalFromMode();
      refreshCdRollPreview();
    }));

    document.querySelectorAll("[data-rc-tenor]").forEach(btn => btn.addEventListener("click", () => {
      activeTenor = btn.dataset.rcTenor;
      userEditedNewMat = false;
      const base = document.getElementById("rcNewStart").value || document.getElementById("rcSettleDate").value || CV.localToday();
      document.getElementById("rcNewMat").value = addCdTenorDate(base, activeTenor);
      document.querySelectorAll("[data-rc-tenor]").forEach(b => {
        const on = b.dataset.rcTenor === activeTenor;
        b.style.background = on ? "var(--primary-soft)" : "";
        b.style.fontWeight = on ? "800" : "";
      });
      refreshCdRollPreview();
    }));

    document.getElementById("rcOldInt").addEventListener("input", () => {
      syncPrincipalFromMode();
      refreshCdRollPreview();
    });

    document.getElementById("rcNewPrincipal").addEventListener("input", () => {
      setRollModeUi("custom");
      userEditedNewOrigTwd = false;
      refreshCdRollPreview();
    });

    if (isFx) {
      document.getElementById("rcOldEntryFx").addEventListener("input", () => { userEditedOldEntryFx = true; refreshCdRollPreview(); });
      document.getElementById("rcSettleFx").addEventListener("input", e => {
        if (!userEditedNewEntryFx) {
          document.getElementById("rcNewEntryFx").value = e.target.value;
          userEditedNewOrigTwd = false;
        }
        refreshCdRollPreview();
      });
      document.getElementById("rcLiveSettleFxBtn").addEventListener("click", () => {
        document.getElementById("rcSettleFx").value = liveFx;
        if (!userEditedNewEntryFx) {
          document.getElementById("rcNewEntryFx").value = liveFx;
          userEditedNewOrigTwd = false;
        }
        refreshCdRollPreview();
      });
      document.getElementById("rcNewEntryFx").addEventListener("input", () => {
        userEditedNewEntryFx = true;
        userEditedNewOrigTwd = false;
        refreshCdRollPreview();
      });
      document.getElementById("rcNewOrigTwd").addEventListener("input", () => {
        userEditedNewOrigTwd = true;
        refreshCdRollPreview();
      });
      document.getElementById("rcNewFxSameBtn").addEventListener("click", () => {
        document.getElementById("rcNewEntryFx").value = document.getElementById("rcSettleFx").value || liveFx;
        userEditedNewEntryFx = false;
        userEditedNewOrigTwd = false;
        refreshCdRollPreview();
      });
      document.getElementById("rcNewFxLiveBtn").addEventListener("click", () => {
        document.getElementById("rcNewEntryFx").value = liveFx;
        userEditedNewEntryFx = true;
        userEditedNewOrigTwd = false;
        refreshCdRollPreview();
      });
      document.getElementById("rcNewFxOrigBtn").addEventListener("click", () => {
        document.getElementById("rcNewEntryFx").value = document.getElementById("rcOldEntryFx").value || initOldEntryFx;
        userEditedNewEntryFx = true;
        userEditedNewOrigTwd = false;
        refreshCdRollPreview();
      });
    }

    ["rcNewRatePct", "rcNewName", "rcNewBroker"].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.addEventListener("input", refreshCdRollPreview); el.addEventListener("change", refreshCdRollPreview); }
    });
    refreshCdRollPreview();

    document.getElementById("rcCommitBtn").addEventListener("click", async () => {
      const s = readCdRollState();
      const c = s.calc;
      if (!s.settleDate) { CV.toast("請選擇本期到期／結算日"); return; }
      if (!s.newStartDate || !s.newMatDate) { CV.toast("請選擇新一期的起息日與到期日"); return; }
      if (s.newMatDate <= s.newStartDate) { CV.toast("新期到期日必須晚於新期起息日"); return; }
      if (!(s.newPrincipal > 0)) { CV.toast("新期本金必須大於 0"); return; }
      if (isFx && (!(s.oldEntryFx > 0) || !(s.settleFx > 0) || !(s.newEntryFx > 0))) {
        CV.toast("外幣定存匯率必須大於 0"); return;
      }

      const btn = document.getElementById("rcCommitBtn");
      btn.disabled = true;
      btn.textContent = "⏳ 轉期結算儲存中...";
      try {
        const oldTxId = (oldTx && oldTx.id) ? oldTx.id : CV.uuid();
        const newTxId = CV.uuid();
        const ts = Date.now();
        const oldDedupKey = (oldTx && oldTx.dedup_key) || `${cdType}|${oldStartDate}|${oldSymbol}|${oldPrincipal}|${ts}`;
        const newDedupKey = `${cdType}|${s.newStartDate}|${oldSymbol}|${s.newPrincipal}|roll_${ts}`;

        const rollToTag = `轉期至 ${s.newStartDate}→${s.newMatDate}`;
        const pnlSummaryStr = isFx
          ? `含息匯損益 ${c.pnlTwd >= 0 ? "+" : ""}NT$${CV.fmt(c.pnlTwd)}（息${ccy} ${CV.fmt(c.oldInterest)}・匯率 ${c.effOldEntryFx}→${c.effSettleFx}）`
          : `利息 +NT$${CV.fmt(c.oldInterest)}`;
        const rollFromTag = `轉期自 ${oldStartDate}→${s.settleDate}（${pnlSummaryStr}）`;
        const oldNoteParts = [oldTx && oldTx.note && oldTx.note.trim(), rollToTag].filter(Boolean);
        const newNote = s.customNote ? `${rollFromTag}・${s.customNote}` : rollFromTag;

        const closedOldMeta = Object.assign({}, tm, {
          start_date: oldStartDate,
          maturity_date: s.settleDate,
          rate: oldRate,
          interest_twd: c.interestTwd,
          fx_pnl_twd: c.fxPnlTwd,
          pnl_twd: c.pnlTwd,
          rolled_to: newTxId,
          rolled_date: s.settleDate,
          rolled_to_label: `${s.newStartDate} → ${s.newMatDate}`
        });
        if (isFx) {
          closedOldMeta.fx_rate = c.effOldEntryFx;
          closedOldMeta.orig_cost_twd = c.origCostTwd;
          closedOldMeta.exit_fx_rate = c.effSettleFx;
          closedOldMeta.maturity_twd = c.oldMaturityTwd;
        }

        const closedOldTxRow = Object.assign({
          id: oldTxId,
          tx_type: cdType,
          tx_date: oldStartDate,
          symbol: oldSymbol,
          name: oldName,
          broker: oldBroker,
          currency: ccy,
          shares: 1,
          price: oldPrincipal,
          amount: oldPrincipal,
          dedup_key: oldDedupKey
        }, oldTx || {}, {
          id: oldTxId,
          sell_date: s.settleDate,
          sell_price: c.oldMaturityNative,
          dividend: c.oldInterest,
          realized_pnl: isFx ? c.pnlTwd : c.oldInterest,
          dedup_key: oldDedupKey,
          note: oldNoteParts.join("・"),
          meta: closedOldMeta
        });

        const newOpenMeta = {
          start_date: s.newStartDate,
          maturity_date: s.newMatDate,
          rate: s.newRate,
          expected_interest: c.newExpectedInterest,
          rolled_from: oldTxId,
          rolled_date: s.settleDate,
          rolled_from_label: `${oldStartDate} → ${s.settleDate}`,
          rolled_from_pnl_twd: c.pnlTwd,
          roll_chain_pnl_twd: c.chainRealizedPnlTwd,
          roll_count: priorRollCount + 1,
          roll_mode: s.rollMode
        };
        if (isFx) {
          newOpenMeta.fx_rate = c.effNewEntryFx;
          newOpenMeta.orig_cost_twd = c.newOrigCostTwd;
        }

        const newOpenTxRow = {
          id: newTxId,
          tx_type: cdType,
          tx_date: s.newStartDate,
          sell_date: null,
          symbol: oldSymbol,
          name: s.newName,
          broker: s.newBroker,
          currency: ccy,
          shares: 1,
          price: s.newPrincipal,
          sell_price: 0,
          amount: s.newPrincipal,
          realized_pnl: 0,
          dividend: 0,
          dedup_key: newDedupKey,
          note: newNote,
          meta: newOpenMeta
        };

        const nextAcctMeta = Object.assign({}, am, {
          start_date: s.newStartDate,
          maturity_date: s.newMatDate,
          expected_interest: c.newExpectedInterest,
          tx_dedup_key: newDedupKey,
          rolled_from: oldTxId,
          rolled_date: s.settleDate,
          roll_chain_pnl_twd: c.chainRealizedPnlTwd,
          roll_count: priorRollCount + 1
        });
        delete nextAcctMeta.lot_idx;
        if (isFx) {
          nextAcctMeta.fx_rate = c.effNewEntryFx;
          nextAcctMeta.orig_cost_twd = c.newOrigCostTwd;
        }

        const nextAcctRow = oldAcct
          ? Object.assign({}, oldAcct, {
              name: s.newName,
              institution: s.newBroker || oldAcct.institution || s.newName,
              currency: ccy,
              balance: s.newPrincipal,
              rate: s.newRate,
              meta: nextAcctMeta
            })
          : {
              acct_type: cdType,
              name: s.newName,
              institution: s.newBroker || s.newName,
              currency: ccy,
              balance: s.newPrincipal,
              rate: s.newRate,
              meta: nextAcctMeta,
              sort_order: W.accounts.length + 1
            };

        await upsertRow("fin_transactions", "transactions", closedOldTxRow);
        await upsertRow("fin_transactions", "transactions", newOpenTxRow);
        await upsertRow("fin_accounts", "accounts", nextAcctRow);

        let bkSyncedMsg = "";
        if (s.syncBk && c.interestTwd > 0) {
          const pnlKey = isFx ? "int_fx_cd" : "int_twd_cd";
          const bkCatId = isFx ? "int_fx" : "int_cd";
          const bkDedup = `cd_int|${oldTxId}|${s.settleDate}`;
          const existingBk = W.transactions.find(x => x.dedup_key === bkDedup);
          const bkRow = {
            id: existingBk ? existingBk.id : CV.uuid(),
            tx_type: "income",
            tx_date: s.settleDate,
            sell_date: null,
            symbol: pnlKey,
            name: `${oldName} 定存轉期息`,
            broker: oldBroker,
            currency: "TWD",
            shares: 1,
            price: c.interestTwd,
            sell_price: 0,
            amount: c.interestTwd,
            realized_pnl: 0,
            dividend: 0,
            dedup_key: bkDedup,
            note: isFx ? `外幣定存轉期息 ${ccy} ${CV.fmt(c.oldInterest)} × ${c.effSettleFx}` : `台幣定存轉期息（${oldStartDate}→${s.settleDate}）`,
            meta: {
              cat: pnlKey,
              bk_cat: bkCatId,
              orig_ccy: ccy,
              orig_amt: c.oldInterest,
              fx_rate: c.effSettleFx,
              cd_tx_id: oldTxId
            }
          };
          await upsertRow("fin_transactions", "transactions", bkRow);
          const settleYm = s.settleDate.slice(0, 7);
          const snap = W.snapshots.find(x => x.ym === settleYm && !x.is_forecast);
          if (snap) {
            const d = ensureSnapDetails(snap);
            applyIncomePnlSync(d, settleYm, pnlKey, c.interestTwd);
            await recalcAllSnapshots(true, new Set([settleYm, nextYmOf(settleYm)]));
          }
          bkSyncedMsg = `・已記帳息 NT$${CV.fmt(c.interestTwd)}`;
        }

        wAddModal.classList.remove("open");
        CV.renderAll();
        CV.toast(`已完成定存轉期（${s.newStartDate} → ${s.newMatDate}）！本期損益 ${c.pnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(c.pnlTwd)}${bkSyncedMsg} ✓`);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "🔄 確認轉期（結算本期損益＋開立新一期）";
        CV.toast("定存轉期儲存失敗：" + (err && err.message ? err.message : err));
      }
    });
    wAddModal.classList.add("open");
  }

  // ---- Mom Schwab Cashflow Reconciliation Modal (View / Add / Edit / Delete / Formula) ----
  function openMomCfModal() {
    let items = getMomCfItems();
    let addSign = -1; // -1 = 我代墊／買入 (−), +1 = 媽媽入帳／配息 (+)
    let editingIdx = -1;

    function renderMomModal() {
      const sum = calcMomCfSummary(items);
      const t = computeTotals();
      const fx = fxRate("USD");
      const owedTwd = Math.round(sum.owedUsd * fx);
      const momCashTwd = Math.round(sum.momCashUsd * fx);
      const momTotalUsd = Number((t.momSchwabHoldUsd + sum.momCashUsd).toFixed(2));
      const momTotalTwd = Math.round(t.momSchwabHoldTwd + momCashTwd);
      const momNetUsd = Number((momTotalUsd - sum.owedUsd).toFixed(2));
      const momNetTwd = Math.round(momTotalTwd - owedTwd);

      document.getElementById("waTitle").textContent = "💱 媽媽嘉信現金流對帳";
      document.getElementById("waBody").innerHTML = `
        <div class="roi-grid" style="margin:0 0 9px;">
          <div class="roi-box">
            <small>👩 媽媽嘉信總餘額</small>
            <b class="w-amt" style="font-size:13px;">$${CV.fmt(momTotalUsd)}</b>
            <small>NT$${CV.fmt(momTotalTwd)}</small>
          </div>
          <div class="roi-box">
            <small>${sum.momCashUsd > 0 ? "💵 嘉信媽媽現金" : "🤝 媽媽欠我（代墊）"}</small>
            <b class="w-amt" style="font-size:13px;color:${sum.momCashUsd > 0 ? "var(--gold)" : "var(--emerald)"};">${sum.momCashUsd > 0 ? "$" + CV.fmt(sum.momCashUsd) : "+$" + CV.fmt(sum.owedUsd)}</b>
            <small>${sum.momCashUsd > 0 ? `自 CS 扣・NT$${CV.fmt(momCashTwd)}` : `NT$${CV.fmt(owedTwd)}`}</small>
          </div>
          <div class="roi-box">
            <small>📌 媽媽實質淨額</small>
            <b class="w-amt" style="font-size:13px;">$${CV.fmt(momNetUsd)}</b>
            <small>NT$${CV.fmt(momNetTwd)}</small>
          </div>
        </div>

        <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin-bottom:9px;">
          <div style="display:flex;gap:5px;margin-bottom:7px;">
            <button type="button" class="pill sub ${addSign < 0 ? "active" : ""}" data-mcf-sign="-1" style="flex:1;font-size:11.5px;padding:5px 8px;">➖ 買入／我代墊／提領 (−)</button>
            <button type="button" class="pill sub ${addSign > 0 ? "active" : ""}" data-mcf-sign="1" style="flex:1;font-size:11.5px;padding:5px 8px;">➕ 媽媽入帳／債息 (+)</button>
          </div>
          <div class="form-2" style="margin-bottom:6px;">
            <div><label class="lbl">金額 (USD) *</label><input id="mcfAddAmt" class="inp" type="number" step="0.01" min="0" placeholder="例：450" /></div>
            <div><label class="lbl">日期（選填）</label><input id="mcfAddDate" class="inp" type="date" value="${CV.localToday()}" /></div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="mcfAddNote" class="inp" type="text" placeholder="備註（例：美債買入、債息、還款、提領）" style="flex:1;" />
            <button id="mcfAddBtn" type="button" class="primary-btn" style="flex:0 0 auto;width:auto;padding:8px 12px;font-size:12px;white-space:nowrap;">➕ 新增</button>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;font-weight:800;margin-bottom:5px;">
          <span>📜 現金流明細（共 ${sum.count} 筆・淨流 ${sum.netFlowUsd >= 0 ? "+" : ""}USD ${CV.fmt(sum.netFlowUsd)}）</span>
          <span class="small-muted">＋歸媽媽 / −代墊</span>
        </div>
        <div style="max-height:245px;overflow-y:auto;border:1px solid var(--border);border-radius:10px;padding:4px 8px;margin-bottom:9px;background:var(--surface);">
          ${items.length ? items.map((it, idx) => {
            const run = sum.running[idx] || 0;
            if (editingIdx === idx) {
              return `
                <div style="padding:7px 0;border-bottom:1px solid var(--border);">
                  <div class="form-2" style="margin-bottom:5px;">
                    <div><label class="lbl">金額 (USD，負數＝代墊)</label><input id="mcfEdAmt" class="inp" type="number" step="0.01" value="${it.amount}" /></div>
                    <div><label class="lbl">日期</label><input id="mcfEdDate" class="inp" type="date" value="${CV.esc(it.date || "")}" /></div>
                  </div>
                  <div style="display:flex;gap:5px;align-items:center;">
                    <input id="mcfEdNote" class="inp" type="text" value="${CV.esc(it.note || "")}" placeholder="備註" style="flex:1;" />
                    <button type="button" class="mini-btn" id="mcfEdSaveBtn" style="color:var(--emerald);padding:5px 9px;">💾</button>
                    <button type="button" class="mini-btn" id="mcfEdCancelBtn" style="padding:5px 8px;">✕</button>
                  </div>
                </div>`;
            }
            return `
              <div class="pos-row" style="padding:5px 0;">
                <div style="min-width:0;flex:1;">
                  <div style="font-size:12.5px;font-weight:800;color:${it.amount >= 0 ? "var(--emerald)" : "var(--rose)"};">
                    <span class="small-muted" style="font-weight:600;margin-right:4px;">#${idx + 1}</span>
                    ${it.amount >= 0 ? "+" : ""}USD ${CV.fmt(it.amount)}
                  </div>
                  <div class="small-muted" style="font-size:10.5px;">
                    ${it.date ? `${CV.esc(it.date)}・` : ""}${CV.esc(it.note || (it.amount >= 0 ? "入帳／配息" : "買入／代墊"))}・累計 ${run >= 0 ? "+" : ""}${CV.fmt(run)}
                  </div>
                </div>
                <div style="display:flex;gap:3px;flex-shrink:0;">
                  <button type="button" class="del-btn" data-mcf-edit="${idx}" title="編輯">✏️</button>
                  <button type="button" class="del-btn" data-mcf-del="${idx}" title="刪除" style="color:var(--rose);">🗑️</button>
                </div>
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:12px;">尚無現金流紀錄（目前代墊 USD 0）。</div>`}
        </div>

        <details style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:7px 10px;">
          <summary style="font-size:11.5px;font-weight:800;color:var(--primary);cursor:pointer;">🧮 算式檢視／批次套用（淨流 ${sum.netFlowUsd >= 0 ? "+" : ""}${sum.netFlowUsd}）</summary>
          <div style="margin-top:7px;">
            <textarea id="mcfFormulaInp" class="ta" style="min-height:56px;font-size:11.5px;font-family:ui-monospace,monospace;">${CV.esc(sum.formula)}</textarea>
            <div class="row-btns" style="margin-top:6px;">
              <button id="mcfApplyFormulaBtn" type="button" class="ghost-btn" style="flex:1;font-size:12px;color:var(--primary);">✅ 依算式更新全部明細</button>
            </div>
          </div>
        </details>
      `;

      document.querySelectorAll("[data-mcf-sign]").forEach(b => b.addEventListener("click", () => {
        addSign = Number(b.dataset.mcfSign) || -1;
        renderMomModal();
      }));

      document.getElementById("mcfAddBtn").addEventListener("click", async () => {
        const raw = parseFloat(document.getElementById("mcfAddAmt").value);
        if (!Number.isFinite(raw) || raw === 0) { CV.toast("請輸入非 0 金額"); return; }
        const signedAmt = Number((raw < 0 ? raw : Math.abs(raw) * addSign).toFixed(2));
        const dt = document.getElementById("mcfAddDate").value || "";
        const note = document.getElementById("mcfAddNote").value.trim() || (signedAmt >= 0 ? "媽媽入帳／債息" : "買入／我代墊");
        items.push({ id: `mcf_${Date.now()}`, date: dt, amount: signedAmt, note });
        const nextSum = await saveMomCfItems(items);
        CV.renderAll();
        renderMomModal();
        CV.toast(nextSum.momCashUsd > 0
          ? `已新增 ${signedAmt >= 0 ? "+" : ""}USD ${CV.fmt(signedAmt)}・嘉信媽媽現金 USD ${CV.fmt(nextSum.momCashUsd)}（已自 CS 扣除）✓`
          : `已新增 ${signedAmt >= 0 ? "+" : ""}USD ${CV.fmt(signedAmt)}・目前代墊 USD ${CV.fmt(nextSum.owedUsd)} ✓`);
      });

      document.querySelectorAll("[data-mcf-edit]").forEach(b => b.addEventListener("click", () => {
        editingIdx = parseInt(b.dataset.mcfEdit, 10);
        renderMomModal();
      }));
      document.querySelectorAll("[data-mcf-del]").forEach(b => b.addEventListener("click", async () => {
        const idx = parseInt(b.dataset.mcfDel, 10);
        if (idx < 0 || idx >= items.length) return;
        items.splice(idx, 1);
        editingIdx = -1;
        const nextSum = await saveMomCfItems(items);
        CV.renderAll();
        renderMomModal();
        CV.toast(`已刪除・目前代墊 USD ${CV.fmt(nextSum.owedUsd)} ✓`);
      }));

      const edSave = document.getElementById("mcfEdSaveBtn");
      if (edSave) edSave.addEventListener("click", async () => {
        const val = parseFloat(document.getElementById("mcfEdAmt").value);
        if (!Number.isFinite(val) || val === 0) { CV.toast("請輸入有效金額"); return; }
        items[editingIdx] = Object.assign({}, items[editingIdx], {
          amount: Number(val.toFixed(2)),
          date: document.getElementById("mcfEdDate").value || "",
          note: document.getElementById("mcfEdNote").value.trim()
        });
        editingIdx = -1;
        const nextSum = await saveMomCfItems(items);
        CV.renderAll();
        renderMomModal();
        CV.toast(`已更新・目前代墊 USD ${CV.fmt(nextSum.owedUsd)} ✓`);
      });
      const edCancel = document.getElementById("mcfEdCancelBtn");
      if (edCancel) edCancel.addEventListener("click", () => { editingIdx = -1; renderMomModal(); });

      document.getElementById("mcfApplyFormulaBtn").addEventListener("click", async () => {
        const parsed = parseMomCfFormula(document.getElementById("mcfFormulaInp").value);
        if (parsed === null) { CV.toast("算式格式錯誤，請輸入加減數字（例：=1000-1182.38）"); return; }
        items = parsed;
        editingIdx = -1;
        const nextSum = await saveMomCfItems(items);
        CV.renderAll();
        renderMomModal();
        CV.toast(`已依算式更新 ${nextSum.count} 筆・目前代墊 USD ${CV.fmt(nextSum.owedUsd)} ✓`);
      });
    }

    renderMomModal();
    wAddModal.classList.add("open");
  }

  // ---- Dedicated Option Editor Modal (Matches 選擇權(NYSE) exact formula!) ----
  function openEditOptionModal(tx, isNewPrefill = false) {
    const isNew = !tx || isNewPrefill;
    const o = Object.assign({
      tx_type: "option", tx_date: CV.localToday(), sell_date: "", symbol: "", name: "",
      broker: "嘉信", currency: "USD", shares: 1, price: 0, sell_price: 0, amount: 0,
      realized_pnl: 0, dividend: 0, note: "", meta: {}
    }, tx || {});
    const m = o.meta || {};
    const initSide = m.side || (/\bbuy\b/i.test(o.name || "") ? "buy" : "sell");
    const initOptType = m.opt_type || (/\bput\b/i.test(o.name || "") ? "put" : "call");
    const initStrike = Number(m.strike) || 0;
    const initExp = m.exp_date || "";
    const initBuyPx = m.buy_price !== undefined ? Number(m.buy_price) : (Number(o.price) || 0);
    const initSellPx = m.sell_price !== undefined ? Number(m.sell_price) : (Number(o.sell_price) || 0);
    const initFeeDisc = Number(m.fee_discount) || 0;
    const initPrem = (m.premium !== undefined && m.premium !== null) ? Number(m.premium) : (Number(o.amount) || 0);
    const initExpired = !!(o.sell_date && (m.expired !== undefined ? m.expired : ((initSide === "sell" && initBuyPx === 0) || (initSide === "buy" && initSellPx === 0))));
    const canRoll = !isNew && !o.sell_date;
    const rollLineageHtml = (!isNew && (m.rolled_from_label || m.rolled_to_label))
      ? `<div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:9px;padding:7px 10px;margin-bottom:8px;font-size:11.5px;line-height:1.5;">
           ${m.rolled_from_label ? `<div>🔄 轉倉自：<b>${CV.esc(m.rolled_from_label)}</b>${m.rolled_from_pnl !== undefined ? `（前期已實現 <b style="color:${Number(m.rolled_from_pnl) >= 0 ? "var(--emerald)" : "var(--rose)"};">${Number(m.rolled_from_pnl) >= 0 ? "+" : ""}USD ${CV.fmt(m.rolled_from_pnl)}</b>）` : ""}${Number(m.roll_count) > 1 ? `・累計第 ${m.roll_count} 次轉倉（鏈總已實現 ${Number(m.roll_chain_pnl) >= 0 ? "+" : ""}USD ${CV.fmt(m.roll_chain_pnl)}）` : ""}</div>` : ""}
           ${m.rolled_to_label ? `<div>➡️ 已轉倉至：<b>${CV.esc(m.rolled_to_label)}</b>${m.rolled_date ? `（${CV.esc(m.rolled_date)}）` : ""}</div>` : ""}
         </div>`
      : "";

    document.getElementById("waTitle").textContent = isNew ? "⚡ 新增選擇權交易" : `⚡ 編輯選擇權：${o.symbol} ${initSide} ${initOptType}${initStrike ? ` $${initStrike}` : ""}`;
    document.getElementById("waBody").innerHTML = `
      <div class="small-muted" style="margin-bottom:8px;font-size:11px;">
        每口 100 股・單邊費 $0.66・到期自動結算免平倉費
      </div>
      ${rollLineageHtml}
      <div class="form-2">
        <div><label class="lbl">標的代號 *</label><input id="eoptSym" class="inp" type="text" placeholder="例：MSFT / QQQ / ANT" value="${CV.esc(o.symbol)}" /></div>
        <div><label class="lbl">券商</label><input id="eoptBroker" class="inp" type="text" value="${CV.esc(o.broker || "嘉信")}" /></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl">交易類別 (Side)</label>
          <select id="eoptSide" class="sel">
            <option value="sell" ${initSide === "sell" ? "selected" : ""}>🔴 sell（賣出・先收權利金）</option>
            <option value="buy" ${initSide === "buy" ? "selected" : ""}>🟢 buy（買入・先付權利金）</option>
          </select>
        </div>
        <div>
          <label class="lbl">Put / Call</label>
          <select id="eoptType" class="sel">
            <option value="call" ${initOptType === "call" ? "selected" : ""}>📈 call（買權）</option>
            <option value="put" ${initOptType === "put" ? "selected" : ""}>📉 put（賣權）</option>
          </select>
        </div>
      </div>
      <div class="form-2">
        <div><label class="lbl">履約價 Strike (USD)</label><input id="eoptStrike" class="inp" type="number" step="any" value="${initStrike || ""}" placeholder="例：570" /></div>
        <div><label class="lbl">口數（1口＝100股）</label><input id="eoptContracts" class="inp" type="number" step="any" value="${o.shares || 1}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">開倉／買入日期</label><input id="eoptDate" class="inp" type="date" value="${CV.esc(o.tx_date || CV.localToday())}" /></div>
        <div><label class="lbl">到期日期 (Exp)</label><input id="eoptExp" class="inp" type="date" value="${CV.esc(initExp)}" /></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>平倉日期（留空＝未平倉）</span><button type="button" id="eoptExpireBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🏁 到期結算</button></label>
          <input id="eoptCloseDate" class="inp" type="date" value="${CV.esc(o.sell_date || "")}" />
        </div>
        <div><label class="lbl">手續費折扣（USD/口）</label><input id="eoptFeeDisc" class="inp" type="number" step="0.01" value="${initFeeDisc}" /></div>
      </div>
      <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;margin-bottom:8px;cursor:pointer;font-weight:700;">
        <input type="checkbox" id="eoptExpiredChk" ${initExpired ? "checked" : ""} /> 到期自動結算（免平倉 $0.65 commission ＋ $0.01 industry fee）
      </label>
      <div class="form-2">
        <div><label class="lbl" id="eoptSellPxLbl">${initSide === "sell" ? "賣出價格（開倉價, USD）" : "賣出價格（平倉／目前市價）"}</label><input id="eoptSellPx" class="inp" type="number" step="any" value="${initSellPx}" /></div>
        <div><label class="lbl" id="eoptBuyPxLbl">${initSide === "sell" ? "買入價格（平倉／目前市價）" : "買入價格（開倉價, USD）"}</label><input id="eoptBuyPx" class="inp" type="number" step="any" value="${initBuyPx}" /></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>權利金 (USD・可手改)</span><button type="button" id="eoptCalcPremBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🧮 重算</button></label>
          <input id="eoptPrem" class="inp" type="number" step="any" value="${initPrem}" />
        </div>
        <div><label class="lbl">雲端查詢代號（選填，如 ANET）</label><input id="eoptQsym" class="inp" type="text" placeholder="留空則同標的代號" value="${CV.esc(m.quote_symbol || "")}" /></div>
      </div>
      <div class="form-2" style="align-items:center;">
        <div><label class="lbl">備註</label><input id="eoptNote" class="inp" type="text" value="${CV.esc(o.note || "")}" /></div>
        <div style="padding-top:14px;">
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="eoptManualChk" ${m.manual_price ? "checked" : ""} /> 🔒 鎖定手動價（不自動抓報價）
          </label>
        </div>
      </div>
      <div id="eoptSummaryBox" style="background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:9px 11px;margin-bottom:9px;font-size:12px;line-height:1.55;"></div>
      <div class="row-btns">
        <button id="eoptSaveBtn" type="button" class="primary-btn" style="flex:1;">💾 儲存選擇權</button>
        ${canRoll ? `<button id="eoptRollBtn" type="button" class="mini-btn" style="color:var(--primary);font-weight:800;">🔄 轉倉 Roll</button>` : ""}
        ${!isNew ? `<button id="eoptDelBtn" type="button" class="mini-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
      </div>`;

    let userEditedPrem = !isNew && Math.abs(initPrem) > 0;
    function readOptForm() {
      const side = document.getElementById("eoptSide").value;
      const optType = document.getElementById("eoptType").value;
      const contracts = parseFloat(document.getElementById("eoptContracts").value) || 0;
      const buyPrice = parseFloat(document.getElementById("eoptBuyPx").value) || 0;
      const sellPrice = parseFloat(document.getElementById("eoptSellPx").value) || 0;
      const feeDiscount = parseFloat(document.getElementById("eoptFeeDisc").value) || 0;
      const closeDate = document.getElementById("eoptCloseDate").value || "";
      const isOpen = !closeDate;
      const expired = !isOpen && document.getElementById("eoptExpiredChk").checked;
      const premEl = document.getElementById("eoptPrem");
      const premOverride = userEditedPrem ? (parseFloat(premEl.value) || 0) : null;
      return { side, optType, contracts, buyPrice, sellPrice, feeDiscount, closeDate, isOpen, expired, premOverride };
    }
    function refreshOptCalc(forcePrem = false) {
      if (forcePrem) userEditedPrem = false;
      const f = readOptForm();
      const sLbl = document.getElementById("eoptSellPxLbl");
      const bLbl = document.getElementById("eoptBuyPxLbl");
      if (sLbl) sLbl.textContent = f.side === "sell" ? "賣出價格（開倉價, USD）" : "賣出價格（平倉／目前市價）";
      if (bLbl) bLbl.textContent = f.side === "sell" ? "買入價格（平倉／目前市價）" : "買入價格（開倉價, USD）";
      const om = calcOptionMetrics(f);
      if (!userEditedPrem) document.getElementById("eoptPrem").value = om.calcPremium;
      const box = document.getElementById("eoptSummaryBox");
      if (box) {
        const valLbl = f.isOpen ? "未平倉價值（反向）" : (f.expired ? "平倉價值（到期結算・免平倉費）" : "平倉價值（中途平倉・含手續費）");
        const valAmt = f.isOpen ? om.openVal : om.closeVal;
        box.innerHTML = `
          <div style="display:flex;justify-content:space-between;"><span>💰 權利金（開倉・每口費 $${om.feePer.toFixed(2)}）</span><b>${om.premium >= 0 ? "+" : ""}USD ${CV.fmt(om.premium)}</b></div>
          <div style="display:flex;justify-content:space-between;"><span>${f.isOpen ? "📉" : "🏁"} ${valLbl}</span><b style="color:${valAmt >= 0 ? "var(--emerald)" : "var(--rose)"};">${valAmt >= 0 ? "+" : ""}USD ${CV.fmt(valAmt)}</b></div>
          <div style="display:flex;justify-content:space-between;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);font-size:13px;">
            <span><b>📊 ${f.isOpen ? "未實現損益和" : "已實現損益和"}</b></span>
            <b style="color:${om.pnl >= 0 ? "var(--emerald)" : "var(--rose)"};">${om.pnl >= 0 ? "+" : ""}USD ${CV.fmt(om.pnl)}</b>
          </div>`;
      }
      return { f, om };
    }

    document.getElementById("eoptPrem").addEventListener("input", () => { userEditedPrem = true; refreshOptCalc(false); });
    document.getElementById("eoptCalcPremBtn").addEventListener("click", () => refreshOptCalc(true));
    document.getElementById("eoptExpireBtn").addEventListener("click", () => {
      const exp = document.getElementById("eoptExp").value || CV.localToday();
      document.getElementById("eoptCloseDate").value = exp;
      document.getElementById("eoptExpiredChk").checked = true;
      const side = document.getElementById("eoptSide").value;
      if (side === "sell") document.getElementById("eoptBuyPx").value = 0;
      else document.getElementById("eoptSellPx").value = 0;
      refreshOptCalc(false);
      CV.toast(`已設為 ${exp} 到期自動結算（免平倉手續費）✓`);
    });
    ["eoptSide", "eoptType", "eoptContracts", "eoptBuyPx", "eoptSellPx", "eoptFeeDisc", "eoptCloseDate", "eoptExpiredChk"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", () => refreshOptCalc(false));
      if (el) el.addEventListener("change", () => refreshOptCalc(false));
    });
    refreshOptCalc(false);

    document.getElementById("eoptSaveBtn").addEventListener("click", async () => {
      const sym = document.getElementById("eoptSym").value.trim().toUpperCase();
      if (!sym) { CV.toast("請輸入標的代號"); return; }
      const { f, om } = refreshOptCalc(false);
      const strike = parseFloat(document.getElementById("eoptStrike").value) || 0;
      const dt = document.getElementById("eoptDate").value || CV.localToday();
      const expDate = document.getElementById("eoptExp").value || "";
      const closeDate = f.closeDate || null;
      const name = `${sym} ${f.side} ${f.optType}${strike ? ` $${strike}` : ""}`;
      const row = {
        id: isNew ? CV.uuid() : o.id,
        tx_type: "option",
        tx_date: dt,
        sell_date: closeDate,
        symbol: sym,
        name,
        broker: document.getElementById("eoptBroker").value.trim() || "嘉信",
        currency: "USD",
        shares: f.contracts || 1,
        price: f.buyPrice,
        sell_price: f.sellPrice,
        amount: om.premium,
        realized_pnl: f.isOpen ? 0 : om.pnl,
        dividend: 0,
        dedup_key: isNew ? `opt|${sym}|${dt}|${strike}|${f.contracts}|${Date.now()}` : o.dedup_key,
        note: document.getElementById("eoptNote").value.trim(),
        meta: Object.assign({}, m, {
          side: f.side,
          opt_type: f.optType,
          strike,
          exp_date: expDate,
          buy_price: f.buyPrice,
          sell_price: f.sellPrice,
          premium: om.premium,
          open_val: f.isOpen ? om.openVal : 0,
          close_val: f.isOpen ? 0 : om.closeVal,
          fee_discount: f.feeDiscount,
          expired: f.expired,
          quote_symbol: (document.getElementById("eoptQsym") && document.getElementById("eoptQsym").value.trim().toUpperCase()) || "",
          manual_price: Boolean(document.getElementById("eoptManualChk") && document.getElementById("eoptManualChk").checked)
        })
      };
      await upsertRow("fin_transactions", "transactions", row);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(isNew ? `已新增選擇權「${name}」✓` : `已更新選擇權「${name}」✓`);
    });

    const rollBtn = document.getElementById("eoptRollBtn");
    if (rollBtn) rollBtn.addEventListener("click", () => {
      const f = readOptForm();
      const closePx = initSide === "sell" ? f.buyPrice : f.sellPrice;
      openRollOptionModal(o, {
        closePx,
        feeDiscount: f.feeDiscount,
        rollDate: f.closeDate || CV.localToday(),
        premiumOverride: userEditedPrem ? f.premOverride : null
      });
    });

    const delBtn = document.getElementById("eoptDelBtn");
    if (delBtn) delBtn.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆選擇權明細？")) return;
      await deleteRow("fin_transactions", "transactions", o.id);
      wAddModal.classList.remove("open");
      CV.renderAll(); CV.toast("已刪除選擇權明細");
    });
    wAddModal.classList.add("open");
  }

  // ---- Full Transaction / CD / Bond Editor Modal (Auto PnL = Sell - Buy + Dividend + CD Sync!) ----
  function openEditTxModal(tx, isNewPrefill = false) {
    if (tx && tx.tx_type === "option") {
      openEditOptionModal(tx, isNewPrefill);
      return;
    }
    const isNew = !tx || isNewPrefill;
    const o = Object.assign({
      tx_type: "us_stock", tx_date: CV.localToday(), sell_date: "", symbol: "", name: "",
      broker: "", currency: "USD", shares: 1, price: 0, sell_price: 0, amount: 0,
      realized_pnl: 0, dividend: 0, note: "", meta: {}
    }, tx || {});
    const m = o.meta || {};
    let pendingBondCouponLogs = Array.isArray(m.coupon_logs) ? m.coupon_logs.slice() : null;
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
      <details id="etxBondPanel" ${isNew ? "open" : ""} style="display:${o.tx_type === "bond" ? "block" : "none"};background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:7px 10px;margin-bottom:8px;">
        <summary style="font-size:11.5px;font-weight:800;color:var(--primary);cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span>🇺🇸 美債全價交割公式（到期 ${CV.esc(m.maturity_date || "未填")}・票面 ${m.coupon ? (Number(m.coupon) * 100).toFixed(3) + "%" : "—"}）</span>
          <span style="font-size:10.5px;opacity:0.8;">點擊展開／收合 ▾</span>
        </summary>
        <div style="margin-top:8px;padding-top:7px;border-top:1px dashed color-mix(in srgb,var(--primary) 25%,transparent);">
          <div class="small-muted" style="font-size:10.5px;margin-bottom:6px;">公式：淨價本金（面額 × 報價/100）＋ 買入前手息 ＋ 手續費</div>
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
      </details>
      <div id="etxCdPanel" style="display:${(o.tx_type === "twd_cd" || o.tx_type === "fx_cd") ? "block" : "none"};background:var(--primary-soft);border:1px solid color-mix(in srgb,var(--primary) 25%,transparent);border-radius:10px;padding:8px 10px;margin-bottom:8px;">
        <div style="font-size:11.5px;font-weight:800;color:var(--primary);margin-bottom:6px;">🏦 定存起迄與匯率設定</div>
        <div class="form-2">
          <div><label class="lbl">預定到期日</label><input id="etxCdMat" class="inp" type="date" value="${CV.esc(m.maturity_date || "")}" /></div>
          <div><label class="lbl">預估到期息（原幣）</label><input id="etxCdExpInt" class="inp" type="number" step="any" value="${Number(m.expected_interest) || 0}" /></div>
        </div>
        <div id="etxCdFxRow" class="form-2" style="display:${o.tx_type === "fx_cd" ? "grid" : "none"};margin-top:6px;">
          <div><label class="lbl">進場匯率</label><input id="etxCdFx" class="inp" type="number" step="0.0001" value="${Number(m.fx_rate) || (o.tx_type === "fx_cd" ? fxRate(o.currency) : 1)}" /></div>
          <div><label class="lbl">原台幣成本 (NT$)</label><input id="etxCdOrigTwd" class="inp" type="number" step="1" value="${Number(m.orig_cost_twd) || ""}" placeholder="留空＝本金×匯率" /></div>
        </div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span id="etxAmtLbl">${o.tx_type === "bond" ? "實際交割總成本（全價）" : "投入成本總額"}</span><button type="button" id="etxCalcAmtBtn" class="mini-btn" style="padding:0 5px;font-size:10px;">${o.tx_type === "bond" ? "=全價重算" : "=股×買價"}</button></label>
          <input id="etxAmt" class="inp" type="number" step="any" value="${o.amount}" />
        </div>
        <div><label class="lbl" id="etxSellPxLbl">${o.tx_type === "bond" ? "賣出淨價（每 $100，到期填 100）" : "賣出價／到期總金額"}</label><input id="etxSellPx" class="inp" type="number" step="any" value="${o.tx_type === "bond" && Number(o.sell_price) > 0 ? bondDisplayQuote(o.sell_price) : (o.sell_price || 0)}" /></div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
            <span>已配息／利息</span>
            <button type="button" id="etxBondSyncCpnBtn" class="mini-btn" style="display:${o.tx_type === "bond" ? "inline-flex" : "none"};padding:0 5px;font-size:10px;color:var(--gold);">🔄 依到期日補息</button>
          </label>
          <input id="etxDiv" class="inp" type="number" step="any" value="${o.dividend || 0}" />
        </div>
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;"><span>已實現損益（自動試算）</span><button type="button" id="etxRecalcBtn" class="mini-btn" style="padding:0 5px;font-size:10px;color:var(--primary);">🧮重算</button></label>
          <input id="etxPnl" class="inp" type="number" step="any" value="${o.realized_pnl || 0}" />
        </div>
      </div>
      <div id="etxBondCpnPreview" style="display:none;background:var(--gold-soft);border:1px solid color-mix(in srgb,var(--gold) 35%,transparent);border-radius:9px;padding:7px 9px;margin-bottom:8px;font-size:11px;line-height:1.45;"></div>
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
      <div id="etxSyncPosWrap" style="display:${POS_SYNC_TX_TYPES.has(o.tx_type) ? "block" : "none"};margin-bottom:8px;">
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;color:var(--primary);">
          <input type="checkbox" id="etxSyncPosChk" checked /> 同步建立／更新「投資部位」股數與市價
        </label>
      </div>
      <div class="row-btns">
        <button id="etxSaveBtn" type="button" class="primary-btn" style="flex:1;">💾 儲存明細</button>
        ${!isNew && !o.sell_date && (o.tx_type === "twd_cd" || o.tx_type === "fx_cd") ? `<button id="etxCdRollBtn" type="button" class="mini-btn" style="color:var(--primary);">🔄 一鍵轉期</button>` : ""}
        ${!isNew && !o.sell_date && Number(o.shares) > 0 && !["twd_cd", "fx_cd", "insurance"].includes(o.tx_type) ? `<button id="etxPartialBtn" type="button" class="mini-btn" style="color:var(--primary);">✂️ 部分平倉</button>` : ""}
        ${!isNew && isStockDivScheduleRow(o) ? `<button id="etxBatchDelDivBtn" type="button" class="mini-btn" style="color:var(--rose);">🗑️ 批次扣回刪除</button>` : ""}
        ${!isNew ? `<button id="etxDelBtn" type="button" class="mini-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
      </div>`;

    let userEditedAmt = !isNew && Number(o.amount) > 0 && Math.abs(Number(o.amount) - (o.tx_type === "bond" ? Number(o.shares) * bondQuoteFactor(o.price) + (Number(m.buy_accrued) || 0) + (Number(m.buy_fee) || 0) : Number(o.shares) * Number(o.price))) > 0.05;
    let userEditedPnl = false;

    function syncBondPanelVisibility() {
      const tp = document.getElementById("etxType").value;
      if (tp === "option") {
        openEditOptionModal(null, true);
        return;
      }
      const isBond = tp === "bond";
      const isCd = tp === "twd_cd" || tp === "fx_cd";
      const bp = document.getElementById("etxBondPanel");
      if (bp) bp.style.display = isBond ? "block" : "none";
      const cp = document.getElementById("etxCdPanel");
      if (cp) cp.style.display = isCd ? "block" : "none";
      const spw = document.getElementById("etxSyncPosWrap");
      if (spw) spw.style.display = POS_SYNC_TX_TYPES.has(tp) ? "block" : "none";
      const cfx = document.getElementById("etxCdFxRow");
      if (cfx) cfx.style.display = tp === "fx_cd" ? "grid" : "none";
      const bsc = document.getElementById("etxBondSyncCpnBtn");
      if (bsc) bsc.style.display = isBond ? "inline-flex" : "none";
      const sl = document.getElementById("etxSharesLbl"); if (sl) sl.textContent = isBond ? "面額 Face Value (USD)" : "股數／口數／面額";
      const pl = document.getElementById("etxPriceLbl"); if (pl) pl.textContent = isBond ? "成交淨價（每 $100 報價，例 98.41）" : "買入價／本金";
      const al = document.getElementById("etxAmtLbl"); if (al) al.textContent = isBond ? "實際交割總成本（全價）" : "投入成本總額";
      const sp = document.getElementById("etxSellPxLbl"); if (sp) sp.textContent = isBond ? "賣出淨價（每 $100，到期填 100）" : "賣出價／到期總金額";
      const cb = document.getElementById("etxCalcAmtBtn"); if (cb) cb.textContent = isBond ? "=全價重算" : "=股×買價";
    }
    const bondSyncCpnBtn = document.getElementById("etxBondSyncCpnBtn");
    if (bondSyncCpnBtn) bondSyncCpnBtn.addEventListener("click", () => {
      const face = parseFloat(document.getElementById("etxShares").value) || 0;
      const cpn = parseFloat(document.getElementById("etxBondCpn").value) || 0;
      const mat = document.getElementById("etxBondMat").value;
      const buyDt = document.getElementById("etxDate").value || "";
      const endDt = document.getElementById("etxSellDate").value || CV.localToday();
      if (face <= 0 || cpn <= 0 || !mat || !buyDt) {
        CV.toast("請先填妥「面額」、「買入日」、「到期日」與「票面利率」（可點開美債公式確認）");
        const bp = document.getElementById("etxBondPanel");
        if (bp) bp.open = true;
        return;
      }
      const sched = generateBondCouponSchedule(face, cpn, mat, buyDt, endDt);
      pendingBondCouponLogs = sched.logs;
      document.getElementById("etxDiv").value = sched.total;
      userEditedPnl = false;
      recalcTxForm(true);
      const pv = document.getElementById("etxBondCpnPreview");
      if (pv) {
        pv.style.display = "block";
        pv.innerHTML = sched.logs.length
          ? `✅ 依半年配息日（到期日 ${CV.esc(mat)} 回推・每次 $${CV.fmt(sched.perPay)}）共計 <b>${sched.logs.length} 次</b>，合計 <b>USD ${CV.fmt(sched.total)}</b>（儲存後將寫入日期明細並計入含息 XIRR）：<br/>` +
            sched.logs.map(x => `<span class="badge badge-gold" style="font-size:10px;margin:2px 3px 0 0;">${x.date} +$${CV.fmt(x.amount)}</span>`).join("")
          : `ℹ️ 持有期間（${CV.esc(buyDt)} ～ ${CV.esc(endDt)}）尚未遇到半年配息日，已配息為 USD 0（內含息仍會即時計算）。`;
      }
      CV.toast(sched.logs.length ? `已自動更新 ${sched.logs.length} 次配息共 USD ${CV.fmt(sched.total)} ✓` : "持有期間尚未達首個配息日（已配息 USD 0）");
    });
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
      const sym = document.getElementById("etxSym").value.trim();
      const dt1 = document.getElementById("etxDate").value || "1900-01-01";
      const dt2 = document.getElementById("etxSellDate").value || CV.localToday();
      const sh = parseFloat(document.getElementById("etxShares").value) || 0;
      const ccy = document.getElementById("etxCcy").value;
      if (!sym || sh <= 0 || !["us_stock", "us_etf", "rsu", "tw_stock"].includes(tp)) { box.innerHTML = ""; return; }
      const info = getLotDividendEvents({ tx_type: tp, symbol: sym, tx_date: dt1, sell_date: "", shares: sh, currency: ccy, dividend: 0 }, dt2);
      if (!info.events.length) { box.innerHTML = ""; return; }
      const taxLbl = info.netPct < 1 ? `稅後${Math.round(info.netPct * 100)}%` : "免預扣";
      const curDivVal = parseFloat(document.getElementById("etxDiv").value) || 0;
      if (curDivVal === 0 && info.total > 0) {
        document.getElementById("etxDiv").value = Number(info.total.toFixed(2));
      }
      box.innerHTML = `
        <details style="margin-top:4px;padding:6px 8px;background:var(--surface);border:1px solid var(--border);border-radius:8px;">
          <summary style="cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="color:var(--primary);font-weight:700;">💰 除息試算 (${taxLbl})：${info.events.length} 次共 ${ccy} ${CV.fmt(info.total)} <span style="font-size:10px;opacity:0.75;">▾明細</span></span>
            <button type="button" id="etxPullDivBtn" class="mini-btn" style="color:var(--primary);padding:2px 7px;font-size:10.5px;">➕ 帶入已配息並重算</button>
          </summary>
          <div style="margin-top:6px;padding-top:5px;border-top:1px dashed var(--border);font-size:11px;line-height:1.6;color:var(--muted);">
            ${info.events.map((ev, i) => `
              <div style="display:flex;justify-content:space-between;gap:6px;">
                <span>第 ${i + 1} 次 (${CV.esc(ev.date)})：<b>${ccy} ${ev.dps}/股</b> × ${sh}股${ev.netPct < 1 ? ` × ${Math.round(ev.netPct * 100)}%` : ""}</span>
                <b style="color:var(--ink);white-space:nowrap;">共 ${ccy} ${CV.fmt(ev.amount)}</b>
              </div>`).join("")}
          </div>
        </details>`;
      const pb = document.getElementById("etxPullDivBtn");
      if (pb) pb.addEventListener("click", e => {
        e.preventDefault(); e.stopPropagation();
        document.getElementById("etxDiv").value = Number(info.total.toFixed(2));
        userEditedPnl = false;
        recalcTxForm(true);
        CV.toast(`已帶入持有期間 ${info.events.length} 次配息 (${ccy} ${CV.fmt(info.total)}) 並重算損益 ✓`);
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
      if (el) el.addEventListener("input", () => { recalcTxForm(false); if (id === "etxShares") refreshDivLookup(); });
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
      const rawSym = document.getElementById("etxSym").value.trim();
      const dt = document.getElementById("etxDate").value || CV.localToday();
      if (!rawSym) { CV.toast("請輸入代號"); return; }
      const tp = document.getElementById("etxType").value;
      const sym = AUTO_RECONCILE_TX_TYPES.has(tp) && /^[A-Za-z0-9.:&_ -]+$/.test(rawSym) ? rawSym.toUpperCase() : rawSym;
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
        if (Array.isArray(pendingBondCouponLogs)) newMeta.coupon_logs = pendingBondCouponLogs;
      } else if (tp === "twd_cd" || tp === "fx_cd") {
        if (rateVal > 0) newMeta.rate = rateVal;
        newMeta.start_date = dt;
        const cdMatEl = document.getElementById("etxCdMat");
        const cdExpEl = document.getElementById("etxCdExpInt");
        if (cdMatEl && cdMatEl.value) newMeta.maturity_date = cdMatEl.value;
        if (cdExpEl) newMeta.expected_interest = Math.max(0, parseFloat(cdExpEl.value) || 0);
        if (tp === "fx_cd") {
          const cdFxEl = document.getElementById("etxCdFx");
          const cdOrigEl = document.getElementById("etxCdOrigTwd");
          const fxv = cdFxEl ? (parseFloat(cdFxEl.value) || 0) : 0;
          if (fxv > 0) newMeta.fx_rate = fxv;
          const otv = cdOrigEl ? (parseFloat(cdOrigEl.value) || 0) : 0;
          newMeta.orig_cost_twd = otv > 0 ? Math.round(otv) : (fxv > 0 ? Math.round(amt * fxv) : (newMeta.orig_cost_twd || 0));
        }
      } else if (rateVal > 0) {
        newMeta.rate = rateVal;
      }
      const finalAmt = parseFloat(document.getElementById("etxAmt").value) || (tp === "bond" ? sh * bondQuoteFactor(pr) + (newMeta.buy_accrued || 0) + (newMeta.buy_fee || 0) : sh * pr);
      const prevSnapshot = isNew ? null : Object.assign({}, o);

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

      // Sync fin_positions (auto-create new stock/ETF/RSU/futures/bond holding or delta-update shares + avg_cost) & fetch live quote!
      let posSyncMsg = "";
      let quoteSyncPos = null;
      const syncPosChk = document.getElementById("etxSyncPosChk");
      const shouldSyncPos = POS_SYNC_TX_TYPES.has(tp) && (!syncPosChk || syncPosChk.checked);
      if (shouldSyncPos || (prevSnapshot && POS_SYNC_TX_TYPES.has(prevSnapshot.tx_type) && (!syncPosChk || syncPosChk.checked))) {
        const syncRes = await syncPositionFromTxChange(prevSnapshot, row);
        if (syncRes.action === "created") {
          posSyncMsg = "，並已自動建立「投資部位」與抓取市價";
          quoteSyncPos = syncRes.pos;
        } else if (syncRes.action === "updated") {
          posSyncMsg = "，並已同步更新「投資部位」股數";
          if (syncRes.needQuote) quoteSyncPos = syncRes.pos;
        }
      }

      // 2-Way Sync: When a TWD/FX CD is closed (sell_date set), auto-remove matching active CD from fin_accounts; if open, sync changes!
      let cdRemovedMsg = "";
      if (tp === "twd_cd" || tp === "fx_cd") {
        const matchAcct = findMatchingCdAccountForTx(row);
        if (sd) {
          if (matchAcct) {
            await deleteRow("fin_accounts", "accounts", matchAcct.id);
            cdRemovedMsg = "，並已自動從「現金負債」移除該筆定存";
          }
        } else if (matchAcct) {
          const am = Object.assign({}, matchAcct.meta || {}, {
            start_date: dt,
            maturity_date: newMeta.maturity_date || (matchAcct.meta && matchAcct.meta.maturity_date) || "",
            expected_interest: newMeta.expected_interest || 0,
            tx_dedup_key: row.dedup_key
          });
          if (tp === "fx_cd") {
            if (newMeta.fx_rate) am.fx_rate = newMeta.fx_rate;
            if (newMeta.orig_cost_twd) am.orig_cost_twd = newMeta.orig_cost_twd;
          }
          await upsertRow("fin_accounts", "accounts", Object.assign({}, matchAcct, {
            name: row.name,
            institution: row.broker || matchAcct.institution,
            balance: row.amount,
            rate: rateVal || matchAcct.rate || 0,
            meta: am
          }));
        }
      }

      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast((isNew ? "已新增明細" : "已更新明細與 IRR") + posSyncMsg + cdRemovedMsg + " ✓");
      if (quoteSyncPos) {
        fetchLiveQuotesForPositions([quoteSyncPos], { silent: false });
      }
    });

    const cdRollBtn = document.getElementById("etxCdRollBtn");
    if (cdRollBtn) cdRollBtn.addEventListener("click", () => openRollCdModal({ tx: o, fromTxModal: true }));

    const partBtn = document.getElementById("etxPartialBtn");
    if (partBtn) partBtn.addEventListener("click", () => openPartialCloseModal(o));

    const batchDelDivBtn = document.getElementById("etxBatchDelDivBtn");
    if (batchDelDivBtn) batchDelDivBtn.addEventListener("click", () => {
      openBatchDivModal(o.symbol, "delete", String(o.tx_date || "").slice(0, 10));
    });

    const delBtn = document.getElementById("etxDelBtn");
    if (delBtn) delBtn.addEventListener("click", async () => {
      const canDeductPos = POS_SYNC_TX_TYPES.has(o.tx_type) && isTxOpen(o) && Number(o.shares || 0) > 0 && !!findPositionForTx(o);
      const unitLbl = o.tx_type === "tw_futures" ? "口" : (o.tx_type === "bond" ? "面額" : "股");
      const msg = isStockDivScheduleRow(o)
        ? "確定僅刪除此筆配息排程紀錄？\n（提示：若要同步扣回各筆持股明細已分攤的配息，請改點「批次扣回刪除」）"
        : (canDeductPos
          ? `確定刪除此筆交易明細？\n（將同步扣除「投資部位」中 ${o.symbol} ${o.shares} ${unitLbl}）`
          : "確定刪除此筆交易明細？");
      if (!confirm(msg)) return;
      const syncPosChk = document.getElementById("etxSyncPosChk");
      const prevSnapshot = Object.assign({}, o);
      await deleteRow("fin_transactions", "transactions", o.id);
      let delPosMsg = "";
      if (canDeductPos && (!syncPosChk || syncPosChk.checked)) {
        const res = await syncPositionFromTxChange(prevSnapshot, null);
        if (res.action === "updated") delPosMsg = "，並已同步扣除持股股數";
      }
      wAddModal.classList.remove("open");
      CV.renderAll(); CV.toast("已刪除明細" + delPosMsg);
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

  // ---- Batch Dividend Distribution Modal (Ex-Date Eligibility Filter + 30% US Tax + Schedule Sync!) ----
  function getEligibleLotsForDiv(lots, divDate) {
    const dt = String(divDate || "").slice(0, 10);
    const eligible = [];
    const excluded = [];
    (lots || []).forEach(lot => {
      const buyDt = String(lot.tx_date || "").slice(0, 10);
      const sellDt = String(lot.sell_date || "").slice(0, 10);
      // Must be held strictly BEFORE ex-dividend date (buy_date < divDate) and not sold before divDate!
      if (buyDt && dt && buyDt < dt && (!sellDt || sellDt >= dt)) {
        eligible.push(lot);
      } else {
        excluded.push(lot);
      }
    });
    return { eligible, excluded };
  }

  // ---- Batch Dividend Delete Helpers (Cleanly Reverts Schedule Rows + Lot dividend & div_logs) ----
  const STOCK_DIV_TYPES = ["us_stock", "us_etf", "rsu", "tw_stock"];

  function isStockDivScheduleRow(d) {
    return !!(
      d &&
      d.tx_type === "dividend" &&
      d.symbol &&
      d.symbol !== "US-BOND" &&
      !(d.meta && d.meta.bond_tx_id) &&
      (Number(d.shares) || 1) === 1 &&
      d.tx_date
    );
  }

  function computeLotDivRevert(lot, divDate, todayStr) {
    const dt = String(divDate || "").slice(0, 10);
    const today = String(todayStr || CV.localToday()).slice(0, 10);
    const open = isTxOpen(lot);
    const endDt = open ? today : (String(lot.sell_date || lot.tx_date || today).slice(0, 10));
    const oldDiv = Number(lot.dividend) || 0;
    const oldLogs = Array.isArray(lot.meta && lot.meta.div_logs) ? lot.meta.div_logs : [];
    const matchedLogs = oldLogs.filter(x => String(x && x.date || "").slice(0, 10) === dt);
    const hasLog = matchedLogs.length > 0;
    const removedLogAmt = Number(matchedLogs.reduce((s, x) => s + (Number(x && x.amount) || 0), 0).toFixed(2));

    const beforeInfo = getLotDividendEvents(lot, endDt);
    const beforeSchedSum = Number(beforeInfo.events.reduce((s, e) => s + (Number(e.amount) || 0), 0).toFixed(2));
    const beforeEventAmt = Number(beforeInfo.events.filter(e => e.date === dt).reduce((s, e) => s + (Number(e.amount) || 0), 0).toFixed(2));
    const afterSchedSum = Number(beforeInfo.events.filter(e => e.date !== dt).reduce((s, e) => s + (Number(e.amount) || 0), 0).toFixed(2));
    const affected = hasLog || beforeEventAmt > 0;

    let newDiv = oldDiv;
    if (affected) {
      if (oldDiv <= 0) {
        newDiv = 0;
      } else if (open && beforeSchedSum > 0 && Math.abs(oldDiv - beforeSchedSum) <= 0.05) {
        // Lot stored dividend matched schedule sum exactly (no extra manual remainder) -> exact remaining schedules sum
        newDiv = afterSchedSum;
      } else if (!open && !hasLog && beforeSchedSum > 0 && Math.abs(oldDiv - beforeSchedSum) <= 0.05) {
        newDiv = afterSchedSum;
      } else {
        // Preserve any unrelated historical manual dividend or custom-tax remainder
        const deduct = (hasLog && removedLogAmt > 0) ? removedLogAmt : beforeEventAmt;
        newDiv = Math.max(0, Number((oldDiv - deduct).toFixed(2)));
        if (afterSchedSum === 0 && newDiv < 0.02) newDiv = 0;
      }
    }

    const actualDivDelta = Number(Math.max(0, oldDiv - newDiv).toFixed(2));
    const effBefore = Number(beforeInfo.total || 0);
    const effAfter = open
      ? Math.max(newDiv, afterSchedSum)
      : (newDiv > 0 ? newDiv : afterSchedSum);
    const effDelta = Number(Math.max(0, effBefore - effAfter).toFixed(2));
    const willUpdateLot = hasLog || Math.abs(newDiv - oldDiv) >= 0.005;

    return {
      lot,
      affected,
      hasLog,
      removedLogAmt,
      beforeEventAmt,
      oldDiv,
      newDiv,
      actualDivDelta,
      effBefore,
      effAfter,
      effDelta,
      willUpdateLot
    };
  }

  function collectBatchDivEvents(filterSymKey) {
    const today = CV.localToday();
    const lotsByKey = new Map();
    const symMetaByKey = new Map();

    W.transactions.forEach(tx => {
      if (!STOCK_DIV_TYPES.includes(tx.tx_type) || !(Number(tx.shares) > 0)) return;
      const k = divSymKey(tx.symbol);
      if (!k) return;
      if (!lotsByKey.has(k)) lotsByKey.set(k, []);
      lotsByKey.get(k).push(tx);
      if (!symMetaByKey.has(k)) {
        symMetaByKey.set(k, {
          sym: normSym(tx.symbol) || tx.symbol,
          currency: tx.currency || (tx.tx_type === "tw_stock" ? "TWD" : "USD"),
          tx_type: tx.tx_type
        });
      }
    });

    const eventMap = new Map();
    function ensureEvt(symKey, dt, fallbackSym, fallbackCcy) {
      const key = `${symKey}|${dt}`;
      if (!eventMap.has(key)) {
        const meta = symMetaByKey.get(symKey);
        eventMap.set(key, {
          key,
          symKey,
          sym: (meta && meta.sym) || normSym(fallbackSym) || fallbackSym || symKey,
          currency: (meta && meta.currency) || fallbackCcy || "USD",
          date: dt,
          dps: 0,
          netPct: null,
          schedRows: [],
          logCount: 0
        });
      }
      return eventMap.get(key);
    }

    // 1) Collect all stock/ETF per-share dividend schedule rows
    W.transactions.forEach(d => {
      if (!isStockDivScheduleRow(d)) return;
      const symKey = divSymKey(d.symbol);
      const dt = String(d.tx_date || "").slice(0, 10);
      if (!symKey || !dt) return;
      if (filterSymKey && filterSymKey !== "all" && symKey !== filterSymKey) return;
      const ev = ensureEvt(symKey, dt, d.symbol, d.currency || "USD");
      ev.schedRows.push(d);
      const dps = Number(d.price) || Number(d.dividend) || Number(d.amount) || 0;
      if (dps > 0) ev.dps = dps;
      if (d.meta && Number(d.meta.net_pct) > 0) ev.netPct = Number(d.meta.net_pct);
    });

    // 2) Collect any div_logs on lots (also surfaces orphaned logs if schedule row was previously deleted!)
    lotsByKey.forEach((lots, symKey) => {
      if (filterSymKey && filterSymKey !== "all" && symKey !== filterSymKey) return;
      lots.forEach(lot => {
        const logs = Array.isArray(lot.meta && lot.meta.div_logs) ? lot.meta.div_logs : [];
        logs.forEach(lg => {
          const dt = String(lg && lg.date || "").slice(0, 10);
          if (!dt) return;
          const ev = ensureEvt(symKey, dt, lot.symbol, lot.currency || "USD");
          ev.logCount += 1;
          if (!ev.dps && Number(lg.dps) > 0) ev.dps = Number(lg.dps);
          if (ev.netPct == null && Number(lg.net_pct) > 0) ev.netPct = Number(lg.net_pct);
        });
      });
    });

    // 3) Compute affected lots & impact preview for each event
    const events = [];
    eventMap.forEach(ev => {
      const lots = lotsByKey.get(ev.symKey) || [];
      const sampleLot = lots[0] || null;
      if (ev.netPct == null) {
        ev.netPct = sampleLot ? Math.round(getDivTaxFactor(sampleLot) * 100) : (ev.currency === "TWD" ? 100 : 70);
      }
      const affectedLots = [];
      let totalShares = 0;
      let totalDeduct = 0;
      let totalEffDelta = 0;
      lots.forEach(lot => {
        const rev = computeLotDivRevert(lot, ev.date, today);
        if (rev.affected) {
          affectedLots.push(rev);
          totalShares += Number(lot.shares || 0);
          totalDeduct += rev.actualDivDelta;
          totalEffDelta += rev.effDelta;
        }
      });
      affectedLots.sort((a, b) => String(b.lot.tx_date || "").localeCompare(String(a.lot.tx_date || "")));
      ev.affectedLots = affectedLots;
      ev.totalShares = Number(totalShares.toFixed(4));
      ev.totalDeduct = Number(totalDeduct.toFixed(2));
      ev.totalEffDelta = Number(totalEffDelta.toFixed(2));
      ev.orphanLogsOnly = ev.schedRows.length === 0 && affectedLots.some(x => x.hasLog);
      events.push(ev);
    });

    events.sort((a, b) => b.date.localeCompare(a.date) || a.sym.localeCompare(b.sym));
    return events;
  }

  async function executeBatchDeleteDividends(eventKeys) {
    const keys = Array.from(new Set((eventKeys || []).filter(Boolean)));
    if (!keys.length) return { deletedEventsCount: 0, deletedSchedCount: 0, revertedLotCount: 0, totalDeductByCcy: {} };
    const today = CV.localToday();
    const deleteIds = [];
    const dirtyLotMap = new Map();
    const totalDeductByCcy = {};
    let deletedEventsCount = 0;

    for (const key of keys) {
      const sep = key.indexOf("|");
      if (sep <= 0) continue;
      const symKey = key.slice(0, sep);
      const dt = key.slice(sep + 1, sep + 11);
      if (!symKey || !dt) continue;

      // 1) Snapshot matching schedule rows and compute lot reverts BEFORE deleting schedules
      const matchedScheds = W.transactions.filter(d =>
        isStockDivScheduleRow(d) &&
        divSymKey(d.symbol) === symKey &&
        String(d.tx_date || "").slice(0, 10) === dt
      );
      const symLots = W.transactions.filter(tx =>
        STOCK_DIV_TYPES.includes(tx.tx_type) &&
        Number(tx.shares) > 0 &&
        divSymKey(tx.symbol) === symKey
      );
      const reverts = symLots
        .map(lot => computeLotDivRevert(lot, dt, today))
        .filter(rev => rev.affected);

      if (!matchedScheds.length && !reverts.some(r => r.willUpdateLot)) continue;
      deletedEventsCount += 1;

      // 2) Remove schedule rows locally first so subsequent selected events compute against updated schedules
      if (matchedScheds.length) {
        const delSet = new Set(matchedScheds.map(d => d.id));
        matchedScheds.forEach(d => deleteIds.push(d.id));
        W.transactions = W.transactions.filter(tx => !delSet.has(tx.id));
      }

      // 3) Revert lot.dividend and strip dt from lot.meta.div_logs
      for (const rev of reverts) {
        const ccy = rev.lot.currency || "USD";
        const deltaShown = rev.effDelta > 0 ? rev.effDelta : rev.actualDivDelta;
        if (deltaShown > 0) {
          totalDeductByCcy[ccy] = Number(((totalDeductByCcy[ccy] || 0) + deltaShown).toFixed(2));
        }
        if (!rev.willUpdateLot) continue;
        const oldMeta = Object.assign({}, rev.lot.meta || {});
        if (Array.isArray(oldMeta.div_logs)) {
          const nextLogs = oldMeta.div_logs.filter(x => String(x && x.date || "").slice(0, 10) !== dt);
          if (nextLogs.length) oldMeta.div_logs = nextLogs;
          else delete oldMeta.div_logs;
        }
        const updated = Object.assign({}, rev.lot, {
          dividend: rev.newDiv,
          meta: oldMeta
        });
        await upsertRow("fin_transactions", "transactions", updated, undefined, { skipSave: true, localOnly: true });
        dirtyLotMap.set(updated.id, updated);
      }
    }

    saveW();

    // 4) Sync deletions & updated lots to Supabase in bulk
    if (CV.isCloud()) {
      const sb = CV.getSb();
      const uniqueDelIds = Array.from(new Set(deleteIds));
      for (let i = 0; i < uniqueDelIds.length; i += 200) {
        const part = uniqueDelIds.slice(i, i + 200);
        const { error } = await sb.from("fin_transactions").delete().in("id", part);
        if (error) throw error;
      }
      const dirtyLots = Array.from(dirtyLotMap.values());
      if (dirtyLots.length) {
        await batchUpsert("fin_transactions", dirtyLots);
      }
    }

    return {
      deletedEventsCount,
      deletedSchedCount: new Set(deleteIds).size,
      revertedLotCount: dirtyLotMap.size,
      totalDeductByCcy
    };
  }

  function openBatchDivModal(defaultSym, initialMode, preselectDate) {
    // Gather all symbols that have stock/ETF/RSU lots (open OR closed, filtered dynamically by ex-div date!)
    const stockTxs = W.transactions.filter(tx => STOCK_DIV_TYPES.includes(tx.tx_type) && Number(tx.shares) > 0);
    const symMap = new Map();
    stockTxs.forEach(tx => {
      const ns = normSym(tx.symbol);
      if (!ns) return;
      if (!symMap.has(ns)) symMap.set(ns, { sym: ns, name: tx.name || ns, currency: tx.currency || "USD", tx_type: tx.tx_type, lots: [] });
      symMap.get(ns).lots.push(tx);
    });
    const syms = Array.from(symMap.values())
      .filter(s => s.lots.some(isTxOpen))
      .sort((a, b) => a.sym.localeCompare(b.sym));
    const initEvents = collectBatchDivEvents("all");
    if (!syms.length && !initEvents.length) {
      CV.toast("目前沒有持有中的股票／ETF 明細或可刪除的配息紀錄");
      return;
    }

    let mode = initialMode === "delete" ? "delete" : (syms.length ? "add" : "delete");
    const initSym = (defaultSym && symMap.has(normSym(defaultSym))) ? normSym(defaultSym) : (syms[0] ? syms[0].sym : "");
    const defaultSymKey = defaultSym ? divSymKey(defaultSym) : "";
    let delFilterSym = (defaultSymKey && initEvents.some(e => e.symKey === defaultSymKey)) ? defaultSymKey : "all";
    const selectedKeys = new Set();
    if (defaultSymKey && preselectDate) {
      const preKey = `${defaultSymKey}|${String(preselectDate).slice(0, 10)}`;
      if (initEvents.some(e => e.key === preKey)) selectedKeys.add(preKey);
    }

    document.getElementById("waTitle").textContent = "💵 批次配息管理（分攤／批次刪除）";
    document.getElementById("waBody").innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px;background:var(--surface-soft);padding:4px;border-radius:10px;border:1px solid var(--border);">
        <button id="bdTabAdd" type="button" class="mini-btn" style="padding:7px 8px;font-size:12px;font-weight:800;border-radius:8px;">➕ 新增批次配息</button>
        <button id="bdTabDel" type="button" class="mini-btn" style="padding:7px 8px;font-size:12px;font-weight:800;border-radius:8px;">🗑️ 批次刪除配息 <span id="bdDelCntBadge">(${initEvents.length})</span></button>
      </div>
      <div id="bdAddPane">
        ${syms.length ? `
          <div class="form-2">
            <div>
              <label class="lbl">配息標的 *</label>
              <select id="bdSym" class="sel">
                ${syms.map(s => `<option value="${CV.esc(s.sym)}" ${s.sym === initSym ? "selected" : ""}>${CV.esc(s.sym)}</option>`).join("")}
              </select>
            </div>
            <div><label class="lbl">除息／配息日期 *</label><input id="bdDate" class="inp" type="date" value="${CV.localToday()}" /></div>
          </div>
          <div class="form-2">
            <div><label class="lbl">每股配息（稅前 DPS）*</label><input id="bdDps" class="inp" type="number" step="any" placeholder="例：0.22" /></div>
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
          <div id="bdPreviewBox" style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 11px;font-size:11.5px;max-height:230px;overflow-y:auto;margin-bottom:10px;"></div>
          <button id="bdCommitBtn" type="button" class="primary-btn">✅ 一鍵套用到符合資格的持有明細</button>
        ` : `<div class="small-muted" style="padding:14px;text-align:center;">目前沒有持有中的股票／ETF 明細可供新增批次配息，可切換至「批次刪除配息」清理歷史誤記紀錄。</div>`}
      </div>
      <div id="bdDelPane" style="display:none;">
        <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
          <select id="bdDelSymSel" class="sel" style="flex:1;min-width:130px;padding:6px 8px;font-size:12px;"></select>
          <button id="bdDelSelectAllBtn" type="button" class="mini-btn" style="padding:6px 9px;font-size:11.5px;">☑️ 全選</button>
        </div>
        <div class="small-muted" style="margin-bottom:7px;font-size:11px;">
          勾選刪除將同步移除排程並扣回受影響明細的配息。
        </div>
        <div id="bdDelList" style="max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:7px;margin-bottom:10px;"></div>
        <div id="bdDelSummary" class="small-muted" style="margin-bottom:7px;font-size:11.5px;font-weight:700;"></div>
        <button id="bdDelCommitBtn" type="button" class="primary-btn" style="background:var(--rose);border-color:var(--rose);" disabled>🗑️ 批次刪除已選配息</button>
      </div>
    `;

    function formatCcyTotals(map) {
      const parts = Object.entries(map || {})
        .filter(([, v]) => Math.abs(Number(v)) >= 0.005)
        .map(([ccy, v]) => `-${ccy} ${CV.fmt(v)}`);
      return parts.join(" / ");
    }

    function applyTabUI() {
      const addBtn = document.getElementById("bdTabAdd");
      const delBtn = document.getElementById("bdTabDel");
      const addPane = document.getElementById("bdAddPane");
      const delPane = document.getElementById("bdDelPane");
      const isAdd = mode === "add";
      addPane.style.display = isAdd ? "block" : "none";
      delPane.style.display = isAdd ? "none" : "block";
      addBtn.style.background = isAdd ? "var(--primary)" : "transparent";
      addBtn.style.color = isAdd ? "#fff" : "var(--ink)";
      delBtn.style.background = !isAdd ? "var(--rose)" : "transparent";
      delBtn.style.color = !isAdd ? "#fff" : "var(--ink)";
      if (!isAdd) renderDeletePane();
    }

    function renderDeletePane() {
      const allEvs = collectBatchDivEvents("all");
      const badge = document.getElementById("bdDelCntBadge");
      if (badge) badge.textContent = `(${allEvs.length})`;

      // Build symbol filter options from available dividend events
      const symOptsMap = new Map();
      allEvs.forEach(e => {
        if (!symOptsMap.has(e.symKey)) symOptsMap.set(e.symKey, { symKey: e.symKey, sym: e.sym, cnt: 0 });
        symOptsMap.get(e.symKey).cnt += 1;
      });
      if (delFilterSym !== "all" && !symOptsMap.has(delFilterSym)) delFilterSym = "all";
      const symOpts = Array.from(symOptsMap.values()).sort((a, b) => a.sym.localeCompare(b.sym));
      const selEl = document.getElementById("bdDelSymSel");
      selEl.innerHTML = `<option value="all" ${delFilterSym === "all" ? "selected" : ""}>🎯 全部標的 (${allEvs.length} 筆配息)</option>` +
        symOpts.map(o => `<option value="${CV.esc(o.symKey)}" ${delFilterSym === o.symKey ? "selected" : ""}>${CV.esc(o.sym)} (${o.cnt} 筆)</option>`).join("");

      const visibleEvs = delFilterSym === "all" ? allEvs : allEvs.filter(e => e.symKey === delFilterSym);
      // Prune stale selections
      const validKeys = new Set(allEvs.map(e => e.key));
      Array.from(selectedKeys).forEach(k => { if (!validKeys.has(k)) selectedKeys.delete(k); });

      const listEl = document.getElementById("bdDelList");
      const sumEl = document.getElementById("bdDelSummary");
      const commitBtn = document.getElementById("bdDelCommitBtn");
      const selAllBtn = document.getElementById("bdDelSelectAllBtn");

      if (!visibleEvs.length) {
        listEl.innerHTML = `<div class="small-muted" style="padding:18px 10px;text-align:center;background:var(--surface-soft);border-radius:10px;border:1px solid var(--border);">目前沒有可刪除的股票／ETF 配息紀錄。</div>`;
        sumEl.textContent = "";
        commitBtn.disabled = true;
        commitBtn.textContent = "🗑️ 批次刪除已選配息";
        if (selAllBtn) selAllBtn.disabled = true;
        return;
      }
      if (selAllBtn) selAllBtn.disabled = false;

      const allVisChecked = visibleEvs.every(e => selectedKeys.has(e.key));
      if (selAllBtn) selAllBtn.textContent = allVisChecked ? "☐ 取消全選" : "☑️ 全選";

      listEl.innerHTML = visibleEvs.map(ev => {
        const checked = selectedKeys.has(ev.key);
        const impactAmt = ev.totalEffDelta > 0 ? ev.totalEffDelta : ev.totalDeduct;
        const srcTag = ev.orphanLogsOnly
          ? `<span class="badge" style="background:var(--gold-soft);color:var(--ink);font-size:10px;">僅殘留明細紀錄</span>`
          : (ev.logCount > 0
            ? `<span class="badge badge-gold" style="font-size:10px;">批次配息</span>`
            : `<span class="badge" style="background:var(--surface-soft);color:var(--muted);font-size:10px;border:1px solid var(--border);">除息排程</span>`);
        const dpsTxt = ev.dps > 0 ? `${ev.currency === "TWD" ? "NT$" : "$"}${ev.dps}/股` : "配息紀錄";
        const impactLine = ev.affectedLots.length
          ? `影響 <b>${ev.affectedLots.length}</b> 筆明細（共 <b>${CV.fmt(ev.totalShares)} 股</b>）・預計扣回 <b style="color:var(--rose);">-${ev.currency} ${CV.fmt(impactAmt)}</b>`
          : `未對應到持股明細（將僅刪除此筆除息排程紀錄）`;
        const lotDetailHtml = ev.affectedLots.length ? `
          <details style="margin-top:5px;">
            <summary style="cursor:pointer;font-size:11px;color:var(--primary);font-weight:700;user-select:none;">查看受影響的 ${ev.affectedLots.length} 筆持股明細</summary>
            <div style="margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);display:flex;flex-direction:column;gap:2px;">
              ${ev.affectedLots.map(r => {
                const l = r.lot;
                const dVal = r.effDelta > 0 ? r.effDelta : r.actualDivDelta;
                return `<div class="tl-row" style="padding:2px 0;font-size:11px;">
                  <span>${CV.esc(l.tx_date)}${l.tx_type === "rsu" ? " [RSU]" : ""}${l.sell_date ? " [已平倉]" : ""}・${CV.fmt(l.shares)}股${l.broker ? ` (${CV.esc(l.broker)})` : ""}</span>
                  <span style="white-space:nowrap;">
                    <span class="small-muted">${CV.fmt(r.effBefore)}→${CV.fmt(r.effAfter)}</span>
                    <b style="color:var(--rose);margin-left:4px;">-${ev.currency} ${dVal.toFixed(2)}</b>
                  </span>
                </div>`;
              }).join("")}
            </div>
          </details>` : "";

        return `
          <div class="bd-del-item" style="background:${checked ? "rgba(225,29,72,.07)" : "var(--surface-soft)"};border:1px solid ${checked ? "var(--rose)" : "var(--border)"};border-radius:10px;padding:8px 10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;flex:1;min-width:0;">
                <input type="checkbox" data-bdel-chk="${CV.esc(ev.key)}" ${checked ? "checked" : ""} style="width:16px;height:16px;accent-color:var(--rose);flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <b style="font-size:12.5px;">${CV.esc(ev.sym)}</b>
                    <span style="font-size:12px;font-weight:700;color:var(--ink);">${CV.esc(ev.date)}</span>
                    <span style="font-size:11.5px;color:var(--gold);font-weight:700;">${CV.esc(dpsTxt)}</span>
                    <span class="small-muted" style="font-size:10.5px;">稅後${ev.netPct}%</span>
                    ${srcTag}
                  </div>
                </div>
              </label>
              <button type="button" class="mini-btn" data-bdel-one="${CV.esc(ev.key)}" style="color:var(--rose);padding:4px 7px;font-size:11px;flex-shrink:0;">🗑️ 刪除</button>
            </div>
            <div style="font-size:11px;margin-top:4px;padding-left:23px;color:var(--muted);">${impactLine}</div>
            <div style="padding-left:23px;">${lotDetailHtml}</div>
          </div>`;
      }).join("");

      function updateDelSelectionSummary() {
        const picked = allEvs.filter(e => selectedKeys.has(e.key));
        if (!picked.length) {
          sumEl.innerHTML = `<span class="small-muted">請勾選要刪除的配息紀錄，或直接點右側「🗑️ 刪除」單筆移除。</span>`;
          commitBtn.disabled = true;
          commitBtn.textContent = "🗑️ 批次刪除已選配息";
          return;
        }
        const schedCnt = picked.reduce((s, e) => s + e.schedRows.length, 0);
        const lotIdSet = new Set();
        const ccyMap = {};
        picked.forEach(e => {
          e.affectedLots.forEach(r => lotIdSet.add(r.lot.id));
          const amt = e.totalEffDelta > 0 ? e.totalEffDelta : e.totalDeduct;
          if (amt > 0) ccyMap[e.currency] = Number(((ccyMap[e.currency] || 0) + amt).toFixed(2));
        });
        const ccyTxt = formatCcyTotals(ccyMap);
        sumEl.innerHTML = `<span style="color:var(--rose);">已選 ${picked.length} 筆配息事件（${schedCnt} 筆排程、${lotIdSet.size} 筆持股明細${ccyTxt ? `，預計扣回 ${ccyTxt}` : ""}）</span>`;
        commitBtn.disabled = false;
        commitBtn.textContent = `🗑️ 批次刪除已選配息（${picked.length} 筆）`;
      }

      async function confirmAndDeleteEvents(keysToDel, triggerBtn) {
        const targets = allEvs.filter(e => keysToDel.includes(e.key));
        if (!targets.length) return;
        const previewLines = targets.slice(0, 6).map(e => {
          const amt = e.totalEffDelta > 0 ? e.totalEffDelta : e.totalDeduct;
          return `• ${e.sym} ${e.date}（${e.dps > 0 ? `$${e.dps}/股，` : ""}影響 ${e.affectedLots.length} 筆明細${amt > 0 ? `，扣回 -${e.currency} ${CV.fmt(amt)}` : ""}）`;
        }).join("\n") + (targets.length > 6 ? `\n…等共 ${targets.length} 筆配息事件` : "");
        if (!confirm(`確定批次刪除以下配息紀錄，並同步扣回受影響持股明細的已配息金額？\n\n${previewLines}\n\n（此動作會同步更新雲端資料，其他正常配息不受影響）`)) return;

        const prevText = triggerBtn ? triggerBtn.textContent : "";
        if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = "⏳ 刪除中..."; }
        try {
          const res = await executeBatchDeleteDividends(keysToDel);
          keysToDel.forEach(k => selectedKeys.delete(k));
          CV.renderAll();
          renderDeletePane();
          const ccyTxt = formatCcyTotals(res.totalDeductByCcy);
          CV.toast(`已批次刪除 ${res.deletedEventsCount} 筆配息（移除 ${res.deletedSchedCount} 筆排程、扣回 ${res.revertedLotCount} 筆明細${ccyTxt ? `，${ccyTxt}` : ""}） ✓`);
        } catch (err) {
          console.error("Batch delete dividend failed:", err);
          CV.toast(`⚠️ 批次刪除失敗：${err && err.message ? err.message : err}`);
          if (triggerBtn) { triggerBtn.disabled = false; triggerBtn.textContent = prevText; }
        }
      }

      listEl.querySelectorAll("[data-bdel-chk]").forEach(chk => {
        chk.addEventListener("change", () => {
          const k = chk.dataset.bdelChk;
          if (chk.checked) selectedKeys.add(k);
          else selectedKeys.delete(k);
          const card = chk.closest(".bd-del-item");
          if (card) {
            card.style.background = chk.checked ? "rgba(225,29,72,.07)" : "var(--surface-soft)";
            card.style.borderColor = chk.checked ? "var(--rose)" : "var(--border)";
          }
          if (selAllBtn) selAllBtn.textContent = visibleEvs.every(e => selectedKeys.has(e.key)) ? "☐ 取消全選" : "☑️ 全選";
          updateDelSelectionSummary();
        });
      });

      listEl.querySelectorAll("[data-bdel-one]").forEach(btn => {
        btn.addEventListener("click", () => confirmAndDeleteEvents([btn.dataset.bdelOne], btn));
      });

      selEl.onchange = () => {
        delFilterSym = selEl.value;
        renderDeletePane();
      };
      if (selAllBtn) {
        selAllBtn.onclick = () => {
          const shouldSelect = !visibleEvs.every(e => selectedKeys.has(e.key));
          visibleEvs.forEach(e => {
            if (shouldSelect) selectedKeys.add(e.key);
            else selectedKeys.delete(e.key);
          });
          renderDeletePane();
        };
      }
      commitBtn.onclick = () => confirmAndDeleteEvents(Array.from(selectedKeys), commitBtn);
      updateDelSelectionSummary();
    }

    document.getElementById("bdTabAdd").addEventListener("click", () => { mode = "add"; applyTabUI(); });
    document.getElementById("bdTabDel").addEventListener("click", () => { mode = "delete"; applyTabUI(); });

    if (syms.length) {
      function syncDefaultTaxBySym() {
        const info = symMap.get(document.getElementById("bdSym").value);
        if (!info) return;
        const pctEl = document.getElementById("bdNetPct");
        if (info.currency === "TWD" || info.tx_type === "tw_stock") pctEl.value = 100;
        else if (info.sym === "CSPX" || info.sym === "VWRA") pctEl.value = 85;
        else pctEl.value = 70;
      }

      function updateBdPreview() {
        const info = symMap.get(document.getElementById("bdSym").value);
        const dt = document.getElementById("bdDate").value || CV.localToday();
        const dps = parseFloat(document.getElementById("bdDps").value) || 0;
        const netPct = Math.max(0, Math.min(100, parseFloat(document.getElementById("bdNetPct").value) || 70));
        const taxPct = Math.round((100 - netPct) * 10) / 10;
        const hint = document.getElementById("bdTaxHint");
        if (hint) hint.textContent = taxPct > 0 ? `預扣 ${taxPct}% 稅` : "免預扣稅";
        const box = document.getElementById("bdPreviewBox");
        if (!info) return;

        const { eligible, excluded } = getEligibleLotsForDiv(info.lots, dt);
        const futureExcl = excluded.filter(l => String(l.tx_date || "").slice(0, 10) >= dt && isTxOpen(l));
        const totSh = eligible.reduce((s, x) => s + Number(x.shares || 0), 0);
        const exclSh = futureExcl.reduce((s, x) => s + Number(x.shares || 0), 0);
        const gross = totSh * dps;
        const net = gross * (netPct / 100);
        const exclHtml = futureExcl.length
          ? `<div style="margin:5px 0;padding:5px 8px;border-radius:8px;background:var(--gold-soft);color:var(--ink);font-size:11px;">⏭️ 已自動排除 <b>${futureExcl.length}</b> 筆（共 <b>${CV.fmt(exclSh)} 股</b>）於 <b>${CV.esc(dt)}</b> 當天或之後才歸屬／買入之預估 RSU／部位。</div>`
          : "";

        if (!eligible.length) {
          box.innerHTML = `<div style="color:var(--rose);font-weight:700;">⚠️ 在 ${CV.esc(dt)} 之前沒有任何持有中的 <b>${CV.esc(info.sym)}</b> 部位可配息！</div>${exclHtml}`;
          return;
        }
        if (dps <= 0) {
          box.innerHTML = `<div>符合資格（<b>${CV.esc(dt)}</b> 前已持有）：<b>${CV.esc(info.sym)}</b> 共 <b>${eligible.length}</b> 筆（合計 <b>${CV.fmt(totSh)} 股</b>）。輸入每股配息金額即可預覽分攤！</div>${exclHtml}`;
          return;
        }
        box.innerHTML = `
          <div style="font-weight:800;margin-bottom:4px;color:var(--emerald);">
            符合 ${eligible.length} 筆（${CV.fmt(totSh)} 股）合計稅後實領：+${info.currency} ${CV.fmt(net)}（稅前 ${CV.fmt(gross)} × ${netPct}%）
          </div>
          ${exclHtml}
          ${eligible.map(l => {
            const lNet = Number((Number(l.shares || 0) * dps * (netPct / 100)).toFixed(4));
            return `<div class="tl-row" style="padding:3px 0;font-size:11.5px;">
              <span>${CV.esc(l.tx_date)}${l.tx_type === "rsu" ? " [RSU]" : ""}・${l.shares} 股 (${CV.esc(l.broker || "")})</span>
              <b style="color:var(--emerald);">+${info.currency} ${lNet.toFixed(2)}</b>
            </div>`;
          }).join("")}
        `;
      }

      document.getElementById("bdSym").addEventListener("change", () => { syncDefaultTaxBySym(); updateBdPreview(); });
      document.getElementById("bdDate").addEventListener("change", updateBdPreview);
      document.getElementById("bdDate").addEventListener("input", updateBdPreview);
      document.getElementById("bdDps").addEventListener("input", updateBdPreview);
      document.getElementById("bdNetPct").addEventListener("input", updateBdPreview);
      document.querySelectorAll("[data-bd-pct]").forEach(b => b.addEventListener("click", () => {
        document.getElementById("bdNetPct").value = b.dataset.bdPct;
        updateBdPreview();
      }));
      syncDefaultTaxBySym();
      updateBdPreview();

      document.getElementById("bdCommitBtn").addEventListener("click", async () => {
        const commitBtn = document.getElementById("bdCommitBtn");
        const info = symMap.get(document.getElementById("bdSym").value);
        const dps = parseFloat(document.getElementById("bdDps").value) || 0;
        const dt = document.getElementById("bdDate").value || CV.localToday();
        const netPct = Math.max(0, Math.min(100, parseFloat(document.getElementById("bdNetPct").value) || 70));
        if (!info || dps <= 0) { CV.toast("請輸入大於 0 的每股配息金額"); return; }

        const { eligible, excluded } = getEligibleLotsForDiv(info.lots, dt);
        if (!eligible.length) {
          CV.toast(`${dt} 前沒有符合資格的 ${info.sym} 持有明細`);
          return;
        }

        const prevLbl = commitBtn.textContent;
        commitBtn.disabled = true;
        commitBtn.textContent = "⏳ 套用中...";
        try {
          // 1) Upsert per-share ex-dividend schedule row so collapsible breakdown & XIRR stay 100% synced!
          const schedDedup = `div_sched|${info.sym}|${dt}`;
          const existingSched = W.transactions.find(d => d.tx_type === "dividend" && (d.dedup_key === schedDedup || (divSymKey(d.symbol) === divSymKey(info.sym) && String(d.tx_date || "").slice(0, 10) === dt && (Number(d.shares) || 1) === 1)));
          const schedRow = Object.assign({}, existingSched || {
            id: CV.uuid(),
            tx_type: "dividend",
            symbol: info.sym,
            name: `${info.sym} 除息 ($${dps}/股)`,
            currency: info.currency,
            shares: 1,
            dedup_key: schedDedup
          }, {
            tx_date: dt,
            sell_date: dt,
            price: dps,
            amount: dps,
            dividend: dps,
            meta: Object.assign({}, (existingSched && existingSched.meta) || {}, { net_pct: netPct })
          });
          await upsertRow("fin_transactions", "transactions", schedRow, undefined, { skipSave: true, localOnly: true });

          // 2) Update ONLY eligible lots (held strictly BEFORE dt; never touches future/same-day RSU lots!)
          const updatedRows = [schedRow];
          let updatedLotCnt = 0;
          let totalNet = 0;
          for (const lot of eligible) {
            const addNet = Number((Number(lot.shares || 0) * dps * (netPct / 100)).toFixed(2));
            if (addNet <= 0) continue;
            totalNet += addNet;
            const oldMeta = Object.assign({}, lot.meta || {});
            const dLogs = Array.isArray(oldMeta.div_logs) ? oldMeta.div_logs.filter(x => x.date !== dt) : [];
            dLogs.push({ date: dt, dps, net_pct: netPct, amount: addNet });
            oldMeta.div_logs = dLogs;
            const effAfter = getLotDividendEvents(lot, CV.localToday()).total;
            const nextDiv = Math.max(Number(effAfter.toFixed(2)), Number(((Number(lot.dividend) || 0) + (existingSched ? 0 : addNet)).toFixed(2)));
            const updated = Object.assign({}, lot, {
              dividend: nextDiv,
              meta: oldMeta
            });
            await upsertRow("fin_transactions", "transactions", updated, undefined, { skipSave: true, localOnly: true });
            updatedRows.push(updated);
            updatedLotCnt += 1;
          }
          saveW();
          if (CV.isCloud()) await batchUpsert("fin_transactions", updatedRows);

          const skippedCnt = excluded.filter(l => String(l.tx_date || "").slice(0, 10) >= dt && isTxOpen(l)).length;
          wAddModal.classList.remove("open");
          CV.renderAll();
          CV.toast(`已將 ${info.sym} 配息（稅後 ${netPct}% 共 ${info.currency} ${CV.fmt(totalNet)}）套用至 ${updatedLotCnt} 筆明細${skippedCnt ? `（排除 ${skippedCnt} 筆未屆期部位）` : ""} ✓`);
        } catch (err) {
          console.error("Batch add dividend failed:", err);
          CV.toast(`⚠️ 批次配息失敗：${err && err.message ? err.message : err}`);
          commitBtn.disabled = false;
          commitBtn.textContent = prevLbl;
        }
      });
    }

    applyTabUI();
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
      <label style="font-size:12px;display:flex;align-items:center;gap:6px;margin-bottom:10px;padding:8px;border-radius:9px;background:var(--surface-soft);cursor:pointer;">
        <input type="checkbox" id="bcTransferStock" />
        <span><b>🔁 同步資金調度：美債流出 → 美股流入</b></span>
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
    const monthCfPreview = sumMonthCashflows(s.ym);
    const monthBkPreview = sumMonthBookkeeping(s.ym);
    document.getElementById("waTitle").textContent = `✏️ 編輯 ${s.ym} 月損益`;
    document.getElementById("waBody").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;flex-wrap:wrap;">
        <span style="font-weight:800;font-size:12px;">📈 期末投資資產＆匯率</span>
        <button type="button" id="esPullLiveBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);font-size:11px;padding:2px 8px;">📥 帶入資產頁目前市值</button>
      </div>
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
        <div><label class="lbl">💎 淨資產快照 (TWD，留 0 表示未紀錄)</label><input id="esNetWorth" class="inp" type="number" step="any" value="${s.net_worth || 0}" /></div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin:8px 0 5px;flex-wrap:wrap;">
        <span style="font-weight:800;font-size:12px;">💸 當月各桶現金流量（參照資金調度）</span>
        <button type="button" id="esPullCfBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);font-size:11px;padding:2px 8px;">💸 從資金調度同步 (${monthCfPreview.count}筆)</button>
      </div>
      <div class="form-2">
        <div><label class="lbl">美股現金流 (USD，含RSU)</label><input id="esCfUs" class="inp" type="number" step="any" value="${d.cf.us_stock_usd || 0}" /></div>
        <div><label class="lbl">美股現金流台幣（自動換算可手改）</label><input id="esCfUsTwd" class="inp" type="number" step="any" value="${d.cf.us_stock_twd || 0}" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">美債現金流 (USD)</label><input id="esCfBond" class="inp" type="number" step="any" value="${d.cf.us_bond_usd || 0}" /></div>
        <div><label class="lbl">RSU 歸屬 (USD・自動算台幣收入)</label><input id="esCfRsu" class="inp" type="number" step="any" value="${rsuUsdInit}" /><div id="esRsuTwdHint" class="small-muted" style="font-size:10.5px;">≈ NT$ ${CV.fmt(Math.round(rsuUsdInit * initFx))}</div></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">台股現金流 (TWD)</label><input id="esCfTw" class="inp" type="number" step="any" value="${d.cf.tw_stock_twd || 0}" /></div>
        <div><label class="lbl">期貨現金流 (TWD)</label><input id="esCfFut" class="inp" type="number" step="any" value="${d.cf.tw_futures_twd || 0}" /></div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="lbl">福儲提撥 (TWD)</label><input id="esCfPen" class="inp" type="number" step="any" value="${d.cf.pension_twd || 0}" />
      </div>
      <details style="margin:6px 0 10px;background:var(--surface-soft);padding:8px;border-radius:10px;">
        <summary style="font-size:12px;">💵 展開編輯本月收入＆支出細項</summary>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:8px;margin-bottom:6px;flex-wrap:wrap;">
          <span class="small-muted" style="font-size:11px;">以「記帳中心」為單一來源（覆寫同步，房信貸不重複計算）</span>
          <button type="button" id="esPullBkBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);font-size:11px;padding:2px 8px;">📒 從記帳同步收支 (${monthBkPreview.count}筆)</button>
        </div>
        <div class="form-2" style="margin-top:4px;">
          <div><label class="lbl">稅前薪資 (TWD)</label><input id="esIncSal" class="inp" type="number" value="${d.inc.salary || 0}" /></div>
          <div><label class="lbl">RSU 收入 (TWD・連動上方USD)</label><input id="esIncRsu" class="inp" type="number" value="${d.inc.rsu || Math.round(rsuUsdInit * initFx)}" /></div>
          <div><label class="lbl">活存/定存/儲蓄險息</label><input id="esIncInt" class="inp" type="number" value="${(d.inc.int_cash || 0) + (d.inc.int_twd_cd || 0) + (d.inc.int_fx_cd || 0) + (d.inc.int_twd_ins || 0) + (d.inc.int_fx_ins || 0)}" /></div>
          <div><label class="lbl">信用卡/發票回饋</label><input id="esIncCard" class="inp" type="number" value="${d.inc.int_card || 0}" /></div>
          <div><label class="lbl">月花費（生活）</label><input id="esExpLiv" class="inp" type="number" value="${d.exp.living || 0}" /></div>
          <div><label class="lbl">旅遊支出</label><input id="esExpTrv" class="inp" type="number" value="${d.exp.travel || 0}" /></div>
          <div><label class="lbl">稅費</label><input id="esExpTax" class="inp" type="number" value="${d.exp.tax || 0}" /></div>
          <div><label class="lbl">保險費</label><input id="esExpIns" class="inp" type="number" value="${d.exp.insurance || 0}" /></div>
          <div><label class="lbl">薪資預扣</label><input id="esExpWh" class="inp" type="number" value="${d.exp.withholding || 0}" /></div>
          <div><label class="lbl">房貸利息</label><input id="esExpMi" class="inp" type="number" value="${d.exp.mortgage_int || 0}" /></div>
          <div><label class="lbl">房貸本金（計入儲蓄）</label><input id="esExpMp" class="inp" type="number" value="${d.exp.mortgage_prin || 0}" /></div>
          <div><label class="lbl">信貸利息</label><input id="esExpLi" class="inp" type="number" value="${d.exp.loan_int || 0}" /></div>
          <div><label class="lbl">信貸本金（計入儲蓄）</label><input id="esExpLp" class="inp" type="number" value="${d.exp.loan_prin || 0}" /></div>
        </div>
      </details>
      <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;margin:0 0 6px;cursor:pointer;">
        <input id="esSyncBkChk" type="checkbox" checked /> 同步更新記帳簿（稅前薪資／RSU／福儲提撥／薪資預扣）
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;margin:0 0 8px;cursor:pointer;">
        <input id="esLockFinalChk" type="checkbox" ${d.settled_locked ? "checked" : ""} /> 🔒 鎖定 ${CV.esc(s.ym)} 為最終結算（之後按「更新市價」不覆寫此月）
      </label>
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
    const esPullLiveBtn = document.getElementById("esPullLiveBtn");
    if (esPullLiveBtn) esPullLiveBtn.addEventListener("click", () => {
      const t = computeTotals();
      const liveRsu = calcLiveRsuUsd();
      const rsuValUsd = liveRsu > 0 ? liveRsu : (Number(s.rsu_usd) || 0);
      document.getElementById("esUs").value = Math.round((t.usStockUsd + t.usBondUsd) * 100) / 100;
      document.getElementById("esBond").value = Math.round(t.usBondUsd * 100) / 100;
      document.getElementById("esRsu").value = rsuValUsd;
      document.getElementById("esTw").value = Math.round(t.twStockTwd);
      document.getElementById("esFut").value = Math.round(t.futuresMargin + t.futFloatTwd);
      document.getElementById("esPen").value = Math.round(t.pensionTwd);
      const nwEl = document.getElementById("esNetWorth");
      if (nwEl) nwEl.value = Math.round(t.netWorth);
      esFxEl.value = fxRate("USD");
      syncEsUsdTwd();
      CV.toast(`已帶入資產頁目前市值（保留手動價・淨資產 NT$${CV.fmt(t.netWorth)}）✓`);
    });
    const esPullCfBtn = document.getElementById("esPullCfBtn");
    if (esPullCfBtn) esPullCfBtn.addEventListener("click", () => {
      const led = sumMonthCashflows(s.ym);
      if (!led.count) {
        CV.toast(`「資金調度」尚無 ${s.ym} 的現金流紀錄`);
        return;
      }
      const fx = parseFloat(esFxEl.value) || fxRate("USD");
      esCfUsEl.value = led.us_stock_usd;
      esCfUsTwdEl.value = led.us_stock_twd || Math.round(led.us_stock_usd * fx);
      document.getElementById("esCfBond").value = led.us_bond_usd;
      esCfRsuEl.value = led.rsu_usd;
      document.getElementById("esCfTw").value = led.tw_stock_twd;
      document.getElementById("esCfFut").value = led.tw_futures_twd;
      if (led.pension_twd !== 0) {
        document.getElementById("esCfPen").value = led.pension_twd;
      }
      const rsuTwdVal = led.rsu_twd || Math.round(led.rsu_usd * fx);
      esIncRsuEl.value = rsuTwdVal;
      if (esRsuHint) esRsuHint.textContent = `≈ NT$ ${CV.fmt(rsuTwdVal)}（來自資金調度）`;
      CV.toast(`已同步 ${s.ym} 資金調度共 ${led.count} 筆（美股 $${CV.fmt(led.us_stock_usd)}・RSU $${CV.fmt(led.rsu_usd)}・期貨 NT$${CV.fmt(led.tw_futures_twd)}）✓`);
    });
    const esPullBkBtn = document.getElementById("esPullBkBtn");
    if (esPullBkBtn) esPullBkBtn.addEventListener("click", () => {
      const bk = sumMonthBookkeeping(s.ym);
      if (!bk.count) {
        CV.toast(`「記帳中心」尚無 ${s.ym} 的收支紀錄`);
        return;
      }
      if (bk.inc.salary > 0) document.getElementById("esIncSal").value = bk.inc.salary;
      if (bk.inc.rsu > 0) document.getElementById("esIncRsu").value = bk.inc.rsu;
      if (bk.inc.pension_match > 0) document.getElementById("esCfPen").value = bk.inc.pension_match;
      if (bk.intSum > 0) document.getElementById("esIncInt").value = bk.intSum;
      if (bk.inc.int_card > 0) document.getElementById("esIncCard").value = bk.inc.int_card;
      if (bk.expCnt > 0) {
        document.getElementById("esExpLiv").value = bk.exp.living;
        document.getElementById("esExpTrv").value = bk.exp.travel;
        document.getElementById("esExpTax").value = bk.exp.tax;
        document.getElementById("esExpIns").value = bk.exp.insurance;
        if (bk.exp.withholding > 0) document.getElementById("esExpWh").value = bk.exp.withholding;
        if (bk.exp.mortgage_int > 0) document.getElementById("esExpMi").value = bk.exp.mortgage_int;
        if (bk.exp.mortgage_prin > 0) document.getElementById("esExpMp").value = bk.exp.mortgage_prin;
        if (bk.exp.loan_int > 0) document.getElementById("esExpLi").value = bk.exp.loan_int;
        if (bk.exp.loan_prin > 0) document.getElementById("esExpLp").value = bk.exp.loan_prin;
      }
      CV.toast(`已同步 ${s.ym} 記帳共 ${bk.count} 筆（收入 NT$${CV.fmt(bk.incTot)}・支出 NT$${CV.fmt(bk.expTot)}）✓`);
    });

    document.getElementById("esSaveBtn").addEventListener("click", async () => {
      s.us_stock_usd = parseFloat(document.getElementById("esUs").value) || 0;
      s.fx_usd = parseFloat(document.getElementById("esFx").value) || 31.5;
      s.us_bond_usd = parseFloat(document.getElementById("esBond").value) || 0;
      s.rsu_usd = parseFloat(document.getElementById("esRsu").value) || 0;
      s.tw_stock_twd = parseFloat(document.getElementById("esTw").value) || 0;
      s.tw_futures_twd = parseFloat(document.getElementById("esFut").value) || 0;
      s.pension_twd = parseFloat(document.getElementById("esPen").value) || 0;
      const esNwEl = document.getElementById("esNetWorth");
      if (esNwEl) s.net_worth = Math.round(parseFloat(esNwEl.value) || 0);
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
      d.exp.travel = parseFloat(document.getElementById("esExpTrv").value) || 0;
      d.exp.tax = parseFloat(document.getElementById("esExpTax").value) || 0;
      d.exp.insurance = parseFloat(document.getElementById("esExpIns").value) || 0;
      d.exp.withholding = parseFloat(document.getElementById("esExpWh").value) || 0;
      d.exp.mortgage_int = parseFloat(document.getElementById("esExpMi").value) || 0;
      d.exp.mortgage_prin = parseFloat(document.getElementById("esExpMp").value) || 0;
      d.exp.loan_int = parseFloat(document.getElementById("esExpLi").value) || 0;
      d.exp.loan_prin = parseFloat(document.getElementById("esExpLp").value) || 0;
      const esLockEl = document.getElementById("esLockFinalChk");
      if (esLockEl) {
        d.settled_locked = Boolean(esLockEl.checked);
        if (d.settled_locked) d.settled_at = new Date().toISOString();
      }

      let bkSyncNote = "";
      if (document.getElementById("esSyncBkChk") && document.getElementById("esSyncBkChk").checked) {
        const sr = await syncPayrollItemsToBookkeeping(s.ym, {
          salary: d.inc.salary,
          pension_match: d.inc.pension_match,
          rsu: d.inc.rsu,
          withholding: d.exp.withholding
        }, {
          respectManual: true,
          deleteIfZero: true,
          syncPnl: false,
          notePrefix: "[月損益同步]",
          fxUsd: s.fx_usd,
          rsuUsd: d.cf.rsu_usd
        });
        if (sr.upserted || sr.deleted) bkSyncNote = `（並同步 ${sr.upserted + sr.deleted} 筆至記帳簿）`;
      }

      await recalcAllSnapshots(true, new Set([s.ym, nextYmOf(s.ym)]));
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已更新 ${s.ym} 並連鎖重算 ${nextYmOf(s.ym)} 損益${bkSyncNote} ✓`);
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
  // ---- P1: Guided Month-End Closing Wizard (Quotes -> Cashflows -> Bookkeeping -> Commit Snapshot!) ----
  function openMonthCloseWizard(initialYm) {
    const realToday = CV.localToday();
    const realCurYm = CV.localYm();
    const realDay = Number(realToday.slice(8, 10)) || 1;
    const prevYm = prevYmOf(realCurYm);
    const prevSnapInit = W.snapshots.find(s => s.ym === prevYm && !s.is_forecast);
    const prevLockedInit = Boolean(prevSnapInit && prevSnapInit.details && prevSnapInit.details.settled_locked);
    let ym = (typeof initialYm === "string" && /^\d{4}-\d{2}$/.test(initialYm))
      ? initialYm
      : (CV.getUi().ym !== realCurYm
          ? CV.getUi().ym
          : (realDay <= 10 && !prevLockedInit ? prevYm : realCurYm));
    const renderWiz = () => {
      const t = computeTotals();
      const fx = fxRate("USD");
      const rsuLiveUsd = calcLiveRsuUsd();
      const led = sumMonthCashflows(ym);
      const bk = sumMonthBookkeeping(ym);
      const loan = getLoanScheduleForMonth(ym);
      const insGain = calcInsuranceMonthlyGain(ym);
      const existSnap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
      const existLocked = Boolean(existSnap && existSnap.details && existSnap.details.settled_locked);
      const prevSnapNow = W.snapshots.find(s => s.ym === prevYm && !s.is_forecast);
      const prevLockedNow = Boolean(prevSnapNow && prevSnapNow.details && prevSnapNow.details.settled_locked);
      const isBackfill = ym < realCurYm;

      const personalBonds = W.positions.filter(p => p.market === "BOND" && !isThirdPartyPos(p) && Number(p.shares) > 0);
      const bondOverrideHtml = personalBonds.length ? `
        <details style="margin-top:8px;padding-top:7px;border-top:1px dashed var(--border);">
          <summary style="font-size:11.5px;font-weight:800;color:var(--primary);cursor:pointer;">🇺🇸 美債淨價微調（${personalBonds.length} 檔・每 $100）</summary>
          <div style="margin-top:6px;">
            ${personalBonds.map(b => {
              const curQ = bondDisplayQuote(b.last_price);
              const curveQ = b.meta && Number(b.meta.curve_price) > 0 ? bondDisplayQuote(b.meta.curve_price) : 0;
              return `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;font-size:11.5px;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${CV.esc(b.name.replace(/^US Treasury\s*/i, ""))}</div>
                    <div class="small-muted" style="font-size:10px;">面額 $${CV.fmt(b.shares)}${curveQ ? `・曲線 ${curveQ}` : ""}${b.manual_price ? "・🔒手動" : ""}</div>
                  </div>
                  <input type="number" step="0.0001" class="inp" data-wiz-bond="${b.id}" data-orig-q="${curQ}" value="${curQ}" style="width:92px;padding:4px 6px;font-size:12px;text-align:right;" />
                </div>`;
            }).join("")}
            <label style="font-size:11px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;color:var(--muted);margin-top:2px;">
              <input type="checkbox" id="wizLockBondChk" /> 鎖定本次手改的美債價格（避免在資產頁更新市價時被覆寫）
            </label>
          </div>
        </details>` : "";

      document.getElementById("waTitle").textContent = `📸 ${ym} 月底結算`;
      document.getElementById("waBody").innerHTML = `
        <div style="background:var(--surface-soft);border:1px solid ${isBackfill ? "var(--primary)" : "var(--border)"};border-radius:11px;padding:8px 10px;margin-bottom:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <button type="button" class="pill sub ${ym === prevYm ? "active" : ""}" data-wiz-ym="${prevYm}" style="font-size:11.5px;padding:4px 9px;">上月 ${prevYm}${prevLockedNow ? " 🔒" : "（隔月結算）"}</button>
              <button type="button" class="pill sub ${ym === realCurYm ? "active" : ""}" data-wiz-ym="${realCurYm}" style="font-size:11.5px;padding:4px 9px;">本月 ${realCurYm}</button>
            </div>
            <input type="month" id="wizTargetYm" class="inp" value="${ym}" style="width:128px;padding:4px 6px;font-size:12px;" />
          </div>
          ${isBackfill ? `<div style="font-size:11px;color:var(--primary);font-weight:700;margin-top:5px;">📌 隔月結算：直接帶入資產頁目前價格（含手動選擇權／美債價），不重抓報價</div>` : ""}
          ${existLocked ? `<div style="font-size:10.5px;color:var(--emerald);font-weight:700;margin-top:3px;">🔒 ${ym} 目前已結算鎖定（重送可更新）</div>` : ""}
        </div>

        <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:9px 11px;margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
            <b style="font-size:12.5px;">① 資產頁目前市值與匯率（USD ${fx}）</b>
            <button type="button" id="wizGoAssetsBtn" class="mini-btn" style="color:var(--primary);">📈 前往資產頁</button>
          </div>
          <div class="small-muted" style="font-size:10.5px;margin-bottom:6px;">僅帶入資產頁目前顯示價格，不重抓市價、不覆寫手動價</div>
          <div class="form-2" style="margin-bottom:4px;font-size:11.5px;">
            <div>🇺🇸 美股含債/RSU：<b id="wizUsTotVal">$${CV.fmt(t.usStockUsd + t.usBondUsd)}</b></div>
            <div>🏦 美債含息：<b id="wizBondTotVal">$${CV.fmt(t.usBondUsd)}</b></div>
            <div>🎁 RSU 市值：<b>$${CV.fmt(rsuLiveUsd)}</b></div>
            <div>📉 期貨權益：<b>NT$${CV.fmt(t.futuresMargin + t.futFloatTwd)}</b></div>
          </div>
          ${t.usOpenOptCount > 0 ? `<div class="small-muted" style="font-size:10.5px;margin-bottom:4px;">⚡ 含未平倉選擇權 (${t.usOpenOptCount} 筆)：<b style="color:${t.usOpenOptUsd >= 0 ? "var(--emerald)" : "var(--rose)"};">${t.usOpenOptUsd >= 0 ? "+" : ""}$${CV.fmt(t.usOpenOptUsd)}</b></div>` : ""}
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="wizSyncValChk" checked /> 帶入以上資產頁市值、匯率與總淨資產（<span id="wizNwVal">NT$${CV.fmt(t.netWorth)}</span>）
          </label>
          ${bondOverrideHtml}
        </div>

        <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:9px 11px;margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
            <b style="font-size:12.5px;">② 資金調度現金流（${ym} 共 ${led.count} 筆）</b>
            <span class="badge badge-primary">美股 $${CV.fmt(led.us_stock_usd)}・RSU $${CV.fmt(led.rsu_usd)}</span>
          </div>
          <div class="small-muted" style="font-size:11px;margin-bottom:5px;">
            美債 $${CV.fmt(led.us_bond_usd)}・台股 NT$${CV.fmt(led.tw_stock_twd)}・期貨 NT$${CV.fmt(led.tw_futures_twd)}・福儲 NT$${CV.fmt(led.pension_twd)}
          </div>
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="wizSyncCfChk" ${led.count > 0 ? "checked" : ""} /> 同步 ${ym} 資金調度至月快照現金流
          </label>
        </div>

        <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:9px 11px;margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
            <b style="font-size:12.5px;">③ 記帳收支、儲蓄險息 ＆ 房信貸（${bk.count} 筆記帳）</b>
            <span class="badge badge-emerald">收 NT$${CV.fmt(bk.incTot)} / 支 NT$${CV.fmt(bk.expTot)}</span>
          </div>
          <div class="small-muted" style="font-size:11px;margin-bottom:5px;">
            ${loan.items.length ? `房信貸自動攤還：還本 NT$${CV.fmt(loan.mortgage_prin + loan.loan_prin)} ＋ 利息 NT$${CV.fmt(loan.mortgage_int + loan.loan_int)}` : "無待攤還貸款"}
          </div>
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="checkbox" id="wizSyncBkChk" ${(bk.count > 0 || loan.items.length > 0 || insGain.totalTwd > 0) ? "checked" : ""} /> 同步記帳分類收支與房信貸攤還本息
          </label>
          ${insGain.totalTwd > 0 ? `
            <div style="margin-top:5px;padding-top:5px;border-top:1px dashed var(--border);">
              <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;color:var(--emerald);">
                <input type="checkbox" id="wizSyncInsGainChk" checked /> 🛡️ 計入本月儲蓄險解約金增值 +NT$${CV.fmt(insGain.totalTwd)}（併入利息收入＆記帳簿）
              </label>
              <div class="small-muted" style="font-size:10.5px;margin-top:2px;">
                ${insGain.items.map(it => `${CV.esc(it.name)}：+${it.ccy} ${fmtUsd2(it.deltaNat)} ≈ NT$${CV.fmt(it.gainTwd)}`).join("；")}
              </div>
            </div>` : ""}
        </div>

        <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;margin:0 0 8px;cursor:pointer;">
          <input type="checkbox" id="wizLockFinalChk" ${(isBackfill || existLocked) ? "checked" : ""} /> 🔒 鎖定 ${ym} 為最終結算（之後在資產頁更新市價不覆寫此月）
        </label>

        <div class="row-btns">
          <button type="button" id="wizCommitBtn" class="primary-btn" style="flex:1;">✅ 一鍵完成 ${ym} 結算並重算損益</button>
          <button type="button" id="wizAdvEditBtn" class="ghost-btn" style="flex:0 0 auto;font-size:12px;">${existSnap ? "✏️ 進階逐欄" : "✏️ 手動快照"}</button>
        </div>`;

      document.querySelectorAll("[data-wiz-ym]").forEach(b => b.addEventListener("click", () => {
        if (b.dataset.wizYm && b.dataset.wizYm !== ym) {
          ym = b.dataset.wizYm;
          renderWiz();
        }
      }));
      const ymInp = document.getElementById("wizTargetYm");
      if (ymInp) ymInp.addEventListener("change", () => {
        if (/^\d{4}-\d{2}$/.test(ymInp.value) && ymInp.value !== ym) {
          ym = ymInp.value;
          renderWiz();
        }
      });

      const goAssetsBtn = document.getElementById("wizGoAssetsBtn");
      if (goAssetsBtn) goAssetsBtn.addEventListener("click", () => {
        wAddModal.classList.remove("open");
        assetsSub = "positions";
        CV.switchTab("assets");
      });
      const recalcWizBondPreview = () => {
        let deltaUsd = 0;
        document.querySelectorAll("[data-wiz-bond]").forEach(inp => {
          const bp = W.positions.find(p => p.id === inp.dataset.wizBond);
          if (!bp) return;
          const newQ = parseFloat(inp.value);
          if (!Number.isFinite(newQ) || newQ <= 0) return;
          const oldF = bondQuoteFactor(bp.last_price);
          const newF = bondQuoteFactor(newQ);
          deltaUsd += (newF - oldF) * Number(bp.shares || 0);
        });
        const newBond = t.usBondUsd + deltaUsd;
        const newUs = t.usStockUsd + newBond;
        const newNw = Math.round(t.netWorth + deltaUsd * fx);
        const bEl = document.getElementById("wizBondTotVal");
        const uEl = document.getElementById("wizUsTotVal");
        const nEl = document.getElementById("wizNwVal");
        if (bEl) bEl.textContent = `$${CV.fmt(newBond)}`;
        if (uEl) uEl.textContent = `$${CV.fmt(newUs)}`;
        if (nEl) nEl.textContent = `NT$${CV.fmt(newNw)}`;
      };
      document.querySelectorAll("[data-wiz-bond]").forEach(inp => inp.addEventListener("input", () => {
        recalcWizBondPreview();
        const lockEl = document.getElementById("wizLockBondChk");
        if (lockEl && Math.abs((parseFloat(inp.value) || 0) - (parseFloat(inp.dataset.origQ) || 0)) > 0.0001) {
          lockEl.checked = true;
        }
      }));
      const adv = document.getElementById("wizAdvEditBtn");
      if (adv) adv.addEventListener("click", () => {
        if (existSnap) openEditSnapModal(existSnap);
        else { wAddModal.classList.remove("open"); openSnapshotModal(ym); }
      });
      document.getElementById("wizCommitBtn").addEventListener("click", async () => {
        // Persist any manual bond price adjustments entered inside the Month-End Closing Wizard!
        const lockBonds = Boolean(document.getElementById("wizLockBondChk") && document.getElementById("wizLockBondChk").checked);
        const modBondPos = [];
        const modBondTxs = [];
        document.querySelectorAll("[data-wiz-bond]").forEach(inp => {
          const bp = W.positions.find(p => p.id === inp.dataset.wizBond);
          if (!bp) return;
          const newQ = parseFloat(inp.value);
          const origQ = parseFloat(inp.dataset.origQ) || 0;
          if (!Number.isFinite(newQ) || newQ <= 0) return;
          if (Math.abs(newQ - origQ) > 0.0001) {
            const newDec = bondQuoteFactor(newQ);
            bp.last_price = newDec;
            if (lockBonds) {
              bp.manual_price = true;
              bp.meta = Object.assign({}, bp.meta || {}, { quote_source: "manual" });
            }
            modBondPos.push(bp);
            W.transactions.forEach(tx => {
              if (tx.tx_type === "bond" && isTxOpen(tx) && tx.name === bp.name && Math.abs(Number(tx.shares || 0) - Number(bp.shares || 0)) < 1) {
                tx.meta = Object.assign({}, tx.meta || {}, { clean_price: newDec });
                modBondTxs.push(tx);
              }
            });
          }
        });
        if (modBondPos.length && CV.isCloud()) {
          await batchUpsert("fin_positions", modBondPos);
          if (modBondTxs.length) await batchUpsert("fin_transactions", modBondTxs);
        }
        const tLive = modBondPos.length ? computeTotals() : t;
        const syncVal = document.getElementById("wizSyncValChk").checked;
        const syncCf = document.getElementById("wizSyncCfChk").checked;
        const syncBk = document.getElementById("wizSyncBkChk").checked;
        const syncInsGain = Boolean(document.getElementById("wizSyncInsGainChk") && document.getElementById("wizSyncInsGainChk").checked);
        const lockFinal = Boolean(document.getElementById("wizLockFinalChk") && document.getElementById("wizLockFinalChk").checked);

        // If user opted in, post monthly savings-insurance surrender-value gain into Bookkeeping (deduped) so Bookkeeping & Monthly PnL stay 100% in sync!
        if (syncInsGain && insGain.totalTwd > 0) {
          const endDt = lastDayOfYm(ym);
          const uid = CV.getUser() ? CV.getUser().id : "local";
          for (const [pnlKey, amtTwd] of [["int_twd_ins", insGain.twdInsTwd], ["int_fx_ins", insGain.fxInsTwd]]) {
            if (!(amtTwd > 0)) continue;
            const dkey = `ins_gain|${ym}|${pnlKey}`;
            const hasManual = W.transactions.some(tx =>
              tx.tx_type === "income" && tx.symbol === pnlKey && (tx.tx_date || "").startsWith(ym) && tx.dedup_key !== dkey
            );
            if (hasManual) continue;
            const existAuto = W.transactions.find(tx => tx.dedup_key === dkey);
            const relItems = insGain.items.filter(it => (pnlKey === "int_twd_ins" ? it.ccy === "TWD" : it.ccy !== "TWD"));
            const noteStr = `[月結儲蓄險增值] ${relItems.map(it => `${it.name} +${it.ccy} ${fmtUsd2(it.deltaNat)}`).join("、")}`;
            const row = Object.assign({}, existAuto || {
              id: CV.uuid(),
              owner_id: uid,
              tx_type: "income",
              symbol: pnlKey,
              currency: "TWD",
              shares: 1,
              sell_price: 0,
              realized_pnl: 0,
              dividend: 0,
              dedup_key: dkey
            }, {
              tx_date: endDt,
              sell_date: endDt,
              name: "🛡️ 儲蓄險息",
              broker: ym,
              price: amtTwd,
              amount: amtTwd,
              note: noteStr,
              meta: Object.assign({}, (existAuto && existAuto.meta) || {}, {
                sync_pnl: true,
                auto_ins_gain: true,
                cat_id: "int_ins",
                cat_name: "儲蓄險息",
                pnl_key: pnlKey,
                member: "自己",
                account_id: "acct_bank",
                account_name: "儲蓄險",
                tag: "儲蓄險增值",
                orig_ccy: "TWD",
                orig_amt: amtTwd,
                fx_rate: 1
              })
            });
            await upsertRow("fin_transactions", "transactions", row);
          }
        }

        const bkLive = sumMonthBookkeeping(ym);
        let s = W.snapshots.find(x => x.ym === ym && !x.is_forecast);
        if (!s) {
          s = {
            id: CV.uuid(), ym, snap_date: lastDayOfYm(ym), is_forecast: false, fx_usd: fx,
            net_worth: Math.round(tLive.netWorth), total_assets: Math.round(tLive.totalAssets), total_debt: Math.round(tLive.totalDebt),
            us_stock_usd: 0, us_bond_usd: 0, rsu_usd: 0, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0,
            invest_pnl_twd: 0, income_twd: 0, expense_twd: 0, savings_twd: 0, details: { us_includes_bond_rsu: true }
          };
          W.snapshots.push(s);
        }
        const d = ensureSnapDetails(s);
        d.us_includes_bond_rsu = true;
        d.settled_at = new Date().toISOString();
        d.settled_locked = lockFinal;
        if (syncVal) {
          s.fx_usd = fx;
          s.us_stock_usd = Number((tLive.usStockUsd + tLive.usBondUsd).toFixed(2));
          s.us_bond_usd = Number(tLive.usBondUsd.toFixed(2));
          if (rsuLiveUsd > 0) s.rsu_usd = Number(rsuLiveUsd.toFixed(2));
          s.tw_stock_twd = Math.round(tLive.twStockTwd);
          s.tw_futures_twd = Math.round(tLive.futuresMargin + tLive.futFloatTwd);
          s.pension_twd = Math.round(tLive.pensionTwd);
          s.net_worth = Math.round(tLive.netWorth);
          s.total_assets = Math.round(tLive.totalAssets);
          s.total_debt = Math.round(tLive.totalDebt);
        }
        if (syncCf && led.count > 0) {
          d.cf.us_stock_usd = led.us_stock_usd;
          d.cf.us_stock_twd = led.us_stock_twd || Math.round(led.us_stock_usd * s.fx_usd);
          d.cf.us_bond_usd = led.us_bond_usd;
          d.cf.rsu_usd = led.rsu_usd;
          d.cf.tw_stock_twd = led.tw_stock_twd;
          d.cf.tw_futures_twd = led.tw_futures_twd;
          if (led.pension_twd !== 0) d.cf.pension_twd = led.pension_twd;
          if (led.rsu_usd > 0) d.inc.rsu = led.rsu_twd || Math.round(led.rsu_usd * s.fx_usd);
        }
        if (syncBk) {
          if (bkLive.inc.salary > 0) d.inc.salary = bkLive.inc.salary;
          if (bkLive.inc.rsu > 0) d.inc.rsu = bkLive.inc.rsu;
          if (bkLive.inc.pension_match > 0) { d.inc.pension_match = bkLive.inc.pension_match; d.cf.pension_twd = bkLive.inc.pension_match; }
          if (bkLive.intSum > 0) {
            d.inc.int_cash = bkLive.inc.int_cash || 0;
            d.inc.int_twd_cd = bkLive.inc.int_twd_cd || 0;
            d.inc.int_fx_cd = bkLive.inc.int_fx_cd || 0;
            d.inc.int_twd_ins = bkLive.inc.int_twd_ins || 0;
            d.inc.int_fx_ins = bkLive.inc.int_fx_ins || 0;
          }
          if (bkLive.inc.int_card > 0) d.inc.int_card = bkLive.inc.int_card;
          if (bkLive.expCnt > 0) {
            d.exp.living = bkLive.exp.living;
            d.exp.travel = bkLive.exp.travel;
            d.exp.tax = bkLive.exp.tax;
            d.exp.insurance = bkLive.exp.insurance;
            if (bkLive.exp.withholding > 0) d.exp.withholding = bkLive.exp.withholding;
            if (bkLive.exp.mortgage_int > 0) d.exp.mortgage_int = bkLive.exp.mortgage_int;
            if (bkLive.exp.mortgage_prin > 0) d.exp.mortgage_prin = bkLive.exp.mortgage_prin;
            if (bkLive.exp.loan_int > 0) d.exp.loan_int = bkLive.exp.loan_int;
            if (bkLive.exp.loan_prin > 0) d.exp.loan_prin = bkLive.exp.loan_prin;
          }
          if (loan.items.length) {
            if (!Number(d.exp.mortgage_prin) && loan.mortgage_prin > 0) d.exp.mortgage_prin = loan.mortgage_prin;
            if (!Number(d.exp.mortgage_int) && loan.mortgage_int > 0) d.exp.mortgage_int = loan.mortgage_int;
            if (!Number(d.exp.loan_prin) && loan.loan_prin > 0) d.exp.loan_prin = loan.loan_prin;
            if (!Number(d.exp.loan_int) && loan.loan_int > 0) d.exp.loan_int = loan.loan_int;
          }
        }
        await recalcAllSnapshots(true, new Set([ym, nextYmOf(ym)]));
        wAddModal.classList.remove("open");
        CV.renderAll();
        CV.toast(`🎉 ${ym} 月底結算完成${lockFinal ? "（已鎖定）" : ""}並已連鎖重算損益 ✓`);
      });
    };
    renderWiz();
    wAddModal.classList.add("open");
  }

  function openSnapshotModal(initialYm) {
    const ym = (typeof initialYm === "string" && /^\d{4}-\d{2}$/.test(initialYm)) ? initialYm : CV.getUi().ym;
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

    const liveRsu = calcLiveRsuUsd();
    const rsuValUsd = liveRsu > 0 ? liveRsu : (exist ? exist.rsu_usd : 0);

    const row = {
      id: exist ? exist.id : CV.uuid(), ym, snap_date: ym < CV.localYm() ? lastDayOfYm(ym) : CV.localToday(), is_forecast: false, fx_usd: fx,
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

  // ---- RSU Grant Schedule & Forecast Modal (100% Tax-Free, Grant Cost Basis Cashflow!) ----
  const wRsuModal = document.getElementById("wRsuModal");
  function getRsuGrants() {
    return W.transactions
      .filter(tx => tx.tx_type === "rsu_grant")
      .map(tx => {
        const m = tx.meta || {};
        const sched = Array.isArray(m.schedule) ? m.schedule.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))) : [];
        return {
          id: tx.id,
          raw: tx,
          grantId: String(m.grant_id || tx.symbol || tx.name || "").trim(),
          costUsd: Number(m.cost_usd || tx.price) || 0,
          schedule: sched
        };
      })
      .sort((a, b) => a.grantId.localeCompare(b.grantId));
  }

  function parseRsuScheduleText(raw) {
    const tokens = String(raw || "").split(/[\r\n\t]+/).map(s => s.trim()).filter(Boolean);
    const rows = [];
    for (let i = 0; i < tokens.length; i++) {
      const line = tokens[i];
      // Case 1: "MM/DD/YYYY  5" or "YYYY-MM-DD  5" on the same line
      const sameLine = /^(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})[\s,]+(\d+(?:\.\d+)?)$/.exec(line);
      if (sameLine) {
        const dt = parseDateLoose(sameLine[1]);
        const sh = parseFloat(sameLine[2]);
        if (dt && sh > 0) rows.push({ date: dt, shares: sh });
        continue;
      }
      // Case 2: Date on this line, shares on the next line (Morgan Stanley / Shareworks copy-paste!)
      const dtOnly = parseDateLoose(line);
      if (dtOnly && i + 1 < tokens.length) {
        const nextNum = parseFloat(tokens[i + 1].replace(/,/g, ""));
        if (/^\d+(?:,\d+)*(?:\.\d+)?$/.test(tokens[i + 1]) && nextNum > 0) {
          rows.push({ date: dtOnly, shares: nextNum });
          i++;
        }
      }
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    return rows;
  }

  function buildRsuMonthlyForecast(startYm, endYm, estPrice, estFx) {
    const grants = getRsuGrants();
    const byYm = new Map();
    grants.forEach(g => {
      g.schedule.forEach(ev => {
        const ym = String(ev.date || "").slice(0, 7);
        if (!ym || (startYm && ym < startYm) || (endYm && ym > endYm)) return;
        const sh = Number(ev.shares) || 0;
        if (sh <= 0) return;
        const cur = byYm.get(ym) || { ym, vestDate: ev.date, shares: 0, costUsd: 0, items: [] };
        if (ev.date > cur.vestDate) cur.vestDate = ev.date;
        cur.shares += sh;
        cur.costUsd += sh * g.costUsd;
        cur.items.push({ grantId: g.grantId, shares: sh, costUsd: g.costUsd, date: ev.date });
        byYm.set(ym, cur);
      });
    });

    // Build continuous month timeline from startYm to endYm (so months with 0 vests like 2027-02 stay clear!)
    const months = [];
    if (startYm && endYm && startYm <= endYm) {
      let curYm = startYm;
      let guard = 0;
      while (curYm <= endYm && guard < 72) {
        const hit = byYm.get(curYm);
        const sh = hit ? hit.shares : 0;
        const costUsd = hit ? Number(hit.costUsd.toFixed(2)) : 0;
        const costTwd = Math.round(costUsd * estFx);
        const mktUsd = Number((sh * estPrice).toFixed(2));
        const mktTwd = Math.round(mktUsd * estFx);
        const gainUsd = Number((mktUsd - costUsd).toFixed(2));
        const gainTwd = Math.round(gainUsd * estFx);
        months.push({
          ym: curYm,
          vestDate: hit ? hit.vestDate : `${curYm}-25`,
          shares: sh,
          costUsd,
          costTwd,
          mktUsd,
          mktTwd,
          gainUsd,
          gainTwd,
          items: hit ? hit.items : []
        });
        curYm = nextYmOf(curYm);
        guard++;
      }
    }
    return { grants, months };
  }

  function renderRsuModalBody() {
    const mount = document.getElementById("wrBodyMount");
    if (!mount) return;
    const today = CV.localToday();
    const startYm = document.getElementById("wrStartYm").value;
    const endYm = document.getElementById("wrEndYm").value;
    const pr = parseFloat(document.getElementById("wrPrice").value) || 0;
    const fx = parseFloat(document.getElementById("wrFx").value) || fxRate("USD");
    const { grants, months } = buildRsuMonthlyForecast(startYm, endYm, pr, fx);

    const vestMonths = months.filter(m => m.shares > 0);
    const totSh = months.reduce((s, m) => s + m.shares, 0);
    const totCostUsd = months.reduce((s, m) => s + m.costUsd, 0);
    const totCostTwd = Math.round(totCostUsd * fx);
    const totMktUsd = totSh * pr;
    const totMktTwd = Math.round(totMktUsd * fx);
    const totGainTwd = totMktTwd - totCostTwd;

      const curYm = CV.getUi().ym;
      const curRsu = getRsuVestSummaryForMonth(curYm, "");
      const syncBkRowHtml = curRsu
        ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;background:rgba(16,185,129,.1);border:1px solid rgba(16,185,129,.35);border-radius:10px;padding:8px 10px;margin-bottom:8px;">
            <div style="font-size:11.5px;min-width:0;">
              <b style="color:var(--emerald);">🎁 ${CV.esc(curYm)} RSU 歸屬（到期自動入帳）</b>
              <div class="small-muted">${CV.esc(curRsu.label)} ≈ <b>NT$ ${CV.fmt(curRsu.twd)}</b></div>
            </div>
            <button type="button" id="wrSyncCurBkBtn" class="mini-btn" style="background:var(--emerald);color:#fff;border:none;padding:6px 10px;font-weight:700;flex-shrink:0;white-space:nowrap;">⚡ 同步明細＆記帳</button>
          </div>`
        : "";

    mount.innerHTML = `
      ${syncBkRowHtml}
      <div class="kpi-strip" style="margin:6px 0 8px;">
        <div class="kpi-tile">
          <small>🎁 區間預估歸屬股數</small>
          <b class="w-amt" style="color:var(--primary);">${CV.fmt(totSh)} 股</b>
          <small>${vestMonths.length} 個歸屬月（免預扣稅 100%）</small>
        </div>
        <div class="kpi-tile">
          <small>💸 歸屬現金流（成本合計）</small>
          <b class="w-amt">NT$ ${CV.fmt(totCostTwd)}</b>
          <small>USD ${CV.fmt(totCostUsd)}</small>
        </div>
        <div class="kpi-tile">
          <small>📈 預估歸屬市值</small>
          <b class="w-amt" style="color:var(--emerald);">NT$ ${CV.fmt(totMktTwd)}</b>
          <small>USD ${CV.fmt(totMktUsd)}</small>
        </div>
        <div class="kpi-tile">
          <small>✨ 預估歸屬價差損益</small>
          <b class="w-amt" style="color:${totGainTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${totGainTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(totGainTwd)}</b>
          <small>市值 − 獎勵成本</small>
        </div>
      </div>

      <details style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:8px 10px;margin-bottom:8px;">
        <summary style="font-size:12.5px;">🗂️ RSU 獎勵清單與新增（共 ${grants.length} 筆）</summary>
        <div style="margin-top:7px;">
          ${grants.length ? grants.map(g => {
            const vestedSh = g.schedule.filter(e => e.date < today).reduce((s, e) => s + (Number(e.shares) || 0), 0);
            const unvestSh = g.schedule.filter(e => e.date >= today).reduce((s, e) => s + (Number(e.shares) || 0), 0);
            const unvestCost = unvestSh * g.costUsd;
            return `
              <div class="pos-row" style="padding:6px 0;">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:800;font-size:12.5px;">🎁 ${CV.esc(g.grantId)} <span class="badge badge-primary" style="font-size:10px;padding:1px 5px;">成本 $${g.costUsd}</span></div>
                  <div class="small-muted">已歸屬 ${CV.fmt(vestedSh)} 股・未歸屬 <b>${CV.fmt(unvestSh)} 股</b>（成本 $${CV.fmt(unvestCost)}）</div>
                </div>
                <button type="button" class="del-btn" data-wr-delgrant="${g.id}" title="刪除此獎勵">🗑️</button>
              </div>`;
          }).join("") : `<div class="small-muted" style="padding:6px 0;">尚未建立 RSU 獎勵排程，可在下方貼上新增。</div>`}

          <div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);">
            <div style="font-size:11.5px;font-weight:800;margin-bottom:5px;">➕ 新增／貼上新獎勵排程</div>
            <div class="form-2" style="margin-bottom:6px;">
              <div><label class="lbl">獎勵 ID *</label><input id="wrNewGrantId" class="inp" type="text" placeholder="例：C1812345" style="padding:6px 8px;font-size:12px;" /></div>
              <div><label class="lbl">獎勵成本 (USD) *</label><input id="wrNewGrantCost" class="inp" type="number" step="0.01" placeholder="例：280.5" style="padding:6px 8px;font-size:12px;" /></div>
            </div>
            <label class="lbl">貼上歸屬時間表（支援 MM/DD/YYYY 與股數同行或換行）</label>
            <textarea id="wrNewGrantSched" class="ta" style="min-height:68px;font-size:11.5px;margin-bottom:6px;" placeholder="03/25/2027&#10;5&#10;04/25/2027&#10;5"></textarea>
            <button type="button" id="wrSaveGrantBtn" class="ghost-btn" style="width:100%;padding:7px;font-size:12px;">💾 儲存此獎勵排程至雲端</button>
          </div>
        </div>
      </details>

      <details open style="background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:8px 10px;">
        <summary style="font-size:12.5px;">📅 逐月歸屬現金流＆估值明細（${vestMonths.length} 個歸屬月）</summary>
        <div style="max-height:220px;overflow-y:auto;margin-top:6px;">
          ${months.length ? months.map(m => `
            <div class="pos-row" style="padding:5px 0;opacity:${m.shares > 0 ? 1 : 0.5};">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:12.5px;">
                  <span style="font-variant-numeric:tabular-nums;">${m.ym}</span>
                  <span class="badge ${m.shares > 0 ? "badge-gold" : ""}" style="font-size:10px;padding:1px 5px;margin-left:4px;">${m.shares} 股</span>
                </div>
                <div class="small-muted" style="font-size:10.5px;">
                  ${m.items.length ? m.items.map(it => `${it.grantId}×${it.shares}`).join(" + ") : "本月無歸屬"}
                </div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <div class="w-amt" style="font-size:12px;font-weight:800;">現金流 $${CV.fmt(m.costUsd)}</div>
                <div class="small-muted w-amt" style="font-size:10.5px;">市值 $${CV.fmt(m.mktUsd)}（<span style="color:${m.gainTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.gainTwd >= 0 ? "+" : ""}NT$${CV.fmt(m.gainTwd)}</span>）</div>
              </div>
            </div>`).join("") : `<div class="small-muted" style="text-align:center;padding:10px;">所選區間內無排程。</div>`}
        </div>
      </details>
    `;

    const syncCurRsuBtn = document.getElementById("wrSyncCurBkBtn");
    if (syncCurRsuBtn && curRsu) syncCurRsuBtn.addEventListener("click", async () => {
      syncCurRsuBtn.disabled = true; syncCurRsuBtn.textContent = "同步中...";
      try {
        const vestRes = await syncDueRsuVestsToAssets(curYm, { onlyDueUpToToday: false, silent: true, syncCashflow: true });
        await syncPayrollItemsToBookkeeping(curYm, { rsu: curRsu.twd }, {
          rsuDate: curRsu.vestDate,
          respectManual: false,
          deleteIfZero: false,
          syncPnl: true,
          notePrefix: "[RSU歸屬]",
          rsuNote: `[RSU歸屬] ${curRsu.label}`,
          rsuUsd: curRsu.costUsd
        });
        CV.renderAll();
        const extra = vestRes.postedTx > 0 ? `、交易明細 +${vestRes.postedTx} 筆（GOOG +${vestRes.postedShares} 股）` : "";
        CV.toast(`已同步 ${curYm} RSU（記帳 NT$${CV.fmt(curRsu.twd)}${extra}）✓`);
        syncCurRsuBtn.textContent = "✓ 已同步";
      } catch (err) {
        CV.toast(`⚠️ 同步失敗：${err && err.message ? err.message : err}`);
        syncCurRsuBtn.disabled = false; syncCurRsuBtn.textContent = "⚡ 同步明細＆記帳";
      }
    });
    mount.querySelectorAll("[data-wr-delgrant]").forEach(b => b.addEventListener("click", async () => {
      const g = W.transactions.find(x => x.id === b.dataset.wrDelgrant);
      if (!g || !confirm(`確定刪除 RSU 獎勵排程「${g.symbol}」？`)) return;
      await deleteRow("fin_transactions", "transactions", g.id);
      renderRsuModalBody();
      CV.toast(`已刪除獎勵 ${g.symbol}`);
    }));
    const saveGBtn = document.getElementById("wrSaveGrantBtn");
    if (saveGBtn) saveGBtn.addEventListener("click", async () => {
      const gid = document.getElementById("wrNewGrantId").value.trim();
      const cost = parseFloat(document.getElementById("wrNewGrantCost").value) || 0;
      const sched = parseRsuScheduleText(document.getElementById("wrNewGrantSched").value);
      if (!gid || cost <= 0 || !sched.length) {
        CV.toast("請填入獎勵 ID、美金成本，並貼上有效的歸屬日期與股數");
        return;
      }
      const totShares = sched.reduce((s, e) => s + e.shares, 0);
      const exist = W.transactions.find(x => x.tx_type === "rsu_grant" && x.symbol === gid);
      await upsertRow("fin_transactions", "transactions", Object.assign(exist || {}, {
        tx_type: "rsu_grant",
        tx_date: sched[0].date,
        sell_date: sched[sched.length - 1].date,
        symbol: gid,
        name: `GOOG RSU ${gid}`,
        broker: "Google RSU",
        currency: "USD",
        shares: totShares,
        price: cost,
        sell_price: 0,
        amount: Number((totShares * cost).toFixed(2)),
        realized_pnl: 0,
        dividend: 0,
        dedup_key: `rsu_grant|${gid}`,
        note: `成本 USD ${cost}`,
        meta: { grant_id: gid, ticker: "GOOG", cost_usd: cost, schedule: sched }
      }));
      // Extend endYm if new grant vests further out
      const lastYm = sched[sched.length - 1].date.slice(0, 7);
      const endEl = document.getElementById("wrEndYm");
      if (endEl && lastYm > endEl.value) endEl.value = lastYm;
      renderRsuModalBody();
      CV.toast(`已儲存 RSU 獎勵 ${gid}（${sched.length} 期・共 ${totShares} 股）✓`);
    });
  }

  function openRsuModal() {
    const goog = W.positions.find(p => p.symbol === "GOOG");
    const [y, m] = CV.localYm().split("-").map(Number);
    const nextM = new Date(y, m, 1);
    const defStart = `${nextM.getFullYear()}-${String(nextM.getMonth() + 1).padStart(2, "0")}`;
    const grants = getRsuGrants();
    let maxYm = defStart;
    grants.forEach(g => g.schedule.forEach(e => { const ym = String(e.date || "").slice(0, 7); if (ym > maxYm) maxYm = ym; }));
    if (maxYm === defStart) {
      const endD = new Date(y, m + 11, 1);
      maxYm = `${endD.getFullYear()}-${String(endD.getMonth() + 1).padStart(2, "0")}`;
    }
    document.getElementById("wrStartYm").value = defStart;
    document.getElementById("wrEndYm").value = maxYm;
    if (goog && goog.last_price > 0) document.getElementById("wrPrice").value = goog.last_price;
    document.getElementById("wrFx").value = fxRate("USD");
    renderRsuModalBody();
    wRsuModal.classList.add("open");
  }
  ["wrStartYm", "wrEndYm", "wrPrice", "wrFx"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", renderRsuModalBody);
      el.addEventListener("change", renderRsuModalBody);
    }
  });
  document.getElementById("wrCloseBtn").addEventListener("click", () => wRsuModal.classList.remove("open"));
  wRsuModal.addEventListener("click", e => { if (e.target === wRsuModal) wRsuModal.classList.remove("open"); });
  document.getElementById("wrClearFcBtn").addEventListener("click", async () => {
    const fcs = W.snapshots.filter(s => s.is_forecast);
    if (!fcs.length) { CV.toast("目前沒有預估月份可清除"); return; }
    if (!confirm(`確定清除全部 ${fcs.length} 筆 RSU 預估月份？`)) return;
    for (const fc of fcs) await deleteRow("fin_monthly_snapshots", "snapshots", fc.id);
    CV.renderAll();
    CV.toast(`已清除 ${fcs.length} 筆預估月份 ✓`);
  });
  document.getElementById("wrCommitBtn").addEventListener("click", async () => {
    const startYm = document.getElementById("wrStartYm").value;
    const endYm = document.getElementById("wrEndYm").value;
    const pr = parseFloat(document.getElementById("wrPrice").value) || 0;
    const fx = parseFloat(document.getElementById("wrFx").value) || fxRate("USD");
    if (!startYm || !endYm || startYm > endYm || pr <= 0) { CV.toast("請確認起訖月份與預估股價"); return; }

    const { grants, months } = buildRsuMonthlyForecast(startYm, endYm, pr, fx);
    if (!grants.length) { CV.toast("請先在上方新增至少一筆 RSU 獎勵排程"); return; }

    const t = computeTotals();
    const realSnaps = W.snapshots.filter(s => !s.is_forecast).sort((a, b) => a.ym.localeCompare(b.ym));
    const latestReal = realSnaps[realSnaps.length - 1];
    const baseUsUsd = latestReal ? Number(latestReal.us_stock_usd || 0) : (t.usStockUsd + t.usBondUsd);
    const baseBondUsd = latestReal ? Number(latestReal.us_bond_usd || 0) : t.usBondUsd;
    const baseRsuUsd = latestReal ? Number(latestReal.rsu_usd || 0) : 0;
    const baseTwTwd = latestReal ? Number(latestReal.tw_stock_twd || 0) : Math.round(t.twStockTwd);
    const baseFutTwd = latestReal ? Number(latestReal.tw_futures_twd || 0) : Math.round(t.futuresMargin + t.futFloatTwd);
    const basePenTwd = latestReal ? Number(latestReal.pension_twd || 0) : Math.round(t.pensionTwd);

    const u = CV.getUser();
    const created = [];
    let cumMktUsd = 0;
    for (const mo of months) {
      const exist = W.snapshots.find(s => s.ym === mo.ym);
      if (exist && !exist.is_forecast) continue; // Never overwrite real monthly snapshots!
      cumMktUsd += mo.mktUsd;
      const cumMktTwd = Math.round(cumMktUsd * fx);
      const row = {
        id: exist ? exist.id : CV.uuid(),
        owner_id: u ? u.id : "local",
        ym: mo.ym,
        snap_date: mo.vestDate,
        is_forecast: true,
        fx_usd: fx,
        net_worth: Math.round(t.netWorth + cumMktTwd),
        total_assets: Math.round(t.totalAssets + cumMktTwd),
        liquid_assets: Math.round(t.liquidAssets + cumMktTwd),
        fixed_assets: Math.round(t.fixedAssets),
        total_debt: Math.round(t.totalDebt),
        liquid_debt: Math.round(t.liquidDebt),
        fixed_debt: Math.round(t.fixedDebt),
        us_stock_usd: Number((baseUsUsd + cumMktUsd).toFixed(2)),
        us_bond_usd: Number(baseBondUsd.toFixed(2)),
        rsu_usd: Number((baseRsuUsd + cumMktUsd).toFixed(2)),
        tw_stock_twd: Math.round(baseTwTwd),
        tw_futures_twd: Math.round(baseFutTwd),
        pension_twd: Math.round(basePenTwd),
        invest_pnl_twd: mo.gainTwd,
        income_twd: mo.costTwd + mo.gainTwd,
        expense_twd: 0,
        savings_twd: mo.mktTwd,
        details: {
          us_includes_bond_rsu: true,
          rsu_shares_mo: mo.shares,
          rsu_price: pr,
          rsu_items: mo.items,
          cf: { us_stock_usd: mo.costUsd, us_stock_twd: mo.costTwd, us_bond_usd: 0, rsu_usd: mo.costUsd, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0 },
          pnl: { us_stock_twd: 0, us_bond_usd: 0, us_bond_twd: 0, rsu_usd: mo.gainUsd, rsu_twd: mo.gainTwd, tw_stock_twd: 0, tw_futures_twd: 0, pension_twd: 0 },
          inc: { salary: 0, pension_match: 0, rsu: mo.costTwd, int_cash: 0, int_twd_cd: 0, int_fx_cd: 0, int_twd_ins: 0, int_fx_ins: 0, int_card: 0 },
          exp: { withholding: 0, living: 0, travel: 0, tax: 0, insurance: 0, mortgage_int: 0, mortgage_prin: 0, loan_int: 0, loan_prin: 0 },
          bench: {}
        }
      };
      const idx = W.snapshots.findIndex(x => x.ym === mo.ym);
      if (idx >= 0) W.snapshots[idx] = row; else W.snapshots.push(row);
      created.push(row);
    }
    saveW();
    if (CV.isCloud() && created.length) await batchUpsert("fin_monthly_snapshots", created, "owner_id,ym");
    wRsuModal.classList.remove("open");
    CV.renderAll();
    CV.toast(`已依獎勵排程產生 ${created.length} 個月 RSU 預估（100% 免稅）✓`);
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
      const newPos = {
        id: CV.uuid(),
        market: mkt, broker: document.getElementById("npBroker").value.trim(),
        symbol: sym, quote_symbol: qsym, name: document.getElementById("npName").value.trim() || sym,
        currency: ccy, shares: parseFloat(document.getElementById("npSh").value) || 0,
        avg_cost: parseFloat(document.getElementById("npPr").value) || 0,
        last_price: parseFloat(document.getElementById("npPr").value) || 0,
        multiplier: mkt === "FUTURES" ? 50 : 1, manual_price: mkt === "BOND", meta: {}, sort_order: W.positions.length + 1
      };
      await upsertRow("fin_positions", "positions", newPos);
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast("已新增標的 ✓");
      if (!newPos.manual_price) fetchLiveQuotesForPositions([newPos], { silent: false });
    });
    wAddModal.classList.add("open");
  }

  function openAddAcctModal() {
    const today = CV.localToday();
    const defMat = addCdTenorDate(today, "+3m");
    document.getElementById("waTitle").textContent = "➕ 新增帳戶／定存／貸款";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">類型</label><select id="naType" class="sel">${Object.entries(ACCT_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div><label class="lbl">幣別</label><select id="naCcy" class="sel"><option value="TWD">TWD</option><option value="USD">USD</option><option value="AUD">AUD</option><option value="JPY">JPY</option><option value="EUR">EUR</option></select></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">名稱 *</label><input id="naName" class="inp" type="text" placeholder="例：永豐大戶活存 / 玉山美金定存" /></div>
        <div><label class="lbl">餘額／本金（原幣）</label><input id="naBal" class="inp" type="number" step="any" value="0" /></div>
      </div>
      <div id="naCdFields" style="display:none;">
        <div class="form-2">
          <div><label class="lbl">起息日</label><input id="naStart" class="inp" type="date" value="${today}" /></div>
          <div><label class="lbl">到期日</label><input id="naMat" class="inp" type="date" value="${defMat}" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">年利率 (%)</label><input id="naRatePct" class="inp" type="number" step="0.01" value="1.7" /></div>
          <div id="naFxWrap" style="display:none;"><label class="lbl">進場匯率</label><input id="naFx" class="inp" type="number" step="0.0001" value="${fxRate("USD")}" /></div>
        </div>
      </div>
      <button id="naSaveBtn" type="button" class="primary-btn">新增帳戶</button>`;
    const syncNaCd = () => {
      const tp = document.getElementById("naType").value;
      const isCd = tp === "twd_cd" || tp === "fx_cd";
      const isFx = tp === "fx_cd";
      document.getElementById("naCdFields").style.display = isCd ? "block" : "none";
      document.getElementById("naFxWrap").style.display = isFx ? "block" : "none";
      if (isFx && document.getElementById("naCcy").value === "TWD") {
        document.getElementById("naCcy").value = "USD";
        document.getElementById("naFx").value = fxRate("USD");
      } else if (tp === "twd_cd") {
        document.getElementById("naCcy").value = "TWD";
      }
    };
    document.getElementById("naType").addEventListener("change", syncNaCd);
    document.getElementById("naCcy").addEventListener("change", e => {
      if (document.getElementById("naType").value === "fx_cd") {
        document.getElementById("naFx").value = fxRate(e.target.value);
      }
    });
    document.getElementById("naSaveBtn").addEventListener("click", async () => {
      const name = document.getElementById("naName").value.trim();
      if (!name) { CV.toast("請輸入名稱"); return; }
      const tp = document.getElementById("naType").value;
      const ccy = document.getElementById("naCcy").value;
      const bal = parseFloat(document.getElementById("naBal").value) || 0;
      const isCd = tp === "twd_cd" || tp === "fx_cd";
      const isFx = tp === "fx_cd";
      let rate = 0;
      const meta = {};
      if (isCd) {
        const sd = document.getElementById("naStart").value || today;
        const md = document.getElementById("naMat").value || defMat;
        rate = Number(((parseFloat(document.getElementById("naRatePct").value) || 0) / 100).toFixed(6));
        const expInt = calcCdExpectedInterest(bal, rate, sd, md, isFx);
        const dedupKey = `${tp}|${sd}|${ccy}-CD|${bal}|${Date.now()}`;
        meta.start_date = sd;
        meta.maturity_date = md;
        meta.expected_interest = expInt;
        meta.tx_dedup_key = dedupKey;
        const txMeta = { start_date: sd, maturity_date: md, rate, expected_interest: expInt };
        if (isFx) {
          const fxv = parseFloat(document.getElementById("naFx").value) || fxRate(ccy);
          meta.fx_rate = fxv;
          meta.orig_cost_twd = Math.round(bal * fxv);
          txMeta.fx_rate = fxv;
          txMeta.orig_cost_twd = Math.round(bal * fxv);
        }
        await upsertRow("fin_transactions", "transactions", {
          tx_type: tp, tx_date: sd, sell_date: null,
          symbol: `${ccy}-CD`, name, broker: name, currency: ccy,
          shares: 1, price: bal, sell_price: 0, amount: bal,
          realized_pnl: 0, dividend: 0, dedup_key: dedupKey, note: "", meta: txMeta
        });
      }
      await upsertRow("fin_accounts", "accounts", {
        acct_type: tp, name, institution: name,
        currency: ccy, balance: bal,
        rate, meta, sort_order: W.accounts.length + 1
      });
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast(isCd ? "已新增定存並同步至交易明細 ✓" : "已新增帳戶 ✓");
    });
    wAddModal.classList.add("open");
  }

  function openAddBillModal() {
    const ym = CV.getUi().ym;
    const prevYm = addMonthsToYm(ym, -1);
    document.getElementById("waTitle").textContent = `➕ 新增 ${ym} 銀行帳單`;
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">銀行 *</label><input id="nbillBank" class="inp" type="text" placeholder="例：華南" /></div>
        <div><label class="lbl">帳單類別 *</label><input id="nbillCard" class="inp" type="text" value="信用卡帳單" placeholder="例：信用卡帳單、信貸、房貸" /></div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin:-2px 0 8px;">
        ${["信用卡帳單", "房貸", "信貸", "保費"].map(cat => `<button type="button" class="mini-btn" data-nbill-cat="${cat}" style="padding:2px 8px;font-size:11px;">${cat}</button>`).join("")}
      </div>
      <div class="form-2" style="align-items:center;">
        <div><label class="lbl">應繳金額 NT$</label><input id="nbillAmt" class="inp" type="number" value="0" /></div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin-top:16px;cursor:pointer;">
          <input id="nbillAutopay" type="checkbox" checked /> 自動扣繳
        </label>
      </div>
      <div class="form-2">
        <div><label class="lbl">結帳日</label><input id="nbillStmt" class="inp" type="date" value="${prevYm}-25" /></div>
        <div><label class="lbl">繳款截止日</label><input id="nbillDue" class="inp" type="date" value="${ym}-10" /></div>
      </div>
      <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin-bottom:10px;">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;cursor:pointer;">
          <input id="nbillAddToTpl" type="checkbox" />
          <span>同步加入常駐銀行帳單清單（未來月份自動套用）</span>
        </label>
        <div id="nbillTplRulesWrap" style="display:none;margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);">
          <div class="form-2">
            <div>
              <label class="lbl">結帳日假日規則</label>
              <select id="nbillStmtRule" class="sel" style="font-size:11.5px;padding:5px 7px;">
                <option value="prev_biz" selected>遇假日提前營業日</option>
                <option value="fixed">固定該日（不調整）</option>
                <option value="next_biz">遇假日延後營業日</option>
              </select>
            </div>
            <div>
              <label class="lbl">繳款日假日規則</label>
              <select id="nbillDueRule" class="sel" style="font-size:11.5px;padding:5px 7px;">
                <option value="next_biz" selected>遇假日延後營業日</option>
                <option value="fixed">固定該日（不調整）</option>
                <option value="prev_biz">遇假日提前營業日</option>
              </select>
            </div>
          </div>
        </div>
      </div>
      <button id="nbillSaveBtn" type="button" class="primary-btn">加入本月帳單</button>`;
    document.querySelectorAll("[data-nbill-cat]").forEach(btn => btn.addEventListener("click", () => {
      const inp = document.getElementById("nbillCard");
      if (inp) inp.value = btn.dataset.nbillCat;
    }));
    const addToTplChk = document.getElementById("nbillAddToTpl");
    const tplRulesWrap = document.getElementById("nbillTplRulesWrap");
    addToTplChk.addEventListener("change", () => {
      tplRulesWrap.style.display = addToTplChk.checked ? "block" : "none";
    });
    document.getElementById("nbillSaveBtn").addEventListener("click", async () => {
      const bank = document.getElementById("nbillBank").value.trim();
      const card = document.getElementById("nbillCard").value.trim();
      if (!bank || !card) { CV.toast("請填寫銀行與帳單類別"); return; }
      const amt = parseFloat(document.getElementById("nbillAmt").value) || 0;
      const autopay = document.getElementById("nbillAutopay").checked;
      const stmtDt = document.getElementById("nbillStmt").value || "";
      const dueDt = document.getElementById("nbillDue").value || "";
      await upsertRow("fin_monthly_bills", "bills", {
        ym, bank, card_name: card, autopay, amount: amt, paid_amount: 0, prepaid_amount: 0,
        unpaid_amount: amt, statement_date: stmtDt, due_date: dueDt,
        paid_date: "", note: "", sort_order: W.bills.length + 1
      });
      let tplMsg = "";
      if (addToTplChk.checked) {
        await ensureBillTemplatesSeeded();
        const existingTxs = W.transactions.filter(tx => tx.tx_type === "bill_tpl");
        const dupTx = existingTxs.find(tx => billCardKey((tx.meta && tx.meta.bank) || tx.broker, (tx.meta && tx.meta.card_name) || "") === billCardKey(bank, card));
        const stmtDay = stmtDt ? parseInt(stmtDt.slice(8, 10), 10) || 0 : 0;
        const dueDay = dueDt ? parseInt(dueDt.slice(8, 10), 10) || 15 : 15;
        const stmtOffset = stmtDt && stmtDt.slice(0, 7) < ym ? -1 : 0;
        const tpl = {
          bank, card_name: card, autopay,
          stmt_day: stmtDay,
          stmt_offset: stmtOffset,
          stmt_rule: document.getElementById("nbillStmtRule").value,
          due_day: dueDay,
          due_rule: document.getElementById("nbillDueRule").value,
          default_amount: /房貸|信貸/.test(card) ? amt : 0,
          active: true,
          sort_order: existingTxs.length + 1,
          note: ""
        };
        await upsertRow("fin_transactions", "transactions", buildBillTplTxRow(tpl, dupTx));
        const nextYm = addMonthsToYm(ym, 1);
        const sRes = await syncTemplateToMonths(tpl, "", nextYm, { addMissing: true, updateUnpaid: false });
        tplMsg = sRes.added ? `，並加入常駐清單及 ${sRes.added} 個未來月份` : "，並已加入常駐銀行帳單清單";
      }
      wAddModal.classList.remove("open"); CV.renderAll(); CV.toast(`已新增帳單${tplMsg} ✓`);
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

          const ledgerTypes = new Set(["income", "expense", "transfer", "bk_recurring", "rsu_grant", "fire_plan", "etf_target", "policy_cov", "bill_tpl", "bk_payroll", "mom_cf"]);
          const hasLedgerInJson = transactions.some(x => ledgerTypes.has(x.tx_type));
          const preservedLedger = hasLedgerInJson ? [] : W.transactions.filter(x => ledgerTypes.has(x.tx_type));
          W.accounts = accounts; W.positions = positions; W.transactions = transactions.concat(preservedLedger);
          W.snapshots = snapshots; W.bills = bills;
          saveW();

          if (CV.isCloud()) {
            const sb = CV.getSb();
            for (const tbl of ["fin_accounts", "fin_positions", "fin_monthly_bills"]) {
              const { error } = await sb.from(tbl).delete().eq("owner_id", uid);
              if (error) throw error;
            }
            if (hasLedgerInJson) {
              const { error } = await sb.from("fin_transactions").delete().eq("owner_id", uid);
              if (error) throw error;
            } else {
              // Preserve existing daily bookkeeping, RSU grant schedules, bill templates, payroll sync & Mom Schwab ledger!
              const { error } = await sb.from("fin_transactions").delete().eq("owner_id", uid).not("tx_type", "in", "(income,expense,transfer,bk_recurring,rsu_grant,fire_plan,etf_target,policy_cov,bill_tpl,bk_payroll,mom_cf)");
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
    { id: "withhold",  icon: "🏛️", name: "薪資預扣",   pnlKey: "withholding" },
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
    { id: "salary",     icon: "💼", name: "薪資",       pnlKey: "salary" },
    { id: "bonus",      icon: "🧧", name: "獎金",       pnlKey: "salary" },
    { id: "inc_invest", icon: "📈", name: "投資收入",   pnlKey: "invest_ignore" },
    { id: "pension",    icon: "🏢", name: "福儲提撥",   pnlKey: "pension_match" },
    { id: "rsu",        icon: "🎁", name: "RSU歸屬",    pnlKey: "rsu" },
    { id: "int_c",      icon: "💵", name: "活存息",     pnlKey: "int_cash" },
    { id: "int_cd",     icon: "🏦", name: "定存息",     pnlKey: "int_twd_cd" },
    { id: "int_fx",     icon: "💱", name: "外幣定存息", pnlKey: "int_fx_cd" },
    { id: "int_ins",    icon: "🛡️", name: "儲蓄險息",   pnlKey: "int_fx_ins" },
    { id: "int_cc",     icon: "💳", name: "刷卡回饋",   pnlKey: "int_card" },
    { id: "int_inv",    icon: "🧾", name: "發票中獎",   pnlKey: "int_card" }
  ];

  function loadBkCfg() {
    try {
      const p = JSON.parse(localStorage.getItem(BK_CFG_KEY) || "null") || {};
      return {
        members: Array.isArray(p.members) && p.members.length ? p.members : DEFAULT_BK_MEMBERS.slice(),
        extraAccounts: Array.isArray(p.extraAccounts) ? p.extraAccounts : [],
        extraExpCats: Array.isArray(p.extraExpCats) ? p.extraExpCats : [],
        extraIncCats: Array.isArray(p.extraIncCats) ? p.extraIncCats : [],
        catOverrides: (p.catOverrides && typeof p.catOverrides === "object") ? p.catOverrides : {},
        acctOverrides: (p.acctOverrides && typeof p.acctOverrides === "object") ? p.acctOverrides : {},
        budgets: (p.budgets && typeof p.budgets === "object") ? p.budgets : {},
        recentTags: Array.isArray(p.recentTags) ? p.recentTags : []
      };
    } catch {
      return { members: DEFAULT_BK_MEMBERS.slice(), extraAccounts: [], extraExpCats: [], extraIncCats: [], catOverrides: {}, acctOverrides: {}, budgets: {}, recentTags: [] };
    }
  }
  let bkCfg = loadBkCfg();
  function saveBkCfg() { try { localStorage.setItem(BK_CFG_KEY, JSON.stringify(bkCfg)); } catch {} }

  const BK_ACCT_EMOJIS = ["💳", "💵", "🏦", "🏛️", "📲", "👛", "🪙", "💰", "🧾", "🚌", "🚇", "✈️", "🛍️", "🍎", "📱", "🟢", "🔵", "🟡", "🔴", "🟣", "⭐", "💎", "🏷️", "🏠"];
  const BK_CAT_EMOJIS = ["🍽️", "☕", "🍜", "🛍️", "🚇", "🚗", "⛽", "💡", "📱", "🏠", "🏡", "💳", "💵", "💸", "👕", "🎤", "🎮", "💄", "🍻", "📖", "🎓", "☂️", "🧾", "💊", "✈️", "🖥️", "🧸", "🐱", "🎁", "📈", "💼", "🧧"];

  function renderEmojiPickerBar(curEmoji, list, dataAttr = "data-pick-emoji") {
    return `
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 9px;padding:6px;background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;">
        ${list.map(ic => `
          <button type="button" ${dataAttr}="${ic}" style="width:32px;height:32px;border-radius:8px;border:1.5px solid ${curEmoji === ic ? "var(--primary)" : "transparent"};background:${curEmoji === ic ? "var(--primary-soft)" : "var(--surface)"};font-size:17px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;">${ic}</button>
        `).join("")}
      </div>`;
  }

  function bindEmojiPickerBar(inpId, dataAttr = "data-pick-emoji") {
    const inp = document.getElementById(inpId);
    if (!inp) return;
    const btns = Array.from(document.querySelectorAll(`[${dataAttr}]`));
    const syncHighlight = () => {
      const cur = inp.value.trim();
      btns.forEach(b => {
        const hit = b.getAttribute(dataAttr) === cur;
        b.style.borderColor = hit ? "var(--primary)" : "transparent";
        b.style.background = hit ? "var(--primary-soft)" : "var(--surface)";
      });
    };
    btns.forEach(b => b.addEventListener("click", () => {
      inp.value = b.getAttribute(dataAttr);
      syncHighlight();
    }));
    inp.addEventListener("input", syncHighlight);
  }

  function getBkCats(mode) {
    const isInc = mode === "income";
    const base = isInc ? DEFAULT_BK_INC_CATS : DEFAULT_BK_EXP_CATS;
    const extras = isInc ? (bkCfg.extraIncCats || []) : (bkCfg.extraExpCats || []);
    const ov = bkCfg.catOverrides || {};
    return [
      ...base.map(c => Object.assign({}, c, ov[c.id] || {}, { isDefault: true, origIcon: c.icon, origName: c.name, origPnlKey: c.pnlKey, hasOverride: Boolean(ov[c.id]) })),
      ...extras.map(c => Object.assign({}, c, { isDefault: false }))
    ];
  }

  // Safe arithmetic calculator parser (supports +, -, *, /, decimals, parentheses, full-width input — ZERO eval()!)
  function evalCalcExpr(raw, maxDecimals = 2) {
    const cleaned = String(raw || "")
      .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/．/g, ".")
      .replace(/＋/g, "+")
      .replace(/[−－]/g, "-")
      .replace(/[×＊]/g, "*")
      .replace(/[÷／]/g, "/")
      .replace(/（/g, "(")
      .replace(/）/g, ")")
      .replace(/,/g, "")
      .replace(/\s+/g, "");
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
    if (!Number.isFinite(res)) return NaN;
    const pow = Math.pow(10, Math.max(0, Math.min(8, Number(maxDecimals) || 0)));
    return Math.round(res * pow) / pow;
  }

  // ---- Universal Floating Calculator for ALL Numeric / Amount Inputs (Alongside Mobile Keyboard) ----
  let gCalcTarget = null;
  let gCalcExpr = "";
  let gCalcDecimals = 2;
  let gCalcFabEl = null;
  let gCalcBgEl = null;
  let gCalcHideTimer = null;

  function isCalcEligibleInput(el) {
    if (!el || el.tagName !== "INPUT" || el.disabled || el.readOnly) return false;
    if (el.id === "bkAmtInp") return false; // Entry form already has its own dedicated inline calculator
    if (el.closest && el.closest("#globalCalcSheet")) return false;
    const isNum = el.type === "number" || el.dataset.calc === "1";
    if (!isNum) return false;
    // Skip day-of-month / small integer pickers (e.g. 1-28, 1-31)
    const maxVal = el.max !== "" ? Number(el.max) : NaN;
    if (Number.isFinite(maxVal) && maxVal > 0 && maxVal <= 31) return false;
    return true;
  }

  function detectInputDecimals(el) {
    if (!el) return 2;
    const step = String(el.getAttribute("step") || "").trim().toLowerCase();
    if (step === "1") return 0;
    if (step === "any") return 4;
    if (step.includes(".")) {
      const dec = step.split(".")[1].length;
      return Math.max(2, Math.min(6, dec));
    }
    return 2;
  }

  function detectInputLabel(el) {
    if (!el) return "數值計算";
    const wrap = el.closest ? el.closest("div") : null;
    if (wrap) {
      const lbl = wrap.querySelector("label.lbl");
      if (lbl) {
        const txt = String(lbl.textContent || "").replace(/🧮.*$/, "").replace(/計算機/g, "").replace(/\*/g, "").trim();
        if (txt) return txt.slice(0, 26);
      }
    }
    return String(el.placeholder || "數值計算").slice(0, 26);
  }

  function formatCalcNum(val, decimals) {
    if (!Number.isFinite(val)) return "";
    const pow = Math.pow(10, Math.max(0, Math.min(6, decimals)));
    const rounded = Math.round(val * pow) / pow;
    return String(Object.is(rounded, -0) ? 0 : rounded);
  }

  function syncGlobalCalcFabPos() {
    if (!gCalcFabEl || !gCalcFabEl.classList.contains("open")) return;
    const vv = window.visualViewport;
    if (vv) {
      const kbHeight = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
      gCalcFabEl.style.bottom = kbHeight > 60
        ? `${Math.round(kbHeight + 12)}px`
        : "calc(74px + env(safe-area-inset-bottom, 0px))";
    }
  }

  function renderGlobalCalcDisplay() {
    const exprEl = document.getElementById("gCalcExprDisp");
    const prevEl = document.getElementById("gCalcPrevDisp");
    if (!exprEl || !prevEl) return;
    const shown = gCalcExpr || "0";
    exprEl.textContent = shown
      .replace(/\*/g, " × ")
      .replace(/\//g, " ÷ ")
      .replace(/\+/g, " + ")
      .replace(/(?!^)-/g, " − ");
    const hasOp = /[+\-*/]/.test(gCalcExpr.replace(/^-/, ""));
    const val = evalCalcExpr(gCalcExpr, gCalcDecimals);
    if (hasOp && Number.isFinite(val)) {
      prevEl.textContent = `= ${CV.fmt(val)}`;
    } else if (gCalcExpr && !Number.isFinite(val)) {
      prevEl.textContent = "請完成算式";
    } else {
      prevEl.textContent = "";
    }
  }

  function closeGlobalCalc(refocusKeyboard) {
    if (gCalcBgEl) gCalcBgEl.classList.remove("open");
    if (refocusKeyboard && gCalcTarget && document.body.contains(gCalcTarget)) {
      setTimeout(() => {
        try { gCalcTarget.focus(); } catch {}
      }, 30);
    }
  }

  function applyGlobalCalcResult() {
    if (!gCalcTarget || !document.body.contains(gCalcTarget)) {
      closeGlobalCalc(false);
      return;
    }
    const raw = gCalcExpr.trim();
    const val = raw ? evalCalcExpr(raw, gCalcDecimals) : 0;
    if (!Number.isFinite(val)) {
      CV.toast("算式尚未完成，請檢查輸入");
      return;
    }
    const minAttr = gCalcTarget.getAttribute("min");
    const minVal = minAttr !== null && minAttr !== "" ? Number(minAttr) : NaN;
    const finalVal = (Number.isFinite(minVal) && val < minVal) ? minVal : val;
    gCalcTarget.value = formatCalcNum(finalVal, gCalcDecimals);
    gCalcTarget.dispatchEvent(new Event("input", { bubbles: true }));
    gCalcTarget.dispatchEvent(new Event("change", { bubbles: true }));
    closeGlobalCalc(false);
    if (gCalcFabEl) gCalcFabEl.classList.remove("open");
    // Brief highlight feedback on updated input
    try {
      const prevOutline = gCalcTarget.style.boxShadow;
      gCalcTarget.style.boxShadow = "0 0 0 2.5px var(--emerald)";
      setTimeout(() => { if (gCalcTarget) gCalcTarget.style.boxShadow = prevOutline; }, 650);
    } catch {}
  }

  function handleGlobalCalcKey(k) {
    if (k === "C") {
      gCalcExpr = "";
    } else if (k === "BS") {
      gCalcExpr = gCalcExpr.slice(0, -1);
    } else if (k === "=") {
      const v = evalCalcExpr(gCalcExpr, gCalcDecimals);
      if (Number.isFinite(v)) gCalcExpr = formatCalcNum(v, gCalcDecimals);
    } else if (k === "OK") {
      applyGlobalCalcResult();
      return;
    } else if (["+", "-", "*", "/"].includes(k)) {
      if (!gCalcExpr) {
        if (k === "-") gCalcExpr = "-";
      } else if (/[+\-*/]$/.test(gCalcExpr)) {
        gCalcExpr = gCalcExpr.slice(0, -1) + k;
      } else {
        gCalcExpr += k;
      }
    } else if (k === ".") {
      const lastSeg = gCalcExpr.split(/[+\-*/]/).pop() || "";
      if (!lastSeg.includes(".")) gCalcExpr += lastSeg ? "." : "0.";
    } else {
      if (gCalcExpr === "0" && k !== "00") gCalcExpr = k;
      else if (gCalcExpr === "0" && k === "00") gCalcExpr = "0";
      else gCalcExpr += k;
    }
    renderGlobalCalcDisplay();
  }

  function openGlobalCalcForInput(targetEl, customTitle) {
    if (!targetEl) return;
    ensureGlobalCalcDom();
    gCalcTarget = targetEl;
    gCalcDecimals = detectInputDecimals(targetEl);
    const curRaw = String(targetEl.value || "").trim();
    gCalcExpr = (curRaw === "0" || curRaw === "0.00") ? "" : curRaw;
    const titleEl = document.getElementById("gCalcTitle");
    if (titleEl) titleEl.textContent = `🧮 計算機・${customTitle || detectInputLabel(targetEl)}`;
    try { targetEl.blur(); } catch {}
    if (gCalcFabEl) gCalcFabEl.classList.remove("open");
    renderGlobalCalcDisplay();
    gCalcBgEl.classList.add("open");
  }

  function ensureGlobalCalcDom() {
    if (gCalcFabEl && gCalcBgEl) return;
    gCalcFabEl = document.createElement("button");
    gCalcFabEl.id = "globalCalcFab";
    gCalcFabEl.type = "button";
    gCalcFabEl.className = "gcalc-fab";
    gCalcFabEl.textContent = "🧮 計算機";
    gCalcFabEl.addEventListener("pointerdown", e => {
      e.preventDefault();
      if (gCalcHideTimer) { clearTimeout(gCalcHideTimer); gCalcHideTimer = null; }
      if (gCalcTarget) openGlobalCalcForInput(gCalcTarget);
    });
    document.body.appendChild(gCalcFabEl);

    gCalcBgEl = document.createElement("div");
    gCalcBgEl.id = "globalCalcSheet";
    gCalcBgEl.className = "gcalc-bg";
    gCalcBgEl.innerHTML = `
      <div class="gcalc-sheet" role="dialog" aria-modal="true" aria-label="金額計算機">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;">
          <span id="gCalcTitle" style="font-size:13.5px;font-weight:900;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">🧮 計算機</span>
          <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
            <button type="button" id="gCalcUseKbBtn" class="mini-btn" style="padding:4px 8px;font-size:11px;">⌨️ 手機鍵盤</button>
            <button type="button" id="gCalcCloseBtn" class="icon-btn" style="width:28px;height:28px;font-size:13px;">✕</button>
          </div>
        </div>
        <div class="gcalc-disp">
          <div id="gCalcExprDisp" class="gcalc-expr">0</div>
          <div id="gCalcPrevDisp" class="gcalc-prev"></div>
        </div>
        <div class="gcalc-grid">
          <button type="button" class="gcalc-key fn" data-gck="C">C</button>
          <button type="button" class="gcalc-key fn" data-gck="BS">⌫</button>
          <button type="button" class="gcalc-key op" data-gck="/">÷</button>
          <button type="button" class="gcalc-key op" data-gck="*">×</button>
          <button type="button" class="gcalc-key" data-gck="7">7</button>
          <button type="button" class="gcalc-key" data-gck="8">8</button>
          <button type="button" class="gcalc-key" data-gck="9">9</button>
          <button type="button" class="gcalc-key op" data-gck="-">−</button>
          <button type="button" class="gcalc-key" data-gck="4">4</button>
          <button type="button" class="gcalc-key" data-gck="5">5</button>
          <button type="button" class="gcalc-key" data-gck="6">6</button>
          <button type="button" class="gcalc-key op" data-gck="+">+</button>
          <button type="button" class="gcalc-key" data-gck="1">1</button>
          <button type="button" class="gcalc-key" data-gck="2">2</button>
          <button type="button" class="gcalc-key" data-gck="3">3</button>
          <button type="button" class="gcalc-key op" data-gck="=">=</button>
          <button type="button" class="gcalc-key" data-gck="0">0</button>
          <button type="button" class="gcalc-key" data-gck="00">00</button>
          <button type="button" class="gcalc-key" data-gck=".">.</button>
          <button type="button" class="gcalc-key ok" data-gck="OK">✅ 套用</button>
        </div>
      </div>
    `;
    document.body.appendChild(gCalcBgEl);

    gCalcBgEl.addEventListener("click", e => { if (e.target === gCalcBgEl) closeGlobalCalc(false); });
    document.getElementById("gCalcCloseBtn").addEventListener("click", () => closeGlobalCalc(false));
    document.getElementById("gCalcUseKbBtn").addEventListener("click", () => closeGlobalCalc(true));
    gCalcBgEl.querySelectorAll("[data-gck]").forEach(btn => {
      btn.addEventListener("click", () => handleGlobalCalcKey(btn.dataset.gck));
    });
  }

  function initGlobalAmountCalculator() {
    ensureGlobalCalcDom();
    document.addEventListener("focusin", e => {
      const el = e.target;
      if (isCalcEligibleInput(el)) {
        if (gCalcHideTimer) { clearTimeout(gCalcHideTimer); gCalcHideTimer = null; }
        gCalcTarget = el;
        gCalcFabEl.classList.add("open");
        syncGlobalCalcFabPos();
      } else if (!el || !el.closest || !el.closest("#globalCalcSheet")) {
        if (gCalcFabEl) gCalcFabEl.classList.remove("open");
      }
    });
    document.addEventListener("focusout", () => {
      if (gCalcHideTimer) clearTimeout(gCalcHideTimer);
      gCalcHideTimer = setTimeout(() => {
        if (gCalcBgEl && gCalcBgEl.classList.contains("open")) return;
        const ae = document.activeElement;
        if (!isCalcEligibleInput(ae) && gCalcFabEl) gCalcFabEl.classList.remove("open");
      }, 180);
    });
    document.addEventListener("keydown", e => {
      if (!gCalcBgEl || !gCalcBgEl.classList.contains("open")) return;
      if (e.key === "Escape") { e.preventDefault(); closeGlobalCalc(false); }
      else if (e.key === "Enter") { e.preventDefault(); applyGlobalCalcResult(); }
      else if (e.key === "Backspace") { e.preventDefault(); handleGlobalCalcKey("BS"); }
      else if (/^[0-9.+\-*/]$/.test(e.key)) { e.preventDefault(); handleGlobalCalcKey(e.key); }
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncGlobalCalcFabPos);
      window.visualViewport.addEventListener("scroll", syncGlobalCalcFabPos);
    }
  }
  initGlobalAmountCalculator();

  function checkCardPoolRules(cardObj, poolId, amtTwd, excludeLogId = "") {
    if (!cardObj || !poolId || poolId === "__none__" || !CV.getCardCapPools) return null;
    const pools = CV.getCardCapPools(cardObj).filter(p => !p.isLegacy);
    const pool = pools.find(p => p.id === poolId);
    if (!pool) return null;
    const amt = Number(amtTwd) || 0;
    if (!(amt > 0)) return null;
    const issues = [];
    if (pool.min_tx > 0 && amt < pool.min_tx) {
      issues.push({
        kind: "min_tx",
        title: "未達單筆低消門檻（恐無加碼回饋）",
        detail: `「${pool.name}」需單筆滿 NT$ ${CV.fmt(pool.min_tx)}，本筆為 NT$ ${CV.fmt(amt)}（尚差 NT$ ${CV.fmt(pool.min_tx - amt)}）。`
      });
    }
    let used = CV.getPoolCapSpend ? CV.getPoolCapSpend(cardObj, pool) : 0;
    if (excludeLogId && CV.getStore) {
      const prevLog = ((CV.getStore().logs) || []).find(l => l.id === excludeLogId);
      const prevMeta = (prevLog && CV.getMeta) ? CV.getMeta(prevLog.note) : {};
      if (prevLog && prevLog.card_id === cardObj.id && prevMeta.pool_id === pool.id) {
        used = Math.max(0, used - (Number(prevLog.amount) || 0));
      }
    }
    const rem = pool.cap > 0 ? Math.max(0, pool.cap - used) : null;
    if (pool.cap > 0 && used >= pool.cap) {
      issues.push({
        kind: "cap_full",
        title: "加碼額度池已刷滿（100%）",
        detail: `「${pool.name}」本期已刷 NT$ ${CV.fmt(used)} / NT$ ${CV.fmt(pool.cap)}，已無剩餘加碼額度。`
      });
    } else if (pool.cap > 0 && amt > rem) {
      issues.push({
        kind: "cap_over",
        title: "本筆將超出剩餘加碼額度",
        detail: `「${pool.name}」本期僅剩 NT$ ${CV.fmt(rem)}，本筆 NT$ ${CV.fmt(amt)} 將超出 NT$ ${CV.fmt(amt - rem)}。`
      });
    }
    if (!issues.length) return null;
    return { card: cardObj, pool, amt, used, rem, issues };
  }

  function openCardRuleWarnModal(checkRes, onDecision) {
    if (!checkRes || !checkRes.issues || !checkRes.issues.length) {
      onDecision("force");
      return;
    }
    const { card, pool, issues } = checkRes;
    const hasHardBlock = issues.some(x => x.kind === "min_tx" || x.kind === "cap_full");
    document.getElementById("waTitle").textContent = "⚠️ 信用卡活動規則提醒";
    document.getElementById("waBody").innerHTML = `
      <div class="bk-rule-alert" style="margin-bottom:10px;padding:11px 12px;">
        <div style="font-size:13.5px;font-weight:800;margin-bottom:6px;">
          💳 ${CV.esc(card.name)}・🎯 ${CV.esc(pool.name)}
        </div>
        ${issues.map(it => `
          <div style="margin-top:5px;line-height:1.5;">
            <div style="font-weight:800;font-size:12.5px;">• ${CV.esc(it.title)}</div>
            <div style="font-size:12px;opacity:0.92;">${CV.esc(it.detail)}</div>
          </div>`).join("")}
        ${pool.rate ? `<div style="margin-top:7px;padding-top:6px;border-top:1px dashed color-mix(in srgb,var(--rose) 30%,transparent);font-size:11px;opacity:0.9;">活動說明：${CV.esc(pool.rate)}</div>` : ""}
      </div>
      <div class="small-muted" style="margin-bottom:10px;line-height:1.45;">
        ${hasHardBlock
          ? "建議改刷其他主力卡，或改以「一般消費」記錄（避免誤佔此加碼額度池的進度）。"
          : "您可調整金額／改刷其他卡，或選擇是否仍計入此加碼額度池。"}
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button id="crwGeneralBtn" type="button" class="primary-btn" style="width:100%;">⚪ 改以一般消費儲存（不佔加碼額度池）</button>
        <button id="crwCancelBtn" type="button" class="ghost-btn" style="width:100%;">💳 返回修改（換卡或調整金額）</button>
        <button id="crwForceBtn" type="button" class="mini-btn" style="width:100%;padding:8px 10px;color:var(--rose);font-weight:700;">⚠️ 仍要計入「${CV.esc(pool.name)}」並儲存</button>
      </div>`;
    document.getElementById("crwGeneralBtn").addEventListener("click", () => {
      wAddModal.classList.remove("open");
      onDecision("general");
    });
    document.getElementById("crwCancelBtn").addEventListener("click", () => {
      wAddModal.classList.remove("open");
      onDecision("cancel");
    });
    document.getElementById("crwForceBtn").addEventListener("click", () => {
      wAddModal.classList.remove("open");
      onDecision("force");
    });
    wAddModal.classList.add("open");
  }

  let bkState = {
    sub: "calendar",        // calendar | entry | history | recurring
    mode: "expense",        // expense | income | transfer
    expr: "",
    calcOpen: false,
    catId: "food",
    member: "自己",
    acctKey: "acct_cash",
    toAcctKey: "acct_bank",
    ccy: "TWD",
    fxFee: true,
    date: "",
    calYm: "",
    calDate: "",
    tag: "",
    photos: [],             // up to 3 compressed data URLs
    note: "",
    syncCardCap: false,
    cardId: "",
    cardChannel: "",
    cardPoolId: "",
    viewScope: "month",     // month | year | all
    viewYm: "",
    viewYear: "",
    statFlow: "expense",    // expense | income
    statTab: "cat",         // cat | acct | member
    searchQ: "",
    filterType: "all",      // all | expense | income | transfer
    filterMember: "all",
    filterAcct: "all",
    filterCat: "all",
    filterPnl: "all",
    showLimit: 60
  };

  const BK_PIE_COLORS = [
    "#0A84FF", "#EF4444", "#F59E0B", "#EAB308", "#84CC16",
    "#22C55E", "#10B981", "#14B8A6", "#EC4899", "#C084FC",
    "#8B5CF6", "#6366F1", "#06B6D4", "#F97316", "#64748B",
    "#E11D48", "#0284C7", "#D97706", "#059669", "#7C3AED"
  ];
  function buildBkPieSvg(items, total) {
    if (!items.length || total <= 0) return "";
    const cx = 80, cy = 80, r = 74;
    if (items.length === 1) {
      const it = items[0];
      return `<svg class="bk-pie-svg" viewBox="0 0 160 160">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="${it.color}" data-bk-rank="${CV.esc(it.key)}" style="cursor:pointer;">
          <title>${CV.esc(it.label)}: NT$${CV.fmt(it.sum)} (100%)</title>
        </circle>
      </svg>`;
    }
    let startAng = -Math.PI / 2;
    const paths = items.map(it => {
      const frac = it.sum / total;
      const sweep = frac * Math.PI * 2;
      const endAng = startAng + sweep;
      const x1 = cx + r * Math.cos(startAng);
      const y1 = cy + r * Math.sin(startAng);
      const x2 = cx + r * Math.cos(endAng);
      const y2 = cy + r * Math.sin(endAng);
      const largeArc = sweep > Math.PI ? 1 : 0;
      const d = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      startAng = endAng;
      return `<path d="${d}" fill="${it.color}" stroke="var(--surface)" stroke-width="0.9" data-bk-rank="${CV.esc(it.key)}" style="cursor:pointer;"><title>${CV.esc(it.label)}: NT$${CV.fmt(it.sum)} (${(frac * 100).toFixed(2)}%)</title></path>`;
    }).join("");
    return `<svg class="bk-pie-svg" viewBox="0 0 160 160">${paths}</svg>`;
  }
  function fmtCalAmt(n) {
    const a = Math.abs(Math.round(Number(n) || 0));
    if (a <= 0) return "";
    if (a >= 10000) return `${(a / 10000).toFixed(a >= 100000 ? 0 : 1)}萬`;
    return CV.fmt(a);
  }

  const ZH_DOW = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];
  function fmtZhDateWithDow(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "";
    const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    return `${y}年${m}月${d}日 ${ZH_DOW[dt.getDay()]}`;
  }
  function shiftYmdDays(ymd, deltaDays) {
    const [y, m, d] = String(ymd || CV.localToday()).slice(0, 10).split("-").map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  }
  function compressReceiptPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("讀取圖片失敗"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("無法解析圖片格式"));
        img.onload = () => {
          const maxSide = 900;
          let w = img.width, h = img.height;
          if (w > maxSide || h > maxSide) {
            if (w >= h) { h = Math.round(h * maxSide / w); w = maxSide; }
            else { w = Math.round(w * maxSide / h); h = maxSide; }
          }
          const cvs = document.createElement("canvas");
          cvs.width = w; cvs.height = h;
          cvs.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve(cvs.toDataURL("image/jpeg", 0.72));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function openPhotoLightbox(src) {
    document.getElementById("waTitle").textContent = "📷 收據照片檢視";
    document.getElementById("waBody").innerHTML = `
      <div style="text-align:center;">
        <img src="${src}" alt="receipt" style="max-width:100%;max-height:68vh;border-radius:12px;border:1px solid var(--border);" />
      </div>
    `;
    wAddModal.classList.add("open");
  }

  // ---- iOS-Style Picker Sheets (Category Grid + Account List + Member List) ----
  function openBkCatPickerModal() {
    const isExp = bkState.mode === "expense";
    const cats = getBkCats(bkState.mode);
    const curYm = (bkState.date || CV.localToday()).slice(0, 7);
    const curBudget = isExp ? (Number((bkCfg.budgets || {})[bkState.catId]) || 0) : 0;

    document.getElementById("waTitle").textContent = isExp ? "🏷️ 選擇支出類別" : "🏷️ 選擇收入類別";
    document.getElementById("waBody").innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
        <button type="button" id="pickManageCatBtn" class="mini-btn" style="color:var(--primary);">⚙️ 編輯類別與圖示</button>
      </div>
      <div class="bk-cat-grid" style="margin-bottom:12px;">
        ${cats.map(c => {
          const b = isExp ? (Number((bkCfg.budgets || {})[c.id]) || 0) : 0;
          return `
            <button type="button" class="bk-cat-btn ${bkState.catId === c.id ? "active" : ""}" data-pick-cat="${CV.esc(c.id)}">
              <span class="bk-ic">${c.icon}</span>
              <span>${CV.esc(c.name)}</span>
              ${b > 0 ? `<span style="font-size:9px;color:var(--muted);">預算${fmtWan(b)}</span>` : ""}
            </button>`;
        }).join("")}
        <button type="button" class="bk-cat-btn" id="pickAddCatBtn" style="border-style:dashed;color:var(--primary);">
          <span class="bk-ic">➕</span>
          <span>新增類別</span>
        </button>
      </div>
      ${isExp ? `
        <div style="background:var(--surface-soft);border:1px solid var(--border);border-radius:12px;padding:10px 12px;">
          <div style="font-size:12px;font-weight:800;margin-bottom:6px;">🎯 設定目前類別月預算（選填・輸入 0 清除）</div>
          <div style="display:flex;gap:6px;">
            <input id="pickCatBudgetInp" class="inp" type="number" min="0" value="${curBudget || ""}" placeholder="例：30000（設完會顯示剩餘預算）" style="flex:1;" />
            <button id="pickCatBudgetSave" type="button" class="primary-btn" style="width:auto;padding:8px 12px;">儲存預算</button>
          </div>
          <div class="small-muted" style="margin-top:4px;">設定後在記帳畫面選擇此類別時會自動顯示 ${curYm} 剩餘預算。</div>
        </div>` : ""}
    `;
    document.querySelectorAll("[data-pick-cat]").forEach(b => b.addEventListener("click", () => {
      bkState.catId = b.dataset.pickCat;
      bkState.cardChannel = "";
      wAddModal.classList.remove("open");
      renderBookkeeping();
    }));
    const addBtn = document.getElementById("pickAddCatBtn");
    if (addBtn) addBtn.addEventListener("click", () => openAddBkCatModal(bkState.mode, null));
    const mgCatBtn = document.getElementById("pickManageCatBtn");
    if (mgCatBtn) mgCatBtn.addEventListener("click", () => openManageBkCatModal(bkState.mode));
    const saveBBtn = document.getElementById("pickCatBudgetSave");
    if (saveBBtn) saveBBtn.addEventListener("click", () => {
      const val = Math.max(0, Math.round(parseFloat(document.getElementById("pickCatBudgetInp").value) || 0));
      if (!bkCfg.budgets) bkCfg.budgets = {};
      if (val > 0) bkCfg.budgets[bkState.catId] = val;
      else delete bkCfg.budgets[bkState.catId];
      saveBkCfg();
      wAddModal.classList.remove("open");
      renderBookkeeping();
      CV.toast(val > 0 ? `已設定本月預算 NT$${CV.fmt(val)} ✓` : "已清除此類別預算");
    });
    wAddModal.classList.add("open");
  }

  function openBkAcctPickerModal(targetField = "acctKey") {
    const allAccts = getAllBkAccounts();
    const curVal = bkState[targetField];
    document.getElementById("waTitle").textContent = targetField === "toAcctKey" ? "📥 選擇轉入帳戶" : "💳 選擇帳戶";
    document.getElementById("waBody").innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:6px;">
        <button type="button" id="pickManageAcctBtn" class="mini-btn" style="color:var(--primary);">⚙️ 管理／編輯帳戶</button>
      </div>
      <div>
        ${allAccts.map(a => `
          <div class="bk-ios-list-item ${curVal === a.id ? "active" : ""}" data-pick-acct="${CV.esc(a.id)}">
            <span style="display:flex;align-items:center;gap:9px;font-size:14.5px;">
              <span class="bk-row-ic">${a.icon}</span>
              <span>${CV.esc(a.name)}</span>
            </span>
            <span style="font-weight:900;">${curVal === a.id ? "✓" : ""}</span>
          </div>`).join("")}
      </div>
    `;
    document.querySelectorAll("[data-pick-acct]").forEach(el => el.addEventListener("click", () => {
      const id = el.dataset.pickAcct;
      bkState[targetField] = id;
      if (targetField === "acctKey") {
        const picked = allAccts.find(a => a.id === id);
        if (picked && picked.isCard && bkState.mode === "expense") {
          bkState.syncCardCap = true;
          if (picked.cardId && bkState.cardId !== picked.cardId) {
            bkState.cardId = picked.cardId;
            bkState.cardChannel = "";
            bkState.cardPoolId = "";
          }
        } else {
          bkState.syncCardCap = false;
        }
      }
      wAddModal.classList.remove("open");
      renderBookkeeping();
    }));
    document.getElementById("pickManageAcctBtn").addEventListener("click", () => openManageBkMetaModal("account"));
    wAddModal.classList.add("open");
  }

  function openBkMemPickerModal() {
    document.getElementById("waTitle").textContent = "👥 選擇成員";
    document.getElementById("waBody").innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:6px;">
        <button type="button" id="pickManageMemBtn" class="mini-btn" style="color:var(--primary);">⚙️ 編輯成員清單</button>
      </div>
      <div>
        ${bkCfg.members.map(m => `
          <div class="bk-ios-list-item ${bkState.member === m ? "active" : ""}" data-pick-mem="${CV.esc(m)}">
            <span style="font-size:14.5px;">${CV.esc(m)}</span>
            <span style="font-weight:900;">${bkState.member === m ? "✓" : ""}</span>
          </div>`).join("")}
      </div>
    `;
    document.querySelectorAll("[data-pick-mem]").forEach(el => el.addEventListener("click", () => {
      bkState.member = el.dataset.pickMem;
      wAddModal.classList.remove("open");
      renderBookkeeping();
    }));
    document.getElementById("pickManageMemBtn").addEventListener("click", () => openManageBkMetaModal("member"));
    wAddModal.classList.add("open");
  }

  // ============================================================================
  // 🔁 Recurring Income/Expense & Installments Engine (tx_type = "bk_recurring")
  //    Synced natively via fin_transactions — ZERO new SQL table needed!
  // ============================================================================
  const REC_FREQ_OPTS = [
    { key: "monthly",    label: "每個月",   monthlyFactor: 1 },
    { key: "weekly",     label: "每週",     monthlyFactor: 4.333 },
    { key: "biweekly",   label: "每兩週",   monthlyFactor: 2.167 },
    { key: "bimonthly",  label: "每兩個月", monthlyFactor: 0.5 },
    { key: "quarterly",  label: "每季",     monthlyFactor: 1 / 3 },
    { key: "semiannual", label: "每半年",   monthlyFactor: 1 / 6 },
    { key: "yearly",     label: "每年",     monthlyFactor: 1 / 12 },
    { key: "daily",      label: "每天",     monthlyFactor: 30 }
  ];
  const REC_HOLIDAY_OPTS = [
    { key: "none",         label: "不調整" },
    { key: "prev_workday", label: "遇週六日提前至週五" },
    { key: "next_workday", label: "遇週六日順延至週一" }
  ];

  function stepRecDate(startYmd, freq, stepIdx) {
    const [sy, sm, sd] = String(startYmd || CV.localToday()).slice(0, 10).split("-").map(Number);
    if (stepIdx === 0) return `${sy}-${String(sm).padStart(2, "0")}-${String(sd).padStart(2, "0")}`;
    if (freq === "daily") return shiftYmdDays(startYmd, stepIdx);
    if (freq === "weekly") return shiftYmdDays(startYmd, stepIdx * 7);
    if (freq === "biweekly") return shiftYmdDays(startYmd, stepIdx * 14);
    const monthMul = freq === "bimonthly" ? 2 : (freq === "quarterly" ? 3 : (freq === "semiannual" ? 6 : (freq === "yearly" ? 12 : 1)));
    const totalM = (sm - 1) + stepIdx * monthMul;
    const ty = sy + Math.floor(totalM / 12);
    const tm = ((totalM % 12) + 12) % 12 + 1;
    const maxD = new Date(ty, tm, 0).getDate();
    const td = Math.min(sd, maxD);
    return `${ty}-${String(tm).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
  }

  function applyHolidayRule(ymd, holidayRule) {
    if (!holidayRule || holidayRule === "none") return ymd;
    const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
    const dow = new Date(y, m - 1, d).getDay(); // 0=Sun, 6=Sat
    if (dow === 6) return shiftYmdDays(ymd, holidayRule === "prev_workday" ? -1 : 2);
    if (dow === 0) return shiftYmdDays(ymd, holidayRule === "prev_workday" ? -2 : 1);
    return ymd;
  }

  function computeRecSchedule(cfg, upToDate, maxSearch = 240) {
    const start = cfg.start_date || CV.localToday();
    const freq = cfg.freq || "monthly";
    const byInst = !!cfg.by_installments;
    const instTotal = byInst ? Math.max(1, parseInt(cfg.installments, 10) || 1) : 0;
    const endDate = (!byInst && cfg.end_date) ? cfg.end_date : "";
    const hol = cfg.holiday_rule || "none";
    const out = [];
    const cap = byInst ? Math.min(instTotal, maxSearch) : maxSearch;
    for (let i = 0; i < cap; i++) {
      const baseDate = stepRecDate(start, freq, i);
      const postDate = applyHolidayRule(baseDate, hol);
      if (endDate && postDate > endDate) break;
      if (upToDate && postDate > upToDate) break;
      out.push({ index: i + 1, baseDate, postDate });
    }
    return out;
  }

  function previewNextRecDates(cfg, refDate) {
    const today = refDate || CV.localToday();
    const start = cfg.start_date || today;
    const freq = cfg.freq || "monthly";
    const byInst = !!cfg.by_installments;
    const instTotal = byInst ? Math.max(1, parseInt(cfg.installments, 10) || 1) : 0;
    const endDate = (!byInst && cfg.end_date) ? cfg.end_date : "";
    const hol = cfg.holiday_rule || "none";
    const upcoming = [];
    let lastDate = "";
    const cap = byInst ? Math.min(instTotal, 360) : 360;
    for (let i = 0; i < cap; i++) {
      const baseDate = stepRecDate(start, freq, i);
      const postDate = applyHolidayRule(baseDate, hol);
      if (endDate && postDate > endDate) break;
      lastDate = postDate;
      if (postDate >= today && upcoming.length < 2) {
        upcoming.push({ index: i + 1, postDate });
      }
      if (!byInst && upcoming.length >= 2) break;
    }
    return { next: upcoming[0] || null, nextNext: upcoming[1] || null, lastDate };
  }

  let recRunning = false;
  async function runDueRecurringRules(silent = false) {
    if (recRunning) return 0;
    const rules = W.transactions.filter(tx => tx.tx_type === "bk_recurring" && (!tx.meta || tx.meta.active !== false));
    recRunning = true;
    try {
      const today = CV.localToday();
      const curYm = today.slice(0, 7);
      const loanPosted = await syncLoanScheduleToBookkeeping(curYm, { onlyDueUpToToday: true, silent: true }).catch(() => 0);
      const rsuVestRes = await syncDueRsuVestsToAssets(curYm, { onlyDueUpToToday: true, silent: true, syncCashflow: true }).catch(() => ({ postedTx: 0, postedCf: 0, postedShares: 0 }));
      const payrollPosted = await syncDuePayrollAndRsuToBookkeeping(curYm, { onlyDueUpToToday: true, silent: true }).catch(() => 0);
      const autoExtra = loanPosted + payrollPosted + rsuVestRes.postedTx + rsuVestRes.postedCf;
      if (!rules.length) {
        if (!silent) {
          const parts = [];
          if (loanPosted > 0) parts.push(`房信貸 ${loanPosted} 筆`);
          if (rsuVestRes.postedTx > 0) parts.push(`RSU 歸屬 ${rsuVestRes.postedTx} 筆（GOOG +${rsuVestRes.postedShares} 股）`);
          if (payrollPosted > 0) parts.push(`薪資／福儲／預扣／RSU 記帳 ${payrollPosted} 筆`);
          CV.toast(parts.length ? `⚡ 已自動補入本月到期 ${parts.join("、")} ✓` : "目前沒有到期固定收支、薪資或房信貸需補入");
        }
        return autoExtra;
      }
      const existingDedup = new Set(W.transactions.map(x => x.dedup_key).filter(Boolean));
      const newRows = [];
      const dirtyYms = new Set();
      const uid = CV.getUser() ? CV.getUser().id : "local";

      for (const rule of rules) {
        const m = rule.meta || {};
        const dueList = computeRecSchedule(m, today, 120);
        for (const occ of dueList) {
          const dkey = `rec|${rule.id}|${occ.index}`;
          if (existingDedup.has(dkey)) continue;
          existingDedup.add(dkey);

          const recMode = m.rec_mode === "income" ? "income" : "expense";
          const perAmt = Number(rule.amount) || 0;
          const targetYm = occ.postDate.slice(0, 7);
          const instTag = m.by_installments ? `[第${occ.index}/${m.installments}期]` : "[固定]";
          const fullNote = [instTag, m.title || rule.name, m.note || ""].filter(Boolean).join(" ");

          let ccLogId = "";
          if (recMode === "expense" && m.sync_card_cap && m.card_id && CV.upsertLog) {
            ccLogId = CV.uuid();
            try {
              await CV.upsertLog({
                id: ccLogId,
                card_id: m.card_id,
                benefit_id: null,
                log_type: "spend",
                period_ym: targetYm,
                log_date: occ.postDate,
                amount: perAmt,
                saved_value: 0,
                title: `${m.cat_icon || "🔁"} ${m.cat_name || rule.name}`,
                note: `[固定收支] ${fullNote}`
              });
            } catch (e) { ccLogId = ""; }
          }

          newRows.push({
            id: CV.uuid(),
            owner_id: uid,
            tx_type: recMode,
            tx_date: occ.postDate,
            sell_date: occ.postDate,
            symbol: m.pnl_key || (recMode === "income" ? "salary" : "living"),
            name: `${m.cat_icon || "🔁"} ${m.cat_name || "固定收支"}`,
            broker: targetYm,
            currency: "TWD",
            shares: 1,
            price: perAmt,
            sell_price: 0,
            amount: perAmt,
            realized_pnl: 0,
            dividend: 0,
            dedup_key: dkey,
            note: fullNote,
            meta: {
              sync_pnl: true,
              recurring_id: rule.id,
              recurring_title: m.title || "",
              installment_no: m.by_installments ? occ.index : null,
              installment_total: m.by_installments ? Number(m.installments) : null,
              cat_id: m.cat_id || "food",
              cat_name: m.cat_name || "",
              pnl_key: m.pnl_key || (recMode === "income" ? "salary" : "living"),
              member: m.member || "自己",
              account_id: m.account_id || "acct_cash",
              account_name: m.account_name || "現金",
              tag: m.tag || "",
              card_id: ccLogId ? m.card_id : "",
              cc_log_id: ccLogId,
              orig_ccy: "TWD",
              orig_amt: perAmt,
              fx_rate: 1
            }
          });
          dirtyYms.add(targetYm);
        }
      }

      if (!newRows.length) {
        if (!silent) {
          const parts = [];
          if (loanPosted > 0) parts.push(`房信貸 ${loanPosted} 筆`);
          if (payrollPosted > 0) parts.push(`薪資／福儲／預扣／RSU ${payrollPosted} 筆`);
          CV.toast(parts.length ? `⚡ 已自動補入本月到期 ${parts.join("、")} ✓` : "✅ 所有到期固定收支、薪資與房信貸皆已入帳，無需補帳");
        }
        return autoExtra;
      }

      if (CV.isCloud()) {
        await batchUpsert("fin_transactions", newRows, "id");
      }
      W.transactions = newRows.concat(W.transactions);
      saveW();

      // Update affected monthly snapshots (loan keys use exact overwrite from bookkeeping to prevent double-counting!)
      for (const r of newRows) {
        const snap = W.snapshots.find(s => s.ym === r.broker && !s.is_forecast);
        if (!snap) continue;
        const d = ensureSnapDetails(snap);
        if (r.tx_type === "income") {
          applyIncomePnlSync(d, r.broker, r.symbol, Number(r.amount) || 0);
        } else if (OVERWRITE_EXP_PNL_KEYS.has(r.symbol)) d.exp[r.symbol] = sumMonthBookkeeping(r.broker).exp[r.symbol];
        else d.exp[r.symbol] = Math.round((Number(d.exp[r.symbol]) || 0) + r.amount);
      }
      if (dirtyYms.size) await recalcAllSnapshots(true, dirtyYms);
      CV.renderAll();
      CV.toast(`🔁 已自動產生 ${newRows.length + loanPosted} 筆到期排程並同步月損益 ✓`);
      return newRows.length + loanPosted;
    } finally {
      recRunning = false;
    }
  }

  function openRecurringModal(existingRule) {
    const isNew = !existingRule;
    const em = (existingRule && existingRule.meta) || {};
    let recMode = em.rec_mode === "income" ? "income" : "expense";
    const allAccts = getAllBkAccounts();
    const cards = (CV.getStore && CV.getStore().cards) || [];
    const defStart = em.start_date || CV.localToday();

    function buildCatOptions(mode, selId) {
      const pool = getBkCats(mode);
      const match = pool.find(c => c.id === selId) || pool[0];
      return pool.map(c => `<option value="${CV.esc(c.id)}" ${match.id === c.id ? "selected" : ""}>${c.icon} ${CV.esc(c.name)}</option>`).join("");
    }

    document.getElementById("waTitle").textContent = isNew ? "🔁 新增固定收支／分期" : "✏️ 編輯固定收支／分期";
    document.getElementById("waBody").innerHTML = `
      <div class="bk-topbar" style="margin-bottom:10px;">
        <div class="bk-seg-capsule two" style="margin:0 auto;">
          <button type="button" class="bk-seg-btn ${recMode === "expense" ? "active" : ""}" data-rmode="expense">支出</button>
          <button type="button" class="bk-seg-btn ${recMode === "income" ? "active" : ""}" data-rmode="income">收入</button>
        </div>
        <button type="button" id="recSaveTopBtn" class="bk-amber-pill">儲存</button>
      </div>

      <!-- Card 1: Basic Info -->
      <div class="bk-ios-card">
        <div class="bk-ios-row" style="cursor:default;">
          <input id="recTitleInp" class="bk-borderless-inp" type="text" value="${CV.esc(em.title || "")}" placeholder="標題 例：房租、Netflix、iPhone 12期分期" />
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">金額</span>
          <input id="recAmtInp" class="bk-borderless-inp" type="number" step="any" min="0" value="${existingRule ? Number(existingRule.amount) || "" : ""}" placeholder="金額 例：3,000" style="text-align:right;font-weight:800;font-size:16px;" />
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">類別</span>
          <select id="recCatSel" class="sel" style="width:auto;border:none;background:transparent;text-align:right;font-weight:700;padding:4px;">
            ${buildCatOptions(recMode, em.cat_id)}
          </select>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">帳戶</span>
          <select id="recAcctSel" class="sel" style="width:auto;border:none;background:transparent;text-align:right;font-weight:700;padding:4px;">
            ${allAccts.map(a => `<option value="${CV.esc(a.id)}" ${(em.account_id || allAccts[0].id) === a.id ? "selected" : ""}>${a.icon} ${CV.esc(a.name)}</option>`).join("")}
          </select>
        </div>
        <div id="recCcSyncWrap" style="display:${recMode === "expense" && cards.length ? "flex" : "none"};align-items:center;justify-content:space-between;padding:8px 2px;border-bottom:1px solid var(--border);font-size:12.5px;">
          <span style="color:var(--primary);font-weight:700;">💳 自動計入信用卡額度</span>
          <label class="bk-switch"><input type="checkbox" id="recSyncCcChk" ${em.sync_card_cap ? "checked" : ""} /><span class="bk-slider"></span></label>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">成員</span>
          <select id="recMemSel" class="sel" style="width:auto;border:none;background:transparent;text-align:right;font-weight:700;padding:4px;">
            ${bkCfg.members.map(m => `<option value="${CV.esc(m)}" ${(em.member || "自己") === m ? "selected" : ""}>${CV.esc(m)}</option>`).join("")}
          </select>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <input id="recTagInp" class="bk-borderless-inp" type="text" value="${CV.esc(em.tag || "")}" placeholder="標籤（選填，例：#固定月費 #分期）" />
          <span style="opacity:0.65;">🏷️</span>
        </div>
      </div>

      <!-- Card 2: Schedule & Installments (Exact match to reference screenshot!) -->
      <div class="bk-ios-card">
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">重複</span>
          <select id="recFreqSel" class="sel" style="width:auto;border:none;background:transparent;text-align:right;font-weight:700;padding:4px;">
            ${REC_FREQ_OPTS.map(f => `<option value="${f.key}" ${(em.freq || "monthly") === f.key ? "selected" : ""}>${f.label}</option>`).join("")}
          </select>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">按期數（分期付款）</span>
          <label class="bk-switch"><input type="checkbox" id="recByInstChk" ${em.by_installments ? "checked" : ""} /><span class="bk-slider"></span></label>
        </div>
        <div id="recInstWrap" style="display:${em.by_installments ? "block" : "none"};padding:8px 2px 10px;border-bottom:1px solid var(--border);background:var(--surface-soft);border-radius:10px;margin:4px 0 6px;padding:8px 10px;">
          <div class="form-2" style="margin-bottom:6px;">
            <div>
              <label class="lbl">總期數（期）</label>
              <input id="recInstCntInp" class="inp" type="number" min="2" max="360" value="${em.installments || 12}" />
            </div>
            <div>
              <label class="lbl">上方金額屬於</label>
              <select id="recAmtBasisSel" class="sel">
                <option value="per" selected>每期固定金額</option>
                <option value="total">總金額（自動÷期數）</option>
              </select>
            </div>
          </div>
          <div id="recInstHint" class="small-muted" style="color:var(--primary);font-weight:700;"></div>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">開始日期</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span id="recStartFmt" style="font-size:13.5px;font-weight:700;">${fmtZhDateWithDow(defStart)}</span>
            <input id="recStartInp" class="inp" type="date" value="${CV.esc(defStart)}" style="width:132px;padding:4px 6px;font-size:12px;" />
          </div>
        </div>
        <div class="bk-ios-row" id="recEndRow" style="cursor:default;display:${em.by_installments ? "none" : "flex"};">
          <span class="bk-row-left">結束日期</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" id="recNeverEndChk" ${!em.end_date ? "checked" : ""} /> 永不結束
            </label>
            <input id="recEndInp" class="inp" type="date" value="${CV.esc(em.end_date || "")}" style="width:126px;padding:4px 6px;font-size:12px;display:${em.end_date ? "inline-block" : "none"};" />
          </div>
        </div>
        <div class="bk-ios-row" style="cursor:default;">
          <span class="bk-row-left">假日調整</span>
          <select id="recHolSel" class="sel" style="width:auto;border:none;background:transparent;text-align:right;font-weight:700;padding:4px;">
            ${REC_HOLIDAY_OPTS.map(h => `<option value="${h.key}" ${(em.holiday_rule || "none") === h.key ? "selected" : ""}>${h.label}</option>`).join("")}
          </select>
        </div>
      </div>

      <!-- Live Auto-Schedule Preview -->
      <div id="recSchedPreview" style="padding:6px 8px 12px;font-size:12.5px;color:var(--muted);line-height:1.7;"></div>

      <button id="recSaveBotBtn" type="button" class="bk-amber-pill" style="width:100%;padding:11px;">💾 儲存固定收支規則</button>
    `;

    const catSel = document.getElementById("recCatSel");
    const acctSel = document.getElementById("recAcctSel");
    const syncCcChk = document.getElementById("recSyncCcChk");
    const ccWrap = document.getElementById("recCcSyncWrap");
    const freqSel = document.getElementById("recFreqSel");
    const byInstChk = document.getElementById("recByInstChk");
    const instWrap = document.getElementById("recInstWrap");
    const instCntInp = document.getElementById("recInstCntInp");
    const amtBasisSel = document.getElementById("recAmtBasisSel");
    const amtInp = document.getElementById("recAmtInp");
    const instHint = document.getElementById("recInstHint");
    const startInp = document.getElementById("recStartInp");
    const startFmt = document.getElementById("recStartFmt");
    const endRow = document.getElementById("recEndRow");
    const neverEndChk = document.getElementById("recNeverEndChk");
    const endInp = document.getElementById("recEndInp");
    const holSel = document.getElementById("recHolSel");
    const prevEl = document.getElementById("recSchedPreview");

    function updateRecPreview() {
      const byInst = byInstChk.checked;
      instWrap.style.display = byInst ? "block" : "none";
      endRow.style.display = byInst ? "none" : "flex";
      endInp.style.display = neverEndChk.checked ? "none" : "inline-block";
      const sDate = startInp.value || CV.localToday();
      startFmt.textContent = fmtZhDateWithDow(sDate);
      const cnt = Math.max(1, parseInt(instCntInp.value, 10) || 12);
      const rawAmt = parseFloat(amtInp.value) || 0;
      const perAmt = (byInst && amtBasisSel.value === "total" && rawAmt > 0) ? Math.round(rawAmt / cnt) : rawAmt;
      const cfg = {
        start_date: sDate,
        freq: freqSel.value,
        by_installments: byInst,
        installments: cnt,
        end_date: (!byInst && !neverEndChk.checked) ? endInp.value : "",
        holiday_rule: holSel.value
      };
      const pv = previewNextRecDates(cfg, CV.localToday());
      if (byInst) {
        instHint.textContent = rawAmt > 0
          ? `每期 NT$ ${CV.fmt(perAmt)} × ${cnt} 期 = 總額 NT$ ${CV.fmt(perAmt * cnt)}（最後一期：${pv.lastDate ? fmtZhDateWithDow(pv.lastDate) : "—"}）`
          : `共 ${cnt} 期（最後一期預計：${pv.lastDate ? fmtZhDateWithDow(pv.lastDate) : "—"}）`;
      }
      prevEl.innerHTML = `
        <div style="font-weight:800;color:var(--ink);margin-bottom:2px;">自動產生排程</div>
        <div>下回　：<b>${pv.next ? fmtZhDateWithDow(pv.next.postDate) + (byInst ? `（第 ${pv.next.index}/${cnt} 期）` : "") : "已無後續排程"}</b></div>
        <div>下下回：<b>${pv.nextNext ? fmtZhDateWithDow(pv.nextNext.postDate) + (byInst ? `（第 ${pv.nextNext.index}/${cnt} 期）` : "") : "—"}</b></div>
      `;
    }

    document.querySelectorAll("[data-rmode]").forEach(b => b.addEventListener("click", () => {
      recMode = b.dataset.rmode;
      document.querySelectorAll("[data-rmode]").forEach(x => x.classList.toggle("active", x.dataset.rmode === recMode));
      catSel.innerHTML = buildCatOptions(recMode, "");
      ccWrap.style.display = (recMode === "expense" && cards.length) ? "flex" : "none";
    }));
    acctSel.addEventListener("change", () => {
      const picked = allAccts.find(a => a.id === acctSel.value);
      if (picked && picked.isCard && recMode === "expense") syncCcChk.checked = true;
      else syncCcChk.checked = false;
    });
    [freqSel, byInstChk, instCntInp, amtBasisSel, amtInp, startInp, neverEndChk, endInp, holSel].forEach(el => {
      el.addEventListener("input", updateRecPreview);
      el.addEventListener("change", updateRecPreview);
    });
    updateRecPreview();

    async function saveRule() {
      const title = document.getElementById("recTitleInp").value.trim();
      const rawAmt = parseFloat(amtInp.value) || 0;
      if (!title) { CV.toast("請輸入標題（例：房租、Netflix、分期名稱）"); return; }
      if (rawAmt <= 0) { CV.toast("請輸入大於 0 的金額"); return; }
      const byInst = byInstChk.checked;
      const cnt = byInst ? Math.max(1, parseInt(instCntInp.value, 10) || 12) : 0;
      const perAmt = (byInst && amtBasisSel.value === "total") ? Math.round(rawAmt / cnt) : Math.round(rawAmt * 100) / 100;
      const pool = getBkCats(recMode);
      const catObj = pool.find(c => c.id === catSel.value) || pool[0];
      const acctObj = allAccts.find(a => a.id === acctSel.value) || allAccts[0];
      const startDate = startInp.value || CV.localToday();
      const endDate = (!byInst && !neverEndChk.checked) ? (endInp.value || "") : "";

      const meta = {
        active: existingRule ? (em.active !== false) : true,
        rec_mode: recMode,
        title,
        cat_id: catObj.id,
        cat_icon: catObj.icon,
        cat_name: catObj.name,
        pnl_key: catObj.pnlKey,
        account_id: acctObj.id,
        account_name: acctObj.name,
        card_id: acctObj.cardId || "",
        sync_card_cap: recMode === "expense" && syncCcChk.checked && !!acctObj.cardId,
        member: document.getElementById("recMemSel").value || "自己",
        tag: document.getElementById("recTagInp").value.trim(),
        freq: freqSel.value,
        by_installments: byInst,
        installments: cnt,
        start_date: startDate,
        end_date: endDate,
        holiday_rule: holSel.value
      };

      const row = Object.assign({}, existingRule || {}, {
        tx_type: "bk_recurring",
        tx_date: startDate,
        sell_date: endDate || null,
        symbol: catObj.pnlKey,
        name: title,
        broker: freqSel.value,
        currency: "TWD",
        shares: byInst ? cnt : 1,
        price: perAmt,
        sell_price: 0,
        amount: perAmt,
        realized_pnl: 0,
        dividend: 0,
        dedup_key: (existingRule && existingRule.dedup_key) || `rec_rule|${Date.now()}`,
        note: meta.tag,
        meta
      });
      await upsertRow("fin_transactions", "transactions", row);
      wAddModal.classList.remove("open");
      bkState.sub = "recurring";
      const posted = await runDueRecurringRules(true);
      CV.renderAll();
      CV.toast(posted > 0 ? `已儲存「${title}」並自動入帳 ${posted} 期 ✓` : `已儲存固定收支「${title}」✓`);
    }

    document.getElementById("recSaveTopBtn").addEventListener("click", saveRule);
    document.getElementById("recSaveBotBtn").addEventListener("click", saveRule);
    wAddModal.classList.add("open");
  }

  function shiftYmStr(ym, deltaMonths) {
    const [y, m] = String(ym || CV.localYm()).split("-").map(Number);
    const d = new Date(y, (m || 1) - 1 + deltaMonths, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }

  function matchBkCategory(mode, rawName) {
    const clean = String(rawName || "").trim();
    const low = clean.toLowerCase();
    const pool = getBkCats(mode);
    const exact = pool.find(c => c.name.toLowerCase() === low);
    if (exact) return exact;
    if (mode === "income" && (low === "投資" || low === "配息" || low === "股息")) {
      return pool.find(c => c.id === "inc_invest") || pool[0];
    }
    return {
      id: `${mode === "income" ? "inc" : "exp"}_${clean || "other"}`,
      icon: mode === "income" ? "💰" : "🏷️",
      name: clean || (mode === "income" ? "其他收入" : "其他支出"),
      pnlKey: mode === "income" ? "salary" : "living"
    };
  }

  // RFC-4180 CSV parser supporting UTF-8 BOM, CRLF, escaped quotes (""), and multiline quoted cells
  function parseRfcCsv(text) {
    const src = String(text || "").replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          row.push(field);
          field = "";
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && src[i + 1] === "\n") i++;
          row.push(field);
          if (row.some(cell => cell.trim() !== "")) rows.push(row);
          row = [];
          field = "";
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some(cell => cell.trim() !== "")) rows.push(row);
    }
    if (!rows.length) return [];
    const headers = rows[0].map(h => h.trim());
    const out = [];
    for (let r = 1; r < rows.length; r++) {
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        obj[headers[c]] = rows[r][c] !== undefined ? rows[r][c] : "";
      }
      out.push(obj);
    }
    return out;
  }

  function openEditBkModal(tx) {
    const m = tx.meta || {};
    const isTransferTx = tx.tx_type === "transfer";
    let editMode = isTransferTx ? "transfer" : (tx.tx_type === "income" ? "income" : "expense");
    const syncPnl = !isTransferTx && m.sync_pnl !== false;
    const allAccts = getAllBkAccounts();
    const acctNameList = [...new Set([
      ...allAccts.map(a => a.name),
      ...(m.account_name ? [m.account_name] : [])
    ])];
    const memList = [...new Set([...bkCfg.members, ...(m.member ? [m.member] : [])])];

    const st = CV.getStore ? CV.getStore() : { cards: [], logs: [] };
    const cards = st.cards || [];
    const existingLogs = st.logs || [];
    const oldCcLogId = m.cc_log_id || "";
    const existingLog = oldCcLogId ? existingLogs.find(l => l.id === oldCcLogId) : null;
    const existingLogMeta = (existingLog && CV.getMeta) ? CV.getMeta(existingLog.note) : {};
    let ccSync = !isTransferTx && editMode === "expense" && Boolean(existingLog || (oldCcLogId && !existingLogs.length));
    const initAcctObj = allAccts.find(a => a.name === (m.account_name || "現金")) || null;
    const initCardCand = (existingLog && existingLog.card_id) || m.card_id || (initAcctObj && initAcctObj.cardId) || (cards[0] ? cards[0].id : "");
    let ccCardId = cards.some(c => c.id === initCardCand) ? initCardCand : (cards[0] ? cards[0].id : "");
    let ccChannel = (existingLog && existingLog.title) ? existingLog.title : "";
    let ccPoolId = existingLogMeta.pool_id || m.card_pool_id || (ccSync ? "__none__" : "");

    function buildCatOpts(mode, selCatId, selCatName) {
      const list = getBkCats(mode);
      let matched = list.find(c => c.id === selCatId || c.name.toLowerCase() === String(selCatName || "").toLowerCase());
      if (!matched) matched = list[0];
      return list.map(c => `<option value="${CV.esc(c.id)}" ${matched && matched.id === c.id ? "selected" : ""}>${c.icon} ${CV.esc(c.name)}</option>`).join("");
    }

    document.getElementById("waTitle").textContent = isTransferTx ? "✏️ 編輯轉帳紀錄" : "✏️ 編輯記帳明細";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div>
          <label class="lbl">類型</label>
          <select id="ebkMode" class="sel" ${isTransferTx ? "disabled" : ""}>
            ${isTransferTx
              ? `<option value="transfer" selected>⇄ 轉帳</option>`
              : `<option value="expense" ${editMode === "expense" ? "selected" : ""}>💸 支出</option>
                 <option value="income" ${editMode === "income" ? "selected" : ""}>💰 收入</option>`}
          </select>
        </div>
        <div><label class="lbl">日期 *</label><input id="ebkDate" class="inp" type="date" value="${CV.esc(tx.tx_date || CV.localToday())}" /></div>
      </div>
      <div class="form-2">
        ${!isTransferTx ? `
          <div>
            <label class="lbl">類別</label>
            <select id="ebkCat" class="sel">${buildCatOpts(editMode, m.cat_id, m.cat_name)}</select>
          </div>` : `<div><label class="lbl">轉帳路徑</label><input class="inp" type="text" value="${CV.esc(tx.name || "")}" disabled /></div>`}
        <div>
          <label class="lbl" style="display:flex;justify-content:space-between;align-items:center;">
            <span>金額 (NT$) *</span>
            <button id="ebkCalcBtn" type="button" class="mini-btn" style="padding:1px 6px;font-size:10.5px;color:var(--primary);">🧮 計算機</button>
          </label>
          <input id="ebkAmt" class="inp" type="text" inputmode="decimal" data-calc="1" value="${Number(tx.amount) || 0}" placeholder="可輸入算式如 120+85" />
        </div>
      </div>
      <div class="form-2">
        <div>
          <label class="lbl">成員</label>
          <select id="ebkMem" class="sel">
            ${memList.map(x => `<option value="${CV.esc(x)}" ${(m.member || "自己") === x ? "selected" : ""}>${CV.esc(x)}</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="lbl">帳戶</label>
          <select id="ebkAcct" class="sel">
            ${acctNameList.map(x => `<option value="${CV.esc(x)}" ${(m.account_name || "現金") === x ? "selected" : ""}>${CV.esc(x)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="form-2">
        <div><label class="lbl">標籤</label><input id="ebkTag" class="inp" type="text" value="${CV.esc(m.tag || "")}" placeholder="#標籤" /></div>
        <div><label class="lbl">備註</label><input id="ebkNote" class="inp" type="text" value="${CV.esc(tx.note || "")}" /></div>
      </div>
      <div id="ebkCcWrap" style="display:none;background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:9px 11px;margin-bottom:9px;"></div>
      <div class="small-muted" style="margin-bottom:10px;font-size:11px;">
        ${isTransferTx ? "⇄ 轉帳不計入月損益。" : (syncPnl ? "儲存後自動同步月損益與刷卡額度。" : "歷史 CSV 紀錄，修改僅更新記帳與額度。")}
      </div>
      <button id="ebkSaveBtn" type="button" class="primary-btn">💾 儲存修改</button>
    `;
    const modeSel = document.getElementById("ebkMode");
    const catSel = document.getElementById("ebkCat");
    const acctSel = document.getElementById("ebkAcct");
    const amtInp = document.getElementById("ebkAmt");
    const ccWrap = document.getElementById("ebkCcWrap");

    function getCurrentEditCat() {
      const list = getBkCats(editMode);
      return (catSel && list.find(c => c.id === catSel.value)) || list[0];
    }

    function updateCcMinWarn() {
      const warnEl = document.getElementById("ebkPoolMinWarn");
      if (!warnEl) return;
      const selCard = cards.find(c => c.id === ccCardId) || null;
      const parsedAmt = evalCalcExpr(amtInp.value, 2);
      const curAmt = Number.isFinite(parsedAmt) ? parsedAmt : (Number(parseFloat(amtInp.value)) || 0);
      const checkRes = checkCardPoolRules(selCard, ccPoolId, curAmt, oldCcLogId);
      if (checkRes && checkRes.issues.length) {
        warnEl.style.display = "block";
        warnEl.innerHTML = checkRes.issues.map(it => `<div>⚠️ <b>${CV.esc(it.title)}</b>：${CV.esc(it.detail)}</div>`).join("");
      } else {
        warnEl.style.display = "none";
        warnEl.innerHTML = "";
      }
    }

    function renderCcSection() {
      if (!ccWrap) return;
      if (isTransferTx || editMode !== "expense" || !cards.length) {
        ccWrap.style.display = "none";
        ccWrap.innerHTML = "";
        return;
      }
      ccWrap.style.display = "block";
      const curCat = getCurrentEditCat();
      const catDefaultCh = curCat ? `${curCat.icon} ${curCat.name}` : "";
      const selCard = cards.find(c => c.id === ccCardId) || cards[0];
      if (selCard) ccCardId = selCard.id;
      const cardBestSubs = selCard && CV.expandTags
        ? [...new Set(CV.expandTags(selCard.best_for || []).map(t => t.includes("/") ? t.split("/")[1] : t).filter(Boolean))]
        : [];
      const sceneGroups = CV.SCENE_TREE || [];
      const allKnownCh = new Set([catDefaultCh, ...cardBestSubs, ...sceneGroups.flatMap(g => g.subs || [])]);
      const activeCh = ccChannel || catDefaultCh;
      const hasCustomCh = Boolean(activeCh && !allKnownCh.has(activeCh));
      const selCardPools = (selCard && CV.getCardCapPools) ? CV.getCardCapPools(selCard).filter(p => !p.isLegacy) : [];
      if (selCardPools.length && ccPoolId !== "__none__" && !selCardPools.some(p => p.id === ccPoolId)) {
        const noteNow = (document.getElementById("ebkNote") && document.getElementById("ebkNote").value) || tx.note || "";
        const transitHint = (curCat && curCat.id === "transit") || /交通|suica|pasmo|icoca/i.test(`${curCat ? curCat.name : ""} ${noteNow}`);
        const hit = transitHint ? selCardPools.find(p => /交通|suica|pasmo|icoca/i.test(p.name)) : null;
        ccPoolId = (hit || selCardPools[0]).id;
      }

      ccWrap.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span style="font-size:12.5px;font-weight:700;color:var(--primary);">💳 同步計入信用卡額度追蹤</span>
          <label class="bk-switch"><input type="checkbox" id="ebkSyncCcChk" ${ccSync ? "checked" : ""} /><span class="bk-slider"></span></label>
        </div>
        ${ccSync ? `
          <div class="form-2" style="margin-top:8px;margin-bottom:0;">
            <div>
              <label class="lbl">刷卡卡片</label>
              <select id="ebkCardSel" class="sel" style="font-size:12px;padding:6px 8px;">
                ${cards.map(c => `<option value="${CV.esc(c.id)}" ${ccCardId === c.id ? "selected" : ""}>${CV.esc(c.name)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="lbl">消費通路</label>
              <select id="ebkCardChSel" class="sel" style="font-size:12px;padding:6px 8px;">
                ${hasCustomCh ? `<option value="${CV.esc(activeCh)}" selected>${CV.esc(activeCh)}</option>` : ""}
                <option value="${CV.esc(catDefaultCh)}" ${activeCh === catDefaultCh ? "selected" : ""}>通路：${CV.esc(catDefaultCh)}</option>
                ${cardBestSubs.length ? `<optgroup label="⭐ 此卡適用通路">${cardBestSubs.map(s => `<option value="${CV.esc(s)}" ${activeCh === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>` : ""}
                ${sceneGroups.map(g => `<optgroup label="${CV.esc(g.label)}">${g.subs.map(s => `<option value="${CV.esc(s)}" ${activeCh === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>`).join("")}
              </select>
            </div>
          </div>
          ${selCardPools.length ? `
            <div style="margin-top:6px;">
              <label class="lbl">子額度池</label>
              <select id="ebkCardPoolSel" class="sel" style="font-size:12px;padding:6px 8px;">
                ${selCardPools.map(p => {
                  const used = CV.getPoolCapSpend ? CV.getPoolCapSpend(selCard, p) : 0;
                  const rem = Math.max(0, p.cap - used);
                  const minTxt = p.min_tx > 0 ? `・單筆滿$${CV.fmt(p.min_tx)}` : "";
                  return `<option value="${CV.esc(p.id)}" ${ccPoolId === p.id ? "selected" : ""}>🎯 ${CV.esc(p.name)}（剩 NT$${CV.fmt(rem)}${minTxt}）</option>`;
                }).join("")}
                <option value="__none__" ${ccPoolId === "__none__" ? "selected" : ""}>⚪ 一般消費（不佔加碼額度池）</option>
              </select>
              <div id="ebkPoolMinWarn" class="bk-rule-alert" style="display:none;margin-top:6px;"></div>
            </div>` : ""}` : ""}`;

      const syncChk = document.getElementById("ebkSyncCcChk");
      if (syncChk) syncChk.addEventListener("change", e => {
        ccSync = e.target.checked;
        if (ccSync && !ccPoolId) ccPoolId = "";
        renderCcSection();
      });
      const cSel = document.getElementById("ebkCardSel");
      if (cSel) cSel.addEventListener("change", e => {
        ccCardId = e.target.value;
        ccPoolId = "";
        renderCcSection();
      });
      const chSel = document.getElementById("ebkCardChSel");
      if (chSel) chSel.addEventListener("change", e => { ccChannel = e.target.value; });
      const cpSel = document.getElementById("ebkCardPoolSel");
      if (cpSel) cpSel.addEventListener("change", e => {
        ccPoolId = e.target.value;
        updateCcMinWarn();
      });
      updateCcMinWarn();
    }

    if (!isTransferTx && catSel) {
      let prevCatDefaultCh = (() => {
        const c = getCurrentEditCat();
        return c ? `${c.icon} ${c.name}` : "";
      })();
      modeSel.addEventListener("change", () => {
        editMode = modeSel.value;
        catSel.innerHTML = buildCatOpts(editMode, "", "");
        const nextCat = getCurrentEditCat();
        if (!ccChannel || ccChannel === prevCatDefaultCh) ccChannel = nextCat ? `${nextCat.icon} ${nextCat.name}` : "";
        prevCatDefaultCh = nextCat ? `${nextCat.icon} ${nextCat.name}` : "";
        renderCcSection();
      });
      catSel.addEventListener("change", () => {
        const nextCat = getCurrentEditCat();
        const nextCh = nextCat ? `${nextCat.icon} ${nextCat.name}` : "";
        if (!ccChannel || ccChannel === prevCatDefaultCh) ccChannel = nextCh;
        prevCatDefaultCh = nextCh;
        renderCcSection();
      });
    }
    if (!isTransferTx && acctSel) {
      acctSel.addEventListener("change", () => {
        const picked = allAccts.find(a => a.name === acctSel.value);
        if (picked && picked.isCard && picked.cardId && cards.some(c => c.id === picked.cardId) && ccCardId !== picked.cardId) {
          ccCardId = picked.cardId;
          ccPoolId = "";
          renderCcSection();
        }
      });
    }
    if (amtInp) amtInp.addEventListener("input", updateCcMinWarn);
    const ebkCalcBtn = document.getElementById("ebkCalcBtn");
    if (ebkCalcBtn && amtInp) ebkCalcBtn.addEventListener("click", () => openGlobalCalcForInput(amtInp, "記帳金額 (NT$)"));
    renderCcSection();

    document.getElementById("ebkSaveBtn").addEventListener("click", async () => {
      const newMode = isTransferTx ? "transfer" : modeSel.value;
      const newDate = document.getElementById("ebkDate").value || tx.tx_date;
      const newYm = newDate.slice(0, 7);
      const newAmt = evalCalcExpr(document.getElementById("ebkAmt").value, 2);
      if (!Number.isFinite(newAmt) || newAmt < 0) { CV.toast("請輸入有效金額"); return; }
      const newMem = document.getElementById("ebkMem").value;
      const newAcctName = document.getElementById("ebkAcct").value;
      const newTag = document.getElementById("ebkTag").value.trim();
      const newNote = document.getElementById("ebkNote").value.trim();

      const wantCcSyncPre = !isTransferTx && newMode === "expense" && ccSync && Boolean(ccCardId) && Boolean(CV.upsertLog);
      if (wantCcSyncPre) {
        const selCardObjPre = cards.find(c => c.id === ccCardId) || null;
        const poolSelElPre = document.getElementById("ebkCardPoolSel");
        const pickedPoolPre = (poolSelElPre ? poolSelElPre.value : ccPoolId) || "";
        const ruleCheck = checkCardPoolRules(selCardObjPre, pickedPoolPre, newAmt, oldCcLogId);
        if (ruleCheck && ruleCheck.issues.length) {
          const msg = `⚠️ 信用卡活動規則提醒（${ruleCheck.card.name}・${ruleCheck.pool.name}）\n\n` +
            ruleCheck.issues.map(it => `• ${it.title}\n  ${it.detail}`).join("\n\n") +
            `\n\n確定仍要計入此加碼額度池嗎？（按「取消」可改選「一般消費」或換卡）`;
          if (!confirm(msg)) return;
        }
      }

      const saveBtn = document.getElementById("ebkSaveBtn");
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ 儲存中...";
      try {
        if (isTransferTx) {
          const newMeta = Object.assign({}, m, { member: newMem, account_name: newAcctName, tag: newTag });
          const pTx = upsertRow("fin_transactions", "transactions", Object.assign({}, tx, {
            tx_date: newDate, sell_date: newDate, broker: newYm,
            price: newAmt, amount: newAmt, note: newNote, meta: newMeta
          }));
          runBgCloudSync("編輯轉帳", [pTx]);
          wAddModal.classList.remove("open");
          CV.renderAll();
          CV.toast("已更新轉帳紀錄 ✓");
          return;
        }

        const pool = getBkCats(newMode);
        const newCat = pool.find(c => c.id === catSel.value) || pool[0];

        const oldYm = (tx.tx_date || "").slice(0, 7);
        const oldAmt = Number(tx.amount) || 0;
        const oldMode = tx.tx_type;
        const oldPnl = tx.symbol;
        const dirtyYms = new Set();

        const wantCcSync = newMode === "expense" && ccSync && Boolean(ccCardId) && Boolean(CV.upsertLog);
        let nextCcLogId = "";
        let nextCardId = "";
        let nextPoolId = "";
        let nextPoolName = "";
        let ccAction = "none";
        const bgTasks = [];

        if (wantCcSync) {
          nextCcLogId = oldCcLogId || CV.uuid();
          nextCardId = ccCardId;
          const selCardObj = cards.find(c => c.id === nextCardId) || null;
          const chSelEl = document.getElementById("ebkCardChSel");
          const chTitle = (chSelEl && chSelEl.value) || ccChannel || `${newCat.icon} ${newCat.name}`;
          const poolSelEl = document.getElementById("ebkCardPoolSel");
          const pickedPoolId = (poolSelEl ? poolSelEl.value : ccPoolId) || "";
          let ccNote = `[記帳] ${newMem}${newNote ? "・" + newNote : ""}`;
          if (pickedPoolId && pickedPoolId !== "__none__") {
            nextPoolId = pickedPoolId;
            const pObj = (CV.getCardCapPools && selCardObj) ? CV.getCardCapPools(selCardObj).find(p => p.id === nextPoolId) : null;
            nextPoolName = pObj ? pObj.name : "";
            if (CV.joinMeta) ccNote = CV.joinMeta(ccNote, { pool_id: nextPoolId, pool_name: nextPoolName });
          }
          bgTasks.push(CV.upsertLog({
            id: nextCcLogId,
            card_id: nextCardId,
            benefit_id: null,
            log_type: "spend",
            period_ym: newYm,
            log_date: newDate,
            amount: newAmt,
            saved_value: 0,
            title: chTitle,
            note: ccNote
          }));
          ccAction = oldCcLogId ? "updated" : "added";
        } else if (oldCcLogId && CV.deleteLog) {
          bgTasks.push(CV.deleteLog(oldCcLogId));
          ccAction = "removed";
        }

        const matchedAcct = allAccts.find(a => a.name === newAcctName);
        const newMeta = Object.assign({}, m, {
          cat_id: newCat.id,
          cat_name: newCat.name,
          pnl_key: newCat.pnlKey,
          member: newMem,
          tag: newTag,
          account_id: matchedAcct ? matchedAcct.id : (m.account_id || `csv:${newAcctName}`),
          account_name: newAcctName,
          card_id: nextCardId,
          cc_log_id: nextCcLogId,
          card_pool_id: nextPoolId,
          card_pool_name: nextPoolName
        });

        bgTasks.push(upsertRow("fin_transactions", "transactions", Object.assign({}, tx, {
          tx_type: newMode,
          tx_date: newDate,
          sell_date: newDate,
          symbol: newCat.pnlKey,
          name: `${newCat.icon} ${newCat.name}`,
          broker: newYm,
          price: newAmt,
          amount: newAmt,
          note: newNote,
          meta: newMeta
        }), null, { skipSave: syncPnl }));

        if (syncPnl) {
          const oldSnap = W.snapshots.find(s => s.ym === oldYm && !s.is_forecast);
          if (oldSnap) {
            const od = ensureSnapDetails(oldSnap);
            if (oldMode === "income") {
              applyIncomePnlSync(od, oldYm, oldPnl, -oldAmt);
            } else if (OVERWRITE_EXP_PNL_KEYS.has(oldPnl)) od.exp[oldPnl] = sumMonthBookkeeping(oldYm).exp[oldPnl];
            else od.exp[oldPnl] = Math.max(0, Math.round((Number(od.exp[oldPnl]) || 0) - oldAmt));
            dirtyYms.add(oldYm);
          }
          const newSnap = W.snapshots.find(s => s.ym === newYm && !s.is_forecast);
          if (newSnap) {
            const nd = ensureSnapDetails(newSnap);
            if (newMode === "income") {
              applyIncomePnlSync(nd, newYm, newCat.pnlKey, newAmt);
            } else if (OVERWRITE_EXP_PNL_KEYS.has(newCat.pnlKey)) nd.exp[newCat.pnlKey] = sumMonthBookkeeping(newYm).exp[newCat.pnlKey];
            else nd.exp[newCat.pnlKey] = Math.round((Number(nd.exp[newCat.pnlKey]) || 0) + newAmt);
            dirtyYms.add(newYm);
          }
        }

        if (dirtyYms.size) {
          await recalcAllSnapshots(false, dirtyYms);
          bgTasks.push(enqueueSnapshotCloudSync(dirtyYms));
        } else if (syncPnl) {
          saveW();
        }
        runBgCloudSync("編輯記帳", bgTasks);
        wAddModal.classList.remove("open");
        CV.renderAll();
        const ccMsg = ccAction === "added"
          ? "並同步計入信用卡額度"
          : (ccAction === "removed" ? "並取消計入信用卡額度" : (ccAction === "updated" ? "與信用卡額度" : ""));
        CV.toast(`已更新記帳${ccMsg || "明細"} ✓`);
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.textContent = "💾 儲存修改";
        console.error("openEditBkModal save error:", err);
        CV.toast("更新失敗：" + (err && err.message ? err.message : String(err)));
      }
    });
    wAddModal.classList.add("open");
  }

  function openImportBkCsvModal() {
    document.getElementById("waTitle").textContent = "📥 匯入天天記帳 CSV";
    document.getElementById("waBody").innerHTML = `
      <div class="small-muted" style="font-size:11.5px;margin-bottom:9px;">自動依 UUID 防重複，預設僅寫入記帳明細。</div>
      <div style="margin-bottom:10px;">
        <input id="bkCsvFileInp" class="inp" type="file" accept=".csv,text/csv" />
      </div>
      <div id="bkCsvPreview" style="display:none;background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:10px;font-size:12.5px;margin-bottom:10px;"></div>
      <label style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:6px;margin-bottom:10px;cursor:pointer;">
        <input type="checkbox" id="bkCsvSyncPnlChk" /> 同步累加至對應月份損益快照
      </label>
      <div id="bkCsvProg" class="small-muted" style="margin-bottom:8px;font-weight:700;color:var(--primary);"></div>
      <button id="bkCsvRunBtn" type="button" class="primary-btn" disabled>🚀 開始匯入至資料庫</button>
    `;

    let parsedRows = [];
    const fileInp = document.getElementById("bkCsvFileInp");
    const prevBox = document.getElementById("bkCsvPreview");
    const progEl = document.getElementById("bkCsvProg");
    const runBtn = document.getElementById("bkCsvRunBtn");
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    fileInp.addEventListener("change", () => {
      const f = fileInp.files && fileInp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const raw = parseRfcCsv(reader.result);
          const existingIds = new Set(W.transactions.map(x => String(x.id || "").toLowerCase()));
          const existingDedup = new Set(W.transactions.map(x => x.dedup_key).filter(Boolean));
          const cards = (CV.getStore && CV.getStore().cards) || [];
          const uid = CV.getUser() ? CV.getUser().id : "local";

          parsedRows = [];
          let dupCnt = 0, expCnt = 0, incCnt = 0, expSum = 0, incSum = 0;
          let minD = "", maxD = "";
          const acctIdMap = { "現金": "acct_cash", "銀行": "acct_bank", "信用卡": "acct_card_gen" };

          for (const r of raw) {
            const dRaw = String(r["日期"] || "").trim();
            if (!dRaw) continue;
            const txDate = (/^\d{8}$/.test(dRaw))
              ? `${dRaw.slice(0, 4)}-${dRaw.slice(4, 6)}-${dRaw.slice(6, 8)}`
              : dRaw.replace(/\//g, "-").slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(txDate)) continue;
            const ym = txDate.slice(0, 7);
            const kind = String(r["收支區分"] || "").trim();
            const txType = (kind === "收" || kind.toLowerCase() === "income") ? "income" : "expense";
            const catObj = matchBkCategory(txType, r["類別"] || "");
            const amt = Math.round((parseFloat(String(r["金額"] || "0").replace(/,/g, "")) || 0) * 100) / 100;
            const ccy = String(r["幣別"] || "TWD").trim() || "TWD";
            const acctName = String(r["帳戶"] || "").trim() || "現金";
            const matchedCard = cards.find(c => c.name.toLowerCase() === acctName.toLowerCase());
            const acctId = matchedCard ? `card:${matchedCard.id}` : (acctIdMap[acctName] || `csv:${acctName}`);
            const member = String(r["成員"] || "").trim() || "自己";
            const note = String(r["備註"] || "").replace(/\s+/g, " ").trim();
            const rawUuid = String(r["UUID"] || "").trim().toLowerCase();
            const id = uuidRe.test(rawUuid) ? rawUuid : CV.uuid();
            const dedupKey = `csv_bk|${rawUuid || `${txDate}|${txType}|${catObj.name}|${amt}|${acctName}|${note}`}`;

            if (existingIds.has(id) || existingDedup.has(dedupKey)) {
              dupCnt++;
              continue;
            }
            existingIds.add(id);
            existingDedup.add(dedupKey);

            if (!minD || txDate < minD) minD = txDate;
            if (!maxD || txDate > maxD) maxD = txDate;
            if (txType === "income") { incCnt++; incSum += amt; } else { expCnt++; expSum += amt; }

            const meta = {
              source: "tiantian_csv",
              imported: true,
              sync_pnl: false,
              cat_id: catObj.id,
              cat_name: catObj.name,
              pnl_key: catObj.pnlKey,
              member,
              account_id: acctId,
              account_name: acctName,
              orig_ccy: ccy,
              orig_amt: amt,
              fx_rate: 1
            };
            const tag = String(r["標籤"] || "").trim();
            const inv = String(r["發票號碼"] || "").trim();
            if (tag) meta.tag = tag;
            if (inv) meta.invoice = inv;

            parsedRows.push({
              id, owner_id: uid, tx_type: txType, tx_date: txDate, sell_date: txDate,
              symbol: catObj.pnlKey, name: `${catObj.icon} ${catObj.name}`, broker: ym,
              currency: ccy, shares: 1, price: amt, sell_price: 0, amount: amt,
              realized_pnl: 0, dividend: 0, dedup_key: dedupKey, note, meta
            });
          }

          prevBox.style.display = "block";
          prevBox.innerHTML = `
            <div>📄 檔案共解析 <b>${raw.length}</b> 筆｜待新增 <b style="color:var(--primary);">${parsedRows.length}</b> 筆｜已存在略過 <b>${dupCnt}</b> 筆</div>
            ${parsedRows.length ? `
              <div style="margin-top:4px;">📅 日期範圍：<b>${minD}</b> ～ <b>${maxD}</b></div>
              <div style="margin-top:3px;">💸 支出：<b>${expCnt}</b> 筆（NT$ ${CV.fmt(expSum)}）｜💰 收入：<b>${incCnt}</b> 筆（NT$ ${CV.fmt(incSum)}）</div>
            ` : `<div style="margin-top:4px;color:var(--emerald);font-weight:700;">✅ 全部紀錄皆已存在資料庫中，無需重複匯入！</div>`}
          `;
          runBtn.disabled = parsedRows.length === 0;
        } catch (err) {
          CV.toast("CSV 解析失敗：" + (err.message || err));
        }
      };
      reader.readAsText(f, "utf-8");
    });

    runBtn.addEventListener("click", async () => {
      if (!parsedRows.length) return;
      const syncPnl = !!(document.getElementById("bkCsvSyncPnlChk") && document.getElementById("bkCsvSyncPnlChk").checked);
      if (syncPnl) {
        parsedRows.forEach(r => { r.meta.sync_pnl = true; });
      }
      runBtn.disabled = true;
      progEl.textContent = `⏳ 正在批次寫入 0 / ${parsedRows.length} 筆...`;
      try {
        if (CV.isCloud()) {
          await batchUpsert("fin_transactions", parsedRows, "id", (done, tot) => {
            progEl.textContent = `⏳ 正在上傳至 Supabase：${done} / ${tot} 筆（${Math.round(done * 100 / tot)}%）...`;
          });
        }
        W.transactions = parsedRows.concat(W.transactions);
        saveW();

        if (syncPnl) {
          const dirtyYms = new Set();
          parsedRows.forEach(r => {
            const ym = r.broker;
            const snap = W.snapshots.find(s => s.ym === ym && !s.is_forecast);
            if (!snap) return;
            const d = ensureSnapDetails(snap);
            if (r.tx_type === "income") d.inc[r.symbol] = Math.round((Number(d.inc[r.symbol]) || 0) + r.amount);
            else d.exp[r.symbol] = Math.round((Number(d.exp[r.symbol]) || 0) + r.amount);
            dirtyYms.add(ym);
          });
          if (dirtyYms.size) await recalcAllSnapshots(true, dirtyYms);
        }

        wAddModal.classList.remove("open");
        CV.renderAll();
        CV.toast(`🎉 已成功匯入 ${parsedRows.length} 筆歷史記帳至資料庫 ✓`);
      } catch (err) {
        progEl.textContent = "❌ 匯入失敗：" + (err.message || err);
        runBtn.disabled = false;
      }
    });

    wAddModal.classList.add("open");
  }

  async function syncMonthBkToPnl(targetYm) {
    const bk = sumMonthBookkeeping(targetYm);
    if (!bk.count) { CV.toast(`${targetYm} 沒有記帳收支可同步`); return; }
    const incLines = [];
    if (bk.inc.salary > 0) incLines.push(`• 💼 稅前薪資（薪資／獎金）：NT$ ${CV.fmt(bk.inc.salary)}`);
    if (bk.intSum > 0) incLines.push(`• 💵 活存／定存／儲蓄險息：NT$ ${CV.fmt(bk.intSum)}`);
    if (bk.inc.int_card > 0) incLines.push(`• 💳 信用卡／發票回饋：NT$ ${CV.fmt(bk.inc.int_card)}`);
    if (bk.inc.pension_match > 0) incLines.push(`• 🏢 福儲提撥：NT$ ${CV.fmt(bk.inc.pension_match)}`);
    if (bk.inc.rsu > 0) incLines.push(`• 🎁 RSU 收入：NT$ ${CV.fmt(bk.inc.rsu)}`);
    const expLines = EXP_CATS
      .filter(c => bk.exp[c.key] > 0)
      .map(c => `• ${c.label}：NT$ ${CV.fmt(bk.exp[c.key])}`);
    const parts = [];
    if (incLines.length) parts.push(`【收入 ${bk.incCnt} 筆｜計入月損益 NT$ ${CV.fmt(bk.incTot)}】\n${incLines.join("\n")}`);
    if (expLines.length) parts.push(`【支出 ${bk.expCnt} 筆｜合計 NT$ ${CV.fmt(bk.expTot)}】\n${expLines.join("\n")}`);
    if (!parts.length) {
      CV.toast(`${targetYm} 記帳收入皆屬不重複計入月損益項目（無須同步）`);
      return;
    }
    if (!confirm(`將用 ${targetYm} 的記帳收支覆寫更新該月月損益欄位：\n\n${parts.join("\n\n")}\n\n（未出現在記帳的項目如手動填寫的薪資／RSU／薪資預扣將保持原值）確定套用？`)) return;

    let snap = W.snapshots.find(s => s.ym === targetYm && !s.is_forecast);
    if (!snap) {
      const t = computeTotals();
      snap = {
        id: CV.uuid(), ym: targetYm, snap_date: `${targetYm}-28`, is_forecast: false, fx_usd: fxRate("USD"),
        net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
        liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
        total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
        us_stock_usd: Math.round(t.usStockUsd + t.usBondUsd), us_bond_usd: Math.round(t.usBondUsd), rsu_usd: 0,
        tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
        pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0, income_twd: 0, expense_twd: 0, savings_twd: 0, details: {}
      };
      await upsertRow("fin_monthly_snapshots", "snapshots", snap, "owner_id,ym", { skipSave: true, localOnly: true });
    }
    const d = ensureSnapDetails(snap);
    if (bk.inc.salary > 0) d.inc.salary = bk.inc.salary;
    if (bk.intSum > 0) INTEREST_PNL_KEYS.forEach(k => { d.inc[k] = bk.inc[k] || 0; });
    if (bk.inc.int_card > 0) d.inc.int_card = bk.inc.int_card;
    if (bk.inc.pension_match > 0) {
      d.inc.pension_match = bk.inc.pension_match;
      d.cf.pension_twd = bk.inc.pension_match;
    }
    if (bk.inc.rsu > 0) d.inc.rsu = bk.inc.rsu;
    EXP_CATS.forEach(c => {
      if (bk.exp[c.key] > 0) d.exp[c.key] = bk.exp[c.key];
    });
    await recalcAllSnapshots(true, new Set([targetYm]));
    CV.renderAll();
    CV.toast(`已依 ${targetYm} 記帳收支同步月損益（收入 NT$${CV.fmt(bk.incTot)}・支出 NT$${CV.fmt(bk.expTot)}）✓`);
  }

  function getAllBkAccounts() {
    const cards = (CV.getStore && CV.getStore().cards) || [];
    const ov = bkCfg.acctOverrides || {};
    const applyOv = (a, kind) => {
      const o = ov[a.id] || {};
      return Object.assign({}, a, o, {
        acctKind: kind,
        origIcon: a.icon,
        origName: a.name,
        hasOverride: Boolean(ov[a.id])
      });
    };
    const baseAccts = DEFAULT_BK_CUSTOM_ACCTS.map(a => applyOv(a, "default"));
    const cardAccts = cards.map(c => applyOv({ id: `card:${c.id}`, icon: "💳", name: c.name, isCard: true, cardId: c.id }, "card"));
    const extraAccts = (bkCfg.extraAccounts || []).map(a => applyOv(a, "custom"));
    return [...baseAccts, ...cardAccts, ...extraAccts];
  }

  function openManageBkCatModal(mode = "expense") {
    const isExp = mode === "expense";
    const cats = getBkCats(mode);
    const pnlMap = new Map((isExp ? EXP_CATS : INC_CATS).map(c => [c.key, c.label.replace(/^\S+\s+/, "")]));
    document.getElementById("waTitle").textContent = "🏷️ 管理與編輯記帳類別";
    document.getElementById("waBody").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:9px;flex-wrap:wrap;">
        <div class="bk-seg-capsule two" style="margin:0;">
          <button type="button" class="bk-seg-btn ${isExp ? "active" : ""}" data-mgcat-mode="expense">支出 (${getBkCats("expense").length})</button>
          <button type="button" class="bk-seg-btn ${!isExp ? "active" : ""}" data-mgcat-mode="income">收入 (${getBkCats("income").length})</button>
        </div>
        <button type="button" id="mgCatAddBtn" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);font-weight:700;">➕ 新增類別</button>
      </div>
      <div class="small-muted" style="margin-bottom:8px;">可點擊 ✏️ 修改任意既有類別（含內建類別）的圖示 Emoji、名稱與月損益歸類。</div>
      <div style="max-height:56vh;overflow-y:auto;">
        ${cats.map(c => `
          <div class="tl-row" style="padding:7px 2px;">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
              <span style="font-size:19px;width:26px;text-align:center;">${c.icon}</span>
              <div style="min-width:0;">
                <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                  <span>${CV.esc(c.name)}</span>
                  ${!c.isDefault ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自訂</span>` : (c.hasOverride ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">已自訂</span>` : "")}
                </div>
                <div class="small-muted" style="font-size:10.5px;">歸類：${CV.esc(pnlMap.get(c.pnlKey) || c.pnlKey)}</div>
              </div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              <button type="button" class="del-btn" data-mgcat-edit="${CV.esc(c.id)}" title="編輯圖示與名稱">✏️</button>
              ${!c.isDefault ? `<button type="button" class="del-btn" data-mgcat-del="${CV.esc(c.id)}" title="刪除自訂類別">✕</button>` : ""}
            </div>
          </div>`).join("")}
      </div>`;
    document.querySelectorAll("[data-mgcat-mode]").forEach(b => b.addEventListener("click", () => openManageBkCatModal(b.dataset.mgcatMode)));
    document.getElementById("mgCatAddBtn").addEventListener("click", () => openAddBkCatModal(mode, null, true));
    document.querySelectorAll("[data-mgcat-edit]").forEach(b => b.addEventListener("click", () => {
      const cat = cats.find(x => x.id === b.dataset.mgcatEdit);
      if (cat) openAddBkCatModal(mode, cat, true);
    }));
    document.querySelectorAll("[data-mgcat-del]").forEach(b => b.addEventListener("click", () => {
      const id = b.dataset.mgcatDel;
      if (!confirm("確定刪除此自訂類別？")) return;
      if (isExp) bkCfg.extraExpCats = (bkCfg.extraExpCats || []).filter(x => x.id !== id);
      else bkCfg.extraIncCats = (bkCfg.extraIncCats || []).filter(x => x.id !== id);
      saveBkCfg();
      openManageBkCatModal(mode);
      renderBookkeeping();
      CV.toast("已刪除自訂類別");
    }));
    wAddModal.classList.add("open");
  }

  function openAddBkCatModal(mode, existingCat = null, returnToManage = false) {
    const isExp = mode === "expense";
    const isEdit = Boolean(existingCat);
    const pnlOpts = isExp ? EXP_CATS : INC_CATS;
    const initIcon = isEdit ? existingCat.icon : (isExp ? "🏷️" : "💰");
    const initName = isEdit ? existingCat.name : "";
    const initPnl = isEdit ? existingCat.pnlKey : pnlOpts[0].key;
    document.getElementById("waTitle").textContent = isEdit
      ? `✏️ 編輯類別：${existingCat.icon} ${existingCat.name}`
      : (isExp ? "➕ 新增支出類別" : "➕ 新增收入類別");
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">圖示 Emoji（可點下方預設或自填）</label><input id="nbkCatIc" class="inp" type="text" value="${CV.esc(initIcon)}" /></div>
        <div><label class="lbl">類別名稱 *</label><input id="nbkCatNm" class="inp" type="text" placeholder="例：寵物、咖啡、獎金" value="${CV.esc(initName)}" /></div>
      </div>
      <div class="small-muted" style="font-size:11px;margin-top:4px;">常用圖示快速選擇：</div>
      ${renderEmojiPickerBar(initIcon, BK_CAT_EMOJIS, "data-pick-cat-em")}
      <div style="margin-bottom:10px;">
        <label class="lbl">對應月損益表欄位（自動彙總）</label>
        <select id="nbkCatPnl" class="sel">${pnlOpts.map(c => `<option value="${c.key}" ${c.key === initPnl ? "selected" : ""}>${c.label}</option>`).join("")}</select>
      </div>
      <div class="row-btns">
        <button id="nbkCatSave" type="button" class="primary-btn" style="flex:1;">${isEdit ? "💾 儲存修改" : "✅ 新增類別"}</button>
        ${isEdit && existingCat.isDefault && existingCat.hasOverride ? `<button id="nbkCatReset" type="button" class="ghost-btn">↺ 恢復預設</button>` : ""}
        ${returnToManage ? `<button id="nbkCatBack" type="button" class="ghost-btn">返回</button>` : ""}
      </div>
    `;
    bindEmojiPickerBar("nbkCatIc", "data-pick-cat-em");
    document.getElementById("nbkCatSave").addEventListener("click", () => {
      const name = document.getElementById("nbkCatNm").value.trim();
      if (!name) { CV.toast("請輸入類別名稱"); return; }
      const icon = document.getElementById("nbkCatIc").value.trim() || "🏷️";
      const pnlKey = document.getElementById("nbkCatPnl").value;
      if (isEdit) {
        if (existingCat.isDefault) {
          if (!bkCfg.catOverrides) bkCfg.catOverrides = {};
          bkCfg.catOverrides[existingCat.id] = { icon, name, pnlKey };
        } else {
          const list = isExp ? bkCfg.extraExpCats : bkCfg.extraIncCats;
          const hit = list.find(x => x.id === existingCat.id);
          if (hit) { hit.icon = icon; hit.name = name; hit.pnlKey = pnlKey; }
        }
        saveBkCfg();
        renderBookkeeping();
        CV.toast(`已更新類別「${icon} ${name}」✓`);
        if (returnToManage) openManageBkCatModal(mode);
        else wAddModal.classList.remove("open");
      } else {
        const item = { id: `custom_${Date.now()}`, icon, name, pnlKey };
        if (isExp) bkCfg.extraExpCats.push(item); else bkCfg.extraIncCats.push(item);
        saveBkCfg();
        bkState.catId = item.id;
        renderBookkeeping();
        CV.toast(`已新增類別「${item.icon} ${item.name}」✓`);
        if (returnToManage) openManageBkCatModal(mode);
        else wAddModal.classList.remove("open");
      }
    });
    const resetBtn = document.getElementById("nbkCatReset");
    if (resetBtn) resetBtn.addEventListener("click", () => {
      if (bkCfg.catOverrides) delete bkCfg.catOverrides[existingCat.id];
      saveBkCfg();
      renderBookkeeping();
      CV.toast("已恢復預設類別設定 ✓");
      if (returnToManage) openManageBkCatModal(mode);
      else wAddModal.classList.remove("open");
    });
    const backBtn = document.getElementById("nbkCatBack");
    if (backBtn) backBtn.addEventListener("click", () => openManageBkCatModal(mode));
    wAddModal.classList.add("open");
  }

  function openEditBkAcctModal(acct) {
    const isCardLink = acct.acctKind === "card";
    const isCustom = acct.acctKind === "custom";
    document.getElementById("waTitle").textContent = `✏️ 編輯帳戶：${acct.icon} ${acct.name}`;
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">圖示 Emoji（可點下方預設或自填）</label><input id="ebkAccIc" class="inp" type="text" value="${CV.esc(acct.icon || "💳")}" /></div>
        <div><label class="lbl">顯示名稱 *</label><input id="ebkAccNm" class="inp" type="text" value="${CV.esc(acct.name || "")}" /></div>
      </div>
      <div class="small-muted" style="font-size:11px;margin-top:4px;">常用帳戶圖示快速選擇：</div>
      ${renderEmojiPickerBar(acct.icon || "💳", BK_ACCT_EMOJIS, "data-pick-eacc-em")}
      ${!isCardLink ? `
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;margin-bottom:10px;cursor:pointer;">
          <input type="checkbox" id="ebkAccIsCard" ${acct.isCard ? "checked" : ""} /> 屬於信用卡帳戶（記帳時預設連動刷卡額度）
        </label>` : `<div class="small-muted" style="margin-bottom:10px;">💳 此帳戶自動連動「卡庫」信用卡，修改只影響記帳顯示圖示與別名。</div>`}
      <div class="row-btns">
        <button id="ebkAccSave" type="button" class="primary-btn" style="flex:1;">💾 儲存帳戶</button>
        ${!isCustom && acct.hasOverride ? `<button id="ebkAccReset" type="button" class="ghost-btn">↺ 恢復預設</button>` : ""}
        ${isCustom ? `<button id="ebkAccDel" type="button" class="mini-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
        <button id="ebkAccBack" type="button" class="ghost-btn">返回</button>
      </div>`;
    bindEmojiPickerBar("ebkAccIc", "data-pick-eacc-em");
    document.getElementById("ebkAccSave").addEventListener("click", () => {
      const icon = document.getElementById("ebkAccIc").value.trim() || (acct.isCard ? "💳" : "👛");
      const name = document.getElementById("ebkAccNm").value.trim();
      if (!name) { CV.toast("請輸入帳戶名稱"); return; }
      const isCard = isCardLink ? true : Boolean(document.getElementById("ebkAccIsCard") && document.getElementById("ebkAccIsCard").checked);
      if (isCustom) {
        const hit = (bkCfg.extraAccounts || []).find(x => x.id === acct.id);
        if (hit) { hit.icon = icon; hit.name = name; hit.isCard = isCard; }
      } else {
        if (!bkCfg.acctOverrides) bkCfg.acctOverrides = {};
        bkCfg.acctOverrides[acct.id] = isCardLink ? { icon, name } : { icon, name, isCard };
      }
      saveBkCfg();
      renderBookkeeping();
      CV.toast(`已更新帳戶「${icon} ${name}」✓`);
      openManageBkMetaModal("account");
    });
    const resetBtn = document.getElementById("ebkAccReset");
    if (resetBtn) resetBtn.addEventListener("click", () => {
      if (bkCfg.acctOverrides) delete bkCfg.acctOverrides[acct.id];
      saveBkCfg();
      renderBookkeeping();
      CV.toast("已恢復預設帳戶設定 ✓");
      openManageBkMetaModal("account");
    });
    const delBtn = document.getElementById("ebkAccDel");
    if (delBtn) delBtn.addEventListener("click", () => {
      if (!confirm(`確定刪除自訂帳戶「${acct.name}」？`)) return;
      bkCfg.extraAccounts = (bkCfg.extraAccounts || []).filter(x => x.id !== acct.id);
      saveBkCfg();
      renderBookkeeping();
      CV.toast("已刪除自訂帳戶");
      openManageBkMetaModal("account");
    });
    document.getElementById("ebkAccBack").addEventListener("click", () => openManageBkMetaModal("account"));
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
      const allAccts = getAllBkAccounts();
      const customAndDef = allAccts.filter(a => a.acctKind !== "card");
      const cardAccts = allAccts.filter(a => a.acctKind === "card");
      document.getElementById("waTitle").textContent = "💳 管理與編輯付款帳戶";
      document.getElementById("waBody").innerHTML = `
        <details style="margin-bottom:10px;background:var(--surface-soft);border:1px solid var(--border);border-radius:11px;padding:8px 10px;">
          <summary style="font-size:12.5px;font-weight:800;color:var(--primary);cursor:pointer;">➕ 新增自訂帳戶（可選圖示 Emoji）</summary>
          <div style="margin-top:8px;">
            <div class="form-2">
              <div><label class="lbl">圖示 Emoji</label><input id="nbkAccIc" class="inp" type="text" value="👛" /></div>
              <div><label class="lbl">帳戶名稱 *</label><input id="nbkAccNm" class="inp" type="text" placeholder="例：悠遊卡、公司代墊" /></div>
            </div>
            ${renderEmojiPickerBar("👛", BK_ACCT_EMOJIS, "data-pick-nacc-em")}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" id="nbkAccIsCard" /> 屬於信用卡
              </label>
              <button id="nbkAccAdd" type="button" class="primary-btn" style="width:auto;padding:7px 14px;">➕ 新增帳戶</button>
            </div>
          </div>
        </details>
        <div class="small-muted" style="margin-bottom:6px;">點擊 ✏️ 可修改任何既有帳戶或信用卡的 Emoji 圖示與顯示名稱：</div>
        <div style="max-height:50vh;overflow-y:auto;">
          <div style="font-size:11.5px;font-weight:800;color:var(--muted);margin:4px 0;">🏦 預設與自訂帳戶（${customAndDef.length}）</div>
          ${customAndDef.map(a => `
            <div class="tl-row" style="padding:6px 2px;">
              <span style="display:flex;align-items:center;gap:7px;min-width:0;">
                <span style="font-size:18px;">${a.icon}</span>
                <span style="font-weight:700;font-size:13px;">${CV.esc(a.name)}</span>
                ${a.acctKind === "custom" ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">自訂</span>` : (a.hasOverride ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">已自訂</span>` : "")}
                ${a.isCard ? `<span class="small-muted" style="font-size:10.5px;">(信用卡)</span>` : ""}
              </span>
              <span style="display:flex;gap:3px;flex-shrink:0;">
                <button type="button" class="del-btn" data-bk-editacc="${CV.esc(a.id)}" title="編輯圖示與名稱">✏️</button>
                ${a.acctKind === "custom" ? `<button type="button" class="del-btn" data-bk-delacc="${CV.esc(a.id)}" title="刪除">✕</button>` : ""}
              </span>
            </div>`).join("")}
          ${cardAccts.length ? `
            <div style="font-size:11.5px;font-weight:800;color:var(--muted);margin:10px 0 4px;">💳 卡庫信用卡帳戶（${cardAccts.length}）</div>
            ${cardAccts.map(a => `
              <div class="tl-row" style="padding:6px 2px;">
                <span style="display:flex;align-items:center;gap:7px;min-width:0;">
                  <span style="font-size:18px;">${a.icon}</span>
                  <span style="font-weight:700;font-size:13px;">${CV.esc(a.name)}</span>
                  ${a.hasOverride ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">已自訂</span>` : ""}
                </span>
                <button type="button" class="del-btn" data-bk-editacc="${CV.esc(a.id)}" title="編輯圖示與名稱">✏️</button>
              </div>`).join("")}` : ""}
        </div>`;
      bindEmojiPickerBar("nbkAccIc", "data-pick-nacc-em");
      document.getElementById("nbkAccAdd").addEventListener("click", () => {
        const name = document.getElementById("nbkAccNm").value.trim();
        if (!name) { CV.toast("請輸入帳戶名稱"); return; }
        const isCard = document.getElementById("nbkAccIsCard").checked;
        const icon = document.getElementById("nbkAccIc").value.trim() || (isCard ? "💳" : "👛");
        const item = { id: `xacct_${Date.now()}`, icon, name, isCard };
        bkCfg.extraAccounts.push(item); saveBkCfg(); bkState.acctKey = item.id;
        openManageBkMetaModal("account"); renderBookkeeping();
        CV.toast(`已新增帳戶「${icon} ${name}」✓`);
      });
      document.querySelectorAll("[data-bk-editacc]").forEach(b => b.addEventListener("click", () => {
        const hit = allAccts.find(x => x.id === b.dataset.bkEditacc);
        if (hit) openEditBkAcctModal(hit);
      }));
      document.querySelectorAll("[data-bk-delacc]").forEach(b => b.addEventListener("click", () => {
        const id = b.dataset.bkDelacc;
        bkCfg.extraAccounts = (bkCfg.extraAccounts || []).filter(x => x.id !== id);
        saveBkCfg();
        openManageBkMetaModal("account"); renderBookkeeping();
      }));
    }
    wAddModal.classList.add("open");
  }

  let lastSyncedGlobalYm = "";
  function renderBookkeeping() {
    const mount = document.getElementById("bookkeepingMount");
    if (!mount) return;
    const ym = CV.getUi().ym;
    const today = CV.localToday();
    if (!bkState.date) bkState.date = today;
    if (!bkState.calDate) bkState.calDate = today;
    if (ym && ym !== lastSyncedGlobalYm) {
      lastSyncedGlobalYm = ym;
      bkState.calYm = ym;
      bkState.viewYm = ym;
      bkState.viewYear = ym.slice(0, 4);
      if (!String(bkState.calDate || "").startsWith(ym)) {
        bkState.calDate = today.startsWith(ym) ? today : `${ym}-01`;
      }
    }
    if (!bkState.calYm) bkState.calYm = (bkState.calDate || today).slice(0, 7);
    if (!bkState.viewYm) bkState.viewYm = ym;
    if (!bkState.viewYear) bkState.viewYear = bkState.viewYm.slice(0, 4);

    const isTransfer = bkState.mode === "transfer";
    const cats = getBkCats(bkState.mode);
    if (!cats.some(c => c.id === bkState.catId)) bkState.catId = cats[0].id;
    const activeCat = cats.find(c => c.id === bkState.catId) || cats[0];

    const allAccts = getAllBkAccounts();
    if (!allAccts.some(a => a.id === bkState.acctKey)) bkState.acctKey = allAccts[0].id;
    if (!allAccts.some(a => a.id === bkState.toAcctKey)) bkState.toAcctKey = (allAccts[1] || allAccts[0]).id;
    const activeAcct = allAccts.find(a => a.id === bkState.acctKey) || allAccts[0];
    const toAcct = allAccts.find(a => a.id === bkState.toAcctKey) || allAccts[0];
    const cards = (CV.getStore && CV.getStore().cards) || [];
    if ((!bkState.cardId || !cards.some(c => c.id === bkState.cardId)) && cards.length) {
      bkState.cardId = (activeAcct.cardId && cards.some(c => c.id === activeAcct.cardId)) ? activeAcct.cardId : cards[0].id;
    }

    const allBkTxs = W.transactions.filter(tx => tx.tx_type === "expense" || tx.tx_type === "income" || tx.tx_type === "transfer");
    const recRules = W.transactions.filter(tx => tx.tx_type === "bk_recurring");
    const activeRecCnt = recRules.filter(r => !r.meta || r.meta.active !== false).length;

    let subBodyHtml = "";

    // ========================================================================
    // SUB-TAB 0: 📅 月曆記帳 (Calendar Grid + Selected Day Ledger)
    // ========================================================================
    if (bkState.sub === "calendar") {
      const [cy, cm] = bkState.calYm.split("-").map(Number);
      const firstDow = new Date(cy, cm - 1, 1).getDay(); // 0=Sun..6=Sat
      const daysInMo = new Date(cy, cm, 0).getDate();
      const prevMoDays = new Date(cy, cm - 1, 0).getDate();
      const totalCells = Math.ceil((firstDow + daysInMo) / 7) * 7;
      const prevYm = shiftYmStr(bkState.calYm, -1);
      const nextYm = shiftYmStr(bkState.calYm, 1);

      const dayStats = new Map();
      let moExpTot = 0, moIncTot = 0;
      allBkTxs.forEach(tx => {
        const dt = (tx.tx_date || "").slice(0, 10);
        if (!dt) return;
        const amt = Number(tx.amount) || 0;
        if (dt.startsWith(bkState.calYm)) {
          if (tx.tx_type === "expense") moExpTot += amt;
          else if (tx.tx_type === "income") moIncTot += amt;
        }
        if (dt.startsWith(bkState.calYm) || dt.startsWith(prevYm) || dt.startsWith(nextYm)) {
          const cur = dayStats.get(dt) || { exp: 0, inc: 0, tr: 0, cnt: 0 };
          if (tx.tx_type === "expense") cur.exp += amt;
          else if (tx.tx_type === "income") cur.inc += amt;
          else cur.tr += amt;
          cur.cnt += 1;
          dayStats.set(dt, cur);
        }
      });

      let calCellsHtml = "";
      for (let i = 0; i < totalCells; i++) {
        let cellYm = bkState.calYm;
        let dNum = 0;
        let isOther = false;
        if (i < firstDow) {
          cellYm = prevYm;
          dNum = prevMoDays - firstDow + i + 1;
          isOther = true;
        } else if (i >= firstDow + daysInMo) {
          cellYm = nextYm;
          dNum = i - (firstDow + daysInMo) + 1;
          isOther = true;
        } else {
          dNum = i - firstDow + 1;
        }
        const ymd = `${cellYm}-${String(dNum).padStart(2, "0")}`;
        const st = dayStats.get(ymd);
        const isToday = ymd === today;
        const isSel = ymd === bkState.calDate;
        const dayCls = isToday
          ? "bk-cal-day today-pill"
          : `bk-cal-day${st && st.cnt > 0 ? " has-rec" : ""}`;
        const dotsHtml = st && st.cnt > 0
          ? `<div class="bk-cal-dots">${st.inc > 0 ? `<span class="bk-cal-dot" style="background:var(--emerald);"></span>` : ""}${st.exp > 0 ? `<span class="bk-cal-dot" style="background:var(--rose);"></span>` : ""}${st.tr > 0 && !st.exp && !st.inc ? `<span class="bk-cal-dot" style="background:var(--primary);"></span>` : ""}</div>`
          : `<div class="bk-cal-dots"></div>`;
        const isIncOnly = !!(st && st.inc > 0 && !(st.exp > 0));
        const amtLbl = st ? (st.exp > 0 ? fmtCalAmt(st.exp) : (st.inc > 0 ? `+${fmtCalAmt(st.inc)}` : "")) : "";

        calCellsHtml += `
          <button type="button" class="bk-cal-cell${isOther ? " other" : ""}${isSel ? " selected" : ""}" data-bk-calday="${ymd}">
            <span class="${dayCls}">${isToday ? "今天" : dNum}</span>
            ${dotsHtml}
            <span class="bk-cal-amt${isIncOnly ? " inc-only" : ""}">${amtLbl}</span>
          </button>`;
      }

      const selDayTxs = allBkTxs
        .filter(tx => (tx.tx_date || "").slice(0, 10) === bkState.calDate)
        .sort((a, b) => String(b.created_at || b.id).localeCompare(String(a.created_at || a.id)));
      const selDayExp = selDayTxs.filter(x => x.tx_type === "expense").reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const selDayInc = selDayTxs.filter(x => x.tx_type === "income").reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const isSelToday = bkState.calDate === today;

      subBodyHtml = `
        <div class="bk-cal-card">
          <div class="bk-cal-hdr">
            <button type="button" id="bkCalPrevBtn" class="bk-cal-nav-btn" aria-label="上個月">‹</button>
            <div style="display:flex;align-items:center;gap:6px;">
              <label class="bk-cal-title-wrap">
                <span>${cy}年${cm}月 ▾</span>
                <input type="month" id="bkCalYmInp" class="bk-date-hidden" value="${CV.esc(bkState.calYm)}" />
              </label>
              ${(bkState.calYm !== today.slice(0, 7) || bkState.calDate !== today) ? `<button type="button" id="bkCalTodayBtn" class="mini-btn" style="color:#D97706;font-size:11px;padding:2px 8px;">回今天</button>` : ""}
            </div>
            <button type="button" id="bkCalNextBtn" class="bk-cal-nav-btn" aria-label="下個月">›</button>
          </div>
          <div style="display:flex;justify-content:center;gap:12px;font-size:10.5px;color:var(--muted);margin:-2px 0 6px;">
            <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:6px;height:6px;border-radius:50%;background:var(--emerald);display:inline-block;"></span>收入</span>
            <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:6px;height:6px;border-radius:50%;background:var(--rose);display:inline-block;"></span>支出</span>
            <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:6px;height:6px;border-radius:50%;background:var(--primary);display:inline-block;"></span>轉帳</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:0 2px 9px;font-size:11.5px;text-align:center;">
            <div style="background:var(--surface-soft);border-radius:10px;padding:5px 4px;"><div class="small-muted" style="font-size:10px;">${cm}月支出</div><b style="color:var(--rose);">NT$ ${CV.fmt(moExpTot)}</b></div>
            <div style="background:var(--surface-soft);border-radius:10px;padding:5px 4px;"><div class="small-muted" style="font-size:10px;">${cm}月收入</div><b style="color:var(--emerald);">NT$ ${CV.fmt(moIncTot)}</b></div>
            <div style="background:var(--surface-soft);border-radius:10px;padding:5px 4px;"><div class="small-muted" style="font-size:10px;">${cm}月結餘</div><b style="color:${moIncTot - moExpTot >= 0 ? "var(--primary)" : "var(--rose)"};">${moIncTot - moExpTot >= 0 ? "+" : ""}NT$ ${CV.fmt(moIncTot - moExpTot)}</b></div>
          </div>
          <div class="bk-cal-dow">
            <span>週日</span><span>週一</span><span>週二</span><span>週三</span><span>週四</span><span>週五</span><span>週六</span>
          </div>
          <div class="bk-cal-grid">${calCellsHtml}</div>
          ${(() => {
            const pendLoans = getPendingLoanBkItems(bkState.calYm, false);
            if (!pendLoans.length) return "";
            const desc = pendLoans.map(x => `${x.dueDate.slice(5).replace("-", "/")} ${x.isMort ? "房貸" : "信貸"} NT$${CV.fmt(x.totalAmt)}`).join("・");
            return `
              <div style="margin-top:9px;padding:8px 10px;border-radius:10px;background:var(--primary-soft);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <div style="font-size:11.5px;min-width:0;flex:1;">
                  <b>🏦 ${CV.esc(bkState.calYm)} 攤還表待入帳</b>
                  <div class="small-muted" style="font-size:10.5px;">${CV.esc(desc)}（直接覆寫同步月損益・不重複計）</div>
                </div>
                <button type="button" id="bkImportLoansBtn" class="mini-btn" style="background:var(--primary);color:#fff;font-weight:700;padding:4px 9px;white-space:nowrap;">⚡ 帶入記帳</button>
              </div>`;
          })()}
        </div>

        <div class="card" style="padding:12px 14px;">
          ${selDayTxs.length ? `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
              <div>
                <div style="font-weight:900;font-size:14.5px;">${CV.esc(fmtZhDateWithDow(bkState.calDate))}</div>
                <div class="small-muted">
                  共 ${selDayTxs.length} 筆${selDayExp > 0 ? `・支出 <b style="color:var(--rose);">NT$${CV.fmt(selDayExp)}</b>` : ""}${selDayInc > 0 ? `・收入 <b style="color:var(--emerald);">NT$${CV.fmt(selDayInc)}</b>` : ""}
                </div>
              </div>
              <button type="button" id="bkCalAddBtn" class="bk-amber-pill" style="padding:7px 14px;font-size:12.5px;">＋ 記一筆</button>
            </div>
            ${selDayTxs.map(tx => {
              const m = tx.meta || {};
              const tags = [m.member, m.account_name, m.tag].filter(Boolean).join("・");
              const isTr = tx.tx_type === "transfer";
              return `
                <div class="pos-row">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                      <span>${CV.esc(tx.name)}</span>
                      ${m.cc_log_id ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">💳卡額</span>` : ""}
                      ${m.recurring_id ? `<span class="badge badge-gold" style="font-size:9px;padding:1px 4px;">🔁固定</span>` : ""}
                      ${Array.isArray(m.photos) && m.photos.length ? `<button type="button" class="mini-btn" data-bk-txphoto="${tx.id}" style="font-size:9.5px;padding:1px 5px;">📷${m.photos.length}</button>` : ""}
                    </div>
                    <div class="small-muted">${tags ? CV.esc(tags) : ""}${tx.note ? (tags ? "・" : "") + CV.esc(tx.note) : ""}</div>
                  </div>
                  <b style="color:${tx.tx_type === "income" ? "var(--emerald)" : (isTr ? "var(--primary)" : "var(--rose)")};white-space:nowrap;">${tx.tx_type === "income" ? "+" : (isTr ? "⇄" : "-")}NT$ ${CV.fmt(tx.amount)}</b>
                  <div style="display:flex;gap:2px;flex-shrink:0;">
                    <button type="button" class="del-btn" data-bk-edit="${tx.id}" title="編輯">✏️</button>
                    <button type="button" class="del-btn" data-bk-del="${tx.id}" title="刪除">✕</button>
                  </div>
                </div>`;
            }).join("")}
          ` : `
            <div class="bk-cal-empty">
              <div class="bk-cal-empty-title">${isSelToday ? "今天還沒有記錄" : `${CV.esc(fmtZhDateWithDow(bkState.calDate))} 還沒有記錄`}</div>
              <div class="bk-cal-empty-sub">點下方「記一筆」開始記帳</div>
              <button type="button" id="bkCalAddBtn" class="bk-amber-pill" style="padding:11px 32px;font-size:15px;">＋ 記一筆</button>
            </div>
          `}
        </div>
      `;

    // ========================================================================
    // SUB-TAB 1: ✍️ 記一筆 (iOS-Style Grouped Card Layout matching Screenshot 1)
    // ========================================================================
    } else if (bkState.sub === "entry") {
      const calcVal = evalCalcExpr(bkState.expr);
      const fx = bkState.ccy === "TWD" ? 1 : fxRate(bkState.ccy);
      const feeMul = (bkState.ccy !== "TWD" && bkState.mode === "expense" && bkState.fxFee) ? 1.015 : 1;
      const twdPreview = Number.isFinite(calcVal) && calcVal > 0 ? Math.round(calcVal * fx * feeMul) : 0;

      // Monthly category spent & optional budget remaining
      const entryYm = (bkState.date || today).slice(0, 7);
      const catSpentThisMonth = bkState.mode === "expense"
        ? allBkTxs.filter(x => x.tx_type === "expense" && (x.tx_date || "").startsWith(entryYm) && (((x.meta && x.meta.cat_id) === activeCat.id) || ((x.meta && x.meta.cat_name) === activeCat.name))).reduce((s, x) => s + (Number(x.amount) || 0), 0)
        : 0;
      const catBudget = bkState.mode === "expense" ? (Number((bkCfg.budgets || {})[activeCat.id]) || 0) : 0;
      const catRemain = catBudget > 0 ? Math.round(catBudget - catSpentThisMonth) : null;
      const pnlLbl = ((EXP_CATS.concat(INC_CATS).find(x => x.key === activeCat.pnlKey) || {}).label || activeCat.pnlKey).replace(/^\S+\s+/, "");

      const selCard = cards.find(c => c.id === bkState.cardId);
      const cardBestSubs = selCard && CV.expandTags
        ? [...new Set(CV.expandTags(selCard.best_for || []).map(t => t.includes("/") ? t.split("/")[1] : t).filter(Boolean))]
        : [];
      const sceneGroups = (CV.SCENE_TREE || []);
      const defaultChVal = bkState.cardChannel || `${activeCat.icon} ${activeCat.name}`;

      const recentEntries = allBkTxs
        .slice()
        .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || "") || String(b.created_at || b.id).localeCompare(String(a.created_at || a.id)))
        .slice(0, 5);

      subBodyHtml = `
        <!-- Top Bar: Clear | Capsule (支出 / 收入 / 轉帳) | Amber Save Pill -->
        <div class="bk-topbar">
          <button type="button" id="bkResetFormBtn" class="bk-circle-btn" title="清除重填">✕</button>
          <div class="bk-seg-capsule">
            <button type="button" class="bk-seg-btn ${bkState.mode === "expense" ? "active" : ""}" data-bk-mode="expense">支出</button>
            <button type="button" class="bk-seg-btn ${bkState.mode === "income" ? "active" : ""}" data-bk-mode="income">收入</button>
            <button type="button" class="bk-seg-btn ${bkState.mode === "transfer" ? "active" : ""}" data-bk-mode="transfer">轉帳</button>
          </div>
          <button type="button" id="bkSaveTopBtn" class="bk-amber-pill">儲存</button>
        </div>

        <!-- Card 1: Date + Amount + Category + Account + Member -->
        <div class="bk-ios-card">
          <!-- Centered Date Header -->
          <div class="bk-date-hdr">
            <button type="button" id="bkPrevDayBtn" class="mini-btn" style="padding:2px 8px;">◀</button>
            <label class="bk-date-label">
              <span>${CV.esc(fmtZhDateWithDow(bkState.date))}</span>
              <input id="bkDateInp" class="bk-date-hidden" type="date" value="${CV.esc(bkState.date)}" />
            </label>
            <button type="button" id="bkNextDayBtn" class="mini-btn" style="padding:2px 8px;">▶</button>
          </div>

          <!-- Row 1: Amount (Direct Keyboard Input + Currency Selector + Collapsible Calculator) -->
          <div class="bk-ios-row" id="bkAmtRow" style="cursor:default;">
            <div class="bk-row-left">
              <span class="bk-row-ic">🪙</span>
              <span>金額</span>
              <select id="bkCcySel" class="sel" style="width:auto;padding:2px 6px;font-size:11px;border-radius:999px;font-weight:800;">
                <option value="TWD" ${bkState.ccy === "TWD" ? "selected" : ""}>TWD</option>
                <option value="JPY" ${bkState.ccy === "JPY" ? "selected" : ""}>JPY</option>
                <option value="USD" ${bkState.ccy === "USD" ? "selected" : ""}>USD</option>
                <option value="AUD" ${bkState.ccy === "AUD" ? "selected" : ""}>AUD</option>
                <option value="EUR" ${bkState.ccy === "EUR" ? "selected" : ""}>EUR</option>
              </select>
            </div>
            <div class="bk-row-right">
              <div style="flex:1;min-width:0;">
                <input id="bkAmtInp" class="bk-amt-inp" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="直接輸入金額" value="${CV.esc(bkState.expr)}" style="color:${bkState.mode === "income" ? "var(--emerald)" : (isTransfer ? "var(--primary)" : "var(--ink)")};" />
                <div id="bkAmtSubInfo">
                  ${bkState.expr && /[+\-×÷−*/＋－＊／]/.test(bkState.expr) && Number.isFinite(calcVal) && calcVal > 0 ? `<div style="font-size:11px;color:var(--muted);font-weight:700;">＝ ${bkState.ccy === "TWD" ? "NT$" : bkState.ccy} ${CV.fmt(calcVal)}</div>` : ""}
                  ${bkState.ccy !== "TWD" && twdPreview > 0 ? `<div style="font-size:11px;color:var(--primary);font-weight:700;">≈ NT$ ${CV.fmt(twdPreview)}</div>` : ""}
                </div>
              </div>
              <button type="button" id="bkCalcToggleBtn" class="bk-calc-btn ${bkState.calcOpen ? "active" : ""}" title="展開／收合小算盤" aria-label="展開或收合小算盤">${bkState.calcOpen ? "▴" : "🧮"}</button>
            </div>
          </div>

          ${bkState.ccy !== "TWD" && bkState.mode === "expense" ? `
            <div style="padding:6px 2px 8px;border-bottom:1px solid var(--border);">
              <label style="font-size:11.5px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" id="bkFxFeeChk" ${bkState.fxFee ? "checked" : ""} /> 加上 1.5% 海外刷卡手續費（匯率 ${fx}）
              </label>
            </div>` : ""}

          <!-- Collapsible 4x4 Calculator Keypad -->
          ${bkState.calcOpen ? `
            <div style="padding:8px 0 10px;border-bottom:1px solid var(--border);">
              <div class="bk-calc-grid" style="margin-bottom:6px;">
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
              <div style="display:grid;grid-template-columns:1fr 1fr 1.4fr;gap:6px;">
                <button type="button" class="bk-key" style="padding:8px 0;font-size:13.5px;" data-bk-key="BS">⌫ 退格</button>
                <button type="button" class="bk-key op" style="padding:8px 0;font-size:14.5px;" data-bk-key="=">＝ 試算</button>
                <button type="button" id="bkCalcDoneBtn" class="bk-key eq" style="padding:8px 0;font-size:13.5px;background:#F59E0B;border-color:#F59E0B;">完成輸入</button>
              </div>
            </div>` : ""}

          <!-- Row 2: Category (or Transfer Out/In Accounts) -->
          ${!isTransfer ? `
            <div class="bk-ios-row" id="bkCatRow">
              <div class="bk-row-left">
                <span class="bk-row-ic">${activeCat.icon}</span>
                <span>類別</span>
              </div>
              <div class="bk-row-right">
                <div>
                  <div style="font-size:14.5px;font-weight:800;">${CV.esc(activeCat.name)}</div>
                  <div style="font-size:11px;color:${catRemain !== null ? (catRemain >= 0 ? "var(--muted)" : "var(--rose)") : "var(--muted)"};">
                    ${catRemain !== null
                      ? `剩餘預算：${CV.fmt(catRemain)}`
                      : (bkState.mode === "expense" ? `${entryYm}已花 ${CV.fmt(catSpentThisMonth)}・${CV.esc(pnlLbl)}` : `對應：${CV.esc(pnlLbl)}`)}
                  </div>
                </div>
                <span class="bk-chev">›</span>
              </div>
            </div>
            <div class="bk-ios-row" id="bkAcctRow">
              <div class="bk-row-left">
                <span class="bk-row-ic">${activeAcct.icon}</span>
                <span>帳戶</span>
              </div>
              <div class="bk-row-right">
                <span style="font-size:14.5px;font-weight:800;">${CV.esc(activeAcct.name)}</span>
                <span class="bk-chev">›</span>
              </div>
            </div>` : `
            <div class="bk-ios-row" id="bkAcctRow">
              <div class="bk-row-left">
                <span class="bk-row-ic">📤</span>
                <span>轉出帳戶</span>
              </div>
              <div class="bk-row-right">
                <span style="font-size:14.5px;font-weight:800;">${activeAcct.icon} ${CV.esc(activeAcct.name)}</span>
                <span class="bk-chev">›</span>
              </div>
            </div>
            <div class="bk-ios-row" id="bkToAcctRow">
              <div class="bk-row-left">
                <span class="bk-row-ic">📥</span>
                <span>轉入帳戶</span>
              </div>
              <div class="bk-row-right">
                <span style="font-size:14.5px;font-weight:800;">${toAcct.icon} ${CV.esc(toAcct.name)}</span>
                <span class="bk-chev">›</span>
              </div>
            </div>`}

          <!-- Optional Credit Card Spending Cap Sync Strip (appears cleanly for Expense) -->
          ${bkState.mode === "expense" && cards.length ? (() => {
            const selCardPools = (selCard && CV.getCardCapPools) ? CV.getCardCapPools(selCard).filter(p => !p.isLegacy) : [];
            if (selCardPools.length && bkState.cardPoolId !== "__none__" && !selCardPools.some(p => p.id === bkState.cardPoolId)) {
              const transitHint = activeCat.id === "transit" || /交通|suica|pasmo|icoca/i.test(`${activeCat.name} ${bkState.note || ""}`);
              const hit = transitHint ? selCardPools.find(p => /交通|suica|pasmo|icoca/i.test(p.name)) : null;
              bkState.cardPoolId = (hit || selCardPools[0]).id;
            }
            const curRuleRes = checkCardPoolRules(selCard, bkState.cardPoolId, twdPreview);
            return `
            <div style="padding:8px 2px;border-bottom:1px solid var(--border);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <span style="font-size:12.5px;font-weight:700;color:var(--primary);">💳 同步計入信用卡額度追蹤</span>
                <label class="bk-switch"><input type="checkbox" id="bkSyncCcChk" ${bkState.syncCardCap ? "checked" : ""} /><span class="bk-slider"></span></label>
              </div>
              ${bkState.syncCardCap ? `
                <div class="form-2" style="margin-top:8px;margin-bottom:0;">
                  <select id="bkCardSel" class="sel" style="font-size:12px;padding:6px 8px;">
                    ${cards.map(c => `<option value="${c.id}" ${bkState.cardId === c.id ? "selected" : ""}>${CV.esc(c.name)}</option>`).join("")}
                  </select>
                  <select id="bkCardChSel" class="sel" style="font-size:12px;padding:6px 8px;">
                    <option value="${CV.esc(`${activeCat.icon} ${activeCat.name}`)}" ${defaultChVal === `${activeCat.icon} ${activeCat.name}` ? "selected" : ""}>通路：${activeCat.icon} ${CV.esc(activeCat.name)}</option>
                    ${cardBestSubs.length ? `<optgroup label="⭐ 此卡適用通路">${cardBestSubs.map(s => `<option value="${CV.esc(s)}" ${defaultChVal === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>` : ""}
                    ${sceneGroups.map(g => `<optgroup label="${CV.esc(g.label)}">${g.subs.map(s => `<option value="${CV.esc(s)}" ${defaultChVal === s ? "selected" : ""}>${CV.esc(s)}</option>`).join("")}</optgroup>`).join("")}
                  </select>
                </div>
                ${selCardPools.length ? `
                  <div style="margin-top:6px;">
                    <select id="bkCardPoolSel" class="sel" style="font-size:12px;padding:6px 8px;">
                      ${selCardPools.map(p => {
                        const used = CV.getPoolCapSpend ? CV.getPoolCapSpend(selCard, p) : 0;
                        const rem = Math.max(0, p.cap - used);
                        const minTxt = p.min_tx > 0 ? `・單筆滿$${CV.fmt(p.min_tx)}` : "";
                        return `<option value="${CV.esc(p.id)}" ${bkState.cardPoolId === p.id ? "selected" : ""}>🎯 ${CV.esc(p.name)}（剩 NT$${CV.fmt(rem)}${minTxt}）</option>`;
                      }).join("")}
                      <option value="__none__" ${bkState.cardPoolId === "__none__" ? "selected" : ""}>⚪ 一般消費（不佔加碼額度池）</option>
                    </select>
                    <div id="bkPoolMinWarn" class="bk-rule-alert" style="display:${curRuleRes ? "block" : "none"};margin-top:6px;">
                      ${curRuleRes ? curRuleRes.issues.map(it => `<div>⚠️ <b>${CV.esc(it.title)}</b>：${CV.esc(it.detail)}</div>`).join("") : ""}
                    </div>
                  </div>` : ""}` : ""}
            </div>`;
          })() : ""}

          <!-- Row 4: Member -->
          <div class="bk-ios-row" id="bkMemRow">
            <div class="bk-row-left">
              <span class="bk-row-ic">👤</span>
              <span>成員</span>
            </div>
            <div class="bk-row-right">
              <span style="font-size:14.5px;font-weight:800;">${CV.esc(bkState.member)}</span>
              <span class="bk-chev">›</span>
            </div>
          </div>
        </div>

        <!-- Card 2: Tag + Receipt Photos (up to 3) + Note -->
        <div class="bk-ios-card">
          <div class="bk-ios-row" style="cursor:default;flex-wrap:wrap;">
            <input id="bkTagInp" class="bk-borderless-inp" style="flex:1;min-width:140px;" type="text" value="${CV.esc(bkState.tag)}" placeholder="標籤（選填，例：#報帳 #日本行）" />
            <span style="opacity:0.65;">🏷️</span>
            ${(bkCfg.recentTags || []).length ? `
              <div style="width:100%;display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">
                ${bkCfg.recentTags.slice(0, 6).map(t => `<button type="button" class="mini-btn" data-bk-qtag="${CV.esc(t)}" style="font-size:10.5px;padding:2px 7px;">${CV.esc(t)}</button>`).join("")}
              </div>` : ""}
          </div>

          <div class="bk-ios-row" id="bkPhotoRow">
            <span style="font-size:14px;color:var(--muted);font-weight:600;">收據照片最多 3 張（已附 ${bkState.photos.length}/3）</span>
            <label style="cursor:pointer;font-size:20px;color:#F59E0B;display:inline-flex;align-items:center;" onclick="event.stopPropagation()">
              📷
              <input id="bkPhotoInp" type="file" accept="image/*" multiple style="display:none;" ${bkState.photos.length >= 3 ? "disabled" : ""} />
            </label>
          </div>
          ${bkState.photos.length ? `
            <div class="bk-photo-grid">
              ${bkState.photos.map((src, idx) => `
                <div class="bk-photo-thumb">
                  <img src="${src}" data-bk-view-photo="${idx}" alt="receipt" />
                  <button type="button" class="bk-photo-del" data-bk-del-photo="${idx}">✕</button>
                </div>`).join("")}
            </div>` : ""}

          <div style="padding:10px 2px 12px;">
            <textarea id="bkNoteInp" class="bk-borderless-inp" rows="2" placeholder="寫點備註吧..." style="resize:none;line-height:1.5;">${CV.esc(bkState.note)}</textarea>
          </div>
        </div>

        <!-- Bottom Dual Pill Action Buttons (儲存 / 再記一筆) -->
        <div class="bk-dual-actions">
          <button type="button" id="bkSaveBtn" class="bk-soft-pill">儲存</button>
          <button type="button" id="bkSaveMoreBtn" class="bk-amber-pill" style="padding:12px 14px;font-size:14.5px;">再記一筆</button>
        </div>

        <!-- Recent 5 Entries Quick Preview (Collapsible!) -->
        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-bk-fold="bkRecent">
            <span style="font-size:13.5px;font-weight:800;">🕒 最近記帳（最新 ${recentEntries.length} 筆）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="small-muted" style="font-size:11.5px;">${foldPref.bkRecent ? "收合" : "展開"}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.bkRecent ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.bkRecent ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
            <div style="display:flex;justify-content:flex-end;margin-bottom:4px;">
              <button type="button" id="bkGoHistBtn" class="mini-btn" style="color:var(--primary);">查看全部 ${allBkTxs.length} 筆 →</button>
            </div>
            ${recentEntries.length ? recentEntries.map(tx => {
              const m = tx.meta || {};
              const tags = [m.member, m.account_name, m.tag].filter(Boolean).join("・");
              const isTr = tx.tx_type === "transfer";
              return `
                <div class="pos-row">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                      <span>${CV.esc(tx.name)}</span>
                      ${m.recurring_id ? `<span class="badge badge-gold" style="font-size:9px;padding:1px 4px;">🔁固定</span>` : ""}
                      ${Array.isArray(m.photos) && m.photos.length ? `<button type="button" class="mini-btn" data-bk-txphoto="${tx.id}" style="font-size:9.5px;padding:1px 5px;">📷${m.photos.length}</button>` : ""}
                    </div>
                    <div class="small-muted">${CV.esc(tx.tx_date)}${tags ? "・" + CV.esc(tags) : ""}${tx.note ? "・" + CV.esc(tx.note) : ""}</div>
                  </div>
                  <b style="color:${tx.tx_type === "income" ? "var(--emerald)" : (isTr ? "var(--primary)" : "var(--rose)")};white-space:nowrap;">${tx.tx_type === "income" ? "+" : (isTr ? "⇄" : "-")}NT$ ${CV.fmt(tx.amount)}</b>
                  <div style="display:flex;gap:2px;flex-shrink:0;">
                    <button type="button" class="del-btn" data-bk-edit="${tx.id}">✏️</button>
                    <button type="button" class="del-btn" data-bk-del="${tx.id}">✕</button>
                  </div>
                </div>`;
            }).join("") : `<div class="small-muted" style="text-align:center;padding:10px;">尚無記帳紀錄，馬上在上方記一筆！</div>`}
          </div>` : ""}
        </div>
      `;

    // ========================================================================
    // SUB-TAB 2: 📋 歷史明細 (Full 8-Year Browser, Analytics & CSV Importer)
    // ========================================================================
    } else if (bkState.sub === "history") {
      const availYears = [...new Set(allBkTxs.map(tx => (tx.tx_date || "").slice(0, 4)).filter(Boolean))].sort().reverse();
      if (availYears.length && !availYears.includes(bkState.viewYear) && bkState.viewScope === "year") {
        bkState.viewYear = availYears[0];
      }
      const scopeLabel = bkState.viewScope === "month"
        ? bkState.viewYm
        : (bkState.viewScope === "year" ? `${bkState.viewYear} 全年` : `歷年全部 (${availYears[availYears.length - 1] || ""}–${availYears[0] || ""})`);

      const periodAll = allBkTxs
        .filter(tx => {
          const d = tx.tx_date || "";
          if (bkState.viewScope === "month") return d.startsWith(bkState.viewYm);
          if (bkState.viewScope === "year") return d.startsWith(bkState.viewYear);
          return true;
        })
        .sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || "") || String(b.id).localeCompare(String(a.id)));

      const histMembers = [...new Set([...bkCfg.members, ...allBkTxs.map(x => (x.meta && x.meta.member) || "").filter(Boolean)])];
      const histAccts = [...new Set([...allAccts.map(a => a.name), ...allBkTxs.map(x => (x.meta && x.meta.account_name) || "").filter(Boolean)])];
      const histCatNames = [...new Set(periodAll.map(x => (x.meta && x.meta.cat_name) || String(x.name || "").replace(/^\S+\s+/, "")).filter(Boolean))];

      const qLow = (bkState.searchQ || "").trim().toLowerCase();
      const filteredLogs = periodAll.filter(tx => {
        const m = tx.meta || {};
        const mem = m.member || "自己";
        const acctNm = m.account_name || "";
        const catNm = m.cat_name || String(tx.name || "").replace(/^\S+\s+/, "");
        if (bkState.filterType !== "all" && tx.tx_type !== bkState.filterType) return false;
        if (bkState.filterMember !== "all" && mem !== bkState.filterMember) return false;
        if (bkState.filterAcct !== "all" && acctNm !== bkState.filterAcct) return false;
        if (bkState.filterCat !== "all" && catNm !== bkState.filterCat) return false;
        if (bkState.filterPnl !== "all" && tx.symbol !== bkState.filterPnl) return false;
        if (qLow) {
          const hay = `${tx.tx_date || ""} ${tx.name || ""} ${catNm} ${mem} ${acctNm} ${m.tag || ""} ${tx.note || ""} ${tx.amount || ""}`.toLowerCase();
          if (!hay.includes(qLow)) return false;
        }
        return true;
      });

      const expLogs = filteredLogs.filter(x => x.tx_type === "expense");
      const incLogs = filteredLogs.filter(x => x.tx_type === "income");
      const pExpTot = expLogs.reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const pIncTot = incLogs.reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const netFlow = pIncTot - pExpTot;
      const isIncFlow = bkState.statFlow === "income";
      const flowLogs = isIncFlow ? incLogs : expLogs;
      const flowTot = isIncFlow ? pIncTot : pExpTot;
      const flowLabel = isIncFlow ? "收入" : "支出";
      const flowAccent = isIncFlow ? "var(--emerald)" : "#F59E0B";

      const rankMap = new Map();
      flowLogs.forEach(tx => {
        const m = tx.meta || {};
        let key = "", label = "";
        if (bkState.statTab === "member") {
          key = m.member || "自己";
          label = `👤 ${key}`;
        } else if (bkState.statTab === "acct") {
          key = m.account_name || "未指定帳戶";
          label = `💳 ${key}`;
        } else {
          key = m.cat_name || String(tx.name || "").replace(/^\S+\s+/, "") || "其他";
          label = tx.name || key;
        }
        const cur = rankMap.get(key) || { key, label, sum: 0, cnt: 0 };
        cur.sum += Number(tx.amount) || 0;
        cur.cnt += 1;
        rankMap.set(key, cur);
      });
      const allRanks = Array.from(rankMap.values())
        .sort((a, b) => b.sum - a.sum)
        .map((rk, i) => Object.assign({}, rk, { color: BK_PIE_COLORS[i % BK_PIE_COLORS.length] }));

      let daysInScope = 1;
      if (bkState.viewScope === "month") {
        const [ry, rm] = bkState.viewYm.split("-").map(Number);
        const moDays = new Date(ry, rm, 0).getDate();
        daysInScope = bkState.viewYm === today.slice(0, 7) ? Math.max(1, Number(today.slice(8, 10)) || 1) : moDays;
      } else if (bkState.viewScope === "year") {
        const yNum = Number(bkState.viewYear) || Number(today.slice(0, 4));
        const isLeap = (yNum % 4 === 0 && yNum % 100 !== 0) || (yNum % 400 === 0);
        if (String(yNum) === today.slice(0, 4)) {
          daysInScope = Math.max(1, daysBetween(`${yNum}-01-01`, today) + 1);
        } else {
          daysInScope = isLeap ? 366 : 365;
        }
      } else if (filteredLogs.length) {
        const dates = filteredLogs.map(x => (x.tx_date || "").slice(0, 10)).filter(Boolean).sort();
        daysInScope = dates.length >= 2 ? Math.max(1, daysBetween(dates[0], dates[dates.length - 1]) + 1) : 1;
      }
      const dailyAvgFlow = Math.round(flowTot / Math.max(1, daysInScope));
      const hasActiveFilt = !!(bkState.searchQ || bkState.filterType !== "all" || bkState.filterMember !== "all" || bkState.filterAcct !== "all" || bkState.filterCat !== "all" || bkState.filterPnl !== "all");

      subBodyHtml = `
        <div class="card">
          <div class="sec-title" style="flex-wrap:wrap;gap:6px;">
            <span>📊 圖表分析＆歷史明細（總庫 ${allBkTxs.length} 筆）</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="mini-btn" id="bkImportCsvBtn" style="background:var(--primary-soft);color:var(--primary);font-weight:700;">📥 匯入 CSV</button>
              ${bkState.viewScope === "month" ? `<button type="button" class="mini-btn" id="bkSyncPnlBtn" style="color:var(--emerald);">🔄 同步月損益</button>` : ""}
              <button type="button" class="mini-btn" id="bkJumpPnlBtn" style="color:var(--primary);">📅 月損益 →</button>
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <div style="display:flex;gap:4px;">
              <button type="button" class="pill sub ${bkState.viewScope === "month" ? "active" : ""}" data-bk-scope="month">月</button>
              <button type="button" class="pill sub ${bkState.viewScope === "year" ? "active" : ""}" data-bk-scope="year">年</button>
              <button type="button" class="pill sub ${bkState.viewScope === "all" ? "active" : ""}" data-bk-scope="all">期間全部</button>
            </div>
            ${bkState.viewScope === "month" ? `
              <div style="display:flex;align-items:center;gap:4px;">
                <button type="button" class="mini-btn" id="bkPrevYmBtn">◀</button>
                <input type="month" id="bkViewYmInp" class="inp" value="${CV.esc(bkState.viewYm)}" style="width:auto;padding:4px 7px;font-size:12px;" />
                <button type="button" class="mini-btn" id="bkNextYmBtn">▶</button>
              </div>` : ""}
            ${bkState.viewScope === "year" ? `
              <select id="bkViewYrSel" class="sel" style="width:auto;padding:4px 8px;font-size:12px;">
                ${(availYears.length ? availYears : [bkState.viewYear]).map(y => `<option value="${y}" ${bkState.viewYear === y ? "selected" : ""}>${y} 年</option>`).join("")}
              </select>` : ""}
          </div>

          <div class="roi-grid" style="margin-top:0;margin-bottom:10px;">
            <div class="roi-box" data-bk-flow="expense" style="cursor:pointer;${!isIncFlow ? "border:1.5px solid var(--rose);background:var(--rose-soft);" : ""}">
              <small>${CV.esc(scopeLabel)} 支出</small>
              <b style="color:var(--rose);font-size:13px;white-space:nowrap;">NT$${CV.fmt(pExpTot)}</b>
              <small>${expLogs.length} 筆支出</small>
            </div>
            <div class="roi-box" data-bk-flow="income" style="cursor:pointer;${isIncFlow ? "border:1.5px solid var(--emerald);background:var(--emerald-soft);" : ""}">
              <small>${CV.esc(scopeLabel)} 收入</small>
              <b style="color:var(--emerald);font-size:13px;white-space:nowrap;">NT$${CV.fmt(pIncTot)}</b>
              <small>${incLogs.length} 筆收入</small>
            </div>
            <div class="roi-box">
              <small>淨收支（收−支）</small>
              <b style="color:${netFlow >= 0 ? "var(--emerald)" : "var(--rose)"};font-size:12.5px;white-space:nowrap;">${netFlow >= 0 ? "+" : ""}NT$${fmtWan(netFlow)}</b>
              <small>共 ${filteredLogs.length} 筆明細</small>
            </div>
          </div>

          <div class="bk-seg-capsule two" style="margin:0 auto 8px;max-width:280px;">
            <button type="button" class="bk-seg-btn ${!isIncFlow ? "active" : ""}" data-bk-flow="expense">💸 支出占比</button>
            <button type="button" class="bk-seg-btn ${isIncFlow ? "active" : ""}" data-bk-flow="income">💰 收入占比</button>
          </div>

          <!-- Pie Chart & Full Ratio Breakdown (Supports both Expense & Income!) -->
          <div style="display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid var(--border);margin-bottom:8px;">
            <button type="button" data-bk-stat="cat" style="border:none;background:transparent;padding:7px 2px;font-family:inherit;font-size:12.5px;font-weight:800;cursor:pointer;color:${bkState.statTab === "cat" ? "var(--ink)" : "var(--muted)"};border-bottom:2.5px solid ${bkState.statTab === "cat" ? flowAccent : "transparent"};">${flowLabel}類別占比</button>
            <button type="button" data-bk-stat="acct" style="border:none;background:transparent;padding:7px 2px;font-family:inherit;font-size:12.5px;font-weight:800;cursor:pointer;color:${bkState.statTab === "acct" ? "var(--ink)" : "var(--muted)"};border-bottom:2.5px solid ${bkState.statTab === "acct" ? flowAccent : "transparent"};">${flowLabel}帳戶占比</button>
            <button type="button" data-bk-stat="member" style="border:none;background:transparent;padding:7px 2px;font-family:inherit;font-size:12.5px;font-weight:800;cursor:pointer;color:${bkState.statTab === "member" ? "var(--ink)" : "var(--muted)"};border-bottom:2.5px solid ${bkState.statTab === "member" ? flowAccent : "transparent"};">${flowLabel}成員占比</button>
          </div>

          ${allRanks.length ? `
            <div class="bk-pie-wrap${allRanks.length > 7 ? " stacked" : ""}">
              ${buildBkPieSvg(allRanks, flowTot)}
              <div class="bk-pie-legend${allRanks.length > 7 ? " wrap" : ""}">
                ${allRanks.map(rk => {
                  const pct = flowTot > 0 ? (rk.sum / flowTot) * 100 : 0;
                  const pctTxt = pct >= 1 ? `${Math.round(pct)}%` : (pct > 0 ? "<1%" : "0%");
                  const isAct = (bkState.statTab === "cat" && bkState.filterCat === rk.key) ||
                                (bkState.statTab === "acct" && bkState.filterAcct === rk.key) ||
                                (bkState.statTab === "member" && bkState.filterMember === rk.key);
                  return `
                  <div class="bk-pie-leg-item${isAct ? " active-filt" : ""}" data-bk-rank="${CV.esc(rk.key)}">
                    <span class="bk-pie-leg-dot" style="background:${rk.color};"></span>
                    <span style="font-weight:700;${allRanks.length > 7 ? "white-space:nowrap;" : "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"}">${CV.esc(rk.key)}</span>
                    <span class="bk-pie-leg-pct">${pctTxt}</span>
                  </div>`;
                }).join("")}
              </div>
            </div>
            <div class="bk-pie-summary">
              <span style="color:${isIncFlow ? "var(--emerald)" : "var(--ink)"};">${flowLabel}合計：NT$ ${CV.fmt(flowTot)}</span>
              <span style="color:var(--muted);font-size:12px;">平均每天：NT$ ${CV.fmt(dailyAvgFlow)}</span>
            </div>
            <button type="button" class="fold-hdr-btn" data-bk-fold="bkRankList" style="padding:5px 4px 6px;border-bottom:1px solid var(--border);">
              <span style="font-size:12px;font-weight:800;color:var(--muted);">📑 ${flowLabel}各項目比例明細（共 ${allRanks.length} 項・點列篩選）</span>
              <span style="color:var(--muted);font-size:11.5px;font-weight:700;">${foldPref.bkRankList ? "收合 ▴" : "展開 ▾"}</span>
            </button>
            ${foldPref.bkRankList ? `
            <div style="display:flex;align-items:center;gap:8px;padding:4px 6px 5px 11px;font-size:11px;font-weight:800;color:var(--muted);border-bottom:1px solid var(--border);">
              <span style="width:20px;text-align:center;">#</span>
              <span style="flex:1;">${bkState.statTab === "acct" ? "帳戶" : (bkState.statTab === "member" ? "成員" : "類別")}</span>
              <span style="text-align:right;">金額</span>
              <span style="width:52px;text-align:right;">比例</span>
            </div>
            <div>
              ${allRanks.map((rk, idx) => {
                const pct = flowTot > 0 ? (rk.sum / flowTot) * 100 : 0;
                const isAct = (bkState.statTab === "cat" && bkState.filterCat === rk.key) ||
                              (bkState.statTab === "acct" && bkState.filterAcct === rk.key) ||
                              (bkState.statTab === "member" && bkState.filterMember === rk.key);
                return `
                  <div class="bk-rank-row${isAct ? " active-filt" : ""}" style="border-left-color:${rk.color};" data-bk-rank="${CV.esc(rk.key)}">
                    <span class="bk-rank-idx">${idx + 1}</span>
                    <span class="bk-rank-name">
                      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${CV.esc(rk.label)}</span>
                      <span class="small-muted" style="font-size:10.5px;font-weight:600;">(${rk.cnt})</span>
                    </span>
                    <span class="bk-rank-amt" style="color:${isIncFlow ? "var(--emerald)" : "var(--ink)"};">${isIncFlow ? "+" : ""}${CV.fmt(rk.sum)}</span>
                    <span class="bk-rank-pct">${pct.toFixed(2)}%</span>
                  </div>`;
              }).join("")}
            </div>` : ""}
          ` : `<div class="small-muted" style="text-align:center;padding:16px;">${CV.esc(scopeLabel)} 尚無${flowLabel}資料可供比例分析。</div>`}
        </div>

        <!-- Collapsible Full Transaction History List -->
        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-bk-fold="bkHistoryList">
            <span style="font-size:13.5px;font-weight:800;">🧾 完整明細清單（${filteredLogs.length} 筆）${hasActiveFilt ? ` <span class="badge badge-gold" style="font-size:10px;padding:1px 6px;">已篩選</span>` : ""}</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="small-muted" style="font-size:11.5px;">${foldPref.bkHistoryList ? "收合" : "展開"}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.bkHistoryList ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.bkHistoryList ? `
            <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
              <div style="display:flex;gap:5px;margin-bottom:6px;">
                <input id="bkSearchInp" class="inp" type="search" value="${CV.esc(bkState.searchQ)}" placeholder="🔍 搜尋備註 / 標籤 / 類別 / 帳戶 / 成員 / 金額..." style="flex:1;padding:6px 9px;font-size:12px;" />
                ${hasActiveFilt ? `<button type="button" id="bkClearFiltBtn" class="mini-btn" style="color:var(--rose);">清除</button>` : ""}
              </div>
              <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-bottom:8px;">
                <select id="bkFiltType" class="sel" style="padding:5px 5px;font-size:11.5px;">
                  <option value="all" ${bkState.filterType === "all" ? "selected" : ""}>📋 全部</option>
                  <option value="expense" ${bkState.filterType === "expense" ? "selected" : ""}>💸 支出</option>
                  <option value="income" ${bkState.filterType === "income" ? "selected" : ""}>💰 收入</option>
                  <option value="transfer" ${bkState.filterType === "transfer" ? "selected" : ""}>⇄ 轉帳</option>
                </select>
                <select id="bkFiltMem" class="sel" style="padding:5px 5px;font-size:11.5px;">
                  <option value="all" ${bkState.filterMember === "all" ? "selected" : ""}>👥 成員</option>
                  ${histMembers.map(m => `<option value="${CV.esc(m)}" ${bkState.filterMember === m ? "selected" : ""}>${CV.esc(m)}</option>`).join("")}
                </select>
                <select id="bkFiltAcct" class="sel" style="padding:5px 5px;font-size:11.5px;">
                  <option value="all" ${bkState.filterAcct === "all" ? "selected" : ""}>💳 帳戶</option>
                  ${histAccts.map(a => `<option value="${CV.esc(a)}" ${bkState.filterAcct === a ? "selected" : ""}>${CV.esc(a)}</option>`).join("")}
                </select>
                <select id="bkFiltCat" class="sel" style="padding:5px 5px;font-size:11.5px;">
                  <option value="all" ${bkState.filterCat === "all" ? "selected" : ""}>🏷️ 類別</option>
                  ${histCatNames.map(c => `<option value="${CV.esc(c)}" ${bkState.filterCat === c ? "selected" : ""}>${CV.esc(c)}</option>`).join("")}
                </select>
              </div>

              ${filteredLogs.length ? filteredLogs.slice(0, bkState.showLimit).map(tx => {
                const m = tx.meta || {};
                const tags = [m.member, m.account_name, m.tag].filter(Boolean).join("・");
                const isTr = tx.tx_type === "transfer";
                return `
                  <div class="pos-row">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                        <span>${CV.esc(tx.name)}</span>
                        ${m.cc_log_id ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">💳計入卡額</span>` : ""}
                        ${m.recurring_id ? `<span class="badge badge-gold" style="font-size:9px;padding:1px 4px;">🔁固定</span>` : ""}
                        ${m.imported ? `<span class="badge" style="background:var(--surface-soft);color:var(--muted);font-size:9px;padding:1px 4px;">歷史匯入</span>` : ""}
                        ${Array.isArray(m.photos) && m.photos.length ? `<button type="button" class="mini-btn" data-bk-txphoto="${tx.id}" style="font-size:9.5px;padding:1px 5px;">📷${m.photos.length}</button>` : ""}
                      </div>
                      <div class="small-muted">${CV.esc(tx.tx_date)}${tags ? "・" + CV.esc(tags) : ""}${tx.note ? "・" + CV.esc(tx.note) : ""}</div>
                    </div>
                    <b style="color:${tx.tx_type === "income" ? "var(--emerald)" : (isTr ? "var(--primary)" : "var(--rose)")};white-space:nowrap;">${tx.tx_type === "income" ? "+" : (isTr ? "⇄" : "-")}NT$ ${CV.fmt(tx.amount)}</b>
                    <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                      <button type="button" class="del-btn" data-bk-edit="${tx.id}" title="編輯">✏️</button>
                      <button type="button" class="del-btn" data-bk-del="${tx.id}" title="刪除">✕</button>
                    </div>
                  </div>`;
              }).join("") : `<div class="small-muted" style="text-align:center;padding:14px;">${CV.esc(scopeLabel)} 尚無符合條件的記帳紀錄。</div>`}
              ${filteredLogs.length > bkState.showLimit ? `<button type="button" class="ghost-btn" id="bkLoadMoreBtn" style="width:100%;margin-top:8px;">顯示更多（已顯示 ${bkState.showLimit} / 共 ${filteredLogs.length} 筆）</button>` : ""}
            </div>` : ""}
        </div>
      `;

    // ========================================================================
    // SUB-TAB 3: 🔁 固定收支 (Monthly Subscriptions & Installments Manager)
    // ========================================================================
    } else {
      let estMonthlyExp = 0, estMonthlyInc = 0, instRemainTotal = 0, instActiveCnt = 0;
      const recItems = recRules.map(rule => {
        const m = rule.meta || {};
        const active = m.active !== false;
        const perAmt = Number(rule.amount) || 0;
        const fObj = REC_FREQ_OPTS.find(f => f.key === (m.freq || "monthly")) || REC_FREQ_OPTS[0];
        const postedRows = allBkTxs.filter(x => x.meta && x.meta.recurring_id === rule.id);
        const postedCnt = postedRows.length;
        const byInst = !!m.by_installments;
        const totInst = byInst ? Math.max(1, Number(m.installments) || 1) : 0;
        const remInst = byInst ? Math.max(0, totInst - postedCnt) : 0;
        const finished = byInst && remInst === 0;
        if (active && !finished) {
          const mEq = Math.round(perAmt * fObj.monthlyFactor);
          if (m.rec_mode === "income") estMonthlyInc += mEq; else estMonthlyExp += mEq;
          if (byInst) { instActiveCnt++; instRemainTotal += remInst * perAmt; }
        }
        return { rule, m, active, perAmt, fObj, postedCnt, byInst, totInst, remInst, finished };
      });
      const filtRecItems = recItems.filter(it => {
        if (bkRecFilter === "active") return it.active && !it.finished;
        if (bkRecFilter === "installment") return it.byInst;
        if (bkRecFilter === "paused") return !it.active || it.finished;
        return true;
      });
      const ruleCards = filtRecItems.map(({ rule, m, active, perAmt, fObj, postedCnt, byInst, totInst, remInst, finished }) => {
        const pv = previewNextRecDates(m, today);
        const pct = byInst ? Math.min(100, Math.round((postedCnt / totInst) * 100)) : 0;
        return `
          <div style="padding:10px 2px;border-bottom:1px solid var(--border);opacity:${active && !finished ? 1 : 0.65};">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:14px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <span>${m.cat_icon || "🔁"} ${CV.esc(m.title || rule.name)}</span>
                  <span class="badge ${byInst ? "badge-gold" : "badge-primary"}" style="font-size:10px;padding:1px 6px;">${byInst ? `分期 ${postedCnt}/${totInst}期` : fObj.label}</span>
                  ${finished ? `<span class="badge badge-emerald" style="font-size:10px;padding:1px 6px;">已繳清</span>` : ""}
                  ${m.sync_card_cap ? `<span class="badge badge-primary" style="font-size:9.5px;padding:1px 5px;">💳連動卡額</span>` : ""}
                </div>
                <div class="small-muted" style="margin-top:3px;">
                  ${CV.esc(m.cat_name || "")}・${CV.esc(m.account_name || "現金")}・${CV.esc(m.member || "自己")}${m.tag ? "・" + CV.esc(m.tag) : ""}
                </div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <div class="w-amt" style="font-size:15px;font-weight:900;color:${m.rec_mode === "income" ? "var(--emerald)" : "var(--rose)"};">
                  ${m.rec_mode === "income" ? "+" : "-"}NT$ ${CV.fmt(perAmt)}
                </div>
                <label class="bk-switch" style="margin-top:4px;transform:scale(0.85);transform-origin:right;">
                  <input type="checkbox" data-rec-toggle="${rule.id}" ${active ? "checked" : ""} />
                  <span class="bk-slider"></span>
                </label>
              </div>
            </div>

            ${byInst ? `
              <div style="margin-top:7px;">
                <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);">
                  <span>已入帳 <b>${postedCnt} / ${totInst}</b> 期 (${pct}%)</span>
                  <span>剩餘 <b style="color:var(--rose);">NT$ ${CV.fmt(remInst * perAmt)}</b></span>
                </div>
                <div class="bk-rec-prog"><div style="width:${pct}%;"></div></div>
              </div>` : ""}

            <div style="margin-top:8px;padding-top:7px;border-top:1px dashed var(--border);font-size:11.5px;color:var(--muted);display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <div>
                <div>下回：<b>${pv.next ? fmtZhDateWithDow(pv.next.postDate) : "已結束"}</b></div>
                ${pv.nextNext ? `<div>下下回：${fmtZhDateWithDow(pv.nextNext.postDate)}</div>` : ""}
              </div>
              <div style="display:flex;gap:5px;">
                <button type="button" class="mini-btn" data-rec-edit="${rule.id}" style="color:var(--primary);">✏️ 編輯</button>
                <button type="button" class="mini-btn" data-rec-del="${rule.id}" style="color:var(--rose);">🗑️ 刪除</button>
              </div>
            </div>
          </div>`;
      }).join("");

      subBodyHtml = `
        <div class="card" style="padding:12px 13px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:15px;font-weight:900;">🔁 固定收支與分期付款</div>
              <div class="small-muted">開啟 App 時自動檢查到期排程並寫入記帳與月損益</div>
            </div>
            <button type="button" id="recAddNewBtn" class="bk-amber-pill">➕ 新增固定收支</button>
          </div>
          <div class="roi-grid" style="margin:0 0 9px;">
            <div class="roi-box"><small>每月固定支出</small><b style="color:var(--rose);">NT$ ${CV.fmt(estMonthlyExp)}</b><small>月固定收入 +${fmtWan(estMonthlyInc)}</small></div>
            <div class="roi-box"><small>進行中分期</small><b>${instActiveCnt} 筆</b><small>未繳餘額 ${fmtWan(instRemainTotal)}</small></div>
            <div class="roi-box"><small>啟用規則</small><b style="color:var(--primary);">${activeRecCnt} / ${recRules.length}</b><small>雲端跨裝置同步</small></div>
          </div>
          <div class="row-btns" style="gap:6px;flex-wrap:wrap;">
            <button type="button" id="recRunNowBtn" class="ghost-btn" style="flex:1;min-width:110px;padding:8px 8px;font-size:12px;">⚡ 補入到期排程</button>
            <button type="button" id="recSyncLoansBtn" class="ghost-btn" style="flex:1;min-width:110px;padding:8px 8px;font-size:12px;color:var(--primary);">🏦 預填本月房信貸</button>
            <button type="button" id="recSyncPayrollBtn" class="ghost-btn" style="flex:1;min-width:130px;padding:8px 8px;font-size:12px;color:var(--emerald);border-color:var(--emerald);">💼 薪資＆RSU 同步</button>
          </div>
        </div>
        <div class="card" style="padding:11px 13px;">
          <button type="button" class="fold-hdr-btn" data-bk-fold="bkRecList">
            <span style="font-size:13.5px;font-weight:800;">📋 排程規則明細（${filtRecItems.length}${filtRecItems.length !== recRules.length ? ` / ${recRules.length}` : ""} 筆）</span>
            <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <span class="small-muted" style="font-size:11.5px;">${foldPref.bkRecList ? "收合" : "展開"}</span>
              <span style="color:var(--muted);font-size:12px;">${foldPref.bkRecList ? "▴" : "▾"}</span>
            </span>
          </button>
          ${foldPref.bkRecList ? `
            <div style="margin-top:9px;padding-top:9px;border-top:1px solid var(--border);">
              <div class="pill-bar" style="padding-bottom:6px;">
                <button type="button" class="pill sub ${bkRecFilter === "all" ? "active" : ""}" data-recf="all">全部 (${recRules.length})</button>
                <button type="button" class="pill sub ${bkRecFilter === "active" ? "active" : ""}" data-recf="active">🟢 啟用中</button>
                <button type="button" class="pill sub ${bkRecFilter === "installment" ? "active" : ""}" data-recf="installment">💳 分期付款</button>
                <button type="button" class="pill sub ${bkRecFilter === "paused" ? "active" : ""}" data-recf="paused">⏸️ 暫停／繳清</button>
              </div>
              ${ruleCards || `<div class="small-muted" style="text-align:center;padding:14px 8px;">${recRules.length ? "此篩選條件下尚無規則。" : "尚未建立任何固定收支或分期付款。<br/>點擊上方「➕ 新增固定收支」來記錄房租、Netflix、手機分期、保費或固定薪資！"}</div>`}
            </div>` : ""}
        </div>
      `;
    }

    mount.innerHTML = `
      <div class="seg-tabs cols-4" style="margin-bottom:10px;">
        <button type="button" class="seg-btn ${bkState.sub === "calendar" ? "active" : ""}" data-bk-sub="calendar">📅 月曆</button>
        <button type="button" class="seg-btn ${bkState.sub === "entry" ? "active" : ""}" data-bk-sub="entry">✍️ 記一筆</button>
        <button type="button" class="seg-btn ${bkState.sub === "history" ? "active" : ""}" data-bk-sub="history">📊 圖表明細</button>
        <button type="button" class="seg-btn ${bkState.sub === "recurring" ? "active" : ""}" data-bk-sub="recurring">🔁 固定${activeRecCnt ? `(${activeRecCnt})` : ""}</button>
      </div>
      ${subBodyHtml}
    `;

    // ---- Shared Sub-tab Switcher & Collapsible Sections ----
    mount.querySelectorAll("[data-bk-sub]").forEach(b => b.addEventListener("click", () => {
      bkState.sub = b.dataset.bkSub;
      if (bkState.sub === "entry" && bkState.calDate) bkState.date = bkState.calDate;
      renderBookkeeping();
    }));
    mount.querySelectorAll("[data-bk-fold]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.bkFold;
      foldPref[k] = !foldPref[k];
      saveFoldPref();
      renderBookkeeping();
    }));

    // ---- Calendar Sub-tab Events ----
    if (bkState.sub === "calendar") {
      const syncBkYmToGlobal = (newYm) => {
        lastSyncedGlobalYm = newYm;
        bkState.calYm = newYm;
        bkState.viewYm = newYm;
        bkState.viewYear = newYm.slice(0, 4);
        if (CV.setYm) CV.setYm(newYm, true);
      };
      const cPrev = document.getElementById("bkCalPrevBtn");
      if (cPrev) cPrev.addEventListener("click", () => {
        const nYm = shiftYmStr(bkState.calYm, -1);
        bkState.calDate = `${nYm}-01`;
        syncBkYmToGlobal(nYm);
        renderBookkeeping();
      });
      const cNext = document.getElementById("bkCalNextBtn");
      if (cNext) cNext.addEventListener("click", () => {
        const nYm = shiftYmStr(bkState.calYm, 1);
        bkState.calDate = `${nYm}-01`;
        syncBkYmToGlobal(nYm);
        renderBookkeeping();
      });
      const cYmInp = document.getElementById("bkCalYmInp");
      if (cYmInp) cYmInp.addEventListener("change", e => {
        if (e.target.value) {
          bkState.calDate = `${e.target.value}-01`;
          syncBkYmToGlobal(e.target.value);
          renderBookkeeping();
        }
      });
      const cToday = document.getElementById("bkCalTodayBtn");
      if (cToday) cToday.addEventListener("click", () => {
        bkState.calDate = today;
        syncBkYmToGlobal(today.slice(0, 7));
        renderBookkeeping();
      });
      mount.querySelectorAll("[data-bk-calday]").forEach(b => b.addEventListener("click", () => {
        const d = b.dataset.bkCalday;
        bkState.calDate = d;
        syncBkYmToGlobal(d.slice(0, 7));
        renderBookkeeping();
      }));
      const cAdd = document.getElementById("bkCalAddBtn");
      if (cAdd) cAdd.addEventListener("click", () => {
        bkState.date = bkState.calDate || today;
        bkState.sub = "entry";
        bkState.calcOpen = true;
        renderBookkeeping();
      });
      const bkImpLoans = document.getElementById("bkImportLoansBtn");
      if (bkImpLoans) bkImpLoans.addEventListener("click", () => syncLoanScheduleToBookkeeping(bkState.calYm, { onlyDueUpToToday: false, silent: false }));

    // ---- Entry Sub-tab Events ----
    } else if (bkState.sub === "entry") {
      mount.querySelectorAll("[data-bk-mode]").forEach(b => b.addEventListener("click", () => {
        bkState.mode = b.dataset.bkMode;
        if (bkState.mode !== "expense") bkState.syncCardCap = false;
        renderBookkeeping();
      }));
      const rstBtn = document.getElementById("bkResetFormBtn");
      if (rstBtn) rstBtn.addEventListener("click", () => {
        bkState.expr = ""; bkState.note = ""; bkState.tag = ""; bkState.photos = []; bkState.calcOpen = false;
        renderBookkeeping();
        CV.toast("已清除表單");
      });
      const prevDay = document.getElementById("bkPrevDayBtn");
      if (prevDay) prevDay.addEventListener("click", () => { bkState.date = shiftYmdDays(bkState.date, -1); renderBookkeeping(); });
      const nextDay = document.getElementById("bkNextDayBtn");
      if (nextDay) nextDay.addEventListener("click", () => { bkState.date = shiftYmdDays(bkState.date, 1); renderBookkeeping(); });
      const dtInp = document.getElementById("bkDateInp");
      if (dtInp) dtInp.addEventListener("change", e => { if (e.target.value) { bkState.date = e.target.value; renderBookkeeping(); } });

      const amtInp = document.getElementById("bkAmtInp");
      const calcToggleBtn = document.getElementById("bkCalcToggleBtn");
      function refreshBkAmtLiveUi() {
        const subEl = document.getElementById("bkAmtSubInfo");
        const val = evalCalcExpr(bkState.expr);
        const fxNow = bkState.ccy === "TWD" ? 1 : fxRate(bkState.ccy);
        const fMulNow = (bkState.ccy !== "TWD" && bkState.mode === "expense" && bkState.fxFee) ? 1.015 : 1;
        const twdNow = Number.isFinite(val) && val > 0 ? Math.round(val * fxNow * fMulNow) : 0;
        if (subEl) {
          const parts = [];
          if (bkState.expr && /[+\-×÷−*/＋－＊／]/.test(bkState.expr) && Number.isFinite(val) && val > 0) {
            parts.push(`<div style="font-size:11px;color:var(--muted);font-weight:700;">＝ ${bkState.ccy === "TWD" ? "NT$" : bkState.ccy} ${CV.fmt(val)}</div>`);
          }
          if (bkState.ccy !== "TWD" && twdNow > 0) {
            parts.push(`<div style="font-size:11px;color:var(--primary);font-weight:700;">≈ NT$ ${CV.fmt(twdNow)}</div>`);
          }
          subEl.innerHTML = parts.join("");
        }
        const warnEl = document.getElementById("bkPoolMinWarn");
        if (warnEl) {
          const selCardObj = cards.find(c => c.id === bkState.cardId) || null;
          const poolSelEl = document.getElementById("bkCardPoolSel");
          const pickedPoolId = (poolSelEl ? poolSelEl.value : bkState.cardPoolId) || "";
          const ruleRes = (bkState.mode === "expense" && bkState.syncCardCap)
            ? checkCardPoolRules(selCardObj, pickedPoolId, twdNow)
            : null;
          if (ruleRes && ruleRes.issues.length) {
            warnEl.style.display = "block";
            warnEl.innerHTML = ruleRes.issues.map(it => `<div>⚠️ <b>${CV.esc(it.title)}</b>：${CV.esc(it.detail)}</div>`).join("");
          } else {
            warnEl.style.display = "none";
            warnEl.innerHTML = "";
          }
        }
      }
      if (amtInp) {
        amtInp.addEventListener("input", e => {
          bkState.expr = e.target.value;
          refreshBkAmtLiveUi();
        });
        amtInp.addEventListener("keydown", e => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (/[+\-×÷−*/＋－＊／]/.test(bkState.expr)) {
              const v = evalCalcExpr(bkState.expr);
              if (Number.isFinite(v) && v > 0) {
                bkState.expr = String(v);
                amtInp.value = bkState.expr;
                refreshBkAmtLiveUi();
              }
            }
            amtInp.blur();
          }
        });
      }
      if (calcToggleBtn) calcToggleBtn.addEventListener("click", () => { bkState.calcOpen = !bkState.calcOpen; renderBookkeeping(); });
      const calcDone = document.getElementById("bkCalcDoneBtn");
      if (calcDone) calcDone.addEventListener("click", () => {
        const v = evalCalcExpr(bkState.expr);
        if (Number.isFinite(v) && v > 0) bkState.expr = String(v);
        bkState.calcOpen = false;
        renderBookkeeping();
      });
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
        if (amtInp) amtInp.value = bkState.expr;
        refreshBkAmtLiveUi();
      }));
      const ccySel = document.getElementById("bkCcySel");
      if (ccySel) ccySel.addEventListener("change", e => { bkState.ccy = e.target.value; renderBookkeeping(); });
      const feeChk = document.getElementById("bkFxFeeChk");
      if (feeChk) feeChk.addEventListener("change", e => { bkState.fxFee = e.target.checked; refreshBkAmtLiveUi(); });

      const catRow = document.getElementById("bkCatRow");
      if (catRow) catRow.addEventListener("click", openBkCatPickerModal);
      const acctRow = document.getElementById("bkAcctRow");
      if (acctRow) acctRow.addEventListener("click", () => openBkAcctPickerModal("acctKey"));
      const toAcctRow = document.getElementById("bkToAcctRow");
      if (toAcctRow) toAcctRow.addEventListener("click", () => openBkAcctPickerModal("toAcctKey"));
      const memRow = document.getElementById("bkMemRow");
      if (memRow) memRow.addEventListener("click", openBkMemPickerModal);

      const scChk = document.getElementById("bkSyncCcChk");
      if (scChk) scChk.addEventListener("change", e => { bkState.syncCardCap = e.target.checked; renderBookkeeping(); });
      const cSel = document.getElementById("bkCardSel");
      if (cSel) cSel.addEventListener("change", e => { bkState.cardId = e.target.value; bkState.cardChannel = ""; bkState.cardPoolId = ""; renderBookkeeping(); });
      const chSel = document.getElementById("bkCardChSel");
      if (chSel) chSel.addEventListener("change", e => { bkState.cardChannel = e.target.value; });
      const cpSel = document.getElementById("bkCardPoolSel");
      if (cpSel) cpSel.addEventListener("change", e => { bkState.cardPoolId = e.target.value; refreshBkAmtLiveUi(); });

      const tagInp = document.getElementById("bkTagInp");
      if (tagInp) tagInp.addEventListener("input", e => { bkState.tag = e.target.value; });
      mount.querySelectorAll("[data-bk-qtag]").forEach(b => b.addEventListener("click", () => {
        bkState.tag = b.dataset.bkQtag;
        renderBookkeeping();
      }));
      const ntInp = document.getElementById("bkNoteInp");
      if (ntInp) ntInp.addEventListener("input", e => { bkState.note = e.target.value; });

      const photoInp = document.getElementById("bkPhotoInp");
      if (photoInp) photoInp.addEventListener("change", async () => {
        const files = Array.from(photoInp.files || []);
        const remain = 3 - bkState.photos.length;
        for (const f of files.slice(0, remain)) {
          try {
            const url = await compressReceiptPhoto(f);
            bkState.photos.push(url);
          } catch (e) { CV.toast(e.message || "圖片壓縮失敗"); }
        }
        renderBookkeeping();
      });
      mount.querySelectorAll("[data-bk-view-photo]").forEach(img => img.addEventListener("click", () => {
        const src = bkState.photos[Number(img.dataset.bkViewPhoto)];
        if (src) openPhotoLightbox(src);
      }));
      mount.querySelectorAll("[data-bk-del-photo]").forEach(b => b.addEventListener("click", () => {
        bkState.photos.splice(Number(b.dataset.bkDelPhoto), 1);
        renderBookkeeping();
      }));

      const goHist = document.getElementById("bkGoHistBtn");
      if (goHist) goHist.addEventListener("click", () => { bkState.sub = "history"; renderBookkeeping(); });

      async function commitBookkeeping(keepForAnother = false, opts = {}) {
        try {
        const exprNow = amtInp ? amtInp.value : bkState.expr;
        bkState.expr = exprNow;
        const rawAmt = evalCalcExpr(exprNow);
        if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
          if (amtInp) amtInp.focus();
          CV.toast("請先輸入大於 0 的金額（可直接鍵盤輸入或點 🧮 小算盤）");
          return;
        }
        const dt = bkState.date || today;
        const targetYm = dt.slice(0, 7);
        const ccy = bkState.ccy;
        const fxUsed = ccy === "TWD" ? 1 : fxRate(ccy);
        const fMul = (ccy !== "TWD" && bkState.mode === "expense" && bkState.fxFee) ? 1.015 : 1;
        const amtTwd = Math.round(rawAmt * fxUsed * fMul);
        const tagTxt = (document.getElementById("bkTagInp") ? document.getElementById("bkTagInp").value.trim() : bkState.tag.trim());
        const noteTxt = (document.getElementById("bkNoteInp") ? document.getElementById("bkNoteInp").value.trim() : bkState.note.trim());
        const fxTag = ccy !== "TWD" ? `${ccy} ${CV.fmt(rawAmt)} × ${fxUsed}${fMul > 1 ? "+1.5%" : ""}` : "";
        const fullNote = [fxTag, noteTxt].filter(Boolean).join("・");

        // Check credit card promo rules (e.g., min_tx threshold or full/over cap) and warn before committing
        if (bkState.mode === "expense" && bkState.syncCardCap && bkState.cardId && !opts.skipRuleCheck) {
          const selCardObjPre = cards.find(c => c.id === bkState.cardId) || null;
          const poolSelPre = document.getElementById("bkCardPoolSel");
          const pickedPoolPre = (opts.forcePoolId !== undefined ? opts.forcePoolId : (poolSelPre ? poolSelPre.value : bkState.cardPoolId)) || "";
          const ruleRes = checkCardPoolRules(selCardObjPre, pickedPoolPre, amtTwd);
          if (ruleRes && ruleRes.issues.length) {
            openCardRuleWarnModal(ruleRes, (decision) => {
              if (decision === "general") {
                commitBookkeeping(keepForAnother, { skipRuleCheck: true, forcePoolId: "__none__" });
              } else if (decision === "force") {
                commitBookkeeping(keepForAnother, { skipRuleCheck: true });
              }
            });
            return;
          }
        }

        if (tagTxt) {
          bkCfg.recentTags = [tagTxt, ...(bkCfg.recentTags || []).filter(t => t !== tagTxt)].slice(0, 10);
          saveBkCfg();
        }

        if (bkState.mode === "transfer") {
          if (activeAcct.id === toAcct.id) { CV.toast("轉出與轉入帳戶不能相同"); return; }
          const pTx = upsertRow("fin_transactions", "transactions", {
            tx_type: "transfer",
            tx_date: dt,
            sell_date: dt,
            symbol: "transfer",
            name: `⇄ ${activeAcct.name} → ${toAcct.name}`,
            broker: targetYm,
            currency: "TWD",
            shares: 1, price: amtTwd, sell_price: 0, amount: amtTwd,
            realized_pnl: 0, dividend: 0,
            dedup_key: `bk|transfer|${dt}|${activeAcct.id}|${toAcct.id}|${amtTwd}|${Date.now()}`,
            note: fullNote,
            meta: {
              sync_pnl: false,
              cat_id: "transfer", cat_name: "轉帳", pnl_key: "transfer",
              member: bkState.member,
              account_id: activeAcct.id, account_name: `${activeAcct.name} → ${toAcct.name}`,
              from_account_id: activeAcct.id, to_account_id: toAcct.id,
              tag: tagTxt, photos: bkState.photos.slice(0, 3),
              orig_ccy: ccy, orig_amt: rawAmt, fx_rate: fxUsed
            }
          });
          runBgCloudSync("轉帳", [pTx]);
          bkState.expr = ""; bkState.note = ""; bkState.tag = ""; bkState.photos = [];
          bkState.calDate = dt; bkState.calYm = targetYm;
          bkState.calcOpen = keepForAnother;
          if (!keepForAnother) bkState.sub = "calendar";
          CV.renderAll();
          CV.toast(`已記錄轉帳 ${activeAcct.name} → ${toAcct.name} NT$${CV.fmt(amtTwd)} ✓`);
          return;
        }

        const pnlKey = activeCat.pnlKey;
        const bgTasks = [];
        let ccLogId = "";
        let ccPoolId = "";
        let ccPoolName = "";
        if (bkState.mode === "expense" && bkState.syncCardCap && bkState.cardId && CV.upsertLog) {
          ccLogId = CV.uuid();
          const selCardObj = cards.find(c => c.id === bkState.cardId) || null;
          const chTitle = (document.getElementById("bkCardChSel") && document.getElementById("bkCardChSel").value) || `${activeCat.icon} ${activeCat.name}`;
          const poolSelEl = document.getElementById("bkCardPoolSel");
          const pickedPoolId = (opts.forcePoolId !== undefined ? opts.forcePoolId : (poolSelEl ? poolSelEl.value : bkState.cardPoolId)) || "";
          let ccNote = `[記帳] ${bkState.member}${fullNote ? "・" + fullNote : ""}`;
          if (pickedPoolId && pickedPoolId !== "__none__") {
            ccPoolId = pickedPoolId;
            const pObj = (CV.getCardCapPools && selCardObj) ? CV.getCardCapPools(selCardObj).find(p => p.id === ccPoolId) : null;
            ccPoolName = pObj ? pObj.name : "";
            if (CV.joinMeta) ccNote = CV.joinMeta(ccNote, { pool_id: ccPoolId, pool_name: ccPoolName });
          }
          bgTasks.push(CV.upsertLog({
            id: ccLogId,
            card_id: bkState.cardId,
            benefit_id: null,
            log_type: "spend",
            period_ym: targetYm,
            log_date: dt,
            amount: amtTwd,
            saved_value: 0,
            title: chTitle,
            note: ccNote
          }));
        }

        bgTasks.push(upsertRow("fin_transactions", "transactions", {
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
            sync_pnl: true,
            cat_id: activeCat.id, cat_name: activeCat.name, pnl_key: pnlKey,
            member: bkState.member, account_id: activeAcct.id, account_name: activeAcct.name,
            tag: tagTxt, photos: bkState.photos.slice(0, 3),
            card_id: ccLogId ? bkState.cardId : "", cc_log_id: ccLogId,
            card_pool_id: ccPoolId, card_pool_name: ccPoolName,
            orig_ccy: ccy, orig_amt: rawAmt, fx_rate: fxUsed
          }
        }, null, { skipSave: true }));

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
          upsertRow("fin_monthly_snapshots", "snapshots", snap, "owner_id,ym", { skipSave: true, localOnly: true });
        }
        const d = ensureSnapDetails(snap);
        if (bkState.mode === "income") {
          applyIncomePnlSync(d, targetYm, pnlKey, amtTwd);
          if (pnlKey === "rsu" && ccy === "USD") d.cf.rsu_usd = Number(((Number(d.cf.rsu_usd) || 0) + rawAmt).toFixed(2));
        } else if (OVERWRITE_EXP_PNL_KEYS.has(pnlKey)) {
          // Single Source of Truth: overwrite loan/withholding key from bookkeeping sum so pre-filled values never double-count!
          d.exp[pnlKey] = sumMonthBookkeeping(targetYm).exp[pnlKey];
        } else {
          d.exp[pnlKey] = Math.round((Number(d.exp[pnlKey]) || 0) + amtTwd);
        }
        await recalcAllSnapshots(false, new Set([targetYm]));
        bgTasks.push(enqueueSnapshotCloudSync(new Set([targetYm])));
        runBgCloudSync("記帳", bgTasks);

        bkState.expr = "";
        bkState.note = "";
        bkState.tag = "";
        bkState.photos = [];
        bkState.viewScope = "month";
        bkState.viewYm = targetYm;
        bkState.calDate = dt;
        bkState.calYm = targetYm;
        bkState.calcOpen = false;
        if (!keepForAnother) bkState.sub = "calendar";
        CV.renderAll();
        const ccSuffix = ccLogId ? (opts.forcePoolId === "__none__" ? "＋一般刷卡（未佔額度池）" : "＋信用卡額度") : "";
        const pnlSuffix = (bkState.mode === "income" && pnlKey === "invest_ignore") ? "（不重複計入月損益）" : `（同步月損益${ccSuffix}）`;
        CV.toast(keepForAnother
          ? `✅ 已記 ${activeCat.icon}${activeCat.name} NT$${CV.fmt(amtTwd)}，請繼續輸入下一筆`
          : `✅ 已記帳 ${activeCat.icon}${activeCat.name} NT$${CV.fmt(amtTwd)}${pnlSuffix}`);
        } catch (err) {
          console.error("commitBookkeeping error:", err);
          CV.toast("儲存失敗：" + (err && err.message ? err.message : String(err)));
        }
      }

      const sbTop = document.getElementById("bkSaveTopBtn");
      const sbBot = document.getElementById("bkSaveBtn");
      const sbMore = document.getElementById("bkSaveMoreBtn");
      if (sbTop) sbTop.addEventListener("click", () => commitBookkeeping(false));
      if (sbBot) sbBot.addEventListener("click", () => commitBookkeeping(false));
      if (sbMore) sbMore.addEventListener("click", () => commitBookkeeping(true));

    // ---- History Sub-tab Events ----
    } else if (bkState.sub === "history") {
      const impBtn = document.getElementById("bkImportCsvBtn");
      if (impBtn) impBtn.addEventListener("click", openImportBkCsvModal);
      const syncBtn = document.getElementById("bkSyncPnlBtn");
      if (syncBtn) syncBtn.addEventListener("click", () => syncMonthBkToPnl(bkState.viewYm));
      const jpBtn = document.getElementById("bkJumpPnlBtn");
      if (jpBtn) jpBtn.addEventListener("click", () => { pnlSub = "summary"; CV.switchTab("pnl"); });

      mount.querySelectorAll("[data-bk-scope]").forEach(b => b.addEventListener("click", () => {
        bkState.viewScope = b.dataset.bkScope; bkState.showLimit = 60; renderBookkeeping();
      }));
      const syncHistYm = (newYm) => {
        lastSyncedGlobalYm = newYm;
        bkState.viewYm = newYm;
        bkState.calYm = newYm;
        bkState.viewYear = newYm.slice(0, 4);
        bkState.showLimit = 60;
        if (CV.setYm) CV.setYm(newYm, true);
        renderBookkeeping();
      };
      const prevYmBtn = document.getElementById("bkPrevYmBtn");
      if (prevYmBtn) prevYmBtn.addEventListener("click", () => syncHistYm(shiftYmStr(bkState.viewYm, -1)));
      const nextYmBtn = document.getElementById("bkNextYmBtn");
      if (nextYmBtn) nextYmBtn.addEventListener("click", () => syncHistYm(shiftYmStr(bkState.viewYm, 1)));
      const viewYmInp = document.getElementById("bkViewYmInp");
      if (viewYmInp) viewYmInp.addEventListener("change", e => { if (e.target.value) syncHistYm(e.target.value); });
      const viewYrSel = document.getElementById("bkViewYrSel");
      if (viewYrSel) viewYrSel.addEventListener("change", e => { bkState.viewYear = e.target.value; bkState.showLimit = 60; renderBookkeeping(); });

      mount.querySelectorAll("[data-bk-flow]").forEach(b => b.addEventListener("click", () => {
        const nextFlow = b.dataset.bkFlow === "income" ? "income" : "expense";
        if (bkState.statFlow !== nextFlow) {
          bkState.statFlow = nextFlow;
          if (bkState.filterType !== "all") bkState.filterType = nextFlow;
          bkState.filterCat = "all";
          renderBookkeeping();
        }
      }));
      mount.querySelectorAll("[data-bk-stat]").forEach(b => b.addEventListener("click", () => { bkState.statTab = b.dataset.bkStat; renderBookkeeping(); }));
      mount.querySelectorAll("[data-bk-rank]").forEach(el => el.addEventListener("click", () => {
        const k = el.dataset.bkRank;
        let activeNow = false;
        if (bkState.statTab === "member") {
          activeNow = bkState.filterMember !== k;
          bkState.filterMember = activeNow ? k : "all";
        } else if (bkState.statTab === "acct") {
          activeNow = bkState.filterAcct !== k;
          bkState.filterAcct = activeNow ? k : "all";
        } else {
          activeNow = bkState.filterCat !== k;
          bkState.filterCat = activeNow ? k : "all";
        }
        bkState.filterType = activeNow ? bkState.statFlow : "all";
        bkState.showLimit = 60;
        foldPref.bkHistoryList = true;
        saveFoldPref();
        renderBookkeeping();
      }));

      const sInp = document.getElementById("bkSearchInp");
      if (sInp) sInp.addEventListener("input", e => {
        bkState.searchQ = e.target.value; bkState.showLimit = 60;
        const pos = sInp.selectionStart;
        renderBookkeeping();
        const el2 = document.getElementById("bkSearchInp");
        if (el2) { el2.focus(); try { el2.setSelectionRange(pos, pos); } catch {} }
      });
      const clrBtn = document.getElementById("bkClearFiltBtn");
      if (clrBtn) clrBtn.addEventListener("click", () => {
        bkState.searchQ = ""; bkState.filterType = "all"; bkState.filterMember = "all"; bkState.filterAcct = "all"; bkState.filterCat = "all"; bkState.filterPnl = "all";
        renderBookkeeping();
      });
      const fType = document.getElementById("bkFiltType");
      if (fType) fType.addEventListener("change", e => {
        bkState.filterType = e.target.value;
        if (e.target.value === "income" || e.target.value === "expense") bkState.statFlow = e.target.value;
        bkState.showLimit = 60;
        renderBookkeeping();
      });
      const fMem = document.getElementById("bkFiltMem");
      if (fMem) fMem.addEventListener("change", e => { bkState.filterMember = e.target.value; bkState.showLimit = 60; renderBookkeeping(); });
      const fAcct = document.getElementById("bkFiltAcct");
      if (fAcct) fAcct.addEventListener("change", e => { bkState.filterAcct = e.target.value; bkState.showLimit = 60; renderBookkeeping(); });
      const fCat = document.getElementById("bkFiltCat");
      if (fCat) fCat.addEventListener("change", e => { bkState.filterCat = e.target.value; bkState.showLimit = 60; renderBookkeeping(); });
      const lmBtn = document.getElementById("bkLoadMoreBtn");
      if (lmBtn) lmBtn.addEventListener("click", () => { bkState.showLimit += 100; renderBookkeeping(); });

    // ---- Recurring Sub-tab Events ----
    } else {
      mount.querySelectorAll("[data-recf]").forEach(b => b.addEventListener("click", () => { bkRecFilter = b.dataset.recf; renderBookkeeping(); }));
      const addRec = document.getElementById("recAddNewBtn");
      if (addRec) addRec.addEventListener("click", () => openRecurringModal(null));
      const runRec = document.getElementById("recRunNowBtn");
      if (runRec) runRec.addEventListener("click", () => runDueRecurringRules(false));
      const syncLoansBtn = document.getElementById("recSyncLoansBtn");
      if (syncLoansBtn) syncLoansBtn.addEventListener("click", () => syncLoanScheduleToBookkeeping(CV.getUi().ym, { onlyDueUpToToday: false, silent: false }));
      const syncPayrollBtn = document.getElementById("recSyncPayrollBtn");
      if (syncPayrollBtn) syncPayrollBtn.addEventListener("click", openPayrollSyncModal);
      mount.querySelectorAll("[data-rec-toggle]").forEach(chk => chk.addEventListener("change", async () => {
        const rule = W.transactions.find(x => x.id === chk.dataset.recToggle);
        if (!rule) return;
        const newMeta = Object.assign({}, rule.meta || {}, { active: chk.checked });
        await upsertRow("fin_transactions", "transactions", Object.assign({}, rule, { meta: newMeta }));
        CV.renderAll();
        CV.toast(chk.checked ? `已啟用「${rule.name}」✓` : `已暫停「${rule.name}」`);
      }));
      mount.querySelectorAll("[data-rec-edit]").forEach(b => b.addEventListener("click", () => {
        const rule = W.transactions.find(x => x.id === b.dataset.recEdit);
        if (rule) openRecurringModal(rule);
      }));
      mount.querySelectorAll("[data-rec-del]").forEach(b => b.addEventListener("click", async () => {
        const rule = W.transactions.find(x => x.id === b.dataset.recDel);
        if (!rule || !confirm(`確定刪除固定收支規則「${rule.name}」？（已產生的歷史記帳明細會保留不受影響）`)) return;
        await deleteRow("fin_transactions", "transactions", rule.id);
        CV.renderAll();
        CV.toast(`已刪除固定收支「${rule.name}」`);
      }));
    }

    // ---- Shared Row Actions (Edit / Delete / View Receipt Photo) ----
    mount.querySelectorAll("[data-bk-txphoto]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.bkTxphoto);
      const photos = (tx && tx.meta && tx.meta.photos) || [];
      if (!photos.length) return;
      document.getElementById("waTitle").textContent = `📷 收據照片（${photos.length} 張）`;
      document.getElementById("waBody").innerHTML = photos.map(src => `<img src="${src}" style="width:100%;border-radius:12px;border:1px solid var(--border);margin-bottom:8px;" />`).join("");
      wAddModal.classList.add("open");
    }));
    mount.querySelectorAll("[data-bk-edit]").forEach(b => b.addEventListener("click", () => {
      const tx = W.transactions.find(x => x.id === b.dataset.bkEdit);
      if (tx) openEditBkModal(tx);
    }));
    mount.querySelectorAll("[data-bk-del]").forEach(b => b.addEventListener("click", async () => {
      const tx = W.transactions.find(x => x.id === b.dataset.bkDel);
      if (!tx) return;
      const syncPnl = tx.tx_type !== "transfer" && !(tx.meta && tx.meta.sync_pnl === false);
      if (!confirm(syncPnl ? "確定刪除此筆記帳？（會同步扣回月損益與連動的信用卡額度）" : "確定刪除此筆紀錄？（不會變動歷史月損益快照）")) return;
      const targetYm = (tx.tx_date || "").slice(0, 7);
      const snap = syncPnl ? W.snapshots.find(s => s.ym === targetYm && !s.is_forecast) : null;
      const bgTasks = [];
      if (tx.meta && tx.meta.cc_log_id && CV.deleteLog) {
        bgTasks.push(CV.deleteLog(tx.meta.cc_log_id));
      }
      bgTasks.push(deleteRow("fin_transactions", "transactions", tx.id));
      if (snap) {
        const d = ensureSnapDetails(snap);
        const k = tx.symbol;
        if (tx.tx_type === "income") {
          applyIncomePnlSync(d, targetYm, k, -Number(tx.amount));
        } else if (OVERWRITE_EXP_PNL_KEYS.has(k)) d.exp[k] = sumMonthBookkeeping(targetYm).exp[k];
        else d.exp[k] = Math.max(0, Math.round((Number(d.exp[k]) || 0) - Number(tx.amount)));
        await recalcAllSnapshots(false, new Set([targetYm]));
        bgTasks.push(enqueueSnapshotCloudSync(new Set([targetYm])));
      }
      runBgCloudSync("刪除記帳", bgTasks);
      CV.renderAll();
      CV.toast(syncPnl ? "已刪除記帳並同步扣回月損益與額度 ✓" : "已刪除此筆紀錄 ✓");
    }));
  }

  // ---- P1/P2 Modals: ETF Target, Risk Insurance Policy, FX & Foreign CD Calculator ----
  function openEtfTargetModal(existingTx) {
    const isEdit = !!existingTx;
    const m = (existingTx && existingTx.meta) || {};
    document.getElementById("waTitle").textContent = isEdit ? `🎯 編輯 ETF 目標：${existingTx.symbol}` : "🎯 新增 ETF 目標配置";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">標的代號 *</label><input id="etfTgtSym" class="inp" type="text" placeholder="例: QQQ" value="${CV.esc(existingTx ? existingTx.symbol : "")}" /></div>
        <div><label class="lbl">加碼優先順序 (1最高)</label><input id="etfTgtPrio" class="inp" type="number" min="1" max="20" value="${Number(m.priority) || 1}" /></div>
      </div>
      <div class="form-2" style="margin-top:8px;">
        <div><label class="lbl">目標股數 *</label><input id="etfTgtSh" class="inp" type="number" step="any" value="${existingTx ? (Number(existingTx.shares) || 0) : 100}" /></div>
        <div><label class="lbl">參考單價 (USD，若有持股自動帶現價)</label><input id="etfTgtPx" class="inp" type="number" step="any" value="${existingTx ? (Number(existingTx.price) || 0) : 0}" /></div>
      </div>
      <div style="margin-top:8px;">
        <label class="lbl">投資主題 / 說明</label>
        <input id="etfTgtTheme" class="inp" type="text" placeholder="例: AI 算力與科技龍頭" value="${CV.esc(m.theme || (existingTx && existingTx.name) || "")}" />
      </div>
      <div class="row-btns" style="margin-top:12px;">
        <button id="saveEtfTgtBtn" type="button" class="primary-btn" style="flex:1;">💾 儲存目標</button>
        ${isEdit ? `<button id="delEtfTgtBtn" type="button" class="ghost-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
      </div>`;
    document.getElementById("saveEtfTgtBtn").addEventListener("click", async () => {
      const sym = document.getElementById("etfTgtSym").value.trim().toUpperCase();
      const prio = Math.max(1, parseInt(document.getElementById("etfTgtPrio").value, 10) || 1);
      const tgtSh = parseFloat(document.getElementById("etfTgtSh").value) || 0;
      const px = parseFloat(document.getElementById("etfTgtPx").value) || 0;
      const theme = document.getElementById("etfTgtTheme").value.trim();
      if (!sym || tgtSh <= 0) { CV.toast("請輸入標的代號與目標股數"); return; }
      const row = Object.assign({}, existingTx || {
        id: CV.uuid(),
        tx_date: CV.localToday(),
        tx_type: "etf_target",
        currency: "USD",
        dedup_key: `etf_target|${sym}`
      }, {
        symbol: sym,
        name: theme || `${sym} 目標配置`,
        shares: tgtSh,
        price: px,
        amount: Math.round(tgtSh * px),
        meta: Object.assign({}, m, { priority: prio, theme })
      });
      await upsertRow("fin_transactions", "transactions", row);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已儲存 ${sym} 目標配置 ✓`);
    });
    const delBtn = document.getElementById("delEtfTgtBtn");
    if (delBtn) delBtn.addEventListener("click", async () => {
      if (!confirm(`確定刪除 ${existingTx.symbol} 的 ETF 目標？`)) return;
      await deleteRow("fin_transactions", "transactions", existingTx.id);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast("已刪除 ETF 目標");
    });
    wAddModal.classList.add("open");
  }

  function openPolicyCovModal(existingTx) {
    const isEdit = !!existingTx;
    const m = (existingTx && existingTx.meta) || {};
    document.getElementById("waTitle").textContent = isEdit ? `🛡️ 編輯保障型保單：${existingTx.name || existingTx.symbol}` : "🛡️ 新增風險保障型保單";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">保險公司 / 保單名稱 *</label><input id="polName" class="inp" type="text" placeholder="例: 富邦(安泰)" value="${CV.esc(existingTx ? (existingTx.name || existingTx.symbol) : "")}" /></div>
        <div><label class="lbl">備註</label><input id="polNote" class="inp" type="text" placeholder="例: 終身壽險＋意外附約" value="${CV.esc(existingTx ? (existingTx.note || "") : "")}" /></div>
      </div>
      <div class="form-2" style="margin-top:8px;">
        <div><label class="lbl">自然身故保額 (NT$)</label><input id="polNat" class="inp" type="number" step="10000" value="${Number(m.natural) || 0}" /></div>
        <div><label class="lbl">意外身故保額 (NT$)</label><input id="polAcc" class="inp" type="number" step="10000" value="${Number(m.accident) || 0}" /></div>
      </div>
      <div class="form-2" style="margin-top:8px;">
        <div><label class="lbl">癌症身故保額 (NT$)</label><input id="polCan" class="inp" type="number" step="10000" value="${Number(m.cancer) || 0}" /></div>
        <div><label class="lbl">大眾運輸保額 (NT$)</label><input id="polTrn" class="inp" type="number" step="10000" value="${Number(m.transit) || 0}" /></div>
      </div>
      <div class="row-btns" style="margin-top:12px;">
        <button id="savePolBtn" type="button" class="primary-btn" style="flex:1;">💾 儲存保單</button>
        ${isEdit ? `<button id="delPolBtn" type="button" class="ghost-btn" style="color:var(--rose);">🗑️ 刪除</button>` : ""}
      </div>`;
    document.getElementById("savePolBtn").addEventListener("click", async () => {
      const name = document.getElementById("polName").value.trim();
      if (!name) { CV.toast("請輸入保單名稱"); return; }
      const natural = parseFloat(document.getElementById("polNat").value) || 0;
      const accident = parseFloat(document.getElementById("polAcc").value) || 0;
      const cancer = parseFloat(document.getElementById("polCan").value) || 0;
      const transit = parseFloat(document.getElementById("polTrn").value) || 0;
      const note = document.getElementById("polNote").value.trim();
      const row = Object.assign({}, existingTx || {
        id: CV.uuid(),
        tx_date: CV.localToday(),
        tx_type: "policy_cov",
        currency: "TWD",
        dedup_key: `policy_cov|${name}`
      }, {
        symbol: name,
        name,
        amount: Math.max(natural, accident, cancer, transit),
        note,
        meta: Object.assign({}, m, { natural, accident, cancer, transit })
      });
      await upsertRow("fin_transactions", "transactions", row);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast(`已儲存保單「${name}」 ✓`);
    });
    const delBtn = document.getElementById("delPolBtn");
    if (delBtn) delBtn.addEventListener("click", async () => {
      if (!confirm(`確定刪除保單「${existingTx.name || existingTx.symbol}」？`)) return;
      await deleteRow("fin_transactions", "transactions", existingTx.id);
      wAddModal.classList.remove("open");
      CV.renderAll();
      CV.toast("已刪除保單");
    });
    wAddModal.classList.add("open");
  }

  function openFxCalcModal() {
    const defRate = ccy => {
      const base = fxRate(ccy);
      const spread = ccy === "JPY" ? 0.002 : (ccy === "AUD" ? 0.12 : 0.10);
      return { buy: +(base).toFixed(4), sell: +(base + spread).toFixed(4) };
    };
    const init = defRate("USD");
    document.getElementById("waTitle").textContent = "💱 外幣定存損益試算";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div>
          <label class="lbl">幣別</label>
          <select id="fxcCcy" class="sel">
            <option value="USD" selected>🇺🇸 USD 美元</option>
            <option value="AUD">🇦🇺 AUD 澳幣</option>
            <option value="JPY">🇯🇵 JPY 日圓</option>
          </select>
        </div>
        <div><label class="lbl">外幣本金</label><input id="fxcAmt" class="inp" type="number" step="any" value="10000" /></div>
      </div>
      <div class="form-2" style="margin-top:8px;">
        <div><label class="lbl">進場換匯成本 (銀行賣出價)</label><input id="fxcEntry" class="inp" type="number" step="0.0001" value="${init.sell}" /></div>
        <div><label class="lbl">預估到期結匯 (銀行買入價)</label><input id="fxcExit" class="inp" type="number" step="0.0001" value="${init.buy}" /></div>
      </div>
      <div class="form-2" style="margin-top:8px;">
        <div><label class="lbl">外幣定存年利率 (%)</label><input id="fxcRate" class="inp" type="number" step="0.05" value="4.2" /></div>
        <div><label class="lbl">存期 (個月)</label><input id="fxcMonths" class="inp" type="number" step="1" min="1" max="60" value="6" /></div>
      </div>
      <div id="fxcRes" class="card" style="margin-top:10px;padding:11px 13px;background:var(--surface-2);"></div>`;

    const calc = () => {
      const ccy = document.getElementById("fxcCcy").value;
      const amt = parseFloat(document.getElementById("fxcAmt").value) || 0;
      const entry = parseFloat(document.getElementById("fxcEntry").value) || 0;
      const exit = parseFloat(document.getElementById("fxcExit").value) || 0;
      const ratePct = parseFloat(document.getElementById("fxcRate").value) || 0;
      const months = Math.max(0.1, parseFloat(document.getElementById("fxcMonths").value) || 1);
      const yrs = months / 12;
      const costTwd = amt * entry;
      const intForeign = amt * (ratePct / 100) * yrs;
      const endForeign = amt + intForeign;
      const endTwd = endForeign * exit;
      const netPnlTwd = endTwd - costTwd;
      const twdTotRet = costTwd > 0 ? (netPnlTwd / costTwd) : 0;
      const twdAnnRet = costTwd > 0 ? (twdTotRet / yrs) : 0;
      const breakevenFx = endForeign > 0 ? (costTwd / endForeign) : 0;
      const resEl = document.getElementById("fxcRes");
      if (!resEl) return;
      resEl.innerHTML = `
        <div class="roi-grid" style="margin:0 0 8px;">
          <div class="roi-box"><small>投入台幣成本</small><b>NT$ ${CV.fmt(Math.round(costTwd))}</b></div>
          <div class="roi-box"><small>到期換回台幣</small><b>NT$ ${CV.fmt(Math.round(endTwd))}</b></div>
          <div class="roi-box"><small>淨台幣損益</small><b style="color:${netPnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${netPnlTwd >= 0 ? "+" : ""}NT$ ${CV.fmt(Math.round(netPnlTwd))}</b></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;border-top:1px solid var(--border);">
          <span class="small-muted">到期外幣本息（含息 ${ccy} ${CV.fmt(Math.round(intForeign * 100) / 100)}）</span>
          <b>${ccy} ${CV.fmt(Math.round(endForeign * 100) / 100)}</b>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;">
          <span class="small-muted">實質台幣年化報酬率</span>
          <b style="color:${twdAnnRet >= 0 ? "var(--emerald)" : "var(--rose)"};">${(twdAnnRet * 100).toFixed(2)}%（區間 ${(twdTotRet * 100).toFixed(2)}%）</b>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;">
          <span class="small-muted">損益兩平結匯匯率（跌破即虧損）</span>
          <b style="color:var(--primary);">${breakevenFx.toFixed(4)}</b>
        </div>`;
    };
    document.getElementById("fxcCcy").addEventListener("change", e => {
      const r = defRate(e.target.value);
      document.getElementById("fxcEntry").value = r.sell;
      document.getElementById("fxcExit").value = r.buy;
      calc();
    });
    ["fxcAmt", "fxcEntry", "fxcExit", "fxcRate", "fxcMonths"].forEach(id => {
      document.getElementById(id).addEventListener("input", calc);
    });
    calc();
    wAddModal.classList.add("open");
  }

  window.__WEALTH = {
    cloudLoad,
    focusQuickAdd: () => {
      bkState.sub = "entry";
      bkState.date = CV.localToday();
      bkState.calcOpen = true;
      renderBookkeeping();
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch {}
    },
    focusCardQuickAdd: (cardId) => {
      bkState.sub = "entry";
      bkState.mode = "expense";
      bkState.date = CV.localToday();
      bkState.calcOpen = true;
      bkState.syncCardCap = true;
      if (cardId) {
        bkState.cardId = cardId;
        const allAccts = getAllBkAccounts();
        const hitAcct = allAccts.find(a => a.cardId === cardId);
        if (hitAcct) bkState.acctKey = hitAcct.id;
      }
      CV.switchTab("bookkeeping");
      renderBookkeeping();
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch {}
    },
    getBankBillOptions,
    resolveCardDatesForYm: (card, targetYm) => {
      if (!card || !targetYm) return null;
      const meta = CV.getMeta ? CV.getMeta(card) : {};
      const { list: activeTpls } = getBillTemplates({ includeInactive: false });
      const cBankNorm = normBankName(card.bank);
      const cName = String(card.name || "").trim().toLowerCase();
      let matchedTpl = activeTpls.find(t => {
        const tbNorm = normBankName(t.bank);
        const tc = String(t.card_name || "").trim().toLowerCase();
        return (tbNorm && cBankNorm && tbNorm === cBankNorm) &&
               (tc && cName && (tc === cName || cName.includes(tc) || tc.includes(cName)));
      });
      if (!matchedTpl && cBankNorm) {
        matchedTpl = activeTpls.find(t => isCreditCardBill(t) && normBankName(t.bank) === cBankNorm);
      }
      if (matchedTpl) {
        const { stmt, due } = resolveBillTplDatesForYm(matchedTpl, targetYm);
        return { sDate: stmt.date, dDate: due.date, stmtShifted: stmt.shifted, dueShifted: due.shifted, fromTpl: true };
      }
      const sDay = Math.max(1, Math.min(31, Number(card.statement_day) || 15));
      const dDay = meta.due_day ? Math.max(1, Math.min(31, Number(meta.due_day))) : (((sDay + 14) % 28) + 1);
      const stmt = calcBillRuleDate(targetYm, sDay, "prev_biz", 0);
      const due = calcBillRuleDate(targetYm, dDay, "next_biz", 0);
      return { sDate: stmt.date, dDate: due.date, stmtShifted: stmt.shifted, dueShifted: due.shifted, fromTpl: false };
    },
    clearMemory: () => {
      W = emptyWealth();
      ensuredCurMonthYm = "";
      ["ovWealthMount", "bookkeepingMount", "assetsMount", "pnlMount", "walletBillsPanel", "settingsFxMount"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = "";
      });
    },
    renderAll: () => {
      if (!CV.getUser()) return;
      for (const [label, fn] of [
        ["refreshAddCardBankSelect", () => { if (CV.refreshAddCardBankSelect) CV.refreshAddCardBankSelect(); }],
        ["autoSyncCardStatementDaysOnce", () => { if (CV.autoSyncCardStatementDaysOnce) CV.autoSyncCardStatementDaysOnce(); }],
        ["renderOverviewWealth", renderOverviewWealth],
        ["renderBookkeeping", renderBookkeeping],
        ["renderAssets", renderAssets],
        ["renderPnl", renderPnl],
        ["renderBillsPanel", renderBillsPanel],
        ["renderSettingsFx", renderSettingsFx]
      ]) {
        try { fn(); } catch (err) { console.error(`[wealth.renderAll:${label}]`, err); }
      }
    }
  };
  if (CV.getUser()) {
    window.__WEALTH.renderAll();
    if (CV.isCloud()) window.__WEALTH.cloudLoad().then(() => {
      window.__WEALTH.renderAll();
      if (CV.autoSyncCardStatementDaysOnce) CV.autoSyncCardStatementDaysOnce();
    });
  }
})();
