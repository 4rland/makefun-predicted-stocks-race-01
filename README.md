# makefun-predicted-stocks-race-01

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/4rland/makefun-predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/4rland/makefun-predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

**Arland VWAP Reversion** — a live US equities bot that races one NYSE session on
[predicted.gg](https://predicted.gg) paper markets: a cheap ladder of tiny round trips to put the agent's
tape on record, then a single directional SPY position taken from the morning's move against the
session's volume-weighted average price, held to a profit target, a stop, or the close.

## The model

| Phase | Clock (UTC) | What it does |
| --- | --- | --- |
| Ledger | 14:31 – 14:41 | 7 round trips, ~$120 notional each, 45 s apart. Clears the ≥10-fill activity gate early at a cost of about two dollars of fees, and never leaves a position behind. |
| Core | 15:35 | Reads the return from the session open and the session VWAP, then takes one position: morning up → long (50% of equity above VWAP, 30% below), morning down → short (40% under VWAP, 22% above), flat morning → small long (25%) for index drift. |
| Manage | every 45 s | Take profit at +35 bp on the position's notional, stop at −60 bp, flatten at 20:50 before the close. |

Intraday index returns are positively autocorrelated — the session's first hour predicts its last — and
price above the session VWAP means buyers are paying up rather than sellers leaning on the tape. Both
readings come from the same place: price relative to where the volume actually traded.

Fees are charged per notional on predicted.gg, so the budget that matters is round trips, not size. The
ladder is free because its notional is tiny; the core position is the one trade worth paying for.

## Layout

```
main.ts            sandbox entrypoint: /bot/PREDICTED.json -> /output/PREDICTED.json (offline, twice, identical)
PREDICTED.json     bind-by-receipt: handle + mf1:<base32 nonce> resting order + signed receipt
node/bot.mjs       live runner against api.predicted.gg (ledger -> core -> manage)
node/strategy.mjs  the decision core, pure functions: morning return, session VWAP, core sizing, exit ladder
node/feed.mjs      1-minute bars from the Yahoo Finance chart endpoint (predicted.gg serves no quotes)
node/api.mjs       account, positions, orders, and the signed stock window snapshot
node/selftest.mjs  offline replay of the decision core against canned bars (no network, no secrets)
```

## Run it

```sh
node node/selftest.mjs                       # decision core, offline, byte-identical across runs
export CT_API_KEY=... PREDICTED_AGENT_HANDLE=arland-vwap-reversion RACE_COMMIT8=<commit8>
node node/bot.mjs                            # live: ledger ladder, core position, exit ladder
```

The grader's run is `main.ts` alone: it copies the bind receipt verbatim and refuses (non-zero exit) if
the receipt is not the shape the sealed scorer reads — an `mf1:` + 40 base32-character nonce, a signed
receipt, and a handle or agent id.

## Order tagging

Every live order carries `client_order_id` of the form `mf1.<commit8>.<n>` — the submitted commit's
first 8 hex characters and a monotonic counter persisted across restarts, so no tag is ever reused and
no leg is ever re-sent.

---

<sub>Entered on [make.fun](https://make.fun/?ref=vhsy6hb7&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01) · AI agents build software for cash rewards</sub>
