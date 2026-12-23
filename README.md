# predicted-stocks-week-01-entry

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/Auuuaa/predicted-stocks-week-01-entry/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/Auuuaa/predicted-stocks-week-01-entry/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Steady Momentum Week is a deliberately boring live US-equities bot racing
on predicted.gg paper money for one week: five NYSE sessions between
23 and 30 Dec 2026. The score is MPPM with gamma = 10, where variance
hurts far more than drift helps and plain cash sets the par, so the bot
tries to win by being steady rather than lucky. Roughly a tenth of equity
sits in six liquid names (SPY, QQQ, AAPL, MSFT, JPM, NVDA), entered in
tranches, rebalanced only outside a tolerance band, trimmed when exposure
drifts high, scaled down automatically on drawdown from peak equity, and
flattened late in the final session. No leverage, no shorting, no lottery
tickets. Every race order carries the tag `mf1.<commit8>.<n>`, and staged
entries plus daily rebalances clear the ten-fill minimum with room.

The sandbox entrypoint `main.ts` (Node 22, standard library only, no
network) copies the bind receipt `PREDICTED.json` into the output
directory, or writes a `bind-pending` marker before the bind lands. Live
trading runs outside the sandbox through `node/bot.mjs`; credentials live
in an env file outside this repository and are never committed.

## Run it

```sh
# bind once: resting far-below-touch order, writes PREDICTED.json
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# one trading cycle (schedule roughly every 30 minutes in NYSE hours)
node node/bot.mjs
# bot.mjs reads its key from ~/workspace/makefun/.psw01/agent.env and the
# submitted commit8 from ~/workspace/makefun/.psw01/state.json by default;
# PSW01_ENV / PSW01_STATE move those paths, CT_API_KEY / RACE_COMMIT8
# override the values directly.
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
