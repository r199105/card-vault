/* ============================================================================
 * wealth.js (v7) — 總覽資產負債＆帳單提醒・持股逐筆明細＆XIRR・分組可收合帳戶・儲蓄險＆定存明細
 * 共用 index.html 的 window.__CV（同一個 Supabase 專案、登入帳號與月份切換器）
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
    cashflow: "💸 現金流"
  };

  const ACCT_GROUPS = [
    { id: "cash", icon: "💵", title: "台幣活存", types: ["cash"], isDebt: false },
    { id: "twd_cd", icon: "🏦", title: "台幣定存（未到期）", types: ["twd_cd"], isDebt: false, txLink: "twd_cd" },
    { id: "fx_cd", icon: "💱", title: "外幣定存（未到期）", types: ["fx_cd"], isDebt: false, txLink: "fx_cd" },
    { id: "insurance", icon: "🛡️", title: "儲蓄險（台幣＆外幣）", types: ["insurance"], isDebt: false, txLink: "insurance" },
    { id: "pension_other", icon: "🏢", title: "福儲・期貨保證金・其他資產", types: ["pension", "other_asset"], isDebt: false },
    { id: "property", icon: "🏠", title: "不動產", types: ["property"], isDebt: false },
    { id: "debt", icon: "📉", title: "負債（房貸・信貸・分期・尚欠帳單）", types: ["mortgage", "loan", "tax_installment", "other_debt"], isDebt: true }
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
    catch (e) { /* Ignore quota warning if huge history; cloud is source of truth */ }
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
  let expandedPosIds = new Set();
  let expandedPosClosedIds = new Set();
  let acctHideZeroCash = true;
  let acctGroupOpen = {
    cash: true,
    twd_cd: true,
    fx_cd: true,
    insurance: true,
    pension_other: true,
    property: false,
    debt: true
  };
  let txStatusFilter = "open"; // open | closed | all
  let txTypeFilter = "all";
  let txSearchQ = "";
  let txShowLimit = 80;
  let pnlChartMode = "invest"; // invest | pnl | networth
  let pnlYearFilter = "all";
  let editingPosId = null;
  let editingAcctId = null;
  let editingBillId = null;

  // ---- Helpers: Date, Symbol Normalization, XIRR ----
  function normSym(s) {
    return String(s || "").replace(/^[A-Z]+:/i, "").toUpperCase().trim();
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
    const y = Number(ymd.slice(0, 4)) + years;
    return `${y}${ymd.slice(4, 10)}`;
  }
  function fmtPct(r, digits = 2) {
    if (r === null || r === undefined || isNaN(r) || !isFinite(r)) return "—";
    const v = r * 100;
    return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
  }

  /**
   * Exact annualized XIRR solver (Newton-Raphson + bisection fallback).
   * cashflows: Array<{date: "YYYY-MM-DD", amount: number}> (outflow negative, inflow positive)
   */
  function computeXirr(cashflows) {
    if (!cashflows || cashflows.length < 2) return null;
    const pts = cashflows
      .map(c => ({ t: parseYmdMs(c.date), a: Number(c.amount) || 0 }))
      .filter(c => !isNaN(c.t) && Math.abs(c.a) > 1e-6);
    if (pts.length < 2) return null;
    const hasNeg = pts.some(p => p.a < 0);
    const hasPos = pts.some(p => p.a > 0);
    if (!hasNeg || !hasPos) return null;
    pts.sort((a, b) => a.t - b.t);
    const t0 = pts[0].t;
    const spanDays = (pts[pts.length - 1].t - t0) / 86400000;
    if (spanDays < 1) return null;

    const ys = pts.map(p => ({ y: (p.t - t0) / (365.0 * 86400000), a: p.a }));
    const npv = r => {
      let s = 0;
      const base = 1 + r;
      if (base <= 0) return NaN;
      for (let i = 0; i < ys.length; i++) s += ys[i].a / Math.pow(base, ys[i].y);
      return s;
    };
    const dnpv = r => {
      let s = 0;
      const base = 1 + r;
      if (base <= 0) return NaN;
      for (let i = 0; i < ys.length; i++) {
        if (ys[i].y !== 0) s -= (ys[i].y * ys[i].a) / Math.pow(base, ys[i].y + 1);
      }
      return s;
    };

    // Fast Newton-Raphson from a few guesses
    for (const guess of [0.1, 0.03, -0.1, 0.5]) {
      let r = guess;
      let ok = true;
      for (let it = 0; it < 40; it++) {
        const f = npv(r);
        if (isNaN(f) || !isFinite(f)) { ok = false; break; }
        if (Math.abs(f) < 1e-5) {
          if (r > -0.999 && r < 50) return r;
          ok = false; break;
        }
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

    // Bisection fallback
    const grid = [-0.99, -0.8, -0.5, -0.2, -0.05, 0, 0.05, 0.15, 0.4, 1.0, 3.0, 10.0, 30.0];
    for (let i = 0; i < grid.length - 1; i++) {
      let lo = grid[i], hi = grid[i + 1];
      let flo = npv(lo), fhi = npv(hi);
      if (isNaN(flo) || isNaN(fhi)) continue;
      if (flo * fhi <= 0) {
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          const fm = npv(mid);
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
        if (dt <= targetDate) {
          cfs.push({ date: dt, amount: -(annPrem * (1 - rebate)) * outFx });
        }
      }
    } else {
      const paid = Number(m.total_paid) || Number(m.principal) || 0;
      if (paid > 0) cfs.push({ date: buyDate, amount: -paid * outFx });
    }
    if (Number(targetVal) > 0) {
      cfs.push({ date: targetDate, amount: Number(targetVal) * inFx });
    }
    return cfs;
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
      quotes.forEach(q => {
        if (String(q.symbol).startsWith("FX:") && Number(q.price) > 0) {
          fxPatch[q.symbol.slice(3)] = Number(q.price);
        }
      });
      if (Object.keys(fxPatch).length) CV.setFx(fxPatch);
      if (accounts.length || positions.length || snapshots.length || bills.length || transactions.length) {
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

  // ---- Currency & Valuation Math ----
  function fxRate(ccy) {
    const c = String(ccy || "TWD").toUpperCase();
    if (c === "TWD") return 1;
    const fx = CV.getFx();
    if (fx[c]) return Number(fx[c]);
    const defaults = { USD: 31.8, AUD: 20.8, JPY: 0.215, EUR: 34.5, KRW: 0.023, HKD: 4.1, GBP: 40.5 };
    return defaults[c] || 1;
  }

  function posValueNative(p) {
    if (p.market === "FUTURES") {
      return (Number(p.last_price) - Number(p.avg_cost)) * Number(p.shares) * (Number(p.multiplier) || 50);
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
    if (tx.tx_type === "dividend" || tx.tx_type === "ipo" || tx.tx_type === "cashflow") return false;
    return !tx.sell_date;
  }

  /**
   * Computes live valuation, PnL, holding days, and XIRR for a single transaction lot.
   */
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
        costTwd = costNative;
        pnlTwd = pnlNative;
        irr = natIrr ?? (Number(m.latest_irr) || null);
        irrLabel = "IRR";
      } else {
        const initFx = Number(m.init_fx) || fx;
        costTwd = costNative * initFx;
        pnlTwd = curVal * fx - costTwd;
        irr = twdIrr ?? natIrr;
        irrLabel = "台幣IRR";
      }
      simpleRet = costTwd > 0 ? pnlTwd / costTwd : null;
      cfsTwd = cfsT;
    } else if (tx.tx_type === "bond") {
      if (open) {
        // Par valuation approximation (shares = face value, price ~ 0.93-1.01)
        const estVal = shares > 0 && price <= 2 ? shares : costNative;
        valNative = estVal + div;
        pnlNative = valNative - costNative;
        pnlTwd = pnlNative * fx;
        irr = Number(meta.ytm) > 0 ? Number(meta.ytm) : computeXirr([
          { date: tx.tx_date, amount: -costNative },
          { date: today, amount: valNative }
        ]);
        irrLabel = Number(meta.ytm) > 0 ? "YTM" : "XIRR";
        cfsTwd = [{ date: tx.tx_date, amount: -costTwd }, { date: today, amount: costTwd + pnlTwd }];
      } else {
        // Note: closed bond realized_pnl in legacy rows may be total or proceeds; guard cleanly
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
      costTwd = costNative;
      pnlTwd = pnlNative;
      simpleRet = costNative > 0 ? pnlNative / costNative : null;
      if (days >= 7 && costNative > 0 && valNative > 0) {
        irr = computeXirr([{ date: tx.tx_date, amount: -costNative }, { date: endDate, amount: valNative }]);
      }
      cfsTwd = (costNative > 0 && valNative > 0) ? [{ date: tx.tx_date, amount: -costTwd }, { date: endDate, amount: costTwd + pnlTwd }] : [];
    } else if (tx.tx_type === "dividend" || tx.tx_type === "ipo" || tx.tx_type === "cashflow") {
      pnlNative = tx.tx_type === "dividend" ? (div || costNative) : (Number(tx.realized_pnl) || 0);
      pnlTwd = pnlNative * fx;
      valNative = costNative + pnlNative;
      simpleRet = null;
      irr = null;
    } else {
      // us_stock, us_etf, rsu, tw_stock, option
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

    return {
      open, endDate, days, ccy, fx,
      costNative, valNative, pnlNative,
      costTwd, pnlTwd, irr, irrLabel, simpleRet, cfsTwd
    };
  }

  function getPositionLots(pos) {
    const ns = normSym(pos.symbol);
    const matching = W.transactions.filter(tx => {
      if (tx.tx_type === "dividend" || tx.tx_type === "ipo") return false;
      if (pos.market === "BOND") return tx.tx_type === "bond";
      if (pos.market === "FUTURES") return tx.tx_type === "tw_futures" && normSym(tx.symbol) === ns;
      return normSym(tx.symbol) === ns;
    });
    const openLots = matching.filter(isTxOpen).sort((a, b) => (b.tx_date || "").localeCompare(a.tx_date || ""));
    const closedLots = matching.filter(tx => !isTxOpen(tx)).sort((a, b) => (b.sell_date || b.tx_date || "").localeCompare(a.sell_date || a.tx_date || ""));
    return { openLots, closedLots };
  }

  function computeTotals() {
    const ym = CV.getUi().ym;
    let cashTwd = 0, twdCdTwd = 0, fxCdTwd = 0, insTwd = 0;
    let fixedAssets = 0, pensionTwd = 0, futuresMargin = 0;
    let fixedDebt = 0, otherDebt = 0;
    W.accounts.forEach(a => {
      const twd = Number(a.balance || 0) * fxRate(a.currency);
      if (DEBT_TYPES.has(a.acct_type)) {
        if (a.acct_type === "mortgage") fixedDebt += twd;
        else otherDebt += twd;
      } else {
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
    W.positions.forEach(p => {
      const nat = posValueNative(p);
      const twd = nat * fxRate(p.currency);
      if (p.market === "FUTURES") futFloatTwd += twd;
      else if (p.market === "BOND") usBondUsd += nat;
      else if (p.market === "TW") twStockTwd += twd;
      else usStockUsd += nat;
      investTotalTwd += twd;
    });

    const unpaidBills = W.bills
      .filter(b => b.ym === ym)
      .reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);

    const liquidAssets = safeCashTotal + pensionTwd + futuresMargin + investTotalTwd;
    const totalAssets = liquidAssets + fixedAssets;
    const liquidDebt = otherDebt + unpaidBills;
    const totalDebt = liquidDebt + fixedDebt;
    const netWorth = totalAssets - totalDebt;

    return {
      cashTwd: safeCashTotal, cashOnlyTwd: cashTwd, twdCdTwd, fxCdTwd, insTwd,
      fixedAssets, pensionTwd, futuresMargin,
      usStockUsd, usBondUsd, twStockTwd, futFloatTwd,
      investTotalTwd: investTotalTwd + futuresMargin,
      unpaidBills, liquidAssets, totalAssets,
      liquidDebt, fixedDebt, totalDebt, netWorth
    };
  }

  // ---- Plan A: Call Supabase Edge Function (market-quotes) ----
  async function refreshLiveQuotes() {
    const sb = CV.getSb();
    if (!sb) { CV.toast("請先連線 Supabase 專案並部署 market-quotes Edge Function"); return; }
    const activeSyms = [...new Set(
      W.positions
        .filter(p => !p.manual_price && p.market !== "BOND" && (p.quote_symbol || p.symbol))
        .map(p => p.quote_symbol || p.symbol)
    )];
    CV.toast(`正在透過雲端抓 ${activeSyms.length} 檔報價與台銀匯率...`);
    try {
      const { data, error } = await sb.functions.invoke("market-quotes", {
        body: { symbols: activeSyms, fx: true }
      });
      if (error) throw error;
      if (!data || !data.ok) throw new Error((data && data.error) || "報價回傳異常");

      const fxPatch = {};
      if (data.fx) {
        Object.entries(data.fx).forEach(([ccy, obj]) => {
          const val = Number(obj.mid || obj.spot_sell || obj.spot_buy || 0);
          if (ccy !== "TWD" && val > 0) fxPatch[ccy] = Number(val.toFixed(4));
        });
        if (Object.keys(fxPatch).length) CV.setFx(fxPatch);
      }

      const quotes = data.quotes || {};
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
      Object.entries(fxPatch).forEach(([ccy, price]) => {
        cacheRows.push({ symbol: `FX:${ccy}`, price, prev_close: price, change_pct: 0, currency: "TWD", source: "bot", meta: {}, updated_at: new Date().toISOString() });
      });

      W.quotes_updated_at = new Date().toLocaleTimeString("zh-TW", { hour12: false });
      saveW();
      if (CV.isCloud()) {
        if (updatedPos.length) await batchUpsert("fin_positions", updatedPos);
        if (cacheRows.length) await batchUpsert("fin_quotes_cache", cacheRows, "symbol");
      }
      CV.renderAll();
      CV.toast(`已更新 ${updatedPos.length} 檔報價與匯率（USD ${fxRate("USD")}）✓`);
    } catch (err) {
      CV.toast("雲端報價尚未部署或失敗：" + (err.message || err));
    }
  }

  // ---- View 1: Executive Wealth Summary + Credit Card Bill Reminders (#ovWealthMount) ----
  function renderOverviewWealth() {
    const mount = document.getElementById("ovWealthMount");
    if (!mount) return;
    const ym = CV.getUi().ym;
    const today = CV.localToday();
    const t = computeTotals();
    const hasData = W.accounts.length > 0 || W.positions.length > 0 || W.bills.length > 0;
    const debtRatio = t.totalAssets > 0 ? Math.round((t.totalDebt / t.totalAssets) * 100) : 0;

    // Asset allocation bar percentages
    const invPct = t.totalAssets > 0 ? Math.max(0, (t.investTotalTwd / t.totalAssets) * 100) : 0;
    const cashInsPct = t.totalAssets > 0 ? Math.max(0, ((t.cashTwd + t.pensionTwd) / t.totalAssets) * 100) : 0;
    const propPct = t.totalAssets > 0 ? Math.max(0, (t.fixedAssets / t.totalAssets) * 100) : 0;

    // Bills reminder for selected ym
    const ymBills = W.bills
      .filter(b => b.ym === ym)
      .sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || (a.sort_order - b.sort_order));
    const totAmt = ymBills.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const totPaid = ymBills.reduce((s, b) => s + (Number(b.paid_amount) || 0) + (Number(b.prepaid_amount) || 0), 0);
    const totUnpaid = ymBills.reduce((s, b) => s + Math.max(0, Number(b.unpaid_amount) || 0), 0);
    const paidPct = totAmt > 0 ? Math.min(100, Math.round((totPaid / totAmt) * 100)) : 100;
    const unpaidList = ymBills.filter(b => Number(b.unpaid_amount) > 0);

    // Fallback upcoming due dates from credit cards if no bill rows yet
    let billBodyHtml = "";
    if (ymBills.length) {
      if (unpaidList.length) {
        billBodyHtml = unpaidList.slice(0, 8).map(b => {
          const dd = b.due_date ? daysBetween(today, b.due_date) : null;
          let dueTag = b.due_date ? `<span class="badge badge-primary" style="font-size:10px;">${b.due_date.slice(5)} 截止</span>` : "";
          if (dd !== null) {
            if (dd < 0) dueTag = `<span class="badge badge-rose" style="font-size:10px;">⚠️ 逾期 ${Math.abs(dd)} 天</span>`;
            else if (dd === 0) dueTag = `<span class="badge badge-rose" style="font-size:10px;">🔴 今天截止</span>`;
            else if (dd <= 5) dueTag = `<span class="badge badge-gold" style="font-size:10px;">⏰ 剩 ${dd} 天 (${b.due_date.slice(5)})</span>`;
          }
          return `
            <div class="pos-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:13px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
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
        if (unpaidList.length > 8) {
          billBodyHtml += `<div class="small-muted" style="text-align:center;padding-top:6px;">還有 ${unpaidList.length - 8} 筆未繳帳單，點下方查看全部</div>`;
        }
      } else {
        billBodyHtml = `<div style="text-align:center;padding:12px 6px;color:var(--emerald);font-weight:800;font-size:13px;">🎉 ${CV.esc(ym)} 共 ${ymBills.length} 筆帳單已全數繳清！</div>`;
      }
    } else {
      const cards = (CV.getStore() && CV.getStore().cards) || [];
      const cardDues = cards.filter(c => c.due_day).sort((a, b) => a.due_day - b.due_day);
      billBodyHtml = `
        <div class="small-muted" style="margin-bottom:6px;">${CV.esc(ym)} 尚未建立月帳單紀錄，可到「💳 信用卡 → 🧾 帳單」複製上月清單。</div>
        ${cardDues.slice(0, 4).map(c => `
          <div class="tl-row">
            <span><b>${CV.esc(c.name)}</b></span>
            <span class="small-muted">每月 ${c.due_day} 日繳款${c.autopay ? "・" + CV.esc(c.autopay) : ""}</span>
          </div>`).join("")}`;
    }

    // Latest real monthly snapshot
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

        <div class="alloc-bar" title="投資 / 現金定存儲蓄險 / 不動產">
          <div style="width:${invPct.toFixed(1)}%;background:#34D399;"></div>
          <div style="width:${cashInsPct.toFixed(1)}%;background:#60A5FA;"></div>
          <div style="width:${propPct.toFixed(1)}%;background:#FBBF24;"></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10.5px;opacity:0.86;flex-wrap:wrap;gap:4px;">
          <span>🟢 投資 ${invPct.toFixed(0)}%・🔵 現金儲蓄險 ${cashInsPct.toFixed(0)}%・🟡 房產 ${propPct.toFixed(0)}%</span>
          <span>USD ${fxRate("USD")}・AUD ${fxRate("AUD")}</span>
        </div>

        <div class="hero-grid">
          <button type="button" class="hero-box" data-ov-jump="assets:positions">💰 總資產<b>NT$ ${CV.fmt(t.totalAssets)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:accounts">📉 總負債（含帳單）<b style="color:#FCA5A5;">NT$ ${CV.fmt(t.totalDebt)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:positions">📈 投資總市值<b style="color:#A7F3D0;">NT$ ${CV.fmt(t.investTotalTwd)}</b></button>
          <button type="button" class="hero-box" data-ov-jump="assets:accounts">🏦 現金・定存・儲蓄險<b>NT$ ${CV.fmt(t.cashTwd + t.pensionTwd)}</b></button>
        </div>
      </div>

      ${!hasData ? `
        <div class="card" style="border-left:4px solid var(--primary);">
          <div style="font-weight:800;font-size:14px;margin-bottom:4px;">📥 尚未匯入個人財務總表</div>
          <div class="small-muted" style="margin-bottom:8px;">匯入 <code>wealth_history_import.json</code> 即可呈現完整資產負債、1,400 筆歷史明細＆XIRR、儲蓄險解約表與 96 個月帳單！</div>
          <button type="button" class="primary-btn" data-ov-jump="cards:deck">前往「💳 信用卡 → 卡夾」匯入歷史總表 →</button>
        </div>` : ""}

      <!-- Credit Card & Loan Bill Reminders -->
      <div class="card">
        <div class="sec-title">
          <span>🧾 ${CV.esc(ym)} 信用卡＆貸款帳單提醒</span>
          <span class="badge ${totUnpaid > 0 ? "badge-rose" : "badge-emerald"}">${totUnpaid > 0 ? `尚欠 NT$${CV.fmt(totUnpaid)}` : "已繳清 ✓"}</span>
        </div>
        ${ymBills.length ? `
          <div class="roi-grid" style="margin-top:0;">
            <div class="roi-box"><small>本月應繳</small><b>NT$ ${CV.fmt(totAmt)}</b></div>
            <div class="roi-box"><small>已繳／溢繳</small><b style="color:var(--emerald);">NT$ ${CV.fmt(totPaid)}</b></div>
            <div class="roi-box"><small>尚未繳清</small><b style="color:${totUnpaid > 0 ? "var(--rose)" : "var(--emerald)"};">NT$ ${CV.fmt(totUnpaid)}</b></div>
          </div>
          <div class="prog-track" style="margin-bottom:8px;"><div class="prog-fill" style="width:${paidPct}%;background:${totUnpaid > 0 ? "var(--primary)" : "var(--emerald)"};"></div></div>
        ` : ""}
        ${billBodyHtml}
        <div class="row-btns">
          <button type="button" class="ghost-btn" data-ov-jump="cards:bills">🧾 完整月帳單明細 →</button>
          <button type="button" class="ghost-btn" data-ov-jump="cards:perks">🎯 結帳刷哪張＆權益 →</button>
        </div>
      </div>

      <!-- Asset & Liability Breakdown + Latest Snapshot -->
      <div class="card">
        <div class="sec-title">
          <span>📊 資產負債結構摘要</span>
          ${travelUrl ? `<a href="${CV.esc(travelUrl)}" target="_blank" rel="noopener" class="mini-btn" style="text-decoration:none;">✈️ 旅遊 App ↗</a>` : ""}
        </div>
        <div class="kpi-strip" style="margin-bottom:8px;">
          <div class="kpi-tile"><small>💧 流動資產（投資＋現金＋福儲）</small><b style="color:var(--emerald);">NT$ ${CV.fmt(t.liquidAssets)}</b></div>
          <div class="kpi-tile"><small>🏠 固定資產（不動產）</small><b>NT$ ${CV.fmt(t.fixedAssets)}</b></div>
          <div class="kpi-tile"><small>🧾 流動負債（信貸＋分期＋帳單）</small><b style="color:var(--rose);">NT$ ${CV.fmt(t.liquidDebt)}</b></div>
          <div class="kpi-tile"><small>🏡 長期負債（房貸）</small><b style="color:var(--rose);">NT$ ${CV.fmt(t.fixedDebt)}</b></div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:var(--surface-soft);font-size:12px;">
          <div>
            <b>📅 最新月快照${latestSnap ? ` (${latestSnap.ym})` : ""}</b>
            <div class="small-muted">${latestSnap ? `當月投資損益：<span style="font-weight:800;color:${Number(latestSnap.invest_pnl_twd) >= 0 ? "var(--emerald)" : "var(--rose)"};">${Number(latestSnap.invest_pnl_twd) >= 0 ? "+" : ""}NT$ ${CV.fmt(latestSnap.invest_pnl_twd)}</span>` : "尚未建立快照"}</div>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0;">
            <button type="button" class="mini-btn" id="ovSnapBtn" style="background:var(--primary-soft);color:var(--primary);">📸 建立快照</button>
            <button type="button" class="mini-btn" data-ov-jump="pnl">走勢 →</button>
          </div>
        </div>
      </div>
    `;

    const rqBtn = document.getElementById("ovRefreshQuotesBtn");
    if (rqBtn) rqBtn.addEventListener("click", refreshLiveQuotes);
    const snapBtn = document.getElementById("ovSnapBtn");
    if (snapBtn) snapBtn.addEventListener("click", openSnapshotModal);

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
        paid_amount: b.amount,
        unpaid_amount: 0,
        paid_date: CV.localToday()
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
      // Futures Risk Banner if any open futures
      const openFuts = W.positions.filter(p => p.market === "FUTURES" && Number(p.shares) !== 0);
      let futHtml = "";
      if (openFuts.length) {
        const totalLots = openFuts.reduce((s, p) => s + Number(p.shares || 0), 0);
        const maintPerLot = (openFuts[0].meta && Number(openFuts[0].meta.maint_per_lot)) || 134500;
        const totalMaint = Math.abs(totalLots) * maintPerLot;
        const marginEq = t.futuresMargin + t.futFloatTwd;
        const curPrice = Number(openFuts[0].last_price) || Number(openFuts[0].avg_cost);
        const liqPrice = totalLots !== 0 ? Math.round(curPrice - ((marginEq - totalMaint) / (totalLots * 50))) : 0;
        const maintRatio = totalMaint > 0 ? Math.round((marginEq / totalMaint) * 100) : 0;
        futHtml = `
          <div class="card" style="border-left:4px solid ${maintRatio < 150 ? "var(--rose)" : "var(--gold)"};">
            <div class="sec-title" style="margin-bottom:4px;">
              <span>📉 台指期貨風險監控（共 ${totalLots} 口）</span>
              <span class="badge ${maintRatio < 150 ? "badge-rose" : "badge-emerald"}">權益維持率 ${maintRatio}%</span>
            </div>
            <div class="roi-grid" style="margin:6px 0 0;">
              <div class="roi-box"><small>保證金＋浮動</small><b>NT$ ${CV.fmt(marginEq)}</b></div>
              <div class="roi-box"><small>維持保證金</small><b>NT$ ${CV.fmt(totalMaint)}</b></div>
              <div class="roi-box"><small>預估強平價</small><b style="color:var(--rose);">${CV.fmt(liqPrice)}</b></div>
            </div>
          </div>`;
      }

      const list = W.positions.filter(p => {
        if (posMarketFilter !== "all" && p.market !== posMarketFilter) return false;
        if (posHideZero && Number(p.shares) === 0) return false;
        return true;
      });

      bodyHtml = `
        ${futHtml}
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <button id="refreshQuotesBtn" type="button" class="primary-btn" style="flex:1;padding:8px 10px;font-size:12.5px;">🔄 即時更新市價＆匯率${W.quotes_updated_at ? ` (${W.quotes_updated_at})` : ""}</button>
            <button id="openPasteModalBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:8px 10px;">📋 貼上匯入</button>
          </div>
          <div class="pill-bar" style="padding-bottom:4px;">
            ${[["all", "全部"], ...Object.entries(MARKET_LABELS)].map(([k, v]) => `<button type="button" class="pill sub ${posMarketFilter === k ? "active" : ""}" data-pm="${k}">${v}</button>`).join("")}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;">
            <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" id="posHideZeroChk" ${posHideZero ? "checked" : ""} /> 僅顯示有庫存標的（共 ${list.length} 檔）
            </label>
            <button type="button" class="mini-btn" id="openAddPosBtn">➕ 新增持股</button>
          </div>
        </div>
        <div class="card">
          ${list.length ? list.map(p => {
            const nat = posValueNative(p);
            const twd = posValueTwd(p);
            const chg = p.meta && p.meta.change_pct;
            const { openLots, closedLots } = getPositionLots(p);
            const isExp = expandedPosIds.has(p.id);
            const showClosed = expandedPosClosedIds.has(p.id);

            // Compute aggregate unrealized PnL & XIRR from open lots
            let openCostNat = 0, openPnlNat = 0, openIrr = null;
            const openCfs = [];
            const openMetrics = openLots.map(lot => {
              const m = calcTxMetrics(lot);
              openCostNat += m.costNative;
              openPnlNat += m.pnlNative;
              if (m.costNative > 0 && m.valNative > 0 && lot.tx_date) {
                openCfs.push({ date: lot.tx_date, amount: -m.costNative });
                openCfs.push({ date: today, amount: m.valNative });
              }
              return { lot, m };
            });
            if (p.market === "BOND" && openLots.length) {
              const wYtm = openLots.reduce((s, l) => s + ((Number(l.meta && l.meta.ytm) || 0) * (Number(l.amount) || 0)), 0);
              openIrr = openCostNat > 0 ? wYtm / openCostNat : null;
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
                      <div class="lot-item" style="opacity:0.82;">
                        <div style="min-width:0;flex:1;">
                          <div><b>${CV.esc(lot.tx_date)} → ${CV.esc(lot.sell_date || "")}</b> <span class="small-muted">(${m.days}天)</span></div>
                          <div class="small-muted">${lot.shares} × ${lot.price} → ${lot.sell_price || "—"}・${CV.esc(lot.broker)}</div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(m.pnlNative)}</div>
                          ${irrTxt ? `<div class="small-muted">${irrTxt}</div>` : ""}
                        </div>
                      </div>`;
                  }).join("")}
                </div>` : "";

              drawerHtml = `
                <div class="lot-drawer">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
                    <span style="font-size:12px;font-weight:800;color:var(--emerald);">🟢 目前持有中明細（未平倉 ${openLots.length} 筆）</span>
                    ${openIrr !== null ? `<span class="badge ${openIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10.5px;">${p.market === "BOND" ? "加權YTM" : "持股XIRR"} ${fmtPct(openIrr, 1)}</span>` : ""}
                  </div>
                  ${openMetrics.length ? openMetrics.map(({ lot, m }) => {
                    const irrTxt = m.irr !== null ? `${m.irrLabel} ${fmtPct(m.irr, 1)}` : (m.simpleRet !== null ? `單筆 ${fmtPct(m.simpleRet, 1)}` : "");
                    return `
                      <div class="lot-item">
                        <div style="min-width:0;flex:1;">
                          <div>
                            <b>${CV.esc(lot.tx_date)}</b>
                            ${lot.tx_type === "rsu" ? `<span class="badge badge-gold" style="font-size:9.5px;padding:1px 5px;">RSU</span>` : ""}
                            <span class="small-muted">${m.days}天・${CV.esc(lot.broker)}</span>
                          </div>
                          <div class="small-muted">
                            ${p.market === "BOND" ? `${CV.esc(lot.name)}` : `${lot.shares} ${p.market === "FUTURES" ? "口" : "股"} @ ${lot.currency} ${lot.price}（成本 ${CV.fmt(m.costNative)}）`}
                          </div>
                        </div>
                        <div style="text-align:right;flex-shrink:0;">
                          <div style="font-weight:800;color:${m.pnlNative >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.pnlNative >= 0 ? "+" : ""}${lot.currency} ${CV.fmt(m.pnlNative)}</div>
                          <div style="font-size:11px;font-weight:700;color:${(m.irr ?? m.simpleRet ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${irrTxt}</div>
                        </div>
                      </div>`;
                  }).join("") : `<div class="small-muted">尚無對應的未平倉逐筆紀錄。</div>`}
                  ${closedLots.length ? `
                    <div style="margin-top:6px;text-align:right;">
                      <button type="button" class="mini-btn" data-pos-closed="${p.id}">
                        ${showClosed ? "▴ 隱藏已平倉歷史" : `⚪ 查看該標的已平倉歷史 (${closedLots.length} 筆)`}
                      </button>
                    </div>` : ""}
                  ${closedHtml}
                </div>`;
            }

            return `
              <div style="border-bottom:1px solid var(--border);padding:2px 0;">
                <div class="pos-row" style="border-bottom:none;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <span>${CV.esc(p.name)}</span>
                      <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${CV.esc(p.symbol)}</span>
                      ${p.manual_price ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">手動價</span>` : ""}
                      ${openIrr !== null ? `<span class="badge ${openIrr >= 0 ? "badge-emerald" : "badge-rose"}" style="font-size:10px;padding:1px 5px;">${p.market === "BOND" ? "YTM" : "IRR"} ${fmtPct(openIrr, 1)}</span>` : ""}
                    </div>
                    <div class="small-muted">${CV.esc(p.broker)}・${p.shares} ${p.market === "FUTURES" ? "口" : "股"} × ${p.currency} ${p.last_price}${chg !== undefined ? ` (<span style="color:${chg >= 0 ? "var(--emerald)" : "var(--rose)"};">${chg >= 0 ? "+" : ""}${chg}%</span>)` : ""}</div>
                    ${openLots.length > 0 ? `
                      <div style="font-size:11px;margin-top:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="color:${openPnlNat >= 0 ? "var(--emerald)" : "var(--rose)"};font-weight:700;">未實現 ${openPnlNat >= 0 ? "+" : ""}${p.currency} ${CV.fmt(openPnlNat)}${openRet !== null ? ` (${fmtPct(openRet, 1)})` : ""}</span>
                        <button type="button" class="mini-btn" data-pos-lots="${p.id}" style="padding:1px 7px;font-size:10.5px;">${isExp ? "▴ 收合明細" : `📋 明細 (${openLots.length}筆)`}</button>
                      </div>` : (closedLots.length > 0 ? `
                      <div style="margin-top:2px;">
                        <button type="button" class="mini-btn" data-pos-lots="${p.id}" style="padding:1px 7px;font-size:10.5px;">${isExp ? "▴ 收合歷史" : `📋 歷史明細 (${closedLots.length}筆)`}</button>
                      </div>` : "")}
                  </div>
                  <div style="text-align:right;flex-shrink:0;">
                    <div style="font-weight:800;font-size:13.5px;color:${twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(twd)}</div>
                    <div class="small-muted">${p.currency !== "TWD" ? `${p.currency} ${CV.fmt(nat)}` : (p.market === "FUTURES" ? "浮動損益" : "")}</div>
                  </div>
                  <button type="button" class="del-btn" data-ep-edit="${p.id}">✏️</button>
                </div>
                ${drawerHtml}
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">尚無持股資料。請至「💳 信用卡 → 卡夾」點「📥 匯入個人財務總表歷史」或新增持股！</div>`}
        </div>`;
    } else if (assetsSub === "accounts") {
      // Grouped & Collapsible Accounts + Active CDs + Savings Insurance Schedule & IRR
      const renderAcctRow = a => {
        const twd = Number(a.balance || 0) * fxRate(a.currency);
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

        // Extra metadata subtitles for CDs, Insurance, Loans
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
        }

        return `
          <div style="border-bottom:1px solid var(--border);padding:7px 0;">
            <div class="pos-row" style="border-bottom:none;padding:0;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13.5px;">${CV.esc(a.name)}</div>
                <div class="small-muted">${subLine}</div>
              </div>
              <div style="font-weight:800;font-size:13.5px;color:${DEBT_TYPES.has(a.acct_type) ? "var(--rose)" : "var(--ink)"};flex-shrink:0;">NT$ ${CV.fmt(twd)}</div>
              <button type="button" class="del-btn" data-ea-edit="${a.id}">✏️</button>
            </div>
            ${extraHtml}
          </div>`;
      };

      const groupsHtml = ACCT_GROUPS.map(g => {
        const allItems = W.accounts.filter(a => g.types.includes(a.acct_type));
        let hiddenZeroCnt = 0;
        const items = allItems.filter(a => {
          if (g.id === "cash" && acctHideZeroCash && Number(a.balance || 0) === 0) {
            hiddenZeroCnt++;
            return false;
          }
          return true;
        });
        let grpSum = allItems.reduce((s, a) => s + Number(a.balance || 0) * fxRate(a.currency), 0);
        if (g.id === "debt") grpSum += t.unpaidBills;
        const isOpen = !!acctGroupOpen[g.id];
        const totalTxOfType = g.txLink ? W.transactions.filter(x => x.tx_type === g.txLink).length : 0;

        return `
          <div class="acct-grp">
            <button type="button" class="acct-grp-hd" data-agrp-toggle="${g.id}">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                <span style="font-size:15px;">${g.icon}</span>
                <span style="font-weight:800;font-size:13.5px;">${g.title}</span>
                <span class="badge ${g.isDebt ? "badge-rose" : "badge-primary"}" style="font-size:10px;padding:1px 6px;">${allItems.length + (g.id === "debt" ? 1 : 0)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <b style="font-size:13.5px;color:${g.isDebt ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(grpSum)}</b>
                <span style="color:var(--muted);font-size:12px;">${isOpen ? "▴" : "▾"}</span>
              </div>
            </button>
            ${isOpen ? `
              <div class="acct-grp-bd">
                ${items.length ? items.map(renderAcctRow).join("") : `<div class="small-muted" style="padding:10px 0;">尚無項目${hiddenZeroCnt ? `（已隱藏 ${hiddenZeroCnt} 個 $0 帳戶）` : ""}。</div>`}
                ${hiddenZeroCnt > 0 && items.length > 0 ? `<div class="small-muted" style="padding-top:6px;font-size:11px;">已自動隱藏 ${hiddenZeroCnt} 個餘額為 NT$ 0 的活存帳戶（可取消上方勾選顯示）。</div>` : ""}
                ${g.id === "debt" ? `
                  <div class="pos-row" style="border-bottom:none;padding-bottom:2px;">
                    <div><div style="font-weight:700;font-size:13.5px;">🧾 ${CV.getUi().ym} 尚欠帳單（自動連動）</div><div class="small-muted">來自「💳 信用卡 → 🧾 帳單」</div></div>
                    <div style="font-weight:800;color:var(--rose);">NT$ ${CV.fmt(t.unpaidBills)}</div>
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
        </div>
        ${groupsHtml}`;
    } else {
      // Historical & Open Transactions + Open/Closed Filter + Full XIRR
      const q = txSearchQ.trim().toLowerCase();
      const openAllCnt = W.transactions.filter(isTxOpen).length;
      const closedAllCnt = W.transactions.length - openAllCnt;

      const filteredTx = W.transactions.filter(tx => {
        if (txStatusFilter === "open" && !isTxOpen(tx)) return false;
        if (txStatusFilter === "closed" && isTxOpen(tx)) return false;
        if (txTypeFilter !== "all" && tx.tx_type !== txTypeFilter) return false;
        if (q && !`${tx.symbol} ${tx.name} ${tx.broker} ${tx.tx_date} ${tx.sell_date || ""} ${tx.note || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });

      // Compute aggregate cost, PnL, and portfolio XIRR in TWD for filtered rows
      let aggCostTwd = 0, aggPnlTwd = 0;
      const aggCfs = [];
      const rowPack = filteredTx.map(tx => {
        const m = calcTxMetrics(tx);
        if (tx.tx_type !== "dividend" && tx.tx_type !== "ipo") {
          aggCostTwd += m.costTwd;
        }
        aggPnlTwd += m.pnlTwd;
        if (m.cfsTwd && m.cfsTwd.length >= 2) aggCfs.push(...m.cfsTwd);
        return { tx, m };
      });
      const aggXirr = aggCfs.length >= 2 ? computeXirr(aggCfs) : null;

      bodyHtml = `
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <input id="txSearchInp" class="inp" type="search" value="${CV.esc(txSearchQ)}" placeholder="🔍 搜尋代號/名稱/銀行/年份 (例: GOOG, 王道, 儲蓄險, 2026)" style="flex:1;" />
            <button id="openPasteModalBtn2" type="button" class="primary-btn" style="width:auto;padding:8px 11px;font-size:12px;">📋 貼上匯入</button>
          </div>
          <div class="pill-bar" style="padding-bottom:6px;">
            <button type="button" class="pill ${txStatusFilter === "open" ? "active" : ""}" data-txst="open">🟢 持有中／未到期 (${openAllCnt})</button>
            <button type="button" class="pill ${txStatusFilter === "closed" ? "active" : ""}" data-txst="closed">⚪ 已平倉／已到期 (${closedAllCnt})</button>
            <button type="button" class="pill ${txStatusFilter === "all" ? "active" : ""}" data-txst="all">📋 全部 (${W.transactions.length})</button>
          </div>
          <div class="pill-bar" style="padding-bottom:0;">
            ${[["all", "全部類型"], ...Object.entries(TX_LABELS).filter(([k]) => W.transactions.some(x => x.tx_type === k) || ["us_stock", "tw_stock", "dividend", "rsu"].includes(k))].map(([k, v]) => `<button type="button" class="pill sub ${txTypeFilter === k ? "active" : ""}" data-txf="${k}">${v}</button>`).join("")}
          </div>
        </div>

        <div class="card" style="padding:10px 13px;">
          <div class="roi-grid" style="margin:0;">
            <div class="roi-box"><small>篩選筆數 / 投入成本</small><b>${filteredTx.length} 筆</b><small>NT$${CV.fmt(aggCostTwd)}</small></div>
            <div class="roi-box"><small>合計損益 (約合台幣)</small><b style="color:${aggPnlTwd >= 0 ? "var(--emerald)" : "var(--rose)"};">${aggPnlTwd >= 0 ? "+" : ""}NT$${CV.fmt(aggPnlTwd)}</b></div>
            <div class="roi-box"><small>篩選組合年化 XIRR</small><b style="color:${(aggXirr ?? 0) >= 0 ? "var(--emerald)" : "var(--rose)"};">${fmtPct(aggXirr, 2)}</b></div>
          </div>
        </div>

        <div class="card">
          <div class="sec-title"><span>📜 逐筆明細（顯示 ${Math.min(txShowLimit, rowPack.length)} / 共 ${rowPack.length} 筆）</span></div>
          ${rowPack.slice(0, txShowLimit).map(({ tx, m }) => {
            const stBadge = m.open
              ? `<span class="badge badge-emerald" style="font-size:9.5px;padding:1px 5px;">持有中</span>`
              : (tx.tx_type === "dividend" || tx.tx_type === "ipo" ? "" : `<span class="badge" style="background:var(--surface-soft);color:var(--muted);font-size:9.5px;padding:1px 5px;">已平倉</span>`);
            const irrHtml = m.irr !== null
              ? `<div style="font-size:11px;font-weight:800;color:${m.irr >= 0 ? "var(--emerald)" : "var(--rose)"};">${m.irrLabel} ${fmtPct(m.irr, 1)}</div>`
              : (m.simpleRet !== null ? `<div style="font-size:11px;font-weight:700;color:${m.simpleRet >= 0 ? "var(--emerald)" : "var(--rose)"};">單筆 ${fmtPct(m.simpleRet, 1)}</div>` : "");
            const pnlDisp = tx.tx_type === "fx_cd"
              ? `NT$ ${CV.fmt(m.pnlTwd)}`
              : `${tx.currency} ${CV.fmt(m.pnlNative)}`;
            const pnlSign = (tx.tx_type === "fx_cd" ? m.pnlTwd : m.pnlNative) >= 0;

            return `
              <div class="pos-row">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    <span>${TX_LABELS[tx.tx_type] || "📝"} ${CV.esc(tx.name || tx.symbol)}</span>
                    ${stBadge}
                  </div>
                  <div class="small-muted">
                    ${CV.esc(tx.tx_date)}${tx.sell_date ? " → " + CV.esc(tx.sell_date) : (m.open ? ` → 持有 ${m.days} 天` : "")}・${CV.esc(tx.broker)}${tx.tx_type !== "twd_cd" && tx.tx_type !== "fx_cd" && tx.tx_type !== "insurance" ? `・${tx.shares} × ${tx.currency} ${tx.price}` : ""}
                  </div>
                  ${tx.note ? `<div class="small-muted" style="font-size:10.5px;">${CV.esc(tx.note)}</div>` : ""}
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div style="font-weight:800;font-size:13px;">${tx.currency} ${CV.fmt(tx.amount)}</div>
                  ${(tx.tx_type !== "dividend" && (m.pnlNative !== 0 || m.pnlTwd !== 0)) ? `<div style="font-size:11px;color:${pnlSign ? "var(--emerald)" : "var(--rose)"};">${m.open ? "未實現" : "損益"} ${pnlSign ? "+" : ""}${pnlDisp}</div>` : ""}
                  ${irrHtml}
                </div>
                <button type="button" class="del-btn" data-tx-del="${tx.id}">✕</button>
              </div>`;
          }).join("") || `<div class="small-muted" style="text-align:center;padding:14px;">尚無符合條件的交易或明細紀錄。</div>`}
          ${rowPack.length > txShowLimit ? `<button type="button" class="ghost-btn" id="txLoadMoreBtn" style="width:100%;margin-top:8px;">顯示更多（尚有 ${rowPack.length - txShowLimit} 筆）</button>` : ""}
        </div>`;
    }

    mount.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-tile"><small>💎 總淨資產</small><b style="color:var(--primary);">NT$ ${CV.fmt(t.netWorth)}</b></div>
        <div class="kpi-tile"><small>📈 投資總市值（含保證金）</small><b style="color:var(--emerald);">NT$ ${CV.fmt(t.investTotalTwd)}</b></div>
        <div class="kpi-tile"><small>🏦 現金・定存・儲蓄險・福儲</small><b>NT$ ${CV.fmt(t.cashTwd + t.pensionTwd)}</b></div>
        <div class="kpi-tile"><small>📉 總負債（含尚欠帳單）</small><b style="color:var(--rose);">NT$ ${CV.fmt(t.totalDebt)}</b></div>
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
    const pm1 = document.getElementById("openPasteModalBtn"); if (pm1) pm1.addEventListener("click", openPasteModal);
    const pm2 = document.getElementById("openPasteModalBtn2"); if (pm2) pm2.addEventListener("click", openPasteModal);
    mount.querySelectorAll("[data-pm]").forEach(b => b.addEventListener("click", () => { posMarketFilter = b.dataset.pm; renderAssets(); }));
    const hz = document.getElementById("posHideZeroChk"); if (hz) hz.addEventListener("change", () => { posHideZero = hz.checked; renderAssets(); });
    const addPosBtn = document.getElementById("openAddPosBtn"); if (addPosBtn) addPosBtn.addEventListener("click", openAddPosModal);
    const addAcctBtn = document.getElementById("openAddAcctBtn"); if (addAcctBtn) addAcctBtn.addEventListener("click", openAddAcctModal);

    // Position lot drawer toggles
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

    // Account group expand/collapse & hide-$0 toggle
    mount.querySelectorAll("[data-agrp-toggle]").forEach(b => b.addEventListener("click", () => {
      const gid = b.dataset.agrpToggle;
      acctGroupOpen[gid] = !acctGroupOpen[gid];
      renderAssets();
    }));
    const expAll = document.getElementById("acctExpandAllBtn");
    if (expAll) expAll.addEventListener("click", () => { ACCT_GROUPS.forEach(g => acctGroupOpen[g.id] = true); renderAssets(); });
    const colAll = document.getElementById("acctCollapseAllBtn");
    if (colAll) colAll.addEventListener("click", () => { ACCT_GROUPS.forEach(g => acctGroupOpen[g.id] = false); renderAssets(); });
    const ahz = document.getElementById("acctHideZeroChk");
    if (ahz) ahz.addEventListener("change", () => { acctHideZeroCash = ahz.checked; renderAssets(); });
    mount.querySelectorAll("[data-jump-txtype]").forEach(b => b.addEventListener("click", () => {
      txStatusFilter = "all";
      txTypeFilter = b.dataset.jumpTxtype;
      txShowLimit = 100;
      assetsSub = "tx";
      renderAssets();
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
    mount.querySelectorAll("[data-tx-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆交易？")) return;
      await deleteRow("fin_transactions", "transactions", b.dataset.txDel);
      CV.renderAll(); CV.toast("已刪除紀錄");
    }));
  }

  // ---- View 3: Monthly PnL, SVG Trend Chart, 1-Click Snapshot & RSU Forecast (#pnlMount) ----
  function snapInvestTwd(s) {
    const fx = Number(s.fx_usd) || 31.5;
    return Math.round(((Number(s.us_stock_usd) || 0) + (Number(s.us_bond_usd) || 0) + (Number(s.rsu_usd) || 0)) * fx + (Number(s.tw_stock_twd) || 0) + (Number(s.tw_futures_twd) || 0) + (Number(s.pension_twd) || 0));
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
      if (pts.some(p => p.fc)) {
        shapes += `<path d="${allPath}" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="4 3" />`;
      }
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

  function renderPnl() {
    const mount = document.getElementById("pnlMount");
    if (!mount) return;
    const sorted = [...W.snapshots].sort((a, b) => a.ym.localeCompare(b.ym));
    const years = [...new Set(sorted.map(s => s.ym.slice(0, 4)))].sort().reverse();
    const list = sorted.slice().reverse().filter(s => {
      if (pnlYearFilter === "forecast") return !!s.is_forecast;
      if (pnlYearFilter !== "all" && !s.ym.startsWith(pnlYearFilter)) return false;
      return true;
    });

    mount.innerHTML = `
      <div class="card">
        <div class="sec-title">
          <span>📅 月損益表＆自動快照</span>
          <span class="badge badge-primary">共 ${sorted.length} 個月</span>
        </div>
        <div class="row-btns" style="margin-top:0;margin-bottom:10px;">
          <button id="openSnapModalBtn" type="button" class="primary-btn" style="flex:1;padding:9px 10px;font-size:13px;">📸 一鍵建立本月快照</button>
          <button id="openRsuModalBtn" type="button" class="ghost-btn" style="flex:0 0 auto;padding:9px 11px;">✨ RSU 預估排程</button>
        </div>
        <div class="pill-bar" style="padding-bottom:6px;">
          <button type="button" class="pill sub ${pnlChartMode === "invest" ? "active" : ""}" data-pcm="invest">📈 投資總資產</button>
          <button type="button" class="pill sub ${pnlChartMode === "pnl" ? "active" : ""}" data-pcm="pnl">📊 月投資損益</button>
          <button type="button" class="pill sub ${pnlChartMode === "networth" ? "active" : ""}" data-pcm="networth">💎 淨資產／儲蓄</button>
        </div>
        <div class="chart-box">${buildSvgChart(sorted, pnlChartMode)}</div>
      </div>

      <div class="card">
        <div class="pill-bar">
          <button type="button" class="pill sub ${pnlYearFilter === "all" ? "active" : ""}" data-pyf="all">全部年份</button>
          ${sorted.some(s => s.is_forecast) ? `<button type="button" class="pill sub ${pnlYearFilter === "forecast" ? "active" : ""}" data-pyf="forecast">✨ 預估</button>` : ""}
          ${years.map(y => `<button type="button" class="pill sub ${pnlYearFilter === y ? "active" : ""}" data-pyf="${y}">${y}</button>`).join("")}
        </div>
        ${list.length ? list.map(s => {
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
                <div class="form-2" style="margin-bottom:4px;">
                  <div>🇺🇸 美股：$${CV.fmt(s.us_stock_usd)}</div>
                  <div>🏦 美債：$${CV.fmt(s.us_bond_usd)}</div>
                  <div>🎁 RSU：$${CV.fmt(s.rsu_usd)}</div>
                  <div>🇹🇼 台股：NT$${CV.fmt(s.tw_stock_twd)}</div>
                  <div>📉 期貨：NT$${CV.fmt(s.tw_futures_twd)}</div>
                  <div>🏢 福儲：NT$${CV.fmt(s.pension_twd)}</div>
                  <div>💰 月收入：NT$${CV.fmt(s.income_twd)}</div>
                  <div>💸 月支出：NT$${CV.fmt(s.expense_twd)}</div>
                  <div>🏦 月儲蓄：NT$${CV.fmt(s.savings_twd)}</div>
                  <div>💱 匯率：USD ${s.fx_usd}</div>
                </div>
                ${s.net_worth ? `<div style="font-weight:800;color:var(--primary);margin-top:4px;">💎 淨資產：NT$ ${CV.fmt(s.net_worth)}（總資產 ${CV.fmt(s.total_assets)} − 負債 ${CV.fmt(s.total_debt)}）</div>` : ""}
                <div style="text-align:right;margin-top:6px;">
                  <button type="button" class="mini-btn" style="color:var(--rose);" data-snap-del="${s.id}">✕ 刪除此月快照</button>
                </div>
              </div>
            </details>`;
        }).join("") : `<div class="small-muted" style="text-align:center;padding:14px;">尚無快照紀錄。點上方「📸 一鍵建立本月快照」或先匯入總表歷史資料！</div>`}
      </div>
    `;

    document.getElementById("openSnapModalBtn").addEventListener("click", openSnapshotModal);
    document.getElementById("openRsuModalBtn").addEventListener("click", openRsuModal);
    mount.querySelectorAll("[data-pcm]").forEach(b => b.addEventListener("click", () => { pnlChartMode = b.dataset.pcm; renderPnl(); }));
    mount.querySelectorAll("[data-pyf]").forEach(b => b.addEventListener("click", () => { pnlYearFilter = b.dataset.pyf; renderPnl(); }));
    mount.querySelectorAll("[data-snap-del]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("確定刪除此筆月快照？")) return;
      await deleteRow("fin_monthly_snapshots", "snapshots", b.dataset.snapDel);
      CV.renderAll(); CV.toast("已刪除快照");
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
        }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">${CV.esc(ym)} 尚無帳單紀錄。可用上方頂部 ◀▶ 切換歷年月份，或點「📋 複製上月帳單清單」快速建立！</div>`}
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

  // ---- Modals Mount: Paste Importer, 1-Click Snapshot, RSU Forecast, Add Forms ----
  const modalsMount = document.getElementById("wealthModalsMount");
  modalsMount.innerHTML = `
    <!-- 1. Batch Paste Table / CSV / JSON Importer -->
    <div id="wPasteModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">📋 批次貼上表格 / CSV / JSON 匯入</span>
          <button id="wpCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div class="small-muted" style="margin-bottom:8px;">直接從 Google 試算表、Excel、Schwab 或券商複製多列貼上即可（自動辨識 Tab / CSV / JSON 並防重複）！</div>
        <div class="form-2">
          <div>
            <label class="lbl">預設資料類型</label>
            <select id="wpType" class="sel">
              <option value="dividend">💰 配息紀錄 (代號・除息日・配息)</option>
              <option value="rsu">🎁 RSU 歸屬 (日期・代號・股數・價格)</option>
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
        <textarea id="wpInput" class="ta" placeholder="貼上表格文字或 JSON，例：\nGOOG\t2026-11-06\t0.21\nNVDA\t2026-12-01\t10\t125.5"></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:7px 0;">
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="wpUpdatePos" /> 若為買入/RSU，同步累加到持股股數
          </label>
          <button id="wpParseBtn" type="button" class="mini-btn" style="background:var(--primary-soft);color:var(--primary);">🔍 解析預覽</button>
        </div>
        <div id="wpPreviewBox" style="max-height:170px;overflow-y:auto;margin-bottom:8px;"></div>
        <button id="wpCommitBtn" type="button" class="primary-btn" style="display:none;">✅ 匯入解析結果（自動略過重複）</button>
      </div>
    </div>

    <!-- 2. 1-Click Monthly Snapshot Modal -->
    <div id="wSnapModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">📸 一鍵建立月損益快照</span>
          <button id="wsCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div id="wsAutoSummary" style="background:var(--surface-soft);border-radius:10px;padding:9px 11px;font-size:12px;margin-bottom:9px;"></div>
        <div class="form-2">
          <div><label class="lbl">快照月份 (YYYY-MM)</label><input id="wsYm" class="inp" type="month" /></div>
          <div><label class="lbl">USD 匯率</label><input id="wsFx" class="inp" type="number" step="0.01" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">本月總收入 NT$（選填）</label><input id="wsIncome" class="inp" type="number" value="0" /></div>
          <div><label class="lbl">本月總支出 NT$（選填）</label><input id="wsExpense" class="inp" type="number" value="0" /></div>
        </div>
        <div class="form-2">
          <div><label class="lbl">本月投資損益 NT$（自動算可改）</label><input id="wsPnl" class="inp" type="number" value="0" /></div>
          <div><label class="lbl">本月新增投入本金 NT$（扣掉算純損益）</label><input id="wsCashflow" class="inp" type="number" value="0" /></div>
        </div>
        <button id="wsCommitBtn" type="button" class="primary-btn">✅ 儲存本月資產快照（覆寫同月預估）</button>
      </div>
    </div>

    <!-- 3. RSU Forecast Generator Modal -->
    <div id="wRsuModal" class="modal-bg" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:15.5px;font-weight:800;">✨ 一鍵產生未來 RSU 預估排程</span>
          <button id="wrCloseBtn" type="button" class="icon-btn">✕</button>
        </div>
        <div class="small-muted" style="margin-bottom:9px;">自動在月損益表產生未來預估列（標記為 ✨ RSU預估）；日後到了該月按「一鍵快照」就會自動轉成真實數字！</div>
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

    <!-- 4. Generic Quick Add Modal (Position / Account / Bill) -->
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

  // ---- Batch Paste Importer Logic (TSV / CSV / JSON + Dedup) ----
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
        if (dateIdx >= 0) dt = parseDateLoose(cols[dateIdx]);
        else dt = CV.localToday();

        if (defType === "dividend") {
          const nonDate = cols.filter((_, i) => i !== dateIdx && !/^\d+(\.0)?$/.test(cols[i]));
          sym = (nonDate[0] || cols[0] || "").trim();
          const nums = cols.filter((_, i) => i !== dateIdx).map(parseNumLoose).filter(n => n > 0);
          amt = nums[nums.length - 1] || 0;
          pr = amt; sh = 1; name = `${sym} 配息`;
        } else {
          const symCol = cols.find((c, i) => i !== dateIdx && /^[A-Z0-9.:-]{1,10}$/i.test(c) && !/^\d+(\.\d+)?$/.test(c));
          const twSym = cols.find((c, i) => i !== dateIdx && /^\d{4,6}$/.test(c));
          sym = (symCol || twSym || cols[0] || "").trim();
          name = sym;
          const nums = cols.filter((c, i) => i !== dateIdx && c !== sym).map(parseNumLoose).filter(n => n > 0);
          sh = nums[0] || 1;
          pr = nums[1] || 0;
          amt = nums[2] || Number((sh * pr).toFixed(2));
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
      prevEl.innerHTML = `<div class="small-muted" style="color:var(--rose);">未解析出有效資料，請確認包含代號與金額／股數。</div>`;
      document.getElementById("wpCommitBtn").style.display = "none";
      return;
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
      delete clean._dup;
      return clean;
    });
    W.transactions.unshift(...toInsert);

    const updatedPositions = [];
    if (document.getElementById("wpUpdatePos").checked) {
      toInsert.forEach(tx => {
        if (tx.tx_type === "dividend" || !tx.symbol) return;
        const pos = W.positions.find(p => normSym(p.symbol) === normSym(tx.symbol));
        if (pos) {
          pos.shares = Number((Number(pos.shares) + Number(tx.shares)).toFixed(6));
          updatedPositions.push(pos);
        }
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
    CV.toast(`成功匯入 ${toInsert.length} 筆紀錄${updatedPositions.length ? `並更新 ${updatedPositions.length} 檔持股` : ""} ✓`);
  });

  // ---- 1-Click Monthly Snapshot Modal Logic ----
  const wSnapModal = document.getElementById("wSnapModal");
  function openSnapshotModal() {
    const ym = CV.getUi().ym;
    const t = computeTotals();
    const prevSnaps = W.snapshots.filter(s => !s.is_forecast && s.ym < ym).sort((a, b) => a.ym.localeCompare(b.ym));
    const prev = prevSnaps[prevSnaps.length - 1];
    const curInvest = t.investTotalTwd + t.pensionTwd;
    const prevInvest = prev ? snapInvestTwd(prev) : curInvest;
    const estPnl = Math.round(curInvest - prevInvest);

    document.getElementById("wsYm").value = ym;
    document.getElementById("wsFx").value = fxRate("USD");
    document.getElementById("wsPnl").value = estPnl;
    document.getElementById("wsIncome").value = 0;
    document.getElementById("wsExpense").value = Math.round(
      W.bills.filter(b => b.ym === ym).reduce((s, b) => s + (Number(b.amount) || 0), 0)
    );
    document.getElementById("wsCashflow").value = 0;
    document.getElementById("wsAutoSummary").innerHTML = `
      <div><b>自動彙總當下資產：</b></div>
      <div>💎 淨資產：<b>NT$ ${CV.fmt(t.netWorth)}</b>（總資產 ${CV.fmt(t.totalAssets)} − 負債 ${CV.fmt(t.totalDebt)}）</div>
      <div>🇺🇸 美股 $${CV.fmt(t.usStockUsd)}｜🏦 美債 $${CV.fmt(t.usBondUsd)}｜🇹🇼 台股 NT$${CV.fmt(t.twStockTwd)}｜📉 期貨權益 NT$${CV.fmt(t.futuresMargin + t.futFloatTwd)}</div>
      <div class="small-muted" style="margin-top:3px;">對比上期 (${prev ? prev.ym : "無"}) 投資市值變動：${estPnl >= 0 ? "+" : ""}NT$ ${CV.fmt(estPnl)}</div>
    `;
    wSnapModal.classList.add("open");
  }
  document.getElementById("wsCloseBtn").addEventListener("click", () => wSnapModal.classList.remove("open"));
  wSnapModal.addEventListener("click", e => { if (e.target === wSnapModal) wSnapModal.classList.remove("open"); });
  document.getElementById("wsCommitBtn").addEventListener("click", async () => {
    const ym = document.getElementById("wsYm").value || CV.getUi().ym;
    const fx = parseFloat(document.getElementById("wsFx").value) || fxRate("USD");
    const inc = parseFloat(document.getElementById("wsIncome").value) || 0;
    const exp = parseFloat(document.getElementById("wsExpense").value) || 0;
    const cf = parseFloat(document.getElementById("wsCashflow").value) || 0;
    const pnl = (parseFloat(document.getElementById("wsPnl").value) || 0) - cf;
    const t = computeTotals();
    const row = {
      id: CV.uuid(), ym, snap_date: CV.localToday(), is_forecast: false, fx_usd: fx,
      net_worth: Math.round(t.netWorth), total_assets: Math.round(t.totalAssets),
      liquid_assets: Math.round(t.liquidAssets), fixed_assets: Math.round(t.fixedAssets),
      total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
      us_stock_usd: Math.round(t.usStockUsd), us_bond_usd: Math.round(t.usBondUsd), rsu_usd: 0,
      tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
      pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: Math.round(pnl),
      income_twd: Math.round(inc), expense_twd: Math.round(exp), savings_twd: Math.round(inc - exp),
      details: { added_cashflow: cf }
    };
    await upsertRow("fin_monthly_snapshots", "snapshots", row, "owner_id,ym");
    wSnapModal.classList.remove("open");
    CV.renderAll();
    CV.toast(`已建立 ${ym} 資產快照（淨資產 NT$${CV.fmt(row.net_worth)}）✓`);
  });

  // ---- RSU Forecast Generator Modal ----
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
        id: exist ? exist.id : CV.uuid(),
        owner_id: u ? u.id : "local",
        ym, snap_date: `${ym}-25`, is_forecast: true, fx_usd: fx,
        net_worth: Math.round(t.netWorth + cumAddTwd),
        total_assets: Math.round(t.totalAssets + cumAddTwd),
        liquid_assets: Math.round(t.liquidAssets + cumAddTwd),
        fixed_assets: Math.round(t.fixedAssets),
        total_debt: Math.round(t.totalDebt), liquid_debt: Math.round(t.liquidDebt), fixed_debt: Math.round(t.fixedDebt),
        us_stock_usd: Math.round(t.usStockUsd + cumAddUsd),
        us_bond_usd: Math.round(t.usBondUsd),
        rsu_usd: Math.round(cumAddUsd),
        tw_stock_twd: Math.round(t.twStockTwd), tw_futures_twd: Math.round(t.futuresMargin + t.futFloatTwd),
        pension_twd: Math.round(t.pensionTwd), invest_pnl_twd: 0,
        income_twd: Math.round(monthlyAddUsd * fx), expense_twd: 0, savings_twd: Math.round(monthlyAddUsd * fx),
        details: { rsu_shares_mo: sh, rsu_price: pr, net_pct: netPct }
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

  // ---- Generic Quick Add Modals (Position, Account, Bill) ----
  const wAddModal = document.getElementById("wAddModal");
  document.getElementById("waCloseBtn").addEventListener("click", () => wAddModal.classList.remove("open"));
  wAddModal.addEventListener("click", e => { if (e.target === wAddModal) wAddModal.classList.remove("open"); });

  function openAddPosModal() {
    document.getElementById("waTitle").textContent = "➕ 新增持股／期貨／美債";
    document.getElementById("waBody").innerHTML = `
      <div class="form-2">
        <div><label class="lbl">市場</label><select id="npMkt" class="sel">${Object.entries(MARKET_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div><label class="lbl">券商</label><input id="npBroker" class="inp" type="text" placeholder="嘉信 / 永豐 / IB" /></div>
      </div>
      <div class="form-2">
        <div><label class="lbl">代號 *</label><input id="npSym" class="inp" type="text" placeholder="GOOG / 2330 / 8299" /></div>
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
        <div><label class="lbl">卡片／項目 *</label><input id="nbillCard" class="inp" type="text" placeholder="例：昇恆昌無限" /></div>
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

  // ---- 1-Click Historical Excel Import (Clean Replace — Zero Duplicates!) ----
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
          if (!confirm(`即將匯入並覆蓋更新：\n• 帳戶・定存・儲蓄險・房信貸 ${p.accounts.length} 筆\n• 持股與期貨 ${p.positions.length} 筆\n• 歷史交易・定存・儲蓄險・配息 ${p.transactions.length} 筆\n• 月損益快照 ${p.monthly_snapshots.length} 個月\n• 歷年帳單 ${p.monthly_bills.length} 筆\n\n（會自動清除舊版重複匯入資料）確定同步至 Supabase？`)) return;

          CV.toast("正在清理舊匯入並寫入完整 v2 歷史資料（約 5 秒）...");
          const uid = CV.getUser() ? CV.getUser().id : "local";
          const stamp = arr => arr.map(x => Object.assign({ id: CV.uuid(), owner_id: uid }, x, { owner_id: uid }));
          const accounts = stamp(p.accounts);
          const positions = stamp(p.positions);
          const transactions = stamp(p.transactions);
          const snapshots = stamp(p.monthly_snapshots);
          const bills = stamp(p.monthly_bills);

          W.accounts = accounts;
          W.positions = positions;
          W.transactions = transactions;
          W.snapshots = snapshots;
          W.bills = bills;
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
          CV.toast(`🎉 完整歷史總表匯入完成（無重複，共 ${transactions.length + bills.length + snapshots.length} 筆）✓`);
        } catch (err) {
          CV.toast("匯入失敗：" + (err.message || err));
        } finally { histInp.value = ""; }
      };
      r.readAsText(f);
    });
  }

  // Google Sheets Auto-Backup Webhook Config & Trigger
  const bUrlInp = document.getElementById("backupUrlInp");
  const bPinInp = document.getElementById("backupPinInp");
  const bSaveBtn = document.getElementById("backupUrlSaveBtn");
  const bTrigBtn = document.getElementById("triggerSheetsBackupBtn");
  if (bUrlInp) bUrlInp.value = backupCfg.url || "";
  if (bPinInp) bPinInp.value = backupCfg.pin || "";
  if (bSaveBtn) {
    bSaveBtn.addEventListener("click", () => {
      saveBackupCfg(bUrlInp.value, bPinInp.value);
      CV.toast("已儲存 Google 試算表備份網址 ✓");
    });
  }
  if (bTrigBtn) {
    bTrigBtn.addEventListener("click", async () => {
      if (!backupCfg.url) {
        CV.toast("請先到右上角 ☁️ 填入 Google 試算表 backup_to_sheets.gs 部署網址！");
        return;
      }
      CV.toast("正在觸發 Google 試算表鏡像備份...");
      try {
        const res = await fetch(backupCfg.url, {
          method: "POST",
          body: JSON.stringify({ pin: backupCfg.pin || "" })
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || "備份失敗");
        CV.toast(`✅ 已完成 Google 試算表備份（${data.tables} 張表，${data.time}）`);
      } catch (err) {
        CV.toast("備份呼叫失敗：" + (err.message || err));
      }
    });
  }

  // Register hook on window.__WEALTH
  window.__WEALTH = {
    cloudLoad,
    renderAll: () => {
      renderOverviewWealth();
      renderAssets();
      renderPnl();
      renderBillsPanel();
    }
  };
  window.__WEALTH.renderAll();
  if (CV.isCloud()) window.__WEALTH.cloudLoad().then(() => window.__WEALTH.renderAll());
})();
