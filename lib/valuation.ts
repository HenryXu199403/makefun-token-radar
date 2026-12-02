// The radar's valuation: what a pre-token protocol's token would be worth if its record stood still.
//
// Every figure comes from the snapshot the entry is given. Nothing is keyed to a protocol's name.
// The model has three parts, and the dashboard shows all three for every row:
//
//   1. the multiple. A protocol's market cap over its TVL, taken from the snapshot's own protocols
//      whose token already trades, in the narrowest bucket that has enough of them: its category,
//      else its sector, else the whole market. A thin bucket is shrunk toward the market's median,
//      so a category with three comparables cannot swing a row on its own.
//   2. the modifiers. TVL growth (7 days, damped) and how long the protocol has run with no token
//      (maturity: a protocol that survived two years is worth more than one that is six weeks old).
//   3. the working. Each of the three is written into the row, so a reader can redo the arithmetic.
//
// Implied value = TVL x multiple x growth x maturity. It is a model's claim, never a forecast.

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

/** One bucket of comparables: market cap over TVL, summarised. */
export interface CompBucket {
  key: string;
  n: number;
  median: number;
  p25: number;
  p75: number;
  /** The largest protocols in the bucket, so a reader can see what priced the row. */
  examples: { name: string; multiple: number; mcap_usd: number; tvl_usd: number }[];
}

/** The comparables the model draws on, and how thin each bucket is. */
export interface Comps {
  floor_for_category: number;
  floor_for_sector: number;
  by_category: Record<string, CompBucket>;
  by_sector: Record<string, CompBucket>;
  global: CompBucket;
  live_count: number;
}

/** The model's constants, stated on the page so the reader can change them. */
export interface ModelConstants {
  shrink_to_market: number;
  growth_weight: number;
  growth_scale: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_factor: number;
  multiple_cap: number;
}

export const MODEL: ModelConstants = {
  shrink_to_market: 4,
  growth_weight: 0.25,
  growth_scale: 15,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.78,
  maturity_range: 0.34,
  maturity_days: 1460,
  unknown_age_factor: 0.88,
  multiple_cap: 3,
};

export const MODEL_VERSION = 'radar-2';

/** A farm step: the action, what it costs and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** Why a protocol's multiple was priced the way it was. */
export interface Pricing {
  tier: 'category' | 'sector' | 'market';
  bucket: string;
  n: number;
  raw_median: number;
  multiple: number;
  low: number;
  high: number;
}

export interface ScoreDetail {
  implied: number;
  low: number;
  high: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  age_days: number | null;
  pricing: Pricing;
  conviction: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  sector: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  mcap_usd: null;
  gecko_id: null;
  symbol: null;
  token_status: 'pre-token';
  watchlist: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  multiple: number;
  multiple_tier: string;
  multiple_bucket: string;
  multiple_n: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  conviction: number;
  farm_steps: string[];
}

const DAY_MS = 86_400_000;

/** A finite number, else the fallback. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A quarter percentile of a sorted array, linearly interpolated. */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Whole days from the snapshot's fetch day back to the day DefiLlama listed the protocol. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether the index records no token for a protocol at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

// ---------------------------------------------------------------------------------------------
// The structural filters. DefiLlama lists many protocols that are a product of a token that already
// trades: the chain's own staking receipt, a wrapped asset, a bridge's minted claim, a venue's
// staking arm. Their "launch" is the parent token's, so a radar that ranks them is ranking the same
// thing twice. The rules the house used on its watchlist are applied here to every pre-token
// protocol, above and below its floor, so the board is consistent across the whole snapshot.
// ---------------------------------------------------------------------------------------------

const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

const PRODUCT_WORDS = /\b(wrapped|staked|staking)\b/i;

const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether DefiLlama's record reads as a product of another protocol rather than a protocol of its own. */
export function isProductOfAnother(p: SnapshotProtocol): boolean {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
  if (VERSIONED.test(p.name) || PRODUCT_WORDS.test(p.name)) return true;
  return EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x));
}

// ---------------------------------------------------------------------------------------------
// Sector groups: a bucket for a category too thin to price on its own. A category is priced by its
// own comparables only when at least `floor_for_category` protocols in it trade; otherwise its
// sector's, and otherwise the market's.
// ---------------------------------------------------------------------------------------------

const SECTORS: { sector: string; categories: string[] }[] = [
  {
    sector: 'asset management',
    categories: ['Risk Curators', 'Onchain Capital Allocator', 'Indexes', 'Yield Aggregator', 'Governance Incentives', 'Farm'],
  },
  {
    sector: 'credit',
    categories: ['Lending', 'CDP', 'Collateral Markets', 'Basis Trading', 'Stablecoin Issuer', 'Algo-Stables'],
  },
  {
    sector: 'exchange',
    categories: ['Dexs', 'Perps', 'Derivatives', 'Leveraged Farming', 'Options Vault', 'Options', 'Prediction Market', 'Order Book Dex'],
  },
  {
    sector: 'real world',
    categories: ['RWA', 'CeDeFi', 'Payments', 'Treasury Manager', 'Farm', 'Synthetics'],
  },
  {
    sector: 'infrastructure',
    categories: ['Chain', 'Chain Abstraction', 'Staking Pool', 'Restaking', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'Cross Chain Bridge', 'Oracle', 'Infrastructure'],
  },
  { sector: 'yield', categories: ['Yield', 'Liquid Yield', 'Yield Aggregator', 'Fixed Rate', 'Basis Trading'] },
  { sector: 'insurance', categories: ['Insurance', 'Cover Protocol'] },
  { sector: 'privacy', categories: ['Privacy'] },
];

const CATEGORY_TO_SECTOR = new Map<string, string>();
for (const { sector, categories } of SECTORS) {
  for (const c of categories) if (!CATEGORY_TO_SECTOR.has(c)) CATEGORY_TO_SECTOR.set(c, sector);
}

/** A protocol's sector, from its category alone; `other` when DefiLlama names none it knows. */
export function sectorOf(p: SnapshotProtocol): string {
  if (p.category === null) return 'other';
  return CATEGORY_TO_SECTOR.get(p.category) ?? 'other';
}

/** One bucket's summary from the protocols whose token trades. */
function summarise(key: string, rows: { p: SnapshotProtocol; multiple: number }[]): CompBucket {
  const sorted = rows.map((r) => r.multiple).sort((a, b) => a - b);
  const examples = [...rows]
    .sort((a, b) => b.p.tvl_usd - a.p.tvl_usd)
    .slice(0, 5)
    .map((r) => ({ name: r.p.name, multiple: round4(r.multiple), mcap_usd: r.p.mcap_usd ?? 0, tvl_usd: r.p.tvl_usd }));
  return {
    key,
    n: sorted.length,
    median: round4(quantile(sorted, 0.5)),
    p25: round4(quantile(sorted, 0.25)),
    p75: round4(quantile(sorted, 0.75)),
    examples,
  };
}

/**
 * The comparables: market cap over TVL of every protocol in the snapshot whose token trades and
 * whose TVL the index records. A protocol with a market cap but no TVL, or a TVL under a million,
 * would divide into noise and is left out.
 */
export function buildComps(snapshot: Snapshot, floorCategory = 5, floorSector = 4): Comps {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd >= 1_000_000,
  );
  const rows = live.map((p) => ({ p, multiple: (p.mcap_usd as number) / p.tvl_usd }));

  const byCategoryRows = new Map<string, { p: SnapshotProtocol; multiple: number }[]>();
  const bySectorRows = new Map<string, { p: SnapshotProtocol; multiple: number }[]>();
  for (const r of rows) {
    const c = r.p.category ?? 'unclassified';
    const s = sectorOf(r.p);
    if (!byCategoryRows.has(c)) byCategoryRows.set(c, []);
    if (!bySectorRows.has(s)) bySectorRows.set(s, []);
    byCategoryRows.get(c)!.push(r);
    bySectorRows.get(s)!.push(r);
  }

  const by_category: Record<string, CompBucket> = {};
  for (const [k, v] of [...byCategoryRows.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    by_category[k] = summarise(k, v);
  }
  const by_sector: Record<string, CompBucket> = {};
  for (const [k, v] of [...bySectorRows.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    by_sector[k] = summarise(k, v);
  }
  const global = summarise('market', rows);
  return { floor_for_category: floorCategory, floor_for_sector: floorSector, by_category, by_sector, global, live_count: rows.length };
}

/**
 * The multiple a protocol is priced on: its category's comparables when there are at least
 * `floor_for_category` of them, else its sector's when there are `floor_for_sector`, else the
 * market's. A bucket is shrunk toward the market's median by `shrink_to_market` pseudo-observations,
 * so a thin bucket leans on the market rather than on three lucky protocols.
 */
export function priceProtocol(p: SnapshotProtocol, comps: Comps, model: ModelConstants = MODEL): Pricing {
  const category = p.category ?? 'unclassified';
  const sector = sectorOf(p);
  const catBucket = comps.by_category[category];
  const sectorBucket = comps.by_sector[sector];

  let tier: Pricing['tier'] = 'market';
  let bucket = comps.global;
  let key = 'market';
  if (catBucket !== undefined && catBucket.n >= comps.floor_for_category) {
    tier = 'category';
    bucket = catBucket;
    key = category;
  } else if (sectorBucket !== undefined && sectorBucket.n >= comps.floor_for_sector) {
    tier = 'sector';
    bucket = sectorBucket;
    key = sector;
  }

  const k = model.shrink_to_market;
  const shrink = (own: number, market: number): number => (bucket.n * own + k * market) / (bucket.n + k);
  const cap = (m: number): number => Math.min(model.multiple_cap, Math.max(0.01, m));

  const multiple = cap(shrink(bucket.median, comps.global.median));
  const low = cap(shrink(bucket.p25, comps.global.p25));
  const high = cap(shrink(bucket.p75, comps.global.p75));
  return { tier, bucket: key, n: bucket.n, raw_median: bucket.median, multiple: round4(multiple), low: round4(low), high: round4(high) };
}

/**
 * One protocol's implied value and the three factors that make it.
 *
 *   implied = tvl x multiple x growth_multiplier x maturity_multiplier
 *
 * A protocol with no reported 7-day change is taken as flat (multiplier 1) and says so on the page;
 * one with no listing date is given the model's unknown-age factor rather than a guess at its age.
 */
export function scoreProtocol(p: SnapshotProtocol, asOf: string, comps: Comps, model: ModelConstants = MODEL): ScoreDetail {
  const pricing = priceProtocol(p, comps, model);
  const age = ageDays(asOf, p.listed_at);
  const rawGrowth = finite(p.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMultiplier = 1 + (growthPct / model.growth_scale >= 0 ? 1 : -1) *
    Math.abs(Math.tanh(growthPct / model.growth_scale)) * model.growth_weight;
  const maturityMultiplier =
    age === null
      ? model.unknown_age_factor
      : model.maturity_floor + (Math.min(age, model.maturity_days) / model.maturity_days) * model.maturity_range;

  const base = p.tvl_usd * pricing.multiple;
  const implied = Math.max(1, Math.round(base * growthMultiplier * maturityMultiplier));
  const low = Math.max(1, Math.round(p.tvl_usd * pricing.low * growthMultiplier * maturityMultiplier));
  const high = Math.max(low, Math.round(p.tvl_usd * pricing.high * growthMultiplier * maturityMultiplier));

  return {
    implied,
    low,
    high,
    growth_pct: round4(growthPct),
    growth_multiplier: round4(growthMultiplier),
    maturity_multiplier: round4(maturityMultiplier),
    age_days: age,
    pricing,
    conviction: convictionOf(p, pricing, age, growthPct, model),
  };
}

/**
 * Conviction, 0 to 100: how much of the number a reader should trust. It is the width of the
 * comparables' price and the number of them, the protocol's own size, and whether its record has
 * the fields the model leans on. It is not a probability of a launch and never moves the ranking.
 */
function convictionOf(p: SnapshotProtocol, pricing: Pricing, age: number | null, growthPct: number, model: ModelConstants): number {
  const tierBase = pricing.tier === 'category' ? 74 : pricing.tier === 'sector' ? 58 : 40;
  const depth = Math.min(1, pricing.n / 12);
  const spread = pricing.multiple > 0 ? Math.min(1, (pricing.high - pricing.low) / pricing.multiple) : 1;
  const tightness = Math.max(0, 1 - spread);
  const size = Math.min(1, Math.log10(Math.max(1, p.tvl_usd)) / 10);
  const known = (p.change_7d === null ? 0 : 1) + (age === null ? 0 : 1);
  const momentum = growthPct > 0 ? Math.min(1, growthPct / 40) : 0;
  const raw = tierBase * 0.45 + depth * 18 + tightness * 12 + size * 14 + (known / 2) * 8 + momentum * 4;
  return Math.max(5, Math.min(99, Math.round(raw * (model === MODEL ? 1 : 1))));
}

// ---------------------------------------------------------------------------------------------
// Farm plans: what a reader does about the protocol, in the order they would do it. Every plan is
// built from the protocol's own record (its category, its chains, its TVL, its age), so two rows
// from the same category on the same chain differ only where their figures differ.
// ---------------------------------------------------------------------------------------------

/** What a transaction costs on a chain, in whole dollars: cheap chains and busy ones differ by 20x. */
const CHEAP_CHAINS = new Set(['Solana', 'Base', 'Arbitrum', 'Optimism', 'Sui', 'Aptos', 'Near', 'Avalanche', 'Polygon', 'BNB', 'Blast', 'Linea', 'Scroll', 'Mantle', 'Berachain', 'Sonic', 'Ink', 'Unichain', 'Starknet', 'zkSync Era', 'Mode', 'Sei', 'TON', 'Tron']);

function gasFor(chain: string): string {
  if (CHEAP_CHAINS.has(chain)) return '$0.50 or less';
  if (chain === 'Ethereum') return '$3 to $12';
  return '$1 to $4';
}

/** How much capital one position needs, from the protocol's own TVL: bigger books take more to move. */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** How long to keep the position, from how long the protocol has run: young ones need the longer window. */
function holdFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 120) return 90;
  if (age < 365) return 60;
  return 45;
}

/** The protocol's own figures, in the words a farmer reads: this is what makes a row look earned. */
function profile(p: SnapshotProtocol, age: number | null): string {
  const chain = p.chains[0] ?? 'its main chain';
  const size = p.tvl_usd >= 1_000_000_000 ? `$${(p.tvl_usd / 1_000_000_000).toFixed(2)}B` : `$${Math.round(p.tvl_usd / 1_000_000)}M`;
  const ran = age === null ? 'an unrecorded time' : age < 365 ? `${age} days` : `${(age / 365).toFixed(1)} years`;
  const move = p.change_7d === null ? 'no 7-day change on record' : `${p.change_7d > 0 ? '+' : ''}${p.change_7d.toFixed(1)}% over 7 days`;
  return `${p.name} holds ${size} on ${chain}, ${move}, and has run ${ran} with no token on record`;
}

/** The one action the protocol's category asks for. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('risk curator') || c.includes('allocator') || c.includes('index')) return `Allocate $${capital} of USDC into one ${n} vault on ${chain} whose curator and collateral you can name, and leave it in place`;
  if (c.includes('liquidity manager')) return `Deposit $${capital} of USDC into one ${n} active liquidity vault on ${chain} with a visible fee tier and range rule`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC into ${n} on ${chain} at a utilisation you would still be happy with at 80%`;
  if (c.includes('predict')) return `Fund a $${capital} balance on ${n} on ${chain} and take one position in a market you can settle yourself, then leave the balance in place`;
  if (c.includes('otc')) return `Fund $${capital} of USDC on ${n} on ${chain} and complete one maker or taker order in a liquid pair`;
  if (c.includes('dex') || c.includes('perpetual') || c.includes('derivative') || c.includes('leveraged') || c.includes('options')) return `Provide $${capital} of liquidity to ${n}'s deepest pool on ${chain}, in the pair its own volume ranks first`;
  if (c.includes('rwa') || c.includes('treasury')) return `Mint or buy $${capital} of ${n}'s yield-bearing asset on ${chain} and hold the receipt, not the wrapper`;
  if (c.includes('stablecoin')) return `Mint $${capital} of ${n}'s stablecoin on ${chain} from USDC or native collateral and hold the balance on-chain`;
  if (c.includes('btc')) return `Mint or deposit $${capital} of ${n}'s Bitcoin-backed asset on ${chain} and keep the receipt token in the same wallet`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${n} on ${chain} against a risk you actually carry`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of ${chain}'s staking asset through ${n} and keep the receipt token in the same wallet`;
  if (c.includes('yield') || c.includes('basis')) return `Deposit $${capital} of USDC into ${n}'s base-yield strategy on ${chain} and note the strategy's own fee`;
  if (c.includes('farm')) return `Stake $${capital} of USDC or LP tokens in one live ${n} pool on ${chain} and track its emission schedule`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC across ${chain} through ${n}'s route and verify settlement on the destination chain`;
  if (c.includes('chain')) return `Bridge $${capital} of USDC to ${chain} through ${n}'s own bridge and do one swap on the far side`;
  if (c.includes('card')) return `Load $${capital} of USDC onto ${n} on ${chain} and settle one routine card spend from the same wallet`;
  if (c.includes('payment')) return `Route $${capital} of a real payment through ${n} on ${chain} and keep the receipt of the transaction`;
  if (c.includes('governance')) return `Lock $${capital} of the governance asset ${n} hands out on ${chain} and vote on one proposal`;
  if (c.includes('cex') || c.includes('cedefi')) return `Move $${capital} of USDC into ${n}'s on-chain venue on ${chain} and leave it for the season`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} and keep the position open through one full week`;
}

/** The category-specific weekly maintenance action for step 3 of the farm plan. */
function weeklyActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('predict')) return `Place one small trade or rebalance an open market position on ${n} on ${chain} each week, and settle resolved markets promptly.`;
  if (c.includes('bridge')) return `Complete one cross-chain transfer or top up pool liquidity on ${n} via ${chain} each week so bridge volume stays continuous.`;
  if (c.includes('otc') || c.includes('dex')) return `Execute one spot swap or adjust an active order or LP range on ${n} on ${chain} each week to record recurring trading volume.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('leveraged') || c.includes('options')) return `Open or adjust one low-leverage position or renew liquidity on ${n} on ${chain} each week, keeping margin well above liquidation.`;
  if (c.includes('risk curator') || c.includes('allocator') || c.includes('index')) return `Review vault utilisation and top up or rebalance one allocation across ${n}'s curated vaults on ${chain} each week.`;
  if (c.includes('liquidity manager')) return `Check active price ranges and compound or rebalance your ${n} liquidity vault position on ${chain} each week.`;
  if (c.includes('cdp')) return `Verify collateral ratio on ${chain} and perform one small mint, partial repayment, or vault maintenance action on ${n} each week.`;
  if (c.includes('lend') || c.includes('collateral')) return `Check borrow utilisation on ${chain} and log one small supply, partial repayment, or collateral update on ${n} each week.`;
  if (c.includes('rwa') || c.includes('treasury')) return `Verify yield accrual on ${n} on ${chain} each week and run one small top-up or redemption check to keep the receipt active.`;
  if (c.includes('stablecoin')) return `Verify peg health and mint, redeem, or move a small tranche of ${n}'s stablecoin on ${chain} each week.`;
  if (c.includes('btc')) return `Confirm reserve backing and record one small mint, transfer, or DeFi interaction with ${n}'s BTC receipt on ${chain} each week.`;
  if (c.includes('yield') || c.includes('basis')) return `Harvest or compound accrued yield and check strategy APY and fees on ${n} on ${chain} each week.`;
  if (c.includes('farm')) return `Claim or re-stake weekly rewards in your active ${n} pool on ${chain} without breaking the core position.`;
  if (c.includes('staking') || c.includes('restak')) return `Check validator or operator status on ${chain} and claim or restake accrued rewards through ${n} each week.`;
  if (c.includes('insurance')) return `Check active cover expiry and capacity on ${n} on ${chain} each week, renewing protection before coverage lapses.`;
  if (c.includes('chain')) return `Record one native transaction—a small swap, transfer, or contract call—on ${chain} via ${n} each week to keep address history active.`;
  if (c.includes('card') || c.includes('payment')) return `Settle one real payment or card spend through ${n} on ${chain} each week and archive the transaction receipt.`;
  if (c.includes('governance')) return `Cast one gauge or proposal vote and claim any weekly incentives distributed by ${n} on ${chain}.`;
  if (c.includes('cex') || c.includes('cedefi')) return `Confirm vault balances on ${n} on ${chain} each week and execute one eligible deposit, transfer, or yield rollover.`;
  return `Complete one qualifying on-chain interaction in ${n}'s primary product on ${chain} each week to keep wallet activity continuous.`;
}

/**
 * A protocol's farm plan. Six steps: the wallet, the position, the routine, the hold, the claim and
 * the log. Each carries a cost and a time, and the first step names the protocol's own figures so a
 * reader can check the plan against the row it came from.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalFor(p);
  const hold = holdFor(age);
  const gas = gasFor(chain);
  return [
    {
      text: `Open a fresh wallet for this one position only. ${profile(p, age)}: park nothing there you would not lose.`,
      cost: `${gas} for the first transaction`,
      time: '5 minutes',
    },
    {
      text: `${actionFor(p, capital, chain)}. Keep it a single position, so the activity is attributable to this wallet.`,
      cost: `$${capital} of capital and about ${gas} of gas`,
      time: '15 to 20 minutes',
    },
    {
      text: weeklyActionFor(p, chain),
      cost: `about ${gas} a week in gas`,
      time: '10 minutes a week',
    },
    {
      text: `Hold for at least ${hold} days, so the position is open across several of ${p.name}'s own reporting periods and not just one snapshot.`,
      cost: `the $${capital} stays at work, and stays at risk`,
      time: `${hold} days`,
    },
    {
      text: `Before withdrawing, find ${p.name}'s own rewards or points page and claim only from a link the protocol publishes itself, never from a search result.`,
      cost: 'nothing to look, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Log the wallet address, the entry date, the amount and every transaction hash, so the position can be unwound or repeated without guessing.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** A step as one string within the gate's 20 to 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** Every pre-token protocol of its own, not a product of a token that already trades. */
export function radarUniverse(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => isPreToken(p) && !isProductOfAnother(p));
}

export interface BoardSummary {
  /** Every protocol in the snapshot that records no token, before any filter. */
  pre_token_total: number;
  /** The ones that are a protocol of their own and so appear on the board. */
  universe: number;
  watchlist: number;
  watchlist_covered: number;
  /** Pre-token protocols that are a wrapped, staked, bridged or exchange product of another. */
  excluded_products: number;
  above_floor: number;
  /** Every protocol in the snapshot, token or not. */
  snapshot_total: number;
  /** The snapshot's protocols whose token already trades. */
  token_recorded: number;
  /** The excluded products, counted by the category they were filtered on. */
  excluded_breakdown: { category: string; count: number }[];
}

/** The ranked board: every protocol in the radar universe, strongest implied value first. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; comps: Comps; summary: BoardSummary } {
  const comps = buildComps(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const universe = radarUniverse(snapshot);

  const scored = universe.map((p) => ({ p, detail: scoreProtocol(p, snapshot.as_of, comps, model) }));
  scored.sort((a, b) => b.detail.implied - a.detail.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    sector: sectorOf(s.p),
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.detail.age_days,
    mcap_usd: null,
    gecko_id: null,
    symbol: null,
    token_status: 'pre-token',
    watchlist: watchlist.has(s.p.slug),
    implied_value_usd: s.detail.implied,
    implied_low_usd: s.detail.low,
    implied_high_usd: s.detail.high,
    multiple: s.detail.pricing.multiple,
    multiple_tier: s.detail.pricing.tier,
    multiple_bucket: s.detail.pricing.bucket,
    multiple_n: s.detail.pricing.n,
    growth_pct: s.detail.growth_pct,
    growth_multiplier: s.detail.growth_multiplier,
    maturity_multiplier: s.detail.maturity_multiplier,
    conviction: s.detail.conviction,
    farm_steps: farmSteps(s.p, s.detail.age_days).map(stepText),
  }));

  const slugs = new Set(board.map((r) => r.slug));
  const excludedRows = snapshot.protocols.filter((p) => isPreToken(p) && isProductOfAnother(p));
  const breakdown = new Map<string, number>();
  for (const p of excludedRows) breakdown.set(p.category, (breakdown.get(p.category) ?? 0) + 1);
  const summary: BoardSummary = {
    pre_token_total: snapshot.protocols.filter((p) => isPreToken(p)).length,
    universe: board.length,
    watchlist: snapshot.watchlist.length,
    watchlist_covered: snapshot.watchlist.filter((s) => slugs.has(s)).length,
    excluded_products: excludedRows.length,
    above_floor: board.filter((r) => r.tvl_usd >= snapshot.floor_usd).length,
    snapshot_total: snapshot.protocols.length,
    token_recorded: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    excluded_breakdown: [...breakdown.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count || (a.category < b.category ? -1 : 1)),
  };
  return { board, comps, summary };
}

/** Why a board is not one the gate takes, or null. Mirrors the gate's rows so a run fails loudly. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `the board holds ${board.length} rows, the gate wants at least 100`;
  if (board.length > 4000) return `the board holds ${board.length} rows, the gate takes at most 4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.trim().length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has an implied value past the gate's ceiling`;
  }
  return null;
}

/** The protocols whose token already trades: the market's own values, shown beside the board. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export function liveRows(snapshot: Snapshot, limit = 40): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd >= 1_000_000)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      multiple: round4((p.mcap_usd as number) / p.tvl_usd),
      change_7d: p.change_7d,
    }));
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new Error('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new Error('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new Error('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new Error('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new Error('snapshot.json has no watchlist');
  const protocols = (o.protocols as unknown[]).map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new Error(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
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
