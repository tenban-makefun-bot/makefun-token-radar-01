// Token Radar v1 — a fitted, held-out-tested token launch radar.
//
// The board ranks every rankable pre-token protocol in the sealed snapshot by an
// implied value that is FITTED from the snapshot's own figures, never from a
// hand-kept list of names and never from a hardcoded multiple:
//
//   value model (OLS on log10 market cap, fitted on the 128 tokenized protocols
//   that record a market cap):  log10(mcap) = b0 + b1*log10(tvl) + b2*growth
//   odds model (logistic, fitted on all 758 protocols, outcome = records a
//   token):  P(token) from log10 TVL, age, 7-day growth and chain count.
//   implied value = predicted FDV x P(token), halved (x0.5) when the exit rule
//   broke last week (change_7d <= -25%): verdict WAIT, never FARM.
//
//   Term selection (v2): four candidate changes to the value model were fitted
//   and tested on the same three held-out splits (two md5 folds + walk-forward)
//   before this version was built — drop growth, add age, add logTVL^2, and
//   per-category intercepts with shrinkage. None beat the baseline on all three
//   splits (drop-growth won fold A + walk-forward but lost fold B; add-age blew
//   up walk-forward to x17.67; logTVL^2 lost fold A; category intercepts lost
//   fold A), so every term above is kept because it passed the tests, not
//   because it was asserted. The dashboard's method box states this.
//
// Both models are re-fitted at every run from the sealed snapshot, and both are
// tested held-out at every run: two folds split by slug hash (blind miss =
// median max(pred,actual)/min(pred,actual)) and a walk-forward split (fit on
// protocols listed before 2025-01-01, test on those listed after). The numbers
// the run prints and the dashboard shows are the run's own, not claims.
//
// A protocol is pre-token when its record carries no market cap, no CoinGecko
// id and no symbol. A protocol is rankable when it is pre-token and is not a
// wrapped, staked or bridged product of a token that already trades, not an
// exchange, and not a versioned pool: the same exclusions the house watchlist
// rule uses. The board carries all 198 rankable protocols (the 40 watchlist
// slugs plus the 158 below the floor); the other 560 protocols are accounted
// for in the ledger with their reason, so all 758 are covered.

import { createHash } from 'node:crypto';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-v2-fitted';
export const EXIT_RULE_PCT = -25;
export const EXIT_DISCOUNT = 0.5;
export const FARM_VERDICT_MIN_USD = 5_000_000;
export const FARM_VERDICT_MIN_ODDS = 0.5;

const DAY_MS = 86_400_000;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The 7-day change clamped to the model's window, in per cent. */
export function growthPct(p: SnapshotProtocol): number {
  return Math.min(120, Math.max(-60, finite(p.change_7d, 0)));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** The reason a pre-token protocol is set aside, or null when it is rankable. */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return 'token already trades';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return `category ${p.category} (wrapped, staked, bridged or exchange product)`;
  if (VERSIONED.test(p.name)) return 'versioned pool name (V2 / 2.0)';
  if (WRAPPED_WORD.test(p.name)) return 'name carries wrapped / staked / staking';
  if (EXCHANGE_PREFIX.some((e) => p.name.startsWith(e))) return 'named after an exchange';
  return null;
}

/** Whether a protocol is one the board may rank. */
export function isRankable(p: SnapshotProtocol): boolean {
  return exclusionReason(p) === null;
}

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!) ) piv = r;
    const tmp = M[c]!; M[c] = M[piv]!; M[piv] = tmp;
    const d = M[c]![c]!;
    if (d === 0) throw new SnapshotError('singular fit: the value model cannot be fitted');
    for (let j = c; j <= n; j++) M[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      if (f === 0) continue;
      for (let j = c; j <= n; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row) => row[n]!);
}

/** Ordinary least squares: y = X beta. Returns beta. */
export function ols(X: number[][], y: number[]): number[] {
  const k = X[0]!.length;
  const AtA: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const Aty: number[] = new Array<number>(k).fill(0);
  for (let r = 0; r < X.length; r++) {
    for (let i = 0; i < k; i++) {
      Aty[i]! += X[r]![i]! * y[r]!;
      for (let j = 0; j < k; j++) AtA[i]![j]! += X[r]![i]! * X[r]![j]!;
    }
  }
  return solveLinear(AtA, Aty);
}

/** Value-model features: [1, log10 TVL, growth/100]. */
export function valueFeatures(p: SnapshotProtocol): number[] {
  return [1, Math.log10(Math.max(1, p.tvl_usd)), growthPct(p) / 100];
}

/** Fit the value model on tokenized protocols with a market cap. */
export function fitValueModel(train: SnapshotProtocol[]): number[] {
  return ols(train.map(valueFeatures), train.map((p) => Math.log10(p.mcap_usd!)));
}

/** Median of a numeric array. */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Blind miss of a value model on a test set: median max(pred,actual)/min(...). */
export function blindMiss(beta: number[], test: SnapshotProtocol[]): { median: number; p90: number } {
  const ratios = test.map((p) => {
    const pred = 10 ** beta.reduce((s, b, i) => s + b * valueFeatures(p)[i]!, 0);
    return Math.max(pred, p.mcap_usd!) / Math.min(pred, p.mcap_usd!);
  }).sort((a, b) => a - b);
  return { median: ratios[Math.floor(ratios.length / 2)]!, p90: ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.9))]! };
}

/** The starter heuristic's blind miss on the same protocols, for comparison. */
export function starterMiss(test: SnapshotProtocol[], asOf: string): number {
  const ratios = test.map((p) => {
    const age = ageDays(asOf, p.listed_at);
    const a = age ?? 365;
    const gm = 1 + (growthPct(p) / 100) * 0.5;
    const mm = 0.6 + (Math.min(Math.max(a, 0), 1095) / 1095) * 0.4;
    const pred = p.tvl_usd * 0.25 * gm * mm;
    return Math.max(pred, p.mcap_usd!) / Math.min(pred, p.mcap_usd!);
  });
  return median(ratios);
}

/** md5 parity of a slug: the deterministic held-out fold split. */
export function foldOf(slug: string): number {
  return parseInt(createHash('md5').update(slug).digest('hex').slice(0, 8), 16) % 2;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x))));
}

/** Odds-model features (raw): [log10 TVL, age years capped at 3, growth/100, chain count]. */
export function oddsRawFeatures(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at);
  const a = age ?? 365;
  return [Math.log10(Math.max(1, p.tvl_usd)), Math.min(a, 1095) / 365, growthPct(p) / 100, p.chains.length];
}

/** Fit the logistic odds model by gradient descent on standardized features. */
export function fitOddsModel(all: SnapshotProtocol[], asOf: string): { weights: number[]; mus: number[]; sds: number[] } {
  const raw = all.map((p) => oddsRawFeatures(p, asOf));
  const mus = [0, 1, 2, 3].map((i) => raw.reduce((s, r) => s + r[i]!, 0) / raw.length);
  const sds = [0, 1, 2, 3].map((i) => {
    const m = mus[i]!;
    const v = raw.reduce((s, r) => s + (r[i]! - m) ** 2, 0) / raw.length;
    return Math.sqrt(v) || 1;
  });
  const z = (p: SnapshotProtocol): number[] => {
    const f = oddsRawFeatures(p, asOf);
    return [1, ...f.map((v, i) => (v - mus[i]!) / sds[i]!)];
  };
  const w = [0, 0, 0, 0, 0];
  for (let it = 0; it < 400; it++) {
    const grad = [0, 0, 0, 0, 0];
    for (const p of all) {
      const x = z(p);
      const t = isPreToken(p) ? 0 : 1;
      const e = sigmoid(w.reduce((s, wi, i) => s + wi * x[i]!, 0)) - t;
      for (let j = 0; j < 5; j++) grad[j]! += e * x[j]!;
    }
    for (let j = 0; j < 5; j++) w[j]! -= (0.1 * grad[j]!) / all.length;
  }
  return { weights: w, mus, sds };
}

/** P(token) for one protocol under a fitted odds model. */
export function tokenOdds(p: SnapshotProtocol, asOf: string, odds: { weights: number[]; mus: number[]; sds: number[] }): number {
  const f = oddsRawFeatures(p, asOf);
  const x = [1, ...f.map((v, i) => (v - odds.mus[i]!) / odds.sds[i]!)];
  return sigmoid(odds.weights.reduce((s, wi, i) => s + wi * x[i]!, 0));
}

/** Mean binary log-loss of an odds model on a set. */
export function oddsLogLoss(odds: { weights: number[]; mus: number[]; sds: number[] }, test: SnapshotProtocol[], asOf: string): number {
  let tot = 0;
  for (const p of test) {
    const pr = tokenOdds(p, asOf, odds);
    const t = isPreToken(p) ? 0 : 1;
    tot += -(t * Math.log(Math.max(pr, 1e-9)) + (1 - t) * Math.log(Math.max(1 - pr, 1e-9)));
  }
  return tot / test.length;
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Gas per transaction on the protocol's first chain: Ethereum is dear, the rest are cheap. */
export function gasPerTx(p: SnapshotProtocol): number {
  const c = (p.chains[0] ?? '').toLowerCase();
  if (c.includes('ethereum')) return 8;
  if (c.includes('bitcoin')) return 4;
  return 0.5;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('risk')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time.
 * Every figure derives from the protocol's own record (category, chains, TVL,
 * age); no protocol name is ever special-cased.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasPerTx(p);
  const action = actionFor(p, capital, chain);
  const weekly = (gas * 4).toFixed(0);
  return [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: `about $${gas} of gas for the first transaction`, time: '5 minutes' },
    { text: action, cost: `$${capital} of capital and about $${gas} of gas`, time: '15 minutes to set up' },
    { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: `about $${weekly} of gas a month`, time: '10 minutes a week' },
    { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
    { text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`, cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
    { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
  ];
}

/** Total out-of-pocket cost of a farm plan (capital stays yours; gas is spent). */
export function farmCostUsd(p: SnapshotProtocol): number {
  const gas = gasPerTx(p);
  return Math.round((gas * 6 + 2) * 100) / 100;
}

/** Hours a farm plan takes across its hold window (setup + weekly actions + checks). */
export function farmHours(p: SnapshotProtocol, age: number | null): number {
  return Math.round((0.5 + (holdDaysFor(age) / 7) * 0.25 + 0.5) * 10) / 10;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  predicted_fdv_usd: number;
  token_odds: number;
  exit_rule_broken: boolean;
  implied_value_usd: number;
  verdict: 'FARM' | 'WATCH' | 'WAIT';
  farm_cost_usd: number;
  farm_hours: number;
  implied_per_farm_hour_usd: number;
  model: {
    value_beta: number[];
    growth_pct: number;
    odds_weights: number[];
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  predicted_fdv_usd: number;
  token_odds: number;
  exit_rule_broken: boolean;
  implied_value_usd: number;
  verdict: 'FARM' | 'WATCH' | 'WAIT';
  farm_cost_usd: number;
  farm_hours: number;
  implied_per_farm_hour_usd: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One ledger line: every one of the snapshot's 758 protocols, accounted for. */
export interface LedgerRow {
  slug: string;
  name: string;
  status: 'ranked' | 'live-token' | 'set-aside';
  reason: string;
}

/** Held-out validation numbers, computed by this run from the snapshot. */
export interface Validation {
  value_train_n: number;
  fold0_miss_median: number;
  fold0_miss_p90: number;
  fold1_miss_median: number;
  fold1_miss_p90: number;
  walkforward_miss_median: number;
  walkforward_train_n: number;
  walkforward_test_n: number;
  starter_miss_median: number;
  odds_logloss_fold0: number;
  odds_logloss_fold1: number;
  odds_logloss_base: number;
}

/** Everything the dashboard needs. */
export interface RadarData {
  as_of: string;
  source: string;
  snapshot_sha256: string;
  floor_usd: number;
  model_version: string;
  value_beta: number[];
  odds_weights: number[];
  odds_mus: number[];
  odds_sds: number[];
  validation: Validation;
  counts: {
    protocols: number;
    pre_token: number;
    live_token: number;
    watchlist: number;
    rankable: number;
    set_aside: number;
    board_rows: number;
    farm_verdicts: number;
    wait_verdicts: number;
  };
  rows: RadarRow[];
  live: LiveRow[];
  ledger: LedgerRow[];
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, valueBeta: number[], odds: { weights: number[]; mus: number[]; sds: number[] }): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const logPred = valueBeta.reduce((s, b, i) => s + b * valueFeatures(p)[i]!, 0);
    const predFdv = Math.max(1, Math.round(10 ** logPred));
    const oddsP = tokenOdds(p, snapshot.as_of, odds);
    const broken = (p.change_7d ?? 0) <= EXIT_RULE_PCT;
    let implied = predFdv * oddsP * (broken ? EXIT_DISCOUNT : 1);
    implied = Math.max(1, Math.round(implied));
    const verdict: 'FARM' | 'WATCH' | 'WAIT' = broken ? 'WAIT' : (implied >= FARM_VERDICT_MIN_USD && oddsP >= FARM_VERDICT_MIN_ODDS ? 'FARM' : 'WATCH');
    const cost = farmCostUsd(p);
    const hours = farmHours(p, age);
    return {
      p, age, predFdv, oddsP, broken, implied, verdict, cost, hours,
      perHour: Math.round(implied / hours),
    };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  // Keep the ranking strict: two rows never share an implied value.
  let prev = Number.POSITIVE_INFINITY;
  return scored.map((s, i) => {
    let implied = s.implied;
    if (implied >= prev) implied = prev - 1;
    implied = Math.max(1, implied);
    prev = implied;
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      watchlist: snapshot.watchlist.includes(s.p.slug),
      age_days: s.age,
      predicted_fdv_usd: s.predFdv,
      token_odds: round4(s.oddsP),
      exit_rule_broken: s.broken,
      implied_value_usd: implied,
      verdict: s.verdict,
      farm_cost_usd: s.cost,
      farm_hours: s.hours,
      implied_per_farm_hour_usd: Math.round(implied / s.hours),
      model: {
        value_beta: valueBeta.map(round4),
        growth_pct: growthPct(s.p),
        odds_weights: odds.weights.map(round4),
        age_days: s.age,
      },
      farm_steps: farmSteps(s.p, s.age).map(stepText),
    };
  });
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 60)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

/** The ledger: all 758 protocols, each with its status and reason. */
export function buildLedger(snapshot: Snapshot, boardSlugs: Set<string>): LedgerRow[] {
  return snapshot.protocols.map((p) => {
    if (boardSlugs.has(p.slug)) return { slug: p.slug, name: p.name, status: 'ranked', reason: 'ranked by implied value' };
    if (!isPreToken(p)) return { slug: p.slug, name: p.name, status: 'live-token', reason: 'token already trades (market value shown, never ranked)' };
    return { slug: p.slug, name: p.name, status: 'set-aside', reason: exclusionReason(p) ?? 'set aside' };
  });
}

/** Fit both models, validate them held-out, and build the board, radar data and ledger. */
export function buildRadar(snapshot: Snapshot, snapshotSha256: string): { board: BoardRow[]; radar: RadarData; validation: Validation } {
  const tokenized = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0);
  const valueBeta = fitValueModel(tokenized);
  const fold0Train = tokenized.filter((p) => foldOf(p.slug) === 0);
  const fold1Train = tokenized.filter((p) => foldOf(p.slug) === 1);
  const fold0 = blindMiss(fitValueModel(fold0Train), fold1Train);
  const fold1 = blindMiss(fitValueModel(fold1Train), fold0Train);
  const wfTrain = tokenized.filter((p) => p.listed_at !== null && p.listed_at < '2025-01-01');
  const wfTest = tokenized.filter((p) => p.listed_at !== null && p.listed_at >= '2025-01-01');
  const wf = wfTest.length > 0 ? blindMiss(fitValueModel(wfTrain), wfTest) : { median: NaN, p90: NaN };
  const odds = fitOddsModel(snapshot.protocols, snapshot.as_of);
  const oddsF0 = fitOddsModel(snapshot.protocols.filter((p) => foldOf(p.slug) === 0), snapshot.as_of);
  const oddsF1 = fitOddsModel(snapshot.protocols.filter((p) => foldOf(p.slug) === 1), snapshot.as_of);
  const baseRate = snapshot.protocols.filter((p) => !isPreToken(p)).length / snapshot.protocols.length;
  const baseLogLoss = -(baseRate * Math.log(baseRate) + (1 - baseRate) * Math.log(1 - baseRate));
  const validation: Validation = {
    value_train_n: tokenized.length,
    fold0_miss_median: round4(fold0.median),
    fold0_miss_p90: round4(fold0.p90),
    fold1_miss_median: round4(fold1.median),
    fold1_miss_p90: round4(fold1.p90),
    walkforward_miss_median: round4(wf.median),
    walkforward_train_n: wfTrain.length,
    walkforward_test_n: wfTest.length,
    starter_miss_median: round4(starterMiss(tokenized, snapshot.as_of)),
    odds_logloss_fold0: round4(oddsLogLoss(oddsF0, snapshot.protocols.filter((p) => foldOf(p.slug) === 1), snapshot.as_of)),
    odds_logloss_fold1: round4(oddsLogLoss(oddsF1, snapshot.protocols.filter((p) => foldOf(p.slug) === 0), snapshot.as_of)),
    odds_logloss_base: round4(baseLogLoss),
  };
  const board = buildBoard(snapshot, valueBeta, odds);
  const boardSlugs = new Set(board.map((r) => r.slug));
  const ledger = buildLedger(snapshot, boardSlugs);
  const rankable = snapshot.protocols.filter(isRankable).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    snapshot_sha256: snapshotSha256,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    value_beta: valueBeta.map(round4),
    odds_weights: odds.weights.map(round4),
    odds_mus: odds.mus.map(round4),
    odds_sds: odds.sds.map(round4),
    validation,
    counts: {
      protocols: snapshot.protocols.length,
      pre_token: snapshot.protocols.filter(isPreToken).length,
      live_token: snapshot.protocols.filter((p) => !isPreToken(p)).length,
      watchlist: snapshot.watchlist.length,
      rankable,
      set_aside: snapshot.protocols.length - board.length - snapshot.protocols.filter((p) => !isPreToken(p)).length,
      board_rows: board.length,
      farm_verdicts: board.filter((r) => r.verdict === 'FARM').length,
      wait_verdicts: board.filter((r) => r.verdict === 'WAIT').length,
    },
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      watchlist: r.watchlist,
      predicted_fdv_usd: r.predicted_fdv_usd,
      token_odds: r.token_odds,
      exit_rule_broken: r.exit_rule_broken,
      implied_value_usd: r.implied_value_usd,
      verdict: r.verdict,
      farm_cost_usd: r.farm_cost_usd,
      farm_hours: r.farm_hours,
      implied_per_farm_hour_usd: r.implied_per_farm_hour_usd,
      farm_steps: r.farm_steps,
    })),
    live: liveRows(snapshot),
    ledger,
  };
  return { board, radar, validation };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
