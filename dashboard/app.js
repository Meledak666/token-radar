// Token Launch Radar dashboard. Reads window.RADAR (written by main.ts as
// /output/data.js). Static, offline, no network: no fetches, no external
// assets, system fonts only. Supports ?detail=<slug> and ?chain=<name> so
// screenshots can open the detail and filtered views directly.
(function () {
  var DATA = window.RADAR || null;
  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtMoney(n) {
    if (n == null || !isFinite(n)) return '–';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }

  function fmtInt(n) {
    if (n == null || !isFinite(n)) return '–';
    return Math.round(n).toLocaleString('en-US');
  }

  function fmtPct(n) {
    if (n == null || !isFinite(n)) return '–';
    var s = (n > 0 ? '+' : '') + n.toFixed(1) + '%';
    return s;
  }

  var PALETTE = ['#38BDF8', '#10B981', '#F59E0B', '#A78BFA', '#F472B6', '#34D399', '#FBBF24', '#60A5FA', '#F87171', '#2DD4BF'];
  function chainColor(chain) {
    var h = 0;
    for (var i = 0; i < chain.length; i++) h = (h * 31 + chain.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  function chainPills(chains) {
    return (chains || []).slice(0, 3).map(function (c) {
      return '<span class="pill" style="background:' + chainColor(c) + '">' + esc(c) + '</span>';
    }).join('') + ((chains || []).length > 3 ? '<span class="sub">+' + ((chains || []).length - 3) + '</span>' : '');
  }

  if (!DATA) {
    $('count').textContent = 'No radar data loaded.';
    return;
  }

  // Watchlist membership travels with the rows (set by main.ts).
  var WL = {};
  (DATA.rows || []).forEach(function (r) { if (r.watchlist) WL[r.slug] = true; });

  // KPIs
  $('kpi-tracked').textContent = fmtInt(DATA.totals.tracked);
  $('kpi-tvl').textContent = fmtMoney(DATA.totals.combined_tvl_usd);
  $('kpi-implied').textContent = fmtMoney(DATA.totals.total_implied_usd);
  $('kpi-sector').textContent = DATA.totals.top_category || '–';

  // Methodology (same formula as lib/model.ts)
  $('method-text').textContent =
    'Implied launch value = TVL × category multiple × growth × maturity × chain. ' +
    'Category multiple = median MCAP/TVL of listed protocols in the same category (128 listed peers in this snapshot; MCAP is circulating market cap as reported by DefiLlama, not fully diluted valuation). ' +
    'Categories with fewer than 5 listed peers use the global median 0.21. ' +
    'Growth = 1 + clamped 7-day change (−60% to +120%) × 0.20, capped at 0.90–1.20. ' +
    'Maturity = 0.60 + min(age, 1095 days) / 1095 × 0.40 (unknown age = 365 days). ' +
    'Chain = +2% per extra chain, max +10%. ' +
    'Alpha Score 0–100 = percentile mix: 50% implied value, 20% growth, 15% age, 15% chain count.';

  var multBody = $('multiples-body');
  var mults = (DATA.model && DATA.model.multiples) || {};
  Object.keys(mults).sort().forEach(function (cat) {
    var tr = document.createElement('tr');
    tr.innerHTML = '<td>' + esc(cat) + '</td><td class="mono">' + mults[cat].toFixed(2) + '×</td><td class="sub">median of listed peers</td>';
    multBody.appendChild(tr);
  });
  var trf = document.createElement('tr');
  trf.innerHTML = '<td>All other categories</td><td class="mono">' + (DATA.model.fallback_multiple || 0.21).toFixed(2) + '×</td><td class="sub">global median (fewer than 5 listed peers)</td>';
  multBody.appendChild(trf);

  // Filters
  var chainSel = $('chain');
  var catSel = $('category');
  var chainsSeen = {};
  var catsSeen = {};
  DATA.rows.forEach(function (r) {
    (r.chains || []).forEach(function (c) { chainsSeen[c] = true; });
    if (r.category) catsSeen[r.category] = true;
  });
  function fillSelect(sel, values, label) {
    sel.innerHTML = '<option value="">' + esc(label) + '</option>' +
      values.sort().map(function (v) { return '<option>' + esc(v) + '</option>'; }).join('');
  }
  fillSelect(chainSel, Object.keys(chainsSeen), 'Chain: All');
  fillSelect(catSel, Object.keys(catsSeen), 'Category: All');

  var params = new URLSearchParams(window.location.search);
  var detailSlug = params.get('detail');
  var chainParam = params.get('chain');
  if (chainParam) chainSel.value = chainParam;

  var state = { q: '', chain: chainSel.value || '', category: '', effort: '', wlOnly: false, sort: 'implied', tab: 'board' };

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.chain && (r.chains || []).indexOf(state.chain) === -1) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.effort && r.effort !== state.effort) return false;
      if (state.wlOnly && !WL[r.slug]) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    var by = {
      implied: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      growth: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      alpha: function (a, b) { return b.alpha_score - a.alpha_score; },
    }[state.sort] || function (a, b) { return a.rank - b.rank; };
    return rows.slice().sort(by);
  }

  function pctClass(n) { return n == null ? '' : (n >= 0 ? 'pos' : 'neg'); }

  function renderBoard() {
    var rows = visibleRows();
    var body = $('board-body');
    body.innerHTML = rows.map(function (r) {
      return '<tr>' +
        '<td class="rank">#' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span>' +
        (WL[r.slug] ? '<span class="wl">WATCHLIST</span>' : '') +
        '<br><span class="sub">' + esc(r.category || 'Unknown') + ' · ' + esc(r.slug) + '</span></td>' +
        '<td>' + chainPills(r.chains) + '</td>' +
        '<td class="num">' + fmtMoney(r.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num"><strong>' + fmtMoney(r.implied_value_usd) + '</strong></td>' +
        '<td><span class="bar"><i style="width:' + r.alpha_score + '%"></i></span><span class="alpha-num">' + r.alpha_score + '</span></td>' +
        '<td><button class="btn" data-slug="' + esc(r.slug) + '">Detail</button></td>' +
        '</tr>';
    }).join('');
    $('count').textContent = 'Showing ' + rows.length + ' of ' + DATA.rows.length + ' pre-token protocols' +
      (state.chain ? ' on ' + state.chain : '') + ' · model ' + esc(DATA.model_version) +
      ' · snapshot ' + esc(DATA.as_of);
  }

  function renderLive() {
    var body = $('live-body');
    body.innerHTML = (DATA.live || []).map(function (r) {
      return '<tr>' +
        '<td><span class="name">' + esc(r.name) + '</span><br><span class="sub">' + esc(r.category || 'Unknown') + ' · ' + esc(r.slug) + '</span></td>' +
        '<td>' + chainPills(r.chains) + '</td>' +
        '<td class="num">' + fmtMoney(r.tvl_usd) + '</td>' +
        '<td class="num"><strong>' + fmtMoney(r.mcap_usd) + '</strong></td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + fmtPct(r.change_7d) + '</td>' +
        '</tr>';
    }).join('');
  }

  // Recompute implied value from the snapshot numbers, exactly as the model does.
  function impliedOf(r) {
    var m = DATA.model;
    var growthPct = Math.max(m.growth_floor, Math.min(m.growth_cap, r.change_7d == null ? 0 : r.change_7d));
    var growthMult = Math.max(m.growth_mult_floor, Math.min(m.growth_mult_cap, 1 + (growthPct / 100) * m.growth_weight));
    var age = r.age_days == null ? m.unknown_age_days : r.age_days;
    var maturityMult = m.maturity_floor + (Math.min(age, m.maturity_days) / m.maturity_days) * m.maturity_range;
    var extra = Math.max((r.chains || []).length - 1, 0);
    var chainMult = 1 + Math.min(extra * m.chain_bonus_each, m.chain_bonus_max);
    var implied = Math.max(1, Math.round(r.tvl_usd * r.multiple * growthMult * maturityMult * chainMult));
    return { implied: implied, growthPct: growthPct, growthMult: growthMult, maturityMult: maturityMult, chainMult: chainMult, age: r.age_days };
  }

  function openDetail(slug) {
    var r = null;
    DATA.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) return;
    var v = impliedOf(r);
    var match = v.implied === r.implied_value_usd;
    var steps = (r.farm_steps || []).map(function (s, i) {
      return '<li><input type="checkbox" id="step-' + i + '"><label for="step-' + i + '"><span>' + esc(s) + '</span></label></li>';
    }).join('');
    var isFallback = !(r.category && DATA.model && DATA.model.multiples && Object.prototype.hasOwnProperty.call(DATA.model.multiples, r.category));
    var multNote = isFallback
      ? 'The multiple is the global median MCAP/TVL of listed peers (fewer than 5 listed peers in this category).'
      : 'The multiple is the median MCAP/TVL of listed peers in this category.';
    $('detail-body').innerHTML =
      '<h2>' + esc(r.name) + (WL[r.slug] ? ' <span class="wl">WATCHLIST</span>' : '') + '</h2>' +
      '<p class="sub">Rank #' + r.rank + ' · ' + esc(r.category || 'Unknown') + ' · ' + esc(r.slug) + ' · Alpha Score ' + r.alpha_score + '/100</p>' +
      '<div class="kv">' +
      '<div><span>TVL</span><span>' + fmtMoney(r.tvl_usd) + '</span></div>' +
      '<div><span>Category multiple</span><span>' + r.multiple.toFixed(2) + '×</span></div>' +
      '<div><span>7d change</span><span>' + fmtPct(r.change_7d) + '</span></div>' +
      '<div><span>Growth multiplier</span><span>' + v.growthMult.toFixed(3) + '×</span></div>' +
      '<div><span>Age</span><span>' + (r.age_days == null ? 'unknown (365d used)' : fmtInt(r.age_days) + ' days') + '</span></div>' +
      '<div><span>Maturity multiplier</span><span>' + v.maturityMult.toFixed(3) + '×</span></div>' +
      '<div><span>Chains</span><span>' + (r.chains || []).length + ' (' + esc((r.chains || []).slice(0, 3).join(', ')) + ((r.chains || []).length > 3 ? ' +' + ((r.chains || []).length - 3) : '') + ')</span></div>' +
      '<div><span>Chain multiplier</span><span>' + v.chainMult.toFixed(3) + '×</span></div>' +
      '<div><span>Implied launch value</span><span>' + fmtMoney(r.implied_value_usd) + '</span></div>' +
      '<div><span>Recomputed in page</span><span class="' + (match ? 'match' : 'mismatch') + '">' + fmtMoney(v.implied) + (match ? ' — matches board' : ' — MISMATCH') + '</span></div>' +
      '<div><span>Capital needed</span><span>' + esc(r.capital || '') + '</span></div>' +
      '<div><span>Effort</span><span>' + esc(r.effort || '') + ' · ' + esc(r.catalyst || '') + '</span></div>' +
      '</div>' +
      '<h3>Farm plan — 6 steps</h3>' +
      '<ul class="steps">' + steps + '</ul>' +
      '<p class="fine">Implied value = TVL × ' + r.multiple.toFixed(2) + ' × ' + v.growthMult.toFixed(3) + ' × ' + v.maturityMult.toFixed(3) + ' × ' + v.chainMult.toFixed(3) + ' = ' + fmtMoney(v.implied) + '. ' + multNote + '</p>';
    $('detail').hidden = false;
    var boxes = $('detail-body').querySelectorAll('input[type=checkbox]');
    boxes.forEach(function (box) {
      box.addEventListener('change', function () {
        var label = box.nextElementSibling;
        if (label) label.classList.toggle('done', box.checked);
      });
    });
  }

  function closeDetail() { $('detail').hidden = true; }

  // Events
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  chainSel.addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  catSel.addEventListener('change', function (e) { state.category = e.target.value; renderBoard(); });
  $('effort').addEventListener('change', function (e) { state.effort = e.target.value; renderBoard(); });
  $('watchlist-only').addEventListener('change', function (e) { state.wlOnly = e.target.checked; renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
  $('board-body').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-slug]');
    if (b) openDetail(b.getAttribute('data-slug'));
  });
  $('detail-close').addEventListener('click', closeDetail);
  $('detail').addEventListener('click', function (e) { if (e.target === $('detail')) closeDetail(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  function setTab(tab) {
    state.tab = tab;
    $('tab-board').classList.toggle('active', tab === 'board');
    $('tab-live').classList.toggle('active', tab === 'live');
    $('board-wrap').hidden = tab !== 'board';
    $('live-wrap').hidden = tab !== 'live';
    if (tab === 'live') renderLive();
  }
  $('tab-board').addEventListener('click', function () { setTab('board'); });
  $('tab-live').addEventListener('click', function () { setTab('live'); });

  renderBoard();
  if (detailSlug) openDetail(detailSlug);
})();
