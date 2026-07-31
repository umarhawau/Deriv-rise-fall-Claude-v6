"use client";

import { useState } from "react";
import { suggestMarketProfiles } from "./ai-suggest-action";
import type { MarketProfileSuggestResponse, MarketProfileInput, ProfileThresholds } from "./ai-suggest-action";
import BacktestPanel from "@/components/admin/backtest-panel";
import type { MarketProfileMap } from "@/lib/backtest";
import type { MarketType } from "@/lib/market-classifier";

interface Props {
  profiles: MarketProfileInput[];
  onApplied: (updates: Record<string, ProfileThresholds>) => void;
}

type Status = "idle" | "loading" | "review" | "applying" | "applied" | "error";

const FIELD_LABELS: { key: keyof ProfileThresholds; label: string; dir: "CALL" | "PUT"; mode: string }[] = [
  { key: "sniperCallErMin",     label: "Sniper CALL",     dir: "CALL", mode: "Sniper"     },
  { key: "sniperPutErMin",      label: "Sniper PUT",      dir: "PUT",  mode: "Sniper"     },
  { key: "balancedCallErMin",   label: "Balanced CALL",   dir: "CALL", mode: "Balanced"   },
  { key: "balancedPutErMin",    label: "Balanced PUT",    dir: "PUT",  mode: "Balanced"   },
  { key: "aggressiveCallErMin", label: "Aggressive CALL", dir: "CALL", mode: "Aggressive" },
  { key: "aggressivePutErMin",  label: "Aggressive PUT",  dir: "PUT",  mode: "Aggressive" },
];

const MARKET_ICONS: Record<string, string> = {
  synthetic: "⚡", forex: "💱", metals: "🥇", bull_bear: "🐂", step: "📶",
};

const CONFIDENCE_STYLE: Record<string, string> = {
  high:   "bg-emerald-500/15 border-emerald-500/30 text-emerald-400",
  medium: "bg-amber-500/15 border-amber-500/30 text-amber-400",
  low:    "bg-zinc-700/40 border-zinc-600 text-zinc-400",
};

function fmt(v: number): string { return v.toFixed(2); }
function changed(cur: number, sug: number): boolean { return Math.abs(cur - sug) >= 0.005; }
function deltaClass(cur: number, sug: number): string {
  if (!changed(cur, sug)) return "text-zinc-500";
  return sug > cur ? "text-amber-400" : "text-emerald-400";
}
function deltaText(cur: number, sug: number): string {
  if (!changed(cur, sug)) return "—";
  const d = sug - cur;
  return `${d > 0 ? "+" : ""}${d.toFixed(2)}`;
}

export default function MarketProfilesAISuggest({ profiles, onApplied }: Props) {
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<MarketProfileSuggestResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [showThinking, setShowThinking] = useState(false);
  const [expandedMarket, setExpandedMarket] = useState<string | null>(null);

  async function handleSuggest() {
    setStatus("loading");
    setErrorMsg("");
    setResult(null);
    setShowThinking(false);
    const res = await suggestMarketProfiles(profiles);
    if (!res.success) {
      setErrorMsg(res.error);
      setStatus("error");
      return;
    }
    setResult(res.data);
    setExpandedMarket(res.data.suggestions[0]?.marketType ?? null);
    setStatus("review");
  }

  async function handleApply() {
    if (!result) return;
    setStatus("applying");
    try {
      // Apply each market type with a PATCH to its API endpoint
      const errors: string[] = [];
      await Promise.all(
        result.suggestions.map(async (s) => {
          const body = {
            sniperCallErMin:     s.proposed.sniperCallErMin,
            sniperPutErMin:      s.proposed.sniperPutErMin,
            balancedCallErMin:   s.proposed.balancedCallErMin,
            balancedPutErMin:    s.proposed.balancedPutErMin,
            aggressiveCallErMin: s.proposed.aggressiveCallErMin,
            aggressivePutErMin:  s.proposed.aggressivePutErMin,
          };
          const res = await fetch(`/api/market-profiles/${s.marketType}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            const d = await res.json().catch(() => ({})) as { error?: string };
            errors.push(`${s.label}: ${d.error ?? `HTTP ${res.status}`}`);
          }
        })
      );
      if (errors.length > 0) {
        setErrorMsg(errors.join("; "));
        setStatus("error");
        return;
      }
      // Notify parent to refresh sliders
      const updates = Object.fromEntries(
        result.suggestions.map(s => [s.marketType, s.proposed])
      );
      onApplied(updates);
      setStatus("applied");
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatus("error");
    }
  }

  function handleDismiss() {
    setStatus("idle");
    setResult(null);
    setErrorMsg("");
  }

  // Build proposedProfiles map for backtest
  const proposedProfilesMap: MarketProfileMap = result
    ? Object.fromEntries(result.suggestions.map(s => [s.marketType as MarketType, s.proposed]))
    : {};

  const hasChanges = result?.suggestions.some(s =>
    FIELD_LABELS.some(f => changed(s.current[f.key], s.proposed[f.key]))
  ) ?? false;

  return (
    <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-indigo-500/20">
        <div className="flex items-center gap-2.5">
          <span className="text-base">🤖</span>
          <div>
            <p className="text-xs font-bold text-indigo-300">AI Suggest — All Market Profiles</p>
            <p className="text-[10px] text-zinc-500">
              Analyzes ER-bucketed win rates per market type · NVIDIA Nemotron-3-Super-120B · reasoning enabled
            </p>
          </div>
        </div>

        {status === "idle" || status === "error" ? (
          <button
            onClick={handleSuggest}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors shadow-sm"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.347.347a3.1 3.1 0 00-.618 1.395l-.143.573A2 2 0 0114.28 20H9.72a2 2 0 01-1.948-1.552l-.143-.573a3.1 3.1 0 00-.618-1.395l-.347-.347z" />
            </svg>
            AI Suggest All
          </button>
        ) : status === "loading" ? (
          <div className="flex items-center gap-2 text-xs text-indigo-300">
            <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            Analyzing market performance data…
          </div>
        ) : status === "applied" ? (
          <span className="text-xs font-bold text-emerald-400">✅ Applied to all markets</span>
        ) : null}
      </div>

      {/* Error */}
      {status === "error" && (
        <div className="px-4 py-3 bg-rose-500/10 border-b border-rose-500/20">
          <p className="text-xs text-rose-400">{errorMsg}</p>
        </div>
      )}

      {/* Results */}
      {result && (status === "review" || status === "applying" || status === "applied" || status === "error") && (
        <div>
          {/* Overall reasoning */}
          <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-900/40">
            <p className="text-[11px] text-zinc-300 leading-relaxed">{result.overallReasoning}</p>
          </div>

          {/* Per-market accordion */}
          <div className="divide-y divide-zinc-800">
            {result.suggestions.map(s => {
              const icon = MARKET_ICONS[s.marketType] ?? "📊";
              const isOpen = expandedMarket === s.marketType;
              const anyChange = FIELD_LABELS.some(f => changed(s.current[f.key], s.proposed[f.key]));
              return (
                <div key={s.marketType}>
                  <button
                    onClick={() => setExpandedMarket(isOpen ? null : s.marketType)}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-zinc-800/30 transition-colors text-left"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="text-base">{icon}</span>
                      <div>
                        <span className="text-xs font-bold text-white">{s.label}</span>
                        <p className="text-[10px] text-zinc-500 mt-0.5 line-clamp-1">{s.reasoning}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {anyChange
                        ? <span className="text-[10px] font-bold text-amber-400 px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/20">Changes proposed</span>
                        : <span className="text-[10px] text-zinc-500">No changes</span>
                      }
                      <svg className={`h-3.5 w-3.5 text-zinc-500 transition-transform ${isOpen ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7"/>
                      </svg>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-4 pb-4 space-y-3 bg-zinc-900/20">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="text-zinc-500 text-[10px]">
                            <th className="text-left py-1.5 font-medium">Threshold</th>
                            <th className="text-right py-1.5 font-medium">Current</th>
                            <th className="text-right py-1.5 font-medium">Proposed</th>
                            <th className="text-right py-1.5 font-medium">Delta</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/50">
                          {FIELD_LABELS.map(({ key, label, dir }) => {
                            const cur = s.current[key];
                            const sug = s.proposed[key];
                            return (
                              <tr key={key}>
                                <td className="py-1.5">
                                  <span className={dir === "CALL" ? "text-emerald-400 font-medium" : "text-rose-400 font-medium"}>{label}</span>
                                </td>
                                <td className="text-right py-1.5 font-mono text-zinc-300">{fmt(cur)}</td>
                                <td className={`text-right py-1.5 font-mono font-bold ${changed(cur, sug) ? "text-white" : "text-zinc-500"}`}>{fmt(sug)}</td>
                                <td className={`text-right py-1.5 font-mono font-bold ${deltaClass(cur, sug)}`}>{deltaText(cur, sug)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Counterfactual Backtest */}
          <div className="px-4 py-4 border-t border-zinc-800">
            <BacktestPanel
              key={JSON.stringify(proposedProfilesMap)}
              mode={{ kind: "market-profile", proposedProfiles: proposedProfilesMap }}
              defaultWindow={200}
            />
          </div>

          {/* Thinking */}
          {result.thinking && (
            <div className="px-4 pb-3 border-t border-zinc-800">
              <button
                onClick={() => setShowThinking(v => !v)}
                className="text-[10px] text-zinc-500 hover:text-zinc-400 transition-colors mt-2"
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
          <div className="px-4 py-3 border-t border-zinc-800 flex items-center justify-end gap-3">
            <button
              onClick={handleDismiss}
              disabled={status === "applying"}
              className="text-xs text-zinc-400 hover:text-zinc-200 transition-colors disabled:opacity-40"
            >
              Dismiss
            </button>
            <button
              onClick={handleApply}
              disabled={status === "applying" || !hasChanges || status === "applied"}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {status === "applying" ? (
                <>
                  <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                  </svg>
                  Applying…
                </>
              ) : status === "applied" ? "✅ Applied" : "✅ Apply All Profiles"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
