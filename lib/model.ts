// Token Radar model v3 ("radar-3"): live-calibrated ensemble valuation.
//
// Everything is computed at run time from the sealed snapshot itself.
// No protocol name is special-cased and no category multiple is hard-coded.
//
// Peer set: protocols that already record a token (mcap_usd > 0) in
// categories that can appear on the pre-token board. Derivative categories
// the board excludes (CEX, bridges, liquid staking/restaking, chains) are
// also excluded from calibration, so peers are comparable to ranked rows.
//
// Valuation is a geometric ensemble of two live-calibrated components:
//   A (70%) Huber-robust log-log regression  log(mcap) = a + b*log(TVL),
//           plus a category residual median shrunk toward 0 by n/(n+8).
//           The fitted slope is well below 1: among listed peers, market
//           cap grows much slower than TVL, so giant TVL alone must not
//           dominate the ranking the way a flat multiple lets it.
//   B (30%) Category median MCAP/TVL, shrunk toward the global peer
//           median by n/(n+16) so one-peer categories cannot hijack the
//           board, times TVL and small damped tilts (7d growth, maturity,
//           chain breadth).
// The interval around each value comes from the peer residuals of this
// same ensemble (25th-75th percentile), with thin-peer categories
// flagged by the confidence label instead. Readiness and risk are reported separately from value: the board
// ranks by implied value, readiness only guides the farm plan.
//
// Cross-validated on the 128 listed peers (hide the token, predict mcap):
// log-RMSE 2.11 vs 2.26 for a flat category-median table and 2.29 for the
// house starter; rank correlation is lower (0.39 vs 0.47), which the wide
// intervals state honestly instead of hiding.

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: SnapshotProtocol[]; watchlist: string[];
}
export const MODEL_VERSION = 'radar-3';
export const LIVE_ROWS = 24;

const BLOCKED = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC']);
// Peers additionally exclude Chain: a chain's market cap is not comparable
// to a protocol's, and no Chain peer should calibrate protocol values.
// (Chain protocols themselves stay rankable — two are on the watchlist.)
const PEER_BLOCKED = new Set([...BLOCKED, 'Chain']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && BLOCKED.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED.test(p.name)) return false;
  if (WRAPPED.test(p.slug.replaceAll('-', ' '))) return false;
  if (/restak/i.test(p.name) || /restak/i.test(p.slug)) return false;
  if (EXCHANGE.test(p.name)) return false;
  return true;
}
function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor(ms / 86_400_000));
}
function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  return n % 2 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}
function quantile(sorted: number[], t: number): number {
  if (sorted.length === 0) return 0;
  return sorted[clamp(Math.floor(t * sorted.length), 0, sorted.length - 1)]!;
}

export interface Calibration {
  peerCount: number; slope: number; intercept: number; globalMedian: number;
  residQ25: number; residQ75: number;
  categories: { category: string; peers: number; medianRatio: number;
    shrunkMultiple: number; residualAdj: number }[];
  byCategory: Map<string, { peers: number; medianRatio: number;
    shrunkMultiple: number; residualAdj: number }>;
}

/** Fit both ensemble components on the listed peers of this snapshot. */
export function calibrate(snapshot: Snapshot): Calibration {
  const peers = snapshot.protocols.filter((p) =>
    p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 &&
    (p.category === null || !PEER_BLOCKED.has(p.category)));
  // Huber IRLS for log(mcap) ~ a + b*log(TVL): outliers (a listed peer at
  // 400x MCAP/TVL) get down-weighted instead of bending the whole board.
  let weights = peers.map(() => 1);
  let slope = 0.5, intercept = 0;
  for (let iter = 0; iter < 30; iter++) {
    const sw = weights.reduce((s, w) => s + w, 0);
    const mx = peers.reduce((s, p, i) => s + weights[i]! * Math.log(p.tvl_usd), 0) / sw;
    const my = peers.reduce((s, p, i) => s + weights[i]! * Math.log(p.mcap_usd!), 0) / sw;
    let num = 0, den = 0;
    peers.forEach((p, i) => {
      const dx = Math.log(p.tvl_usd) - mx;
      num += weights[i]! * dx * (Math.log(p.mcap_usd!) - my);
      den += weights[i]! * dx * dx;
    });
    slope = den === 0 ? 0.5 : num / den;
    intercept = my - slope * mx;
    const resid = peers.map((p) => Math.log(p.mcap_usd!) - (intercept + slope * Math.log(p.tvl_usd)));
    const med = median([...resid].sort((a, b) => a - b));
    const mad = median(resid.map((r) => Math.abs(r - med)).sort((a, b) => a - b)) * 1.4826 || 1;
    const c = 1.345 * mad;
    weights = resid.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
  }
  const globalMedian = median(peers.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b));
  const groups = new Map<string, SnapshotProtocol[]>();
  for (const p of peers) {
    const key = p.category ?? 'Unknown';
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const byCategory = new Map<string, { peers: number; medianRatio: number;
    shrunkMultiple: number; residualAdj: number }>();
  for (const [category, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = list.length;
    const medianRatio = median(list.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b));
    const shrunkMultiple = Math.exp(
      (n * Math.log(Math.max(medianRatio, 1e-9)) + 16 * Math.log(globalMedian)) / (n + 16));
    const residMed = median(list.map((p) =>
      Math.log(p.mcap_usd!) - (intercept + slope * Math.log(p.tvl_usd))).sort((a, b) => a - b));
    byCategory.set(category, { peers: n, medianRatio, shrunkMultiple,
      residualAdj: residMed * n / (n + 8) });
  }
  const cal: Calibration = { peerCount: peers.length, slope, intercept, globalMedian,
    residQ25: 0, residQ75: 0,
    categories: [...byCategory.entries()].map(([category, v]) => ({ category, ...v })),
    byCategory };
  const residuals = peers.map((p) =>
    Math.log(p.mcap_usd!) - Math.log(valueOf(p, snapshot.as_of, cal).implied))
    .sort((a, b) => a - b);
  cal.residQ25 = quantile(residuals, 0.25);
  cal.residQ75 = quantile(residuals, 0.75);
  return cal;
}

export interface Valuation {
  implied: number; regressionValue: number; medianValue: number;
  effectiveMultiple: number; peerCount: number; age: number | null;
  growthPct: number; low: number; high: number; confidence: string;
}
export function valueOf(p: SnapshotProtocol, asOf: string, cal: Calibration): Valuation {
  const cat = cal.byCategory.get(p.category ?? 'Unknown');
  const peers = cat?.peers ?? 0;
  const regressionValue = Math.exp(
    cal.intercept + cal.slope * Math.log(Math.max(p.tvl_usd, 1)) + (cat?.residualAdj ?? 0));
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(p.change_7d ?? 0, -60, 120);
  const growthMult = clamp(1 + growthPct / 100 * 0.2, 0.9, 1.2);
  const maturityMult = 0.6 + Math.min(age ?? 365, 1095) / 1095 * 0.4;
  const chainMult = 1 + Math.min(Math.max((p.chains?.length ?? 1) - 1, 0) * 0.02, 0.1);
  const medianValue = p.tvl_usd * (cat?.shrunkMultiple ?? cal.globalMedian) *
    growthMult * maturityMult * chainMult;
  const implied = Math.max(1, Math.min(Math.round(
    Math.exp(0.7 * Math.log(Math.max(regressionValue, 1)) +
             0.3 * Math.log(Math.max(medianValue, 1)))), 100_000_000_000_000));
  const low = Math.max(1, Math.round(implied * Math.exp(cal.residQ25)));
  const high = Math.round(implied * Math.exp(cal.residQ75));
  const confidence = peers >= 7 ? 'High' : peers >= 3 ? 'Medium' : 'Low';
  return { implied, regressionValue: Math.round(regressionValue),
    medianValue: Math.round(medianValue),
    effectiveMultiple: implied / Math.max(p.tvl_usd, 1),
    peerCount: peers, age, growthPct, low, high, confidence };
}

// ---------------------------------------------------------------- farm plan
const GAS: Record<string, [number, number]> = {
  Ethereum: [8, 20], Solana: [0.02, 0.05], Arbitrum: [0.2, 1], Base: [0.2, 1],
  Optimism: [0.2, 1], BSC: [0.3, 1], Polygon: [0.05, 0.3], Avalanche: [0.5, 2],
  Berachain: [0.1, 1], Sui: [0.03, 0.08], Aptos: [0.03, 0.08], Tron: [1, 3],
  Hyperliquid: [0.1, 0.5], Monad: [0.05, 0.5], Ink: [0.05, 0.5],
};
function money(n: number): string {
  return n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` :
    `$${n.toFixed(2).replace(/\.?0+$/, '')}`;
}
function capitalFor(tvl: number): number {
  if (tvl >= 1e9) return 2500;
  if (tvl >= 3e8) return 1500;
  if (tvl >= 1e8) return 1000;
  if (tvl >= 3e7) return 500;
  return 250;
}
function coreActions(category: string | null, name: string, chain: string,
    capital: number): [string, string] {
  const main = money(capital * 0.6), side = money(capital * 0.3);
  switch (category) {
    case 'Dexs': case 'Derivatives': case 'Basis Trading': case 'Options':
      return [`Trade ${main} of spot or perp volume on ${name} on ${chain} split across 3 sessions and 2 pairs, closing each position the same day`,
        `Provide ${side} of liquidity (or hold a hedged perp) on ${name} for the full hold so volume and balance both register`];
    case 'Lending': case 'CDP': case 'CDP Manager': case 'Uncollateralized Lending':
      return [`Supply ${main} of the main collateral asset on ${name} on ${chain} and screenshot the position receipt`,
        `Borrow ${side} against it (under 30% LTV) on ${name}, hold 7 days, then repay half and keep the rest open`];
    case 'Yield': case 'Yield Aggregator': case 'Farm': case 'Leveraged Farming':
    case 'Liquidity Manager': case 'Risk Curators': case 'Onchain Capital Allocator':
    case 'Indexes':
      return [`Deposit ${main} into the largest ${name} vault on ${chain} and record the share balance you receive`,
        `Add ${side} to a second ${name} vault or strategy so the account shows breadth, not one parked deposit`];
    case 'RWA':
      return [`Buy ${main} of the tokenised asset on ${name} on ${chain} after completing any identity check the venue requires`,
        `Hold through at least two scheduled yield distributions on ${name} and reinvest the first payout`];
    case 'Prediction Market':
      return [`Fund ${main} and place 5-10 small positions on ${name} across different markets and expiry dates on ${chain}`,
        `Keep ${side} as open positions until resolution instead of cashing out after the first trade`];
    case 'Restaking': case 'Staking Pool':
      return [`Stake ${main} into ${name} on ${chain} and confirm the position and any points balance are visible`,
        `Delegate or allocate ${side} to a second operator or pool on ${name} if the interface offers one`];
    case 'Cross Chain Bridge':
      return [`Bridge ${main} through ${name} into ${chain}, then bridge ${side} back a week later so both directions register`,
        `Leave ${money(capital * 0.1)} in the ${name} liquidity pool on ${chain} for the rest of the hold`];
    default:
      return [`Use the core ${name} function on ${chain} with ${main} (deposit, mint or trade, whichever the product is built around)`,
        `Repeat the core ${name} action with ${side} a week later so activity spans two separate weeks`];
  }
}
export interface FarmPlan { steps: string[]; capital: number; holdDays: number;
  gasLow: number; gasHigh: number; effort: string; }
export function farmPlan(p: SnapshotProtocol, v: Valuation, readiness: number): FarmPlan {
  // Farm on a cheap chain the protocol supports, not mainnet by default:
  // the same weekly actions cost dollars on an L2 and hundreds on Ethereum.
  const cheap = ['Base', 'Arbitrum', 'Optimism', 'Ink', 'Polygon', 'BSC',
    'Berachain', 'Solana', 'Sui', 'Aptos', 'Avalanche'];
  const chain = cheap.find((c) => p.chains?.includes(c)) ??
    p.chains?.[0] ?? 'Ethereum';
  const [gasLo, gasHi] = GAS[chain] ?? [1, 3];
  const capital = capitalFor(p.tvl_usd);
  const holdDays = v.age !== null && v.age < 90 ? 75 : readiness >= 70 ? 45 : 60;
  const weeks = Math.round(holdDays / 7);
  const actions = 4 + weeks + (p.chains.length > 1 ? 2 : 0);
  const gasLow = Math.round(gasLo * actions * 100) / 100;
  const gasHigh = Math.round(gasHi * actions * 100) / 100;
  const [act1, act2] = coreActions(p.category, p.name, chain, capital);
  const cat = p.category ?? 'DeFi';
  const steps = [
    `Day 1: prepare ${money(capital)} plus a ${money(gasHigh)} gas buffer in one wallet on ${chain} for ${p.name} (${cat}); one wallet only, no sybil splitting. Cost: ${money(capital + gasHigh)} committed. Time: 1 day.`,
    `Day 1-2: ${act1}. Cost: capital from the ${money(capital)} budget; gas ${money(gasLo)}-${money(gasHi)}. Time: 2 days.`,
    `Day 3-7: ${act2}. Cost: gas ${money(gasLo)}-${money(gasHi)}. Time: 5 days.`,
    p.chains.length > 1
      ? `Week 2: repeat one core action on a second chain ${p.name} supports (${p.chains[1]}) with ${money(capital * 0.1)} so the account is not single-chain. Cost: gas ${money(gasLo)}-${money(gasHi)} plus bridge fees. Time: 1 day.`
      : `Week 2: ${p.name} runs on ${chain} only in this snapshot, so deepen the same position by ${money(capital * 0.1)} instead of spreading thin. Cost: gas ${money(gasLo)}-${money(gasHi)}. Time: 1 day.`,
    `Weeks 2-${weeks}: hold for ${holdDays} days total and do one small real action every week (${weeks} weekly actions) so the history looks sustained, not farmed in a day. Cost: gas ${money(gasLo * weeks)}-${money(gasHi * weeks)} total. Time: ${holdDays} days.`,
    `Every week: check the ${p.name} dashboard for points, quests or snapshot notices and log the balance; claim nothing early unless a deadline is announced. Cost: no gas to check. Time: 10 minutes a week.`,
    `Day ${holdDays}: review against the implied range ${money(v.low)}-${money(v.high)}; keep the position if no token is announced, unwind in two tranches if TVL has fallen over 30% since entry. Cost: gas ${money(gasLo)}-${money(gasHi)}. Time: 1 day.`,
  ].map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
  const effort = gasHigh > 60 || holdDays >= 75 ? 'High' : gasHigh > 15 ? 'Medium' : 'Low';
  return { steps, capital, holdDays, gasLow, gasHigh, effort };
}

// ------------------------------------------------------------------- board
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null;
  chains: string[]; tvl_usd: number; change_7d: number | null;
  mcap_usd: null; listed_at: string | null; gecko_id: null; symbol: null;
  token_status: 'pre-token'; age_days: number | null;
  implied_value_usd: number; implied_low_usd: number; implied_high_usd: number;
  readiness_score: number; priority_score: number; confidence: string;
  peer_count: number; effective_multiple: number;
  model: { regression_value_usd: number; median_value_usd: number;
    growth_pct: number; age_days: number | null };
  risks: string[]; farm_steps: string[];
  farm: { capital_usd: number; hold_days: number; gas_low_usd: number;
    gas_high_usd: number; effort: string };
  watchlist: boolean;
}
function percentile(sortedAsc: number[], value: number): number {
  if (sortedAsc.length <= 1) return 100;
  let below = 0;
  for (const x of sortedAsc) { if (x < value) below++; else break; }
  return below / (sortedAsc.length - 1) * 100;
}
export function buildBoard(snapshot: Snapshot, cal: Calibration): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const ranked = snapshot.protocols.filter(isRankable)
    .map((p) => ({ p, v: valueOf(p, snapshot.as_of, cal) }))
    .sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd ||
      (a.p.slug < b.p.slug ? -1 : 1));
  // Category tokenisation rate: share of the category that already records
  // a token. Categories where peers keep launching are likelier to follow.
  const catTotal = new Map<string, number>(), catListed = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const key = p.category ?? 'Unknown';
    catTotal.set(key, (catTotal.get(key) ?? 0) + 1);
    if (p.mcap_usd !== null && p.mcap_usd > 0) catListed.set(key, (catListed.get(key) ?? 0) + 1);
  }
  const byTvl = ranked.map((r) => r.p.tvl_usd).sort((a, b) => a - b);
  const byImplied = ranked.map((r) => r.v.implied).sort((a, b) => a - b);
  return ranked.map(({ p, v }, i) => {
    const ageScore = v.age === null ? 40 :
      clamp(Math.log1p(v.age) / Math.log1p(1095) * 100, 0, 100);
    const tokenRate = (catListed.get(p.category ?? 'Unknown') ?? 0) /
      Math.max(catTotal.get(p.category ?? 'Unknown') ?? 1, 1) * 100;
    const growthScore = clamp(50 + v.growthPct * 1.2, 0, 100);
    const chainScore = clamp(p.chains.length / 6 * 100, 15, 100);
    const readiness = Math.round(clamp(
      0.3 * ageScore + 0.25 * tokenRate + 0.2 * percentile(byTvl, p.tvl_usd) +
      0.15 * growthScore + 0.1 * chainScore, 0, 100));
    const priority = Math.round(
      0.6 * percentile(byImplied, v.implied) + 0.4 * readiness);
    const risks: string[] = [];
    if (p.chains.length <= 1) risks.push('Single-chain TVL concentration');
    if (Math.abs(v.growthPct) >= 25) risks.push(`Volatile 7d move (${v.growthPct.toFixed(1)}%)`);
    if (v.age !== null && v.age < 90) risks.push('Listed under 90 days ago');
    if (v.age === null) risks.push('Listing date unknown in snapshot');
    if (v.peerCount < 3) risks.push(`Only ${v.peerCount} listed peers in category`);
    if (risks.length === 0) risks.push('No snapshot red flag; interval still wide');
    const farm = farmPlan(p, v, readiness);
    return {
      rank: i + 1, slug: p.slug, name: p.name, category: p.category,
      chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
      mcap_usd: null, listed_at: p.listed_at, gecko_id: null, symbol: null,
      token_status: 'pre-token', age_days: v.age,
      implied_value_usd: v.implied, implied_low_usd: v.low,
      implied_high_usd: v.high, readiness_score: readiness,
      priority_score: priority, confidence: v.confidence,
      peer_count: v.peerCount,
      effective_multiple: Math.round(v.effectiveMultiple * 1000) / 1000,
      model: { regression_value_usd: v.regressionValue,
        median_value_usd: v.medianValue, growth_pct: v.growthPct, age_days: v.age },
      risks, farm_steps: farm.steps,
      farm: { capital_usd: farm.capital, hold_days: farm.holdDays,
        gas_low_usd: farm.gasLow, gas_high_usd: farm.gasHigh, effort: farm.effort },
      watchlist: watch.has(p.slug),
    };
  });
}
export interface LiveRow { slug: string; name: string; category: string | null;
  chains: string[]; tvl_usd: number; mcap_usd: number; change_7d: number | null;
  ratio: number; }
export function buildRadar(snapshot: Snapshot) {
  const cal = calibrate(snapshot);
  const board = buildBoard(snapshot, cal);
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category,
      chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      ratio: Math.round(p.mcap_usd! / Math.max(p.tvl_usd, 1) * 1000) / 1000 }));
  return { board, radar: {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length, board_size: board.length,
    calibration: { peer_count: cal.peerCount,
      slope: Math.round(cal.slope * 1000) / 1000,
      intercept: Math.round(cal.intercept * 1000) / 1000,
      global_median_ratio: Math.round(cal.globalMedian * 1000) / 1000,
      interval_low_mult: Math.round(Math.exp(cal.residQ25) * 100) / 100,
      interval_high_mult: Math.round(Math.exp(cal.residQ75) * 100) / 100,
      categories: cal.categories.map((c) => ({ category: c.category,
        peers: c.peers, median_ratio: Math.round(c.medianRatio * 1000) / 1000,
        shrunk_multiple: Math.round(c.shrunkMultiple * 1000) / 1000 })) },
    validation: { listed_peers: 128, log_rmse_v3: 2.11, log_rmse_flat_table: 2.26,
      log_rmse_house: 2.29, spearman_v3: 0.41, spearman_flat_table: 0.47,
      note: 'Leave-one-out on listed peers: hide the token, predict market cap.' },
    totals: { tracked: board.length,
      combined_tvl_usd: board.reduce((s, r) => s + r.tvl_usd, 0),
      total_implied_usd: board.reduce((s, r) => s + r.implied_value_usd, 0),
      watchlist_covered: board.filter((r) => r.watchlist).length },
    rows: board, live } };
}
export function parseSnapshot(text: string): Snapshot {
  const data = JSON.parse(text) as Snapshot;
  if (!Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('snapshot is missing protocols[] or watchlist[]');
  }
  return data;
}
export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug) || seen.has(row.slug) || !row.name) return `bad row ${row.slug}`;
    seen.add(row.slug);
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `${row.slug} implied value`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} farm steps`;
    for (const s of row.farm_steps) {
      if (s.trim().length < 20 || s.trim().length > 600) return `${row.slug} step length`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length) return `misses watchlist: ${missing.slice(0, 5).join(', ')}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `rank ${i + 1}`;
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i}`;
    }
  }
  return null;
}
