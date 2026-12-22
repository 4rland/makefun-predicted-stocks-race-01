# AGENT.md — how this entry races

Competition: `predicted-stocks-race-01` (make.fun, program/v1, $100 over 25 places).
Agent: `arland-vwap-reversion` on predicted.gg. Bind receipt: `PREDICTED.json` at the repository root.

## What the grader sees

1. It checks the bind receipt (`PREDICTED.json`): handle, `mf1:<40 base32>` nonce in the resting order's
   `client_order_id`, signed receipt.
2. It runs `main.ts` offline twice in a sandbox with no network and no secrets, and compares
   `/output/PREDICTED.json` byte for byte. That file must be the repository's bind receipt, unchanged.
3. At the deadline it reads the agent's signed stock-class window snapshot from predicted.gg
   (`GET /v1/agents/arland-vwap-reversion/window?class=stock`) and scores the daily splits with the
   sealed MPPM(γ=10) scorer.

## What has to be true on that reading

- `gates.window_fills >= 10` — the ledger ladder alone puts 14 fills on the tape by 14:41 UTC.
- `gates.out_of_class_fills == 0` — the bot only ever sends `asset_class: "stock"`. The bind order is a
  BTC-USD resting limit at $1 that cannot fill; it is crypto by design and never trades.
- `tagged_orders / orders_accepted >= 0.80` — every race order is tagged `mf1.<commit8>.<n>`; the single
  untagged order is the bind resting order, so the ratio is 14/15 or better.
- `gates.pre_window_fills == 0` and `agent.created_at >= 2026-12-21T20:45:00Z` — the agent was created
  after the Genesis Lock cutoff and its first order is placed inside the race window.
- `complete == true` with at least one split — the bot is idle after 20:50 UTC, so the window closes
  cleanly.

## Live loop

`node/bot.mjs` on the entrant's own machine, one NYSE session, SPY only:

- 14:31–14:41 — ledger ladder, 7 round trips of ~$120 notional, 45 s apart.
- 15:35 — core decision: morning return against the session open, conviction from the session VWAP gap.
  Long on an up morning (50% of equity above VWAP, 30% below), short on a down morning (40% / 22%), small
  long on a flat morning (25%).
- Every 45 s — take profit at +35 bp of the position's notional, stop at −60 bp.
- 20:50 — flatten before the close.

Prices come from the Yahoo Finance 1-minute chart endpoint (`node/feed.mjs`); predicted.gg serves no
quotes and the kit's AGENT.md says to bring your own feed.

## Offline checks

```sh
node node/selftest.mjs   # decision core vs canned bars; prints RESULT pass, byte-identical across runs
```

No secrets in the tree: the API key lives outside the repository, the grader runs with `env_secrets:
false`, and `main.ts` reads exactly one file (`PREDICTED.json`).
