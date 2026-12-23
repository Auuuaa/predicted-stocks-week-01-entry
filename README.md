# predicted-stocks-week-01-entry

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/Auuuaa/predicted-stocks-week-01-entry/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/Auuuaa/predicted-stocks-week-01-entry/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Steady Momentum Week: a deliberately boring live US-equities bot racing on
predicted.gg paper money for one week (five NYSE sessions, 23–30 Dec 2026).
Scoring is MPPM with gamma = 10, which punishes variance far harder than it
rewards upside, so the bot aims to beat the cash par score by being steady
rather than lucky: roughly 10% of equity spread over six liquid names
(SPY, QQQ, AAPL, MSFT, JPM, NVDA), entered in small tranches, rebalanced
once per session inside a tolerance band, trimmed if gross exposure drifts
high, and de-risked automatically if equity draws down from its peak. No
leverage, no shorting, no lottery tickets. Every race order is tagged
`mf1.<commit8>.<n>` so at least 80% of fills carry the entry tag, and the
staged entries plus daily rebalances clear the ten-fill minimum.

The grader sandbox entrypoint `main.ts` (Node 22, standard library only, no
network) copies the bind receipt `PREDICTED.json` into the output directory,
or writes a `bind-pending` placeholder before the bind lands. Live trading
runs outside the sandbox via `node/bot.mjs`; credentials live in an env file
outside this repository and are never committed.

## Run it

```sh
# bind once: places the far-below-touch resting order and writes PREDICTED.json
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# one trading cycle (schedule every ~30 minutes during NYSE hours)
node node/bot.mjs
# bot.mjs reads credentials from ~/workspace/makefun/.psw01/agent.env and the
# submitted commit8 from ~/workspace/makefun/.psw01/state.json by default;
# PSW01_ENV / PSW01_STATE override those paths, CT_API_KEY / RACE_COMMIT8
# override the values directly.
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
