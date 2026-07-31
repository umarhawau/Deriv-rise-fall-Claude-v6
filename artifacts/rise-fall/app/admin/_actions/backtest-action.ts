"use server";

import { db } from "@workspace/db";
import { tradeLogsTable } from "@workspace/db/schema";
import { eq, and, ne, desc } from "drizzle-orm";
import {
  runErGateBacktest,
  runSymbolDisableBacktest,
  runMarketProfileBacktest,
  runExpiryFilterBacktest,
  type ErGateThresholds,
  type MarketProfileMap,
  type SymbolDirectionKey,
  type ExpiryFilterSpec,
  type BacktestResult,
} from "@/lib/backtest";

export type { ErGateThresholds, MarketProfileMap, SymbolDirectionKey, ExpiryFilterSpec, BacktestResult };

export type BacktestMode =
  | { kind: "er-gate"; proposed: ErGateThresholds }
  | { kind: "symbol-disable"; disables: SymbolDirectionKey[] }
  | { kind: "market-profile"; proposedProfiles: MarketProfileMap }
  | { kind: "expiry-filter"; filters: ExpiryFilterSpec[] };

export async function runBacktestAction(
  mode: BacktestMode,
  windowSize: number,
): Promise<{ success: true; data: BacktestResult } | { success: false; error: string }> {
  const size = Math.max(10, Math.min(windowSize, 2000));

  try {
    const rows = await db
      .select({
        noiseAtEntry:   tradeLogsTable.noiseAtEntry,
        effectiveMode:  tradeLogsTable.effectiveMode,
        direction:      tradeLogsTable.direction,
        status:         tradeLogsTable.status,
        pnl:            tradeLogsTable.pnl,
        symbol:         tradeLogsTable.symbol,
        durationTarget: tradeLogsTable.durationTarget,
        durationUnit:   tradeLogsTable.durationUnit,
      })
      .from(tradeLogsTable)
      .where(
        and(
          eq(tradeLogsTable.executionType, "GHOST"),
          ne(tradeLogsTable.status, "PENDING"),
        ),
      )
      .orderBy(desc(tradeLogsTable.createdAt))
      .limit(size);

    const trades = rows.map((r) => ({
      noiseAtEntry:   parseFloat(r.noiseAtEntry ?? "0"),
      effectiveMode:  r.effectiveMode ?? "",
      direction:      r.direction ?? "",
      status:         r.status ?? "",
      pnl:            r.pnl != null ? parseFloat(r.pnl) : null,
      symbol:         r.symbol ?? "",
      durationTarget: r.durationTarget ?? 0,
      durationUnit:   r.durationUnit ?? "t",
    }));

    let result: BacktestResult;
    if (mode.kind === "er-gate") {
      result = runErGateBacktest(trades, mode.proposed);
    } else if (mode.kind === "symbol-disable") {
      result = runSymbolDisableBacktest(trades, mode.disables);
    } else if (mode.kind === "market-profile") {
      result = runMarketProfileBacktest(trades, mode.proposedProfiles);
    } else {
      result = runExpiryFilterBacktest(trades, mode.filters);
    }

    return { success: true, data: result };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
