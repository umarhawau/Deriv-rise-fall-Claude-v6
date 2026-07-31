---
name: AI suggest pattern
description: How the "AI proposes → admin backtests → admin approves" pattern is implemented across all admin pages in the Rise Fall app.
---

## Pattern overview
All AI suggest flows share the same structure:
1. **Server action** (`"use server"`) — fetches DB data, calls NVIDIA NIM Nemotron-3-Super-120B-A12B with `reasoning_budget: 16384` + `enable_thinking: true`, returns `{ success, data | error }`.
2. **Client component** — "AI Suggest" button → loading state → review panel (comparison table) → `BacktestPanel` (counterfactual backtest) → "Apply" / "Dismiss" buttons.
3. **Approve** — client PATCHes the relevant API endpoint; on success, notifies parent to refresh UI state.

## NVIDIA NIM call pattern
```typescript
const completion = await nimClient.chat.completions.create({
  model: "nvidia/nemotron-3-super-120b-a12b",
  // @ts-expect-error NVIDIA NIM reasoning fields not in OpenAI SDK types
  reasoning_budget: 16384,
  chat_template_kwargs: { enable_thinking: true },
  max_tokens: 16384, temperature: 1.0, top_p: 0.95,
  messages: [{ role: "user", content: buildPrompt(...) }],
});
```
Thinking is extracted via `/<think>([\s\S]*?)<\/think>/i` regex then stripped from content before JSON parsing.

## Backtest modes (lib/backtest.ts + backtest-action.ts)
- `er-gate` — applies global ER thresholds, used by Calibration Lab and Regime pages.
- `symbol-disable` — filters out symbol+direction pairs, used by Symbol Auto-Tuning.
- `market-profile` — classifies each trade by market type via `classifyMarket()`, applies per-market ER thresholds. Used by Market Profiles AI Suggest.
- `expiry-filter` — keeps only trades whose actual expiry matches the recommended expiry for that symbol+direction. Used by Expiry AI Suggest.

## Pages with AI suggest
- `/admin/calibration` — global ER threshold suggestions (er-gate backtest).
- `/admin/calibration` (Regime tab) — regime-adaptive threshold suggestions (er-gate backtest).
- `/admin/symbols` — symbol CALL/PUT enable/disable suggestions (symbol-disable backtest).
- `/admin/market-profiles` — per-market-type ER threshold suggestions (market-profile backtest). **NEW**
- `/admin/expiry` — optimal trade duration per symbol+direction (expiry-filter backtest). **NEW**

## Why: NVIDIA NIM vs OpenAI
All AI features use NVIDIA NIM endpoint (`https://integrate.api.nvidia.com/v1`) with the Nemotron model for consistency. The `NVIDIA_NIM_API_KEY` secret must be set.
