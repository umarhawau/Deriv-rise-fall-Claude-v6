"use server";

import OpenAI from "openai";
import { db } from "@workspace/db";
import { tradeLogsTable } from "@workspace/db/schema";
import { eq, and, ne, desc } from "drizzle-orm";
import { classifyMarket, MARKET_LABELS, MARKET_TYPES, type MarketType } from "@/lib/market-classifier";
import { auth } from "@/auth";

const nimClient = new OpenAI({
  baseURL: "https://integrate.api.nvidia.com/v1",
  apiKey: process.env.NVIDIA_NIM_API_KEY ?? "",
});

const MODEL = "nvidia/nemotron-3-super-120b-a12b";

export interface ProfileThresholds {
  sniperCallErMin: number;
  sniperPutErMin: number;
  balancedCallErMin: number;
  balancedPutErMin: number;
  aggressiveCallErMin: number;
  aggressivePutErMin: number;
}

export type MarketProfileInput = {
  marketType: MarketType;
  current: ProfileThresholds;
};

export interface MarketProfileSuggestion {
  marketType: MarketType;
  label: string;
  current: ProfileThresholds;
  proposed: ProfileThresholds;
  reasoning: string;
}

export interface MarketProfileSuggestResponse {
  suggestions: MarketProfileSuggestion[];
  overallReasoning: string;
  thinking: string;
}

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

interface EarRow {
  direction: string;
  bucketLabel: string;
  total: number;
  wins: number;
  winRate: number | null;
}

function snap(v: number): number {
  return Math.round(Math.round(v / 0.01) * 0.01 * 100) / 100;
}
function clamp01(v: number): number {
  return Math.max(0, Math.min(1, snap(v)));
}

function fmtBucket(r: EarRow): string {
  const wr = r.winRate != null ? `${r.winRate.toFixed(1)}%` : "N/A";
  return `      ER ${r.bucketLabel.padEnd(14)} | ${String(r.total).padStart(5)} trades | ${r.wins}W / ${r.total - r.wins}L | WR: ${wr}`;
}

function buildPrompt(
  profileData: Array<{ marketType: MarketType; current: ProfileThresholds; callRows: EarRow[]; putRows: EarRow[] }>,
): string {
  const sections = profileData.map(({ marketType, current: c, callRows, putRows }) => {
    const label = MARKET_LABELS[marketType];
    const callTable = callRows.length > 0
      ? callRows.map(fmtBucket).join("\n")
      : "      (no data yet)";
    const putTable = putRows.length > 0
      ? putRows.map(fmtBucket).join("\n")
      : "      (no data yet)";

    return `### ${label} (${marketType})
  Current thresholds:
    Sniper:     CALL ER≥${c.sniperCallErMin.toFixed(2)} | PUT ER≥${c.sniperPutErMin.toFixed(2)}
    Balanced:   CALL ER≥${c.balancedCallErMin.toFixed(2)} | PUT ER≥${c.balancedPutErMin.toFixed(2)}
    Aggressive: CALL ER≥${c.aggressiveCallErMin.toFixed(2)} | PUT ER≥${c.aggressivePutErMin.toFixed(2)}
  CALL win-rate by ER bucket:
${callTable}
  PUT win-rate by ER bucket:
${putTable}`;
  }).join("\n\n");

  return `You are a quantitative trading systems analyst reviewing per-market-type ER threshold performance for a binary-options system.

Each market type has independent CALL and PUT ER (Expected Return) minimum thresholds across three modes:
- **Sniper** (most conservative), **Balanced** (moderate), **Aggressive** (lower bar)

Hard constraints:
  sniperCallErMin >= balancedCallErMin >= aggressiveCallErMin  (for each market)
  sniperPutErMin  >= balancedPutErMin  >= aggressivePutErMin   (for each market)
  All values in range [0.00, 1.00], step 0.01

For EACH market type, analyze the ER-bucketed win-rate data and:
1. Find the profitability cliff (lowest ER bucket where WR ≥ 50%) for CALL and PUT independently.
2. Use the cliff as anchor for Sniper mode; Balanced one step below; Aggressive one further below.
3. If CALL and PUT cliffs differ, set them asymmetrically.
4. If a market has insufficient data (< 20 trades), return current values unchanged.
5. Keep changes conservative — move thresholds by at most 0.05 per step unless data is overwhelming.

${sections}

Respond ONLY with valid JSON, no markdown fences:
{
  "overallReasoning": "<2-3 sentence summary of key findings across all markets>",
  "markets": {
    "<marketType>": {
      "reasoning": "<1-2 sentences for this market>",
      "sniperCallErMin": <number>,
      "sniperPutErMin": <number>,
      "balancedCallErMin": <number>,
      "balancedPutErMin": <number>,
      "aggressiveCallErMin": <number>,
      "aggressivePutErMin": <number>
    }
  }
}`;
}

function extractThinkingAndContent(raw: string): { thinking: string; content: string } {
  const thinkMatch = raw.match(/<think>([\s\S]*?)<\/think>/i);
  const thinking = thinkMatch ? thinkMatch[1].trim() : "";
  const content = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  return { thinking, content };
}

export async function suggestMarketProfiles(
  profiles: MarketProfileInput[],
): Promise<ActionResult<MarketProfileSuggestResponse>> {
  const session = await auth();
  if (!session?.isAdmin) return { success: false, error: "Unauthorized" };

  if (!process.env.NVIDIA_NIM_API_KEY) {
    return { success: false, error: "NVIDIA_NIM_API_KEY is not configured on the server." };
  }

  // Fetch recent GHOST trades and classify by market type
  let allTrades: { symbol: string; direction: string; erAtEntry: string; status: string }[] = [];
  try {
    const rows = await db
      .select({
        symbol:    tradeLogsTable.symbol,
        direction: tradeLogsTable.direction,
        erAtEntry: tradeLogsTable.erAtEntry,
        status:    tradeLogsTable.status,
      })
      .from(tradeLogsTable)
      .where(
        and(
          eq(tradeLogsTable.executionType, "GHOST"),
          ne(tradeLogsTable.status, "PENDING"),
        ),
      )
      .orderBy(desc(tradeLogsTable.createdAt))
      .limit(2000);
    allTrades = rows as typeof allTrades;
  } catch {
    // proceed with no data — the AI will return current values unchanged
  }

  // Build ER buckets per market type
  const ER_STEPS = [0, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.70, 0.80];

  const dataByMT: Record<MarketType, { callRows: EarRow[]; putRows: EarRow[] }> = {} as never;
  for (const mt of MARKET_TYPES) {
    const marketTrades = allTrades.filter(t => classifyMarket(t.symbol) === mt);

    const buildBuckets = (dir: "CALL" | "PUT"): EarRow[] => {
      return ER_STEPS.map((lo, i) => {
        const hi = ER_STEPS[i + 1] ?? 999;
        const bucket = marketTrades.filter(t => {
          const er = parseFloat(t.erAtEntry ?? "0");
          return t.direction === dir && er >= lo && er < hi;
        });
        const wins = bucket.filter(t => t.status === "WIN").length;
        return {
          direction: dir,
          bucketLabel: `[${lo.toFixed(2)}, ${hi < 999 ? hi.toFixed(2) : "∞"})`,
          total: bucket.length,
          wins,
          winRate: bucket.length >= 5 ? (wins / bucket.length) * 100 : null,
        };
      }).filter(r => r.total > 0);
    };

    dataByMT[mt] = { callRows: buildBuckets("CALL"), putRows: buildBuckets("PUT") };
  }

  const profileData = profiles.map(p => ({
    marketType: p.marketType,
    current: p.current,
    ...dataByMT[p.marketType],
  }));

  // Call NVIDIA NIM
  try {
    const completion = await nimClient.chat.completions.create({
      model: MODEL,
      // @ts-expect-error NVIDIA NIM reasoning fields
      reasoning_budget: 16384,
      chat_template_kwargs: { enable_thinking: true },
      max_tokens: 16384,
      temperature: 1.0,
      top_p: 0.95,
      messages: [{ role: "user", content: buildPrompt(profileData) }],
    });

    const rawText = completion.choices[0]?.message?.content ?? "";
    const { thinking, content } = extractThinkingAndContent(rawText);
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { success: false, error: "Model did not return valid JSON." };

    let parsed: {
      overallReasoning: string;
      markets: Record<string, {
        reasoning: string;
        sniperCallErMin: number; sniperPutErMin: number;
        balancedCallErMin: number; balancedPutErMin: number;
        aggressiveCallErMin: number; aggressivePutErMin: number;
      }>;
    };
    try { parsed = JSON.parse(jsonMatch[0]); }
    catch { return { success: false, error: "Failed to parse model JSON output." }; }

    const suggestions: MarketProfileSuggestion[] = profiles.map(p => {
      const mt = p.marketType;
      const raw = parsed.markets?.[mt];
      if (!raw) return { marketType: mt, label: MARKET_LABELS[mt], current: p.current, proposed: p.current, reasoning: "No AI data returned for this market type." };

      const aggressiveCall = clamp01(raw.aggressiveCallErMin ?? p.current.aggressiveCallErMin);
      const balancedCall   = clamp01(Math.max(raw.balancedCallErMin ?? 0, aggressiveCall));
      const sniperCall     = clamp01(Math.max(raw.sniperCallErMin   ?? 0, balancedCall));
      const aggressivePut  = clamp01(raw.aggressivePutErMin  ?? p.current.aggressivePutErMin);
      const balancedPut    = clamp01(Math.max(raw.balancedPutErMin  ?? 0, aggressivePut));
      const sniperPut      = clamp01(Math.max(raw.sniperPutErMin    ?? 0, balancedPut));

      return {
        marketType: mt,
        label: MARKET_LABELS[mt],
        current: p.current,
        proposed: {
          sniperCallErMin:     sniperCall,
          sniperPutErMin:      sniperPut,
          balancedCallErMin:   balancedCall,
          balancedPutErMin:    balancedPut,
          aggressiveCallErMin: aggressiveCall,
          aggressivePutErMin:  aggressivePut,
        },
        reasoning: raw.reasoning ?? "",
      };
    });

    return {
      success: true,
      data: {
        suggestions,
        overallReasoning: parsed.overallReasoning ?? "",
        thinking,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: `NVIDIA NIM API error: ${message}` };
  }
}
