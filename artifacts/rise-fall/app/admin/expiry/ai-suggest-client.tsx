"use client";

import { useState } from "react";
import { suggestExpiryDurations } from "./ai-suggest-action";
import type { ExpirySuggestResponse, ExpiryRecommendation } from "./ai-suggest-action";
import BacktestPanel from "@/components/admin/backtest-panel";
import type { BestExpiryRow } from "./expiry-client";
import { getSymbolDisplayName } from "@/lib/active-symbols-display-names";

interface Props {
  bestExpiries: BestExpiryRow[];
  minSample: number;
}

type Status = "idle" | "loading" | "review" | "error";

const CONFIDENCE_STYLE: Record<string, { badge: string; label: string }> = {
  high:   { badge: "bg-emerald-500/15 border-emerald-500/30 text-emerald-400", label: "High" },
  medium: { badge: "bg-amber-500/15 border-amber-500/30 text-amber-400",       label: "Med"  },
  low:    { badge: "bg-zinc-700/40 border-zinc-600 text-zinc-400",             label: "Low"  },
};

function WrPill({ wr }: { wr: number }) {
  const color = wr >= 58 ? "text-emerald-400" : wr >= 52 ? "text-blue-400" : wr >= 48 ? "text-amber-400" : "text-rose-400";
  return <span className={`font-bold font-mono ${color}`}>{wr.toFixed(1)}%</span>;
}

function DirectionBadge({ dir }: { dir: "CALL" | "PUT" }) {
  return dir === "CALL"
    ? <span className="text-emerald-400 font-bold text-[10px]">↑ CALL</span>
    : <span className="text-rose-400 font-bold text-[10px]">↓ PUT</span>;
}

export default function ExpiryAISuggest({ bestExpiries, minSample }: Props) {
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<ExpirySuggestResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [showThinking, setShowThinking] = useState(false);
  const [filter, setFilter] = useState<"all" | "changed">("changed");

  async function handleSuggest() {
    setStatus("loading");
    setErrorMsg("");
    setResult(null);
    setShowThinking(false);
    const res = await suggestExpiryDurations(bestExpiries, minSample);
    if (!res.success) {
      setErrorMsg(res.error);
      setStatus("error");
      return;
    }
    setResult(res.data);
    setStatus("review");
  }

  function handleDismiss() {
    setStatus("idle");
    setResult(null);
    setErrorMsg("");
  }

  const visible: ExpiryRecommendation[] = result
    ? (filter === "changed" ? result.recommendations.filter(r => r.changed) : result.recommendations)
    : [];

  // Build expiry-filter specs for backtest
  const backtestFilters = result?.recommendations.map(r => ({
    symbol: r.symbol,
    direction: r.direction,
    recommendedExpiry: r.recommendedExpiry,
  })) ?? [];

  return (
    <div className="rounded-xl border border-violet-500/25 bg-violet-500/5 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-violet-500/20">
        <div className="flex items-center gap-2.5">
          <span className="text-base">🤖</span>
          <div>
            <p className="text-xs font-bold text-violet-300">AI Suggest — Optimal Expiry Durations</p>
            <p className="text-[10px] text-zinc-500">
              Analyzes win rate vs trade duration per symbol · NVIDIA Nemotron-3-Super-120B · reasoning enabled
            </p>
          </div>
        </div>

        {(status === "idle" || status === "error") && (
          <button
            onClick={handleSuggest}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold transition-colors shadow-sm"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.347.347a3.1 3.1 0 00-.618 1.395l-.143.573A2 2 0 0114.28 20H9.72a2 2 0 01-1.948-1.552l-.143-.573a3.1 3.1 0 00-.618-1.395l-.347-.347z" />
            </svg>
            AI Suggest Expiry
          </button>
        )}

        {status === "loading" && (
          <div className="flex items-center gap-2 text-xs text-violet-300">
            <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            Analyzing expiry performance data…
          </div>
        )}
      </div>

      {status === "error" && (
        <div className="px-4 py-3 bg-rose-500/10 border-b border-rose-500/20">
          <p className="text-xs text-rose-400">{errorMsg}</p>
        </div>
      )}

      {result && (status === "review" || status === "error") && (
        <div>
          {/* Summary */}
          <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-900/40">
            <p className="text-[11px] text-zinc-300 leading-relaxed">{result.summary}</p>
            <div className="flex items-center gap-2 mt-2 text-[10px] text-zinc-500">
              <span>{result.recommendations.length} symbols analysed ·</span>
              <span className="text-amber-400 font-medium">{result.recommendations.filter(r => r.changed).length} with a different AI-recommended expiry</span>
            </div>
          </div>

          {/* Filter tabs */}
          <div className="flex items-center gap-1 px-4 py-2 border-b border-zinc-800">
            {(["changed", "all"] as const).map(f => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1 rounded-md text-[10px] font-bold transition-colors ${
                  filter === f
                    ? "bg-violet-500/20 text-violet-300 border border-violet-500/30"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {f === "changed" ? `Changed (${result.recommendations.filter(r => r.changed).length})` : `All (${result.recommendations.length})`}
              </button>
            ))}
          </div>

          {/* Recommendations table */}
          {visible.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-zinc-500">
              {filter === "changed"
                ? "AI confirms current best expiries are already optimal for all symbols."
                : "No recommendations available."}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 bg-zinc-900/60">
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">Symbol</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">Dir</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">Current Best</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">AI Recommends</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-semibold">Rec WR</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-semibold">Trades</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">Confidence</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-semibold">Rationale</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(r => {
                    const cs = CONFIDENCE_STYLE[r.confidence] ?? CONFIDENCE_STYLE.low;
                    return (
                      <tr key={`${r.symbol}-${r.direction}`} className="border-b border-zinc-800/60 hover:bg-zinc-800/20 transition-colors">
                        <td className="px-3 py-2.5 font-medium text-white">{getSymbolDisplayName(r.symbol)}</td>
                        <td className="px-3 py-2.5"><DirectionBadge dir={r.direction} /></td>
                        <td className="px-3 py-2.5">
                          <span className={`px-2 py-0.5 rounded font-mono font-bold text-[11px] ${r.changed ? "bg-zinc-800 text-zinc-400" : "bg-violet-500/15 text-violet-300"}`}>
                            {r.currentBestExpiry}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`px-2 py-0.5 rounded font-mono font-bold text-[11px] ${r.changed ? "bg-violet-500/20 text-violet-200" : "bg-zinc-800/50 text-zinc-500"}`}>
                            {r.recommendedExpiry}
                            {r.changed && <span className="ml-1 text-amber-400">★</span>}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <WrPill wr={r.recommendedWr} />
                        </td>
                        <td className="px-3 py-2.5 text-right text-zinc-300">{r.trades}</td>
                        <td className="px-3 py-2.5">
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-bold ${cs.badge}`}>
                            {cs.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-zinc-400 max-w-xs">
                          <span className="line-clamp-2 text-[10px]">{r.rationale}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Counterfactual Backtest */}
          <div className="px-4 py-4 border-t border-zinc-800">
            <BacktestPanel
              key={JSON.stringify(backtestFilters)}
              mode={{ kind: "expiry-filter", filters: backtestFilters }}
              defaultWindow={200}
            />
          </div>

          {/* Thinking */}
          {result.thinking && (
            <div className="px-4 pb-3">
              <button
                onClick={() => setShowThinking(v => !v)}
                className="text-[10px] text-zinc-500 hover:text-zinc-400 transition-colors"
              >
                {showThinking ? "▾" : "▸"} {showThinking ? "Hide" : "Show"} model reasoning
              </button>
              {showThinking && (
                <pre className="mt-2 text-[10px] text-zinc-500 leading-relaxed whitespace-pre-wrap font-mono bg-zinc-950/60 rounded-lg p-3 max-h-48 overflow-y-auto border border-zinc-800">
                  {result.thinking}
                </pre>
              )}
            </div>
          )}

          {/* Actions */}
          <div className="px-4 py-3 border-t border-zinc-800 flex items-center justify-between gap-3">
            <p className="text-[10px] text-zinc-600 italic">
              These recommendations are for your review. Use the expiry data to inform manual trading config changes.
            </p>
            <button
              onClick={handleDismiss}
              className="text-xs text-zinc-400 hover:text-zinc-200 transition-colors border border-zinc-700 px-3 py-1.5 rounded-lg"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
