"use server";

import OpenAI from "openai";
import { auth } from "@/auth";
import type { BestExpiryRow } from "./expiry-client";

const nimClient = new OpenAI({
  baseURL: "https://integrate.api.nvidia.com/v1",
  apiKey: process.env.NVIDIA_NIM_API_KEY ?? "",
});

const MODEL = "nvidia/nemotron-3-super-120b-a12b";

export interface ExpiryRecommendation {
  symbol: string;
  direction: "CALL" | "PUT";
  recommendedExpiry: string;
  currentBestExpiry: string;
  recommendedWr: number;
  currentBestWr: number;
  trades: number;
  rationale: string;
  confidence: "high" | "medium" | "low";
  changed: boolean; // true when recommendation differs from current best
}

export interface ExpirySuggestResponse {
  recommendations: ExpiryRecommendation[];
  summary: string;
  thinking: string;
}

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

function buildPrompt(bestExpiries: BestExpiryRow[], minSample: number): string {
  const rows = bestExpiries
    .filter(r => r.bestTrades >= minSample)
    .map(r => {
      const expiryLines = r.allExpiries
        .sort((a, b) => b.wr - a.wr)
        .map(e => `      ${e.expiry.padEnd(8)} | ${e.trades} trades | WR: ${e.wr.toFixed(1)}%${e.expiry === r.bestExpiry ? ' ← current best' : ''}`)
        .join('\n');
      return `  ${r.symbol} / ${r.direction}
    All expiries:
${expiryLines}`;
    });

  if (rows.length === 0) {
    return `No symbol+direction combinations have ≥${minSample} resolved trades yet.`;
  }

  return `You are a quantitative trading systems analyst reviewing optimal trade duration (expiry) for a binary-options system.

For each symbol+direction pair, historical data shows win rates across different expiry durations.
Your task: recommend the single optimal expiry for each symbol+direction based on:
1. Highest win rate with sufficient sample size (≥${minSample} trades preferred).
2. If multiple expiries are close in win rate (within 2pp), prefer the one with more trades.
3. If there are meaningful differences in win rates across expiries, recommend the best one.
4. Use confidence "high" if WR > 55% and trades ≥ 50; "medium" if WR > 52% or trades ≥ ${minSample}; "low" otherwise.

## Symbol + Direction Data

${rows.join('\n\n')}

Respond ONLY with valid JSON, no markdown fences:
{
  "summary": "<2-3 sentence overall insight about expiry patterns across all symbols>",
  "recommendations": [
    {
      "symbol": "<symbol code>",
      "direction": "<CALL|PUT>",
      "recommendedExpiry": "<expiry string e.g. 5t or 30s or 2m>",
      "rationale": "<one sentence — cite WR and trade count>",
      "confidence": "<high|medium|low>"
    }
  ]
}`;
}

function extractThinkingAndContent(raw: string): { thinking: string; content: string } {
  const thinkMatch = raw.match(/<think>([\s\S]*?)<\/think>/i);
  const thinking = thinkMatch ? thinkMatch[1].trim() : "";
  const content = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  return { thinking, content };
}

export async function suggestExpiryDurations(
  bestExpiries: BestExpiryRow[],
  minSample: number,
): Promise<ActionResult<ExpirySuggestResponse>> {
  const session = await auth();
  if (!session?.isAdmin) return { success: false, error: "Unauthorized" };

  if (!process.env.NVIDIA_NIM_API_KEY) {
    return { success: false, error: "NVIDIA_NIM_API_KEY is not configured on the server." };
  }

  const eligible = bestExpiries.filter(r => r.bestTrades >= minSample);
  if (eligible.length === 0) {
    return {
      success: false,
      error: `No symbol+direction pairs have ≥${minSample} resolved trades yet. Collect more data first.`,
    };
  }

  try {
    const completion = await nimClient.chat.completions.create({
      model: MODEL,
      // @ts-expect-error NVIDIA NIM reasoning fields
      reasoning_budget: 16384,
      chat_template_kwargs: { enable_thinking: true },
      max_tokens: 16384,
      temperature: 1.0,
      top_p: 0.95,
      messages: [{ role: "user", content: buildPrompt(bestExpiries, minSample) }],
    });

    const rawText = completion.choices[0]?.message?.content ?? "";
    const { thinking, content } = extractThinkingAndContent(rawText);
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { success: false, error: "Model did not return valid JSON." };

    let parsed: {
      summary: string;
      recommendations: Array<{
        symbol: string; direction: string; recommendedExpiry: string;
        rationale: string; confidence: string;
      }>;
    };
    try { parsed = JSON.parse(jsonMatch[0]); }
    catch { return { success: false, error: "Failed to parse model JSON output." }; }

    // Build a lookup for current best expiry data
    const bestMap = new Map<string, BestExpiryRow>(
      bestExpiries.map(r => [`${r.symbol}:${r.direction}`, r])
    );

    const recommendations: ExpiryRecommendation[] = (parsed.recommendations ?? [])
      .filter(r => r.direction === "CALL" || r.direction === "PUT")
      .map(r => {
        const key = `${r.symbol}:${r.direction}`;
        const src = bestMap.get(key);
        if (!src) return null;
        const recExpiry = r.recommendedExpiry ?? src.bestExpiry;
        const matchRow = src.allExpiries.find(e => e.expiry === recExpiry);
        return {
          symbol:              r.symbol,
          direction:           r.direction as "CALL" | "PUT",
          recommendedExpiry:   recExpiry,
          currentBestExpiry:   src.bestExpiry,
          recommendedWr:       matchRow?.wr ?? src.bestWr,
          currentBestWr:       src.bestWr,
          trades:              matchRow?.trades ?? src.bestTrades,
          rationale:           r.rationale ?? "",
          confidence:          (["high", "medium", "low"].includes(r.confidence) ? r.confidence : "low") as "high" | "medium" | "low",
          changed:             recExpiry !== src.bestExpiry,
        };
      })
      .filter((r): r is ExpiryRecommendation => r !== null);

    return {
      success: true,
      data: { recommendations, summary: parsed.summary ?? "", thinking },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: `NVIDIA NIM API error: ${message}` };
  }
}
