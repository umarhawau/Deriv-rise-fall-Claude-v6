/**
 * Pure counterfactual backtest simulation.
 * No DB access here — pass in pre-fetched trade snapshots.
 */

import { classifyMarket, type MarketType } from './market-classifier';

export interface TradeSnapshot {
  noiseAtEntry: number;
  effectiveMode: string; // "SNIPER" | "BALANCED" | "AGGRESSIVE"
  direction: string;     // "CALL" | "PUT"
  status: string;        // "WIN" | "LOSS"
  pnl: number | null;
  symbol: string;
  durationTarget?: number;
  durationUnit?: string;
}

export interface ErGateThresholds {
  sniperCallErMin: number;
  sniperPutErMin: number;
  balancedCallErMin: number;
  balancedPutErMin: number;
  aggressiveCallErMin: number;
  aggressivePutErMin: number;
}

export type MarketProfileMap = Partial<Record<MarketType, ErGateThresholds>>;

export interface SymbolDirectionKey {
  symbol: string;
  direction: "CALL" | "PUT";
}

export interface ExpiryFilterSpec {
  symbol: string;
  direction: "CALL" | "PUT";
  recommendedExpiry: string; // e.g. "5t", "30s", "1m"
}

export interface BacktestStats {
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number | null; // null if no resolved trades
  totalPnl: number;
}

export interface BacktestResult {
  windowSize: number;        // total trades in the window
  current: BacktestStats;
  proposed: BacktestStats;
  winRateDelta: number | null; // percentage-points; null if either side has no data
  pnlDelta: number;            // proposed.totalPnl - current.totalPnl
  tradesAffected: number;      // count of trades whose outcome changes between current & proposed
  looseningNote: boolean;      // true when proposed gate is looser (can't show upside)
}

// ─── helpers ────────────────────────────────────────────────────────────────

function computeStats(trades: TradeSnapshot[]): BacktestStats {
  const wins   = trades.filter(t => t.status === "WIN").length;
  const losses = trades.filter(t => t.status === "LOSS").length;
  const total  = wins + losses;
  const totalPnl = trades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
  return {
    tradeCount: trades.length,
    wins,
    losses,
    winRate: total > 0 ? (wins / total) * 100 : null,
    totalPnl,
  };
}

/** Map a trade to the ER gate minimum for its mode/direction from a given threshold set. */
function gateFor(trade: TradeSnapshot, thresholds: ErGateThresholds): number {
  const mode = trade.effectiveMode?.toUpperCase();
  const dir  = trade.direction?.toUpperCase();
  if (mode === "SNIPER"     && dir === "CALL") return thresholds.sniperCallErMin;
  if (mode === "SNIPER"     && dir === "PUT")  return thresholds.sniperPutErMin;
  if (mode === "BALANCED"   && dir === "CALL") return thresholds.balancedCallErMin;
  if (mode === "BALANCED"   && dir === "PUT")  return thresholds.balancedPutErMin;
  if (mode === "AGGRESSIVE" && dir === "CALL") return thresholds.aggressiveCallErMin;
  if (mode === "AGGRESSIVE" && dir === "PUT")  return thresholds.aggressivePutErMin;
  return 0;
}

function formatExpiryLocal(target: number, unit: string): string {
  if (unit === 't') return `${target}t`;
  if (unit === 's') {
    if (target < 60) return `${target}s`;
    const mins = Math.floor(target / 60);
    const secs = target % 60;
    return secs === 0 ? `${mins}m` : `${mins}m${secs}s`;
  }
  if (unit === 'm') return `${target}m`;
  return `${target}${unit}`;
}

// ─── ER-gate backtest ────────────────────────────────────────────────────────

export function runErGateBacktest(
  trades: TradeSnapshot[],
  proposed: ErGateThresholds,
): BacktestResult {
  const resolved = trades.filter(t => t.status === "WIN" || t.status === "LOSS");

  let tightenedCount = 0;

  const proposedTrades = resolved.filter(trade => {
    const gate = gateFor(trade, proposed);
    const passes = trade.noiseAtEntry >= gate;
    if (!passes) tightenedCount++;
    return passes;
  });

  const looseningNote = tightenedCount === 0;

  const current      = computeStats(resolved);
  const proposedStats = computeStats(proposedTrades);

  const winRateDelta =
    current.winRate != null && proposedStats.winRate != null
      ? proposedStats.winRate - current.winRate
      : null;

  return {
    windowSize:     resolved.length,
    current,
    proposed:       proposedStats,
    winRateDelta,
    pnlDelta:       proposedStats.totalPnl - current.totalPnl,
    tradesAffected: current.tradeCount - proposedStats.tradeCount,
    looseningNote,
  };
}

// ─── Symbol-disable backtest ─────────────────────────────────────────────────

export function runSymbolDisableBacktest(
  trades: TradeSnapshot[],
  disables: SymbolDirectionKey[],
): BacktestResult {
  const resolved = trades.filter(t => t.status === "WIN" || t.status === "LOSS");

  const disableSet = new Set(
    disables.map(d => `${d.symbol}:${d.direction.toUpperCase()}`)
  );

  const proposedTrades = resolved.filter(
    t => !disableSet.has(`${t.symbol}:${t.direction?.toUpperCase()}`)
  );

  const current       = computeStats(resolved);
  const proposedStats = computeStats(proposedTrades);

  const winRateDelta =
    current.winRate != null && proposedStats.winRate != null
      ? proposedStats.winRate - current.winRate
      : null;

  return {
    windowSize:     resolved.length,
    current,
    proposed:       proposedStats,
    winRateDelta,
    pnlDelta:       proposedStats.totalPnl - current.totalPnl,
    tradesAffected: current.tradeCount - proposedStats.tradeCount,
    looseningNote:  false,
  };
}

// ─── Market-profile backtest ─────────────────────────────────────────────────

/**
 * Simulate the effect of changing per-market-type ER gate thresholds.
 * Each trade is classified by its symbol's market type and the corresponding
 * proposed thresholds are applied.
 */
export function runMarketProfileBacktest(
  trades: TradeSnapshot[],
  proposedProfiles: MarketProfileMap,
): BacktestResult {
  const resolved = trades.filter(t => t.status === "WIN" || t.status === "LOSS");

  let tightenedCount = 0;

  const proposedTrades = resolved.filter(trade => {
    const mt = classifyMarket(trade.symbol);
    const proposed = proposedProfiles[mt];
    if (!proposed) return true; // no proposal for this market type → keep
    const passes = trade.noiseAtEntry >= gateFor(trade, proposed);
    if (!passes) tightenedCount++;
    return passes;
  });

  const current       = computeStats(resolved);
  const proposedStats = computeStats(proposedTrades);

  return {
    windowSize:     resolved.length,
    current,
    proposed:       proposedStats,
    winRateDelta:
      current.winRate != null && proposedStats.winRate != null
        ? proposedStats.winRate - current.winRate : null,
    pnlDelta:       proposedStats.totalPnl - current.totalPnl,
    tradesAffected: current.tradeCount - proposedStats.tradeCount,
    looseningNote:  tightenedCount === 0,
  };
}

// ─── Expiry-filter backtest ──────────────────────────────────────────────────

/**
 * Simulate focusing only on the AI-recommended optimal expiry per symbol+direction.
 * "Current" = all resolved trades.
 * "Proposed" = only trades whose actual expiry matches the recommended one for
 *               that symbol+direction (all others are treated as skipped).
 */
export function runExpiryFilterBacktest(
  trades: TradeSnapshot[],
  filters: ExpiryFilterSpec[],
): BacktestResult {
  const resolved = trades.filter(t => t.status === "WIN" || t.status === "LOSS");

  const filterMap = new Map<string, string>(
    filters.map(f => [`${f.symbol}:${f.direction.toUpperCase()}`, f.recommendedExpiry])
  );

  const proposedTrades = resolved.filter(t => {
    const key = `${t.symbol}:${(t.direction ?? "").toUpperCase()}`;
    const rec = filterMap.get(key);
    if (!rec) return true; // no recommendation → keep as-is
    const target = t.durationTarget ?? 0;
    const unit   = t.durationUnit   ?? "t";
    const actualExpiry = formatExpiryLocal(target, unit);
    return actualExpiry === rec;
  });

  const current       = computeStats(resolved);
  const proposedStats = computeStats(proposedTrades);

  return {
    windowSize:     resolved.length,
    current,
    proposed:       proposedStats,
    winRateDelta:
      current.winRate != null && proposedStats.winRate != null
        ? proposedStats.winRate - current.winRate : null,
    pnlDelta:       proposedStats.totalPnl - current.totalPnl,
    tradesAffected: current.tradeCount - proposedStats.tradeCount,
    looseningNote:  false,
  };
}
