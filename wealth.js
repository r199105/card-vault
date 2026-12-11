/* ============================================================================
 * wealth.js — 個人資產投資・月損益快照・RSU預估・96個月帳單・批次貼上匯入・自動備份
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
    dividend: "💰 配息",
    rsu: "🎁 RSU",
    us_stock: "🇺🇸 美股",
    us_etf: "🌐 美股ETF",
    tw_stock: "🇹🇼 台股",
    tw_futures: "📉 期貨",
    bond: "🏦 美債",
    option: "⚡ 選擇權",
    cashflow: "💸 現金流"
  };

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
  let txTypeFilter = "all";
  let txSearchQ = "";
  let pnlChartMode = "invest"; // invest | pnl | networth
  let pnlYearFilter = "all";
  let editingPosId = null;
  let editingAcctId = null;
  let editingBillId = null;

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
      // Merge quote cache FX into global fxRates if present
      const fxPatch = {};
      quotes.forEach(q => {
        if (String(q.symbol).startsWith("FX:") && Number(q.price) > 0) {
          fxPatch[q.symbol.slice(3)] = Number(q.price);
        }
      });
      if (Object.keys(fxPatch).length) CV.setFx(fxPatch);
      // Only overwrite local if cloud has any wealth records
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

  function computeTotals() {
    const ym = CV.getUi().ym;
    let cashTwd = 0, fixedAssets = 0, pensionTwd = 0, futuresMargin = 0;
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
        else cashTwd += twd;
      }
    });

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

    const liquidAssets = cashTwd + pensionTwd + futuresMargin + investTotalTwd;
    const totalAssets = liquidAssets + fixedAssets;
    const liquidDebt = otherDebt + unpaidBills;
    const totalDebt = liquidDebt + fixedDebt;
    const netWorth = totalAssets - totalDebt;

    return {
      cashTwd, fixedAssets, pensionTwd, futuresMargin,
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

      // Update FX rates (prefer BOT spot_sell / mid)
      const fxPatch = {};
      if (data.fx) {
        Object.entries(data.fx).forEach(([ccy, obj]) => {
          const val = Number(obj.mid || obj.spot_sell || obj.spot_buy || 0);
          if (ccy !== "TWD" && val > 0) fxPatch[ccy] = Number(val.toFixed(4));
        });
        if (Object.keys(fxPatch).length) CV.setFx(fxPatch);
      }

      // Update positions & quotes cache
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

  // ---- Update Overview Hero with Net Worth & Unpaid Bills ----
  function renderOverviewWealth() {
    const bar = document.getElementById("ovWealthBar");
    if (!bar) return;
    const hasData = W.accounts.length > 0 || W.positions.length > 0 || W.bills.length > 0;
    bar.style.display = hasData ? "block" : "none";
    if (!hasData) return;
    const t = computeTotals();
    document.getElementById("ovNetWorth").textContent = `NT$ ${CV.fmt(t.netWorth)}`;
    document.getElementById("ovUnpaidBills").textContent = `NT$ ${CV.fmt(t.unpaidBills)}`;
    document.getElementById("ovInvestVal").textContent = `投資市值 NT$ ${CV.fmt(t.investTotalTwd)}｜現金 NT$ ${CV.fmt(t.cashTwd)}`;
    document.getElementById("ovFxTag").textContent = `USD ${fxRate("USD")}・AUD ${fxRate("AUD")}`;
  }

  // ---- View 2: Assets & Investments (#assetsMount) ----
  function renderAssets() {
    const mount = document.getElementById("assetsMount");
    if (!mount) return;
    const t = computeTotals();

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
            return `
              <div class="pos-row">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <span>${CV.esc(p.name)}</span>
                    <span class="badge badge-primary" style="font-size:10px;padding:1px 6px;">${CV.esc(p.symbol)}</span>
                    ${p.manual_price ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px;">手動價</span>` : ""}
                  </div>
                  <div class="small-muted">${CV.esc(p.broker)}・${p.shares} ${p.market === "FUTURES" ? "口" : "股"} × ${p.currency} ${p.last_price}${chg !== undefined ? ` (<span style="color:${chg >= 0 ? "var(--emerald)" : "var(--rose)"};">${chg >= 0 ? "+" : ""}${chg}%</span>)` : ""}</div>
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  <div style="font-weight:800;font-size:13.5px;color:${twd < 0 ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(twd)}</div>
                  <div class="small-muted">${p.currency !== "TWD" ? `${p.currency} ${CV.fmt(nat)}` : (p.market === "FUTURES" ? "浮動損益" : "")}</div>
                </div>
                <button type="button" class="del-btn" data-ep-edit="${p.id}">✏️</button>
              </div>`;
          }).join("") : `<div class="small-muted" style="text-align:center;padding:16px;">尚無持股資料。請至「💳 帳單卡 → 卡夾設定」點「📥 匯入個人財務總表歷史」或新增持股！</div>`}
        </div>`;
    } else if (assetsSub === "accounts") {
      const assetList = W.accounts.filter(a => !DEBT_TYPES.has(a.acct_type));
      const debtList = W.accounts.filter(a => DEBT_TYPES.has(a.acct_type));
      const renderAcctRow = a => {
        const twd = Number(a.balance || 0) * fxRate(a.currency);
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
        return `
          <div class="pos-row">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;font-size:13.5px;">${ACCT_TYPES[a.acct_type] ? ACCT_TYPES[a.acct_type].slice(0,2) + " " : ""}${CV.esc(a.name)}</div>
              <div class="small-muted">${CV.esc(a.institution)}${a.rate > 0 ? `・利率 ${(a.rate * 100).toFixed(2)}%` : ""}${a.currency !== "TWD" ? `・${a.currency} ${CV.fmt(a.balance)}` : ""}</div>
            </div>
            <div style="font-weight:800;font-size:13.5px;color:${DEBT_TYPES.has(a.acct_type) ? "var(--rose)" : "var(--ink)"};">NT$ ${CV.fmt(twd)}</div>
            <button type="button" class="del-btn" data-ea-edit="${a.id}">✏️</button>
          </div>`;
      };
      bodyHtml = `
        <div class="card">
          <div class="sec-title"><span>🏦 現金・定存・儲蓄險・福儲・房產</span><button id="openAddAcctBtn" type="button" class="mini-btn">➕ 新增帳戶</button></div>
          ${assetList.length ? assetList.map(renderAcctRow).join("") : `<div class="small-muted">尚無帳戶資料。</div>`}
        </div>
        <div class="card">
          <div class="sec-title"><span>📉 房貸・信貸・分期負債</span><span class="badge badge-rose">總負債 NT$ ${CV.fmt(t.totalDebt)}</span></div>
          ${debtList.length ? debtList.map(renderAcctRow).join("") : `<div class="small-muted">尚無負債紀錄。</div>`}
          <div class="pos-row">
            <div><div style="font-weight:700;font-size:13.5px;">🧾 ${CV.getUi().ym} 尚欠帳單（自動連動）</div><div class="small-muted">來自「💳 帳單卡 → 月帳單」</div></div>
            <div style="font-weight:800;color:var(--rose);">NT$ ${CV.fmt(t.unpaidBills)}</div>
          </div>
        </div>`;
    } else {
      // Historical transactions + Dividends + RSU + Batch Paste Import
      const q = txSearchQ.trim().toLowerCase();
      const filteredTx = W.transactions.filter(tx => {
        if (txTypeFilter !== "all" && tx.tx_type !== txTypeFilter) return false;
        if (q && !`${tx.symbol} ${tx.name} ${tx.broker} ${tx.tx_date} ${tx.note || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });
      bodyHtml = `
        <div class="card" style="padding:11px 13px;">
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <input id="txSearchInp" class="inp" type="search" value="${CV.esc(txSearchQ)}" placeholder="🔍 搜尋代號/名稱/年份 (例: GOOG, 2330, 2026)" style="flex:1;" />
            <button id="openPasteModalBtn2" type="button" class="primary-btn" style="width:auto;padding:8px 11px;font-size:12px;">📋 貼上匯入</button>
          </div>
          <div class="pill-bar" style="padding-bottom:0;">
            ${[["all", `全部 (${W.transactions.length})`], ...Object.entries(TX_LABELS)].map(([k, v]) => `<button type="button" class="pill sub ${txTypeFilter === k ? "active" : ""}" data-txf="${k}">${v}</button>`).join("")}
          </div>
        </div>
        <div class="card">
          <div class="sec-title"><span>📜 歷史逐筆明細（顯示最新 80 / 共 ${filteredTx.length} 筆）</span></div>
          ${filteredTx.slice(0, 80).map(tx => `
            <div class="pos-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13px;">${TX_LABELS[tx.tx_type] || "📝"} ${CV.esc(tx.name || tx.symbol)} <span class="small-muted">${CV.esc(tx.symbol)}</span></div>
                <div class="small-muted">${CV.esc(tx.tx_date)}${tx.sell_date ? " → " + CV.esc(tx.sell_date) : ""}・${CV.esc(tx.broker)}・${tx.shares} × ${tx.currency} ${tx.price}</div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <div style="font-weight:800;font-size:13px;">${tx.currency} ${CV.fmt(tx.amount)}</div>
                ${tx.realized_pnl ? `<div style="font-size:11px;color:${tx.realized_pnl >= 0 ? "var(--emerald)" : "var(--rose)"};">損益 ${tx.realized_pnl >= 0 ? "+" : ""}${CV.fmt(tx.realized_pnl)}</div>` : ""}
                ${tx.dividend > 0 && tx.tx_type !== "dividend" ? `<div style="font-size:11px;color:var(--gold);">息 ${tx.dividend}</div>` : ""}
              </div>
              <button type="button" class="del-btn" data-tx-del="${tx.id}">✕</button>
            </div>
          `).join("") || `<div class="small-muted" style="text-align:center;padding:14px;">尚無符合的交易或配息紀錄。</div>`}
        </div>`;
    }

    mount.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-tile"><small>💎 總淨資產</small><b style="color:var(--primary);">NT$ ${CV.fmt(t.netWorth)}</b></div>
        <div class="kpi-tile"><small>📈 投資總市值（含保證金）</small><b style="color:var(--emerald);">NT$ ${CV.fmt(t.investTotalTwd)}</b></div>
        <div class="kpi-tile"><small>🏦 現金定存＋福儲</small><b>NT$ ${CV.fmt(t.cashTwd + t.pensionTwd)}</b></div>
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
    if (txS) txS.addEventListener("input", e => { txSearchQ = e.target.value; renderAssets(); });
    mount.querySelectorAll("[data-txf]").forEach(b => b.addEventListener("click", () => { txTypeFilter = b.dataset.txf; renderAssets(); }));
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

  // ---- View 5 Sub-Tab 1: Monthly Credit Card & Loan Bills (#walletBillsPanel) ----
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
            </select>
          </div>
          <div>
            <label class="lbl">幣別</label>
            <select id="wpCcy" class="sel"><option value="USD">USD 美元</option><option value="TWD">TWD 台幣</option></select>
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
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t); // US MM/DD/YYYY (Schwab!)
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
      // TSV / CSV intelligent parser
      const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const sep = lines[0].includes("\t") ? "\t" : ",";
      lines.forEach(line => {
        const cols = line.split(sep).map(c => c.trim().replace(/^"|"$/g, ""));
        if (cols.length < 2) return;
        // Skip header line
        if (/^(index|date|symbol|代號|日期|股名|結算)/i.test(cols[0]) || /除息日|買入日期/.test(line)) return;
        let dt = "", sym = "", sh = 1, pr = 0, amt = 0, name = "";
        // Detect date column automatically
        const dateIdx = cols.findIndex(c => !!parseDateLoose(c));
        if (dateIdx >= 0) dt = parseDateLoose(cols[dateIdx]);
        else dt = CV.localToday();

        if (defType === "dividend") {
          // Supports: [Index?, Symbol, Date, Amount] OR [Date, Symbol, Amount]
          const nonDate = cols.filter((_, i) => i !== dateIdx && !/^\d+(\.0)?$/.test(cols[i]));
          sym = (nonDate[0] || cols[0] || "").trim();
          const nums = cols.filter((_, i) => i !== dateIdx).map(parseNumLoose).filter(n => n > 0);
          amt = nums[nums.length - 1] || 0;
          pr = amt; sh = 1; name = `${sym} 配息`;
        } else {
          // Trade / RSU: find ticker-like token & numbers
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

    // Optional: auto-increment shares in fin_positions
    const updatedPositions = [];
    if (document.getElementById("wpUpdatePos").checked) {
      toInsert.forEach(tx => {
        if (tx.tx_type === "dividend" || !tx.symbol) return;
        const pos = W.positions.find(p => p.symbol.toUpperCase() === tx.symbol.toUpperCase());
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
      // Never overwrite existing real snapshot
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
    document.getElementById("waTitle").textContent = "➕ 新增銀行帳戶／儲蓄險／貸款";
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

  // ---- 1-Click Historical Excel Import (wealth_history_import.json) & Google Sheets Auto-Backup ----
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
          if (!confirm(`即將匯入：\n• 帳戶與房信貸 ${p.accounts.length} 筆\n• 持股與期貨 ${p.positions.length} 筆\n• 歷史交易與配息 ${p.transactions.length} 筆\n• 月損益快照 ${p.monthly_snapshots.length} 個月\n• 歷年帳單 ${p.monthly_bills.length} 筆\n\n確定匯入並同步至 Supabase？`)) return;

          CV.toast("正在匯入歷史資料，請稍候（約 3–5 秒）...");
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
            await batchUpsert("fin_accounts", accounts);
            await batchUpsert("fin_positions", positions);
            await batchUpsert("fin_transactions", transactions);
            await batchUpsert("fin_monthly_snapshots", snapshots, "owner_id,ym");
            await batchUpsert("fin_monthly_bills", bills);
          }
          CV.renderAll();
          CV.toast(`🎉 歷史總表全部匯入完成（共 ${transactions.length + bills.length + snapshots.length} 筆）✓`);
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
  // Initial paint (in case boot finished before wealth.js loaded)
  window.__WEALTH.renderAll();
  if (CV.isCloud()) window.__WEALTH.cloudLoad().then(() => window.__WEALTH.renderAll());
})();
