'use strict';

// ===== 状態 =====
const LS = { api: 'kakeibo.api', token: 'kakeibo.token', cache: 'kakeibo.cache' };
const state = {
  data: null,
  month: ym(new Date()),
  view: 'home',
  filter: 'all',
  editing: null,
};

const $ = (id) => document.getElementById(id);
const yen = (n) => (n < 0 ? '−' : '') + '¥' + Math.abs(Math.round(n)).toLocaleString('ja-JP');
const yenShort = (n) => {
  const a = Math.abs(n);
  if (a >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '億';
  if (a >= 1e4) return Math.round(n / 1e4).toLocaleString('ja-JP') + '万';
  return Math.round(n).toLocaleString('ja-JP');
};
function ym(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
function ymLabel(m) { const [y, mo] = m.split('-'); return `${y}年${Number(mo)}月`; }
function shiftMonth(m, k) { const [y, mo] = m.split('-').map(Number); return ym(new Date(y, mo - 1 + k, 1)); }
function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function toast(msg, ms = 2500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// ===== API =====
function conf() { return { url: localStorage.getItem(LS.api) || '', token: localStorage.getItem(LS.token) || '' }; }

async function apiGet() {
  const { url, token } = conf();
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'action=data&token=' + encodeURIComponent(token));
  const json = await res.json();
  if (!json.ok) throw new Error(json.error === 'unauthorized' ? 'トークンが違います' : json.error || '読み込みに失敗しました');
  return json;
}

async function apiPost(body) {
  const { url, token } = conf();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...body, token }),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error === 'unauthorized' ? 'トークンが違います' : json.error || '保存に失敗しました');
  return json;
}

async function load(showToast) {
  const { url, token } = conf();
  if (!url || !token) { switchView('settings'); return; }
  try {
    const data = await apiGet();
    state.data = data;
    localStorage.setItem(LS.cache, JSON.stringify(data));
    render();
    if (showToast) toast('更新しました');
    refreshCrypto();
  } catch (e) {
    toast(e.message || '読み込みに失敗しました', 4000);
  }
}

// ===== 暗号資産：保有数量 × 時価 =====
// 価格は画面側で CoinGecko から取得し、その日の評価額を残高に記録する（1時間に1回まで）。
async function refreshCrypto() {
  const holdings = state.data?.holdings || [];
  if (!holdings.length) return;
  const ids = [...new Set(holdings.map((h) => h.priceId).filter(Boolean))];
  if (!ids.length) return;
  let prices;
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?vs_currencies=jpy&ids=' + encodeURIComponent(ids.join(',')));
    if (!res.ok) return;
    prices = await res.json();
  } catch (e) { return; }

  const d = today();
  const totals = {};
  state.crypto = [];
  for (const h of holdings) {
    const p = prices[h.priceId]?.jpy;
    if (!p) continue;
    const v = Math.round(h.qty * p);
    state.crypto.push({ ...h, price: p, value: v });
    const t = (totals[h.account] ??= { kind: h.kind, amount: 0, memo: [] });
    t.amount += v;
    t.memo.push(`${h.symbol} ${h.qty}（${v.toLocaleString('ja-JP')}円）`);
  }
  for (const [account, t] of Object.entries(totals)) {
    const bal = state.data.balances;
    const entry = { date: d, account, kind: t.kind, amount: t.amount };
    const i = bal.findIndex((b) => b.date === d && b.account === account);
    if (i >= 0) bal[i] = entry; else bal.push(entry);
    const key = 'kakeibo.balpost.' + account;
    const last = Number(localStorage.getItem(key) || 0);
    if (Date.now() - last > 3600 * 1000) {
      try {
        await apiPost({ action: 'upsertBalance', date: d, account, kind: t.kind, amount: t.amount, memo: '自動: ' + t.memo.join(', ') });
        localStorage.setItem(key, String(Date.now()));
      } catch (e) { /* 次回また試す */ }
    }
  }
  render();
}

// ===== 集計 =====
function txOfMonth(m) {
  return (state.data?.transactions || []).filter((t) => t.date.startsWith(m));
}
function summarize(list) {
  let income = 0, expense = 0;
  const byCat = {};
  for (const t of list) {
    if (t.type === '収入') income += t.amount;
    else if (t.type === '支出') {
      expense += t.amount;
      byCat[t.category] = (byCat[t.category] || 0) + t.amount;
    }
  }
  return { income, expense, net: income - expense, byCat };
}
function monthsRange() {
  const cur = ym(new Date());
  const list = state.data?.transactions || [];
  let first = list.length ? list[list.length - 1].date.slice(0, 7) : cur;
  for (const b of state.data?.balances || []) if (b.date.slice(0, 7) < first) first = b.date.slice(0, 7);
  return { first, last: cur };
}

// ===== 描画 =====
function render() {
  if (!state.data) return;
  const { first, last } = monthsRange();
  if (state.month < first) state.month = first;
  if (state.month > last) state.month = last;
  $('monthLabel').textContent = state.view === 'settings' ? '設定' : state.view === 'assets' ? '資産' : ymLabel(state.month);
  const monthNav = state.view === 'home' || state.view === 'tx';
  $('prevMonth').style.visibility = monthNav ? 'visible' : 'hidden';
  $('nextMonth').style.visibility = monthNav ? 'visible' : 'hidden';
  $('prevMonth').disabled = state.month <= first;
  $('nextMonth').disabled = state.month >= last;
  $('fab').hidden = !(state.view === 'home' || state.view === 'tx');

  if (state.view === 'home') renderHome();
  if (state.view === 'tx') renderTx();
  if (state.view === 'assets') renderAssets();
  if (state.data.generatedAt) {
    $('lastUpdated').textContent = '最終更新: ' + new Date(state.data.generatedAt).toLocaleString('ja-JP');
  }
}

function renderHome() {
  const s = summarize(txOfMonth(state.month));
  $('sumIncome').textContent = yen(s.income);
  $('sumExpense').textContent = yen(s.expense);
  const net = $('sumNet');
  net.textContent = (s.net > 0 ? '+' : '') + yen(s.net);
  net.className = 'tile-value big ' + (s.net > 0 ? 'pos' : s.net < 0 ? 'neg' : '');
  const prev = summarize(txOfMonth(shiftMonth(state.month, -1)));
  const diff = s.expense - prev.expense;
  $('sumNetSub').textContent = prev.expense ? `支出は先月より ${diff >= 0 ? yen(diff) + ' 多い' : yen(-diff) + ' 少ない'}` : '';

  // カテゴリ別
  const cats = Object.entries(s.byCat).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const max = cats.length ? cats[0][1] : 0;
  const box = $('catBars');
  if (!cats.length) { box.innerHTML = '<div class="empty">この月の支出はまだありません</div>'; }
  else {
    box.innerHTML = cats.map(([c, v]) => `
      <button class="catbar" data-cat="${esc(c)}">
        <span class="name">${esc(c)}</span>
        <span class="track"><span class="fill" style="width:${(v / max * 100).toFixed(1)}%"></span></span>
        <span class="val">${yen(v)}<span class="pct">${Math.round(v / s.expense * 100)}%</span></span>
      </button>`).join('');
    box.querySelectorAll('.catbar').forEach((b) => b.addEventListener('click', () => {
      state.filter = 'cat:' + b.dataset.cat;
      switchView('tx');
    }));
  }

  renderTrend();
}

function renderTrend() {
  const cur = ym(new Date());
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(shiftMonth(cur, -i));
  const rows = months.map((m) => ({ m, ...summarize(txOfMonth(m)) }));
  const max = Math.max(1, ...rows.map((r) => Math.max(r.income, r.expense)));
  const W = 340, H = 190, L = 34, R = 4, T = 8, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const gw = pw / months.length;
  const bw = Math.min(10, (gw - 6) / 2);
  const nm = niceMax(max);
  const y = (v) => T + ph - (Math.max(0, v) / nm) * ph;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="月ごとの収入と支出">`;
  for (let i = 0; i <= 4; i++) {
    const v = nm * i / 4, yy = y(v);
    svg += `<line class="${i === 0 ? 'baseline' : 'gridline'}" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="axis" x="${L - 4}" y="${yy + 4}" text-anchor="end">${yenShort(v)}</text>`;
  }
  rows.forEach((r, i) => {
    const gx = L + i * gw;
    const cx = gx + gw / 2;
    if (r.m === state.month) svg += `<rect class="hl" x="${gx + 1}" y="${T}" width="${gw - 2}" height="${ph}" rx="4"/>`;
    svg += barPath('bar-income', cx - bw - 1, y(r.income), bw, T + ph - y(r.income));
    svg += barPath('bar-expense', cx + 1, y(r.expense), bw, T + ph - y(r.expense));
    const label = Number(r.m.slice(5));
    if (i % 2 === months.length % 2 || r.m === state.month) {
      svg += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${label}月</text>`;
    }
    svg += `<rect class="hit" data-i="${i}" x="${gx}" y="${T}" width="${gw}" height="${ph + B}"/>`;
  });
  svg += '</svg>';
  const wrap = $('trendChart');
  wrap.innerHTML = svg;
  wrap.querySelectorAll('.hit').forEach((h) => {
    const r = rows[Number(h.dataset.i)];
    const html = `<b>${ymLabel(r.m)}</b>収入 ${yen(r.income)}<br>支出 ${yen(r.expense)}<br>収支 ${(r.net > 0 ? '+' : '') + yen(r.net)}`;
    bindTip(h, html, () => { state.month = r.m; render(); });
  });
  $('trendTable').innerHTML = '<table><tr><th>月</th><th>収入</th><th>支出</th><th>収支</th></tr>' +
    rows.map((r) => `<tr><td>${ymLabel(r.m)}</td><td>${yen(r.income)}</td><td>${yen(r.expense)}</td><td>${yen(r.net)}</td></tr>`).join('') + '</table>';
}

// 目盛りがきりのよい数になる上限（4分割）
function niceMax(v) {
  const raw = v / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= raw) return k * p * 4;
  return 40 * p;
}

// 上の角だけ丸めた棒（下端は基線に揃える）
function barPath(cls, x, y, w, h) {
  if (h <= 0.5) return '';
  const r = Math.min(4, w / 2, h);
  return `<path class="${cls}" d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z"/>`;
}

// ツールチップ（マウスはホバー、タッチはタップ）
function bindTip(el, html, onTap) {
  const tip = $('tooltip');
  const show = (ev) => {
    tip.innerHTML = html;
    tip.hidden = false;
    const x = ev.clientX ?? (ev.touches && ev.touches[0].clientX);
    const yv = ev.clientY ?? (ev.touches && ev.touches[0].clientY);
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2)) + 'px';
    tip.style.top = Math.max(8, yv - h - 14) + 'px';
  };
  el.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') show(ev); });
  el.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') tip.hidden = true; });
  el.addEventListener('click', (ev) => {
    if (onTap) onTap();
    show(ev);
    clearTimeout(bindTip._t);
    bindTip._t = setTimeout(() => { tip.hidden = true; }, 2500);
  });
}

function filterOptions() {
  const cats = state.data.categories;
  const opts = [['all', 'すべて（振替を除く）'], ['expense', '支出だけ'], ['income', '収入だけ'], ['transfer', '振替だけ'], ['excluded', '除外したもの']];
  for (const c of [...cats.expense, ...cats.income]) opts.push(['cat:' + c, 'カテゴリ: ' + c]);
  return opts;
}

function renderTx() {
  const sel = $('txFilter');
  sel.innerHTML = filterOptions().map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = state.filter;
  const f = state.filter;
  const list = txOfMonth(state.month).filter((t) => {
    if (f === 'all') return t.type === '収入' || t.type === '支出';
    if (f === 'expense') return t.type === '支出';
    if (f === 'income') return t.type === '収入';
    if (f === 'transfer') return t.type === '振替';
    if (f === 'excluded') return t.type === '除外';
    if (f.startsWith('cat:')) return t.category === f.slice(4) && t.type !== '除外';
    return true;
  });
  const box = $('txList');
  if (!list.length) { box.innerHTML = '<div class="empty">取引はありません</div>'; return; }
  const groups = {};
  for (const t of list) (groups[t.date] = groups[t.date] || []).push(t);
  const wd = ['日', '月', '火', '水', '木', '金', '土'];
  box.innerHTML = Object.keys(groups).sort().reverse().map((d) => {
    const items = groups[d];
    const dt = new Date(d + 'T00:00:00');
    const daySum = items.filter((t) => t.type === '支出').reduce((a, t) => a + t.amount, 0);
    return `<div class="daygroup">
      <div class="dayhead"><span>${dt.getMonth() + 1}月${dt.getDate()}日（${wd[dt.getDay()]}）</span><span>${daySum ? '支出 ' + yen(daySum) : ''}</span></div>
      <div class="txrows">${items.map(txRow).join('')}</div>
    </div>`;
  }).join('');
  box.querySelectorAll('.txrow').forEach((b) => b.addEventListener('click', () => openTx(b.dataset.id)));
}

function txRow(t) {
  const cls = t.type === '収入' ? 'income' : t.type === '振替' ? 'transfer' : t.type === '除外' ? 'excluded' : '';
  const sign = t.type === '収入' ? '+' : '';
  return `<button class="txrow ${cls}" data-id="${esc(t.id)}">
    <span class="desc">${esc(t.desc || '（内容なし）')}</span>
    <span class="amt">${sign}${yen(t.amount)}</span>
    <span class="meta"><span class="chip">${esc(t.category)}</span>${esc(t.method)}${t.time && t.time !== '00:00' ? ' ・ ' + esc(t.time) : ''}</span>
  </button>`;
}

function categoryOptions(selected) {
  const c = state.data.categories;
  const group = (label, list) => `<optgroup label="${label}">${list.map((x) => `<option${x === selected ? ' selected' : ''}>${esc(x)}</option>`).join('')}</optgroup>`;
  return group('支出', c.expense) + group('収入', c.income) + group('振替（集計しない）', c.transfer);
}

function openTx(id) {
  const t = state.data.transactions.find((x) => x.id === id);
  if (!t) return;
  state.editing = t;
  $('txDialogTitle').textContent = '取引';
  $('txInfo').hidden = false;
  $('txInfo').innerHTML = `<div class="amt">${yen(t.amount)}</div><div>${esc(t.desc)}</div>
    <div class="sub">${esc(t.date)} ${esc(t.time || '')} ・ ${esc(t.method)} ・ ${esc(t.source)}${t.memo ? ' ・ ' + esc(t.memo) : ''}</div>`;
  $('txNewFields').hidden = true;
  $('txNewFields').querySelectorAll('input').forEach((i) => { i.required = false; });
  $('txCategory').innerHTML = categoryOptions(t.category);
  $('ruleRow').hidden = !t.desc || t.source === '手入力';
  $('txDelete').hidden = t.type === '除外';
  $('txDelete').textContent = t.source === '手入力' ? '削除' : '除外';
  $('txDialog').showModal();
}

function openNewTx() {
  state.editing = null;
  $('txDialogTitle').textContent = '取引を追加';
  $('txInfo').hidden = true;
  $('txNewFields').hidden = false;
  const form = $('txForm');
  form.reset();
  form.date.value = today();
  $('txNewFields').querySelectorAll('input[name=date],input[name=amount]').forEach((i) => { i.required = true; });
  $('txCategory').innerHTML = categoryOptions('食費');
  $('ruleRow').hidden = true;
  $('txDelete').hidden = true;
  $('txDialog').showModal();
}

async function saveTx(ev) {
  ev.preventDefault();
  const form = $('txForm');
  const category = form.category.value;
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    if (state.editing) {
      const t = state.editing;
      await apiPost({ action: 'setCategory', id: t.id, category });
      if (form.rule.checked && !$('ruleRow').hidden) await apiPost({ action: 'addRule', keyword: t.desc, category });
    } else {
      await apiPost({ action: 'addTx', date: form.date.value, amount: Number(form.amount.value), desc: form.desc.value, category });
    }
    $('txDialog').close();
    toast('保存しました');
    await load();
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    submit.disabled = false;
  }
}

async function deleteTx() {
  const t = state.editing;
  if (!t) return;
  const btn = $('txDelete');
  btn.disabled = true;
  try {
    await apiPost({ action: 'deleteTx', id: t.id });
    $('txDialog').close();
    toast(t.source === '手入力' ? '削除しました' : '集計から外しました');
    await load();
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    btn.disabled = false;
  }
}

// ----- 資産 -----
function assetSeries() {
  const bal = (state.data?.balances || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!bal.length) return { months: [], totals: [], latest: [] };
  const first = bal[0].date.slice(0, 7);
  const cur = ym(new Date());
  const months = [];
  for (let m = first; m <= cur; m = shiftMonth(m, 1)) months.push(m);
  const totals = months.map((m) => {
    const end = m + '-31';
    const last = {};
    for (const b of bal) if (b.date <= end) last[b.account] = b.amount;
    return Object.values(last).reduce((a, v) => a + v, 0);
  });
  const latestMap = {};
  for (const b of bal) latestMap[b.account] = b;
  const latest = Object.values(latestMap).sort((a, b) => b.amount - a.amount);
  return { months, totals, latest };
}

function renderAssets() {
  const { months, totals, latest } = assetSeries();
  const total = latest.reduce((a, b) => a + b.amount, 0);
  $('assetTotal').textContent = latest.length ? yen(total) : '-';
  if (totals.length >= 2) {
    const d = totals[totals.length - 1] - totals[totals.length - 2];
    $('assetSub').textContent = `先月末から ${d >= 0 ? '+' : ''}${yen(d)}`;
  } else {
    $('assetSub').textContent = latest.length ? '' : '「残高を記録」から口座ごとの残高を入れてください';
  }

  $('assetList').innerHTML = latest.length ? latest.map((b) => `
    <div class="assetrow"><div>${esc(b.account)}<div class="sub">${esc(b.kind)} ・ ${esc(b.date)}時点</div></div>
    <div class="v">${yen(b.amount)}</div></div>`).join('') : '<div class="empty">まだ記録がありません</div>';
  $('accountList').innerHTML = latest.map((b) => `<option value="${esc(b.account)}">`).join('');
  const cr = (state.crypto || []).slice().sort((a, b) => b.value - a.value);
  $('cryptoCard').hidden = !cr.length;
  $('cryptoList').innerHTML = cr.map((c) => `
    <div class="assetrow"><div>${esc(c.symbol)}<div class="sub">${esc(String(c.qty))} ・ 1${esc(c.symbol)} = ${yen(c.price)}</div></div>
    <div class="v">${yen(c.value)}</div></div>`).join('');

  const wrap = $('assetChart');
  if (months.length < 2) {
    wrap.innerHTML = '<div class="empty">2か月分以上の記録がたまるとグラフが出ます</div>';
  } else {
    const W = 340, H = 180, L = 40, R = 8, T = 10, B = 22;
    const pw = W - L - R, ph = H - T - B;
    const minV = Math.min(0, ...totals), nm = niceMax(Math.max(1, ...totals));
    const x = (i) => L + (months.length === 1 ? pw / 2 : (i / (months.length - 1)) * pw);
    const y = (v) => T + ph - ((v - minV) / (nm - minV)) * ph;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="資産の推移">`;
    for (let i = 0; i <= 4; i++) {
      const v = minV + (nm - minV) * i / 4, yy = y(v);
      svg += `<line class="${i === 0 ? 'baseline' : 'gridline'}" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`;
      svg += `<text class="axis" x="${L - 4}" y="${yy + 4}" text-anchor="end">${yenShort(v)}</text>`;
    }
    const step = Math.ceil(months.length / 6);
    months.forEach((m, i) => {
      if (i % step === 0 || i === months.length - 1) {
        svg += `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${m.slice(2, 4)}/${Number(m.slice(5))}</text>`;
      }
    });
    svg += `<path class="line" d="${totals.map((v, i) => (i ? 'L' : 'M') + x(i) + ',' + y(v)).join(' ')}"/>`;
    const li = totals.length - 1;
    svg += `<circle class="dot" cx="${x(li)}" cy="${y(totals[li])}" r="4"/>`;
    const seg = pw / Math.max(1, months.length - 1);
    months.forEach((m, i) => {
      svg += `<rect class="hit" data-i="${i}" x="${x(i) - seg / 2}" y="${T}" width="${seg}" height="${ph}"/>`;
    });
    svg += '</svg>';
    wrap.innerHTML = svg;
    wrap.querySelectorAll('.hit').forEach((h) => {
      const i = Number(h.dataset.i);
      bindTip(h, `<b>${ymLabel(months[i])}末</b>${yen(totals[i])}`);
    });
  }
  $('assetTable').innerHTML = '<table><tr><th>月末</th><th>資産合計</th></tr>' +
    months.map((m, i) => `<tr><td>${ymLabel(m)}</td><td>${yen(totals[i])}</td></tr>`).join('') + '</table>';
}

function openBalance() {
  const form = $('balForm');
  form.reset();
  form.date.value = today();
  $('balKind').innerHTML = (state.data?.balanceKinds || ['銀行', '証券', 'その他']).map((k) => `<option>${esc(k)}</option>`).join('');
  $('balDialog').showModal();
}

async function saveBalance(ev) {
  ev.preventDefault();
  const form = $('balForm');
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    await apiPost({ action: 'addBalance', date: form.date.value, account: form.account.value.trim(), kind: form.kind.value, amount: Number(form.amount.value) });
    $('balDialog').close();
    toast('記録しました');
    await load();
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    submit.disabled = false;
  }
}

// ===== 画面切り替え =====
function switchView(v) {
  state.view = v;
  document.querySelectorAll('.view').forEach((s) => { s.hidden = s.id !== 'view-' + v; });
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $('tooltip').hidden = true;
  if (v === 'settings') {
    const c = conf();
    $('apiUrl').value = c.url;
    $('apiToken').value = c.token;
    $('monthLabel').textContent = '設定';
    $('prevMonth').style.visibility = 'hidden';
    $('nextMonth').style.visibility = 'hidden';
    $('fab').hidden = true;
  }
  render();
  window.scrollTo(0, 0);
}

// QR コードのリンク（#u=...&t=...）から接続情報を受け取る
function takeSetupFromHash() {
  if (!location.hash.includes('t=')) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  const url = p.get('u') || '', token = p.get('t') || '';
  history.replaceState(null, '', location.pathname + location.search);
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) || !token) {
    toast('リンクの形が違います。もう一度 QR コードを読み取ってください', 4000);
    return false;
  }
  localStorage.setItem(LS.api, url);
  localStorage.setItem(LS.token, token);
  localStorage.removeItem(LS.cache);
  toast('接続しました');
  return true;
}

// ===== 起動 =====
function init() {
  takeSetupFromHash();
  // 手入力の途中でほかのアプリに切り替えても消えないよう、入力のたびに保存
  $('apiUrl').addEventListener('input', (e) => localStorage.setItem(LS.api, e.target.value.trim()));
  $('apiToken').addEventListener('input', (e) => localStorage.setItem(LS.token, e.target.value.trim()));

  document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  $('prevMonth').addEventListener('click', () => { state.month = shiftMonth(state.month, -1); render(); });
  $('nextMonth').addEventListener('click', () => { state.month = shiftMonth(state.month, 1); render(); });
  $('txFilter').addEventListener('change', (e) => { state.filter = e.target.value; renderTx(); });
  $('fab').addEventListener('click', openNewTx);
  $('txForm').addEventListener('submit', saveTx);
  $('txCancel').addEventListener('click', () => $('txDialog').close());
  $('txDelete').addEventListener('click', deleteTx);
  $('addBalanceBtn').addEventListener('click', openBalance);
  $('balForm').addEventListener('submit', saveBalance);
  $('balCancel').addEventListener('click', () => $('balDialog').close());
  document.addEventListener('click', (e) => { if (!e.target.closest('.hit')) $('tooltip').hidden = true; });

  $('saveSettings').addEventListener('click', async () => {
    const url = $('apiUrl').value.trim();
    const token = $('apiToken').value.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { toast('URL は https://script.google.com/macros/s/…/exec の形で入れてください', 4000); return; }
    if (!token) { toast('トークンを入れてください'); return; }
    localStorage.setItem(LS.api, url);
    localStorage.setItem(LS.token, token);
    await load(true);
    if (state.data) switchView('home');
  });
  $('reload').addEventListener('click', () => load(true));
  $('runImport').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    toast('取り込み中…', 60000);
    try {
      const r = await apiPost({ action: 'import' });
      const res = r.result || {};
      toast(res.skipped ? 'ほかの取り込みが動いています。少し待ってください' : `メール ${res.mail || 0} 件、CSV ${res.csv || 0} 件を取り込みました`, 4000);
      await load();
    } catch (err) {
      toast(err.message, 4000);
    } finally {
      btn.disabled = false;
    }
  });
  $('forget').addEventListener('click', () => {
    localStorage.removeItem(LS.api);
    localStorage.removeItem(LS.token);
    localStorage.removeItem(LS.cache);
    state.data = null;
    $('apiUrl').value = '';
    $('apiToken').value = '';
    toast('この端末から消しました');
  });

  const cached = localStorage.getItem(LS.cache);
  if (cached) { try { state.data = JSON.parse(cached); } catch (e) { /* 無視 */ } }
  switchView(conf().url && conf().token ? 'home' : 'settings');
  load();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
}

init();
