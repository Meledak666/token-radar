'use strict';
// Token Launch Radar dashboard (radar-3). Reads window.RADAR from ../data.js,
// which main.ts writes from the same board as board.json, so the page, the
// screenshots and the ranked board always agree. No network, no framework.
const DATA = window.RADAR;
if (!DATA) { document.getElementById('count').textContent = 'data.js missing — run main.ts first.'; }
else {
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function usd(n) {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n).toLocaleString('en-US');
}
const pct = (n) => n === null || n === undefined ? '—' :
  `<span class="${n >= 0 ? 'up' : 'down'}">${n >= 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
const state = { q: '', category: '', chain: '', effort: '', watchlist: false,
  sort: 'rank', tab: 'board' };
const rows = DATA.rows, cal = DATA.calibration, val = DATA.validation;

$('kpis').innerHTML = [
  ['PRE-TOKEN TRACKED', rows.length, `${DATA.totals.watchlist_covered}/${DATA.watchlist_size} watchlist covered`],
  ['COMBINED TVL', usd(DATA.totals.combined_tvl_usd), 'across the ranked board'],
  ['TOTAL IMPLIED VALUE', usd(DATA.totals.total_implied_usd), 'sum of point estimates'],
  ['CALIBRATION PEERS', cal.peer_count, `listed protocols · slope ${cal.slope}`],
].map(([l, v, n]) => `<div class="kpi"><span class="kpi-label">${l}</span>` +
  `<span class="kpi-value">${v}</span><span class="kpi-note">${n}</span></div>`).join('');

$('podium').innerHTML = rows.slice(0, 3).map((r, i) =>
  `<article class="pod" data-slug="${esc(r.slug)}">
     <span class="medal">#${r.rank} · ${['HIGHEST IMPLIED VALUE', 'RUNNER-UP', 'THIRD'][i]}</span>
     <h3>${esc(r.name)}${r.watchlist ? '<span class="badge b-watch">WATCHLIST</span>' : ''}</h3>
     <div class="meta">${esc(r.category)} · TVL ${usd(r.tvl_usd)} · readiness ${r.readiness_score}/100</div>
     <div class="value">${usd(r.implied_value_usd)}</div>
     <div class="interval">interval ${usd(r.implied_low_usd)} – ${usd(r.implied_high_usd)} · ${r.effective_multiple}x TVL · ${r.peer_count} peers</div>
   </article>`).join('');

function fillSelect(id, label, values) {
  $(id).innerHTML = `<option value="">${label}: all</option>` +
    values.map((v) => `<option>${esc(v)}</option>`).join('');
}
fillSelect('category', 'Category',
  [...new Set(rows.map((r) => r.category).filter(Boolean))].sort());
fillSelect('chain', 'Chain',
  [...new Set(rows.flatMap((r) => r.chains))].sort());

function visible() {
  const q = state.q.toLowerCase();
  const out = rows.filter((r) =>
    (!q || `${r.name} ${r.slug} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(q)) &&
    (!state.category || r.category === state.category) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.effort || r.farm.effort === state.effort) &&
    (!state.watchlist || r.watchlist));
  const key = { rank: (r) => r.rank, priority: (r) => -r.priority_score,
    readiness: (r) => -r.readiness_score, tvl: (r) => -r.tvl_usd,
    growth: (r) => -(r.change_7d ?? -999) }[state.sort];
  return out.sort((a, b) => key(a) - key(b) || a.rank - b.rank);
}
function renderBoard() {
  const list = visible();
  $('count').textContent =
    `Showing ${list.length} of ${rows.length} pre-token protocols · model ${DATA.model_version} · snapshot ${DATA.as_of} · ranked by implied value`;
  $('board-body').innerHTML = list.slice(0, 60).map((r) => `<tr>
    <td class="rank">#${r.rank}</td>
    <td><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="badge b-watch">WATCHLIST</span>' : ''}
      <span class="badge b-conf-${r.confidence.toLowerCase()}">${r.confidence.toUpperCase()} CONF</span>
      <div class="pmeta">${esc(r.category)} · ${esc(r.slug)}${r.age_days !== null ? ` · ${r.age_days}d without a token` : ''}</div>
      <div>${r.chains.slice(0, 3).map((c) => `<span class="chip">${esc(c)}</span>`).join('')}${r.chains.length > 3 ? `<span class="pmeta">+${r.chains.length - 3}</span>` : ''}</div></td>
    <td class="num">${usd(r.tvl_usd)}<div>${pct(r.change_7d)} <span class="pmeta">7d</span></div></td>
    <td><span class="implied">${usd(r.implied_value_usd)}</span>
      <div class="interval">${usd(r.implied_low_usd)} – ${usd(r.implied_high_usd)} · ${r.effective_multiple}x TVL</div></td>
    <td><span class="bar"><i style="width:${r.readiness_score}%"></i></span><span class="score">${r.readiness_score}</span>
      <div class="pmeta">priority ${r.priority_score}</div></td>
    <td class="farmcell"><b>${usd(r.farm.capital_usd)}</b> · ${r.farm.hold_days}d<br>gas ${usd(r.farm.gas_low_usd)}–${usd(r.farm.gas_high_usd)} · ${r.farm.effort}</td>
    <td><button class="detail-btn" data-slug="${esc(r.slug)}">Detail</button></td></tr>`).join('');
}
function renderLive() {
  $('live-body').innerHTML = DATA.live.map((r) => `<tr>
    <td><span class="pname">${esc(r.name)}</span><div class="pmeta">${esc(r.slug)}</div></td>
    <td>${esc(r.category)}</td><td class="num">${usd(r.tvl_usd)}</td>
    <td class="num"><b>${usd(r.mcap_usd)}</b></td><td class="num">${r.ratio}x</td>
    <td>${pct(r.change_7d)}</td></tr>`).join('');
}
function openDetail(slug) {
  const r = rows.find((x) => x.slug === slug);
  if (!r) return;
  $('detail-body').innerHTML = `
    <h2>#${r.rank} ${esc(r.name)}${r.watchlist ? '<span class="badge b-watch">WATCHLIST</span>' : ''}</h2>
    <div class="pmeta">${esc(r.category)} · ${esc(r.slug)} · records no token in the snapshot · chains: ${r.chains.map(esc).join(', ')}</div>
    <div class="dgrid">
      <div class="dcell"><span>IMPLIED VALUE</span><b>${usd(r.implied_value_usd)}</b><small>${usd(r.implied_low_usd)} – ${usd(r.implied_high_usd)} interval</small></div>
      <div class="dcell"><span>TVL</span><b>${usd(r.tvl_usd)}</b><small>${r.effective_multiple}x effective multiple</small></div>
      <div class="dcell"><span>READINESS</span><b>${r.readiness_score}/100</b><small>priority ${r.priority_score} · ${r.confidence} confidence</small></div>
      <div class="dcell"><span>FARM BUDGET</span><b>${usd(r.farm.capital_usd)}</b><small>${r.farm.hold_days} days · gas ${usd(r.farm.gas_low_usd)}–${usd(r.farm.gas_high_usd)}</small></div>
    </div>
    <h3>Model breakdown</h3>
    <div class="breakdown">
      <div><span>Regression component (70%): exp(${cal.intercept} + ${cal.slope}·ln TVL + category adj.)</span><b>${usd(r.model.regression_value_usd)}</b></div>
      <div><span>Category-median check (30%): flat multiple × TVL — overstates giants, hence the low weight</span><b>${usd(r.model.median_value_usd)}</b></div>
      <div><span>Listed peers in ${esc(r.category)}</span><b>${r.peer_count}</b></div>
      <div><span>Age without a token / 7d growth</span><b>${r.age_days === null ? 'unknown' : r.age_days + ' days'} / ${r.model.growth_pct.toFixed(1)}%</b></div>
    </div>
    <h3>Risk flags from the snapshot</h3>
    <div>${r.risks.map((x) => `<span class="risk">${esc(x)}</span>`).join('')}</div>
    <h3>Farm plan — ${usd(r.farm.capital_usd)} capital, ${r.farm.hold_days}-day hold, ${r.farm.effort.toLowerCase()} effort</h3>
    <ol class="farm">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  $('detail').hidden = false;
}
$('method-text').innerHTML = `
  <p><b>Component A (70%)</b> is a Huber-robust regression of log market cap on log TVL over the
  ${cal.peer_count} listed peers in board-relevant categories: slope <b>${cal.slope}</b>, intercept ${cal.intercept},
  plus each category's median residual shrunk by n/(n+8). A slope far below 1 is the snapshot's own verdict:
  doubling TVL does not double market cap, so a flat TVL multiple over-ranks giants.</p>
  <p><b>Component B (30%)</b> is the category median MCAP/TVL shrunk toward the global peer median
  (${cal.global_median_ratio}x) by n/(n+16) — a category with one listed peer cannot hijack the board —
  times TVL and small damped tilts for 7-day growth, maturity and chain breadth.
  The two components combine geometrically. Intervals use the ensemble's peer residuals
  (${cal.interval_low_mult}x to ${cal.interval_high_mult}x), with thin-peer categories flagged by confidence.</p>
  <p><b>Backtest, stated plainly:</b> ${esc(val.note)} Log-RMSE <b>${val.log_rmse_v3}</b> for this model vs
  ${val.log_rmse_flat_table} for a flat category-median table and ${val.log_rmse_house} for the house starter;
  rank correlation ${val.spearman_v3} vs ${val.spearman_flat_table} — better calibrated values, noisier ordering,
  which is exactly why every rank shows its interval. Readiness (age without a token, category tokenisation
  rate, TVL percentile, growth, chain breadth) never changes the value rank; it only guides the farm plan.</p>`;
$('calibration-body').innerHTML = cal.categories
  .slice().sort((a, b) => b.peers - a.peers)
  .map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.peers}</td>
    <td class="num">${c.median_ratio}x</td><td class="num"><b>${c.shrunk_multiple}x</b></td></tr>`).join('');
$('method-fine').textContent =
  `Snapshot: ${DATA.as_of}, floor ${usd(DATA.floor_usd)}, watchlist ${DATA.watchlist_size}. ` +
  'The board lists only protocols that record no token (market cap, Gecko id and symbol all absent); ' +
  'already-trading protocols are calibration peers, never ranked rows. MCAP is circulating market cap ' +
  'as reported by DefiLlama, not fully diluted valuation.';

$('q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); });
$('category').addEventListener('change', (e) => { state.category = e.target.value; renderBoard(); });
$('chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
$('effort').addEventListener('change', (e) => { state.effort = e.target.value; renderBoard(); });
$('watchlist-only').addEventListener('change', (e) => { state.watchlist = e.target.checked; renderBoard(); });
$('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
function setTab(tab) {
  state.tab = tab;
  $('tab-board').classList.toggle('active', tab === 'board');
  $('tab-live').classList.toggle('active', tab === 'live');
  $('board-wrap').hidden = tab !== 'board';
  $('live-wrap').hidden = tab !== 'live';
}
$('tab-board').addEventListener('click', () => setTab('board'));
$('tab-live').addEventListener('click', () => setTab('live'));
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-slug]');
  if (t) openDetail(t.dataset.slug);
});
$('detail-close').addEventListener('click', () => { $('detail').hidden = true; });
$('detail').addEventListener('click', (e) => { if (e.target === $('detail')) $('detail').hidden = true; });

// Deep links for screenshots and sharing: ?detail=<slug>, ?category=, ?watchlist=1
const params = new URLSearchParams(location.search);
if (params.get('category')) { state.category = params.get('category'); $('category').value = state.category; }
if (params.get('chain')) { state.chain = params.get('chain'); $('chain').value = state.chain; }
if (params.get('watchlist')) { state.watchlist = true; $('watchlist-only').checked = true; }
if (params.get('sort')) { state.sort = params.get('sort'); $('sort').value = state.sort; }
renderBoard();
renderLive();
if (params.get('detail')) openDetail(params.get('detail'));
}
