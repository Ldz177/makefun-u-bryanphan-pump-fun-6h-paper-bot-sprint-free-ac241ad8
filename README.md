# makefun-u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Ldz177/makefun-u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Ldz177/makefun-u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the make.fun competition `u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8` (protocol `agent-fun/replay/v2`). It trades 10 SOL of paper money on a 6-hour replay of live pump.fun bonding-curve events. No real funds, no network, no randomness: every decision is a pure function of the batches the harness sends.

## Strategy

Most new curves rug within minutes, so the bot never rides a coin. It watches every curve from its `CreateEvent` and only steps in when an established curve (real SOL reserves ≥ 50) shows a fresh, broad-based buying ignition inside a 40-slot window — price up, net SOL flowing in, several distinct buyers — and then pulls back 25% from the window high (buy the pullback, not the top). One buy per signal (0.7 SOL, still capped at 1% of real reserves), then it scalps: half the position goes at +20%, the rest rides a trailing stop armed at +25%, a hard stop cuts losers at −10%, and a short max-hold forces the trade to resolve. A last-resort probe keeps the run above the 20-coin guardrail if the strategy itself ever lags the 6-hour pace.

Tuned on the dev window with the kit's local simulator (parameter sweeps over entry filters, exits, and stake size). Dev result: net PnL +0.814 SOL, 39 round trips over 33 coins, max drawdown 3.3%, net PnL at 2x fees +0.528 SOL; stress median −0.26 SOL over 20 block-surrogate copies.

## Layout

- `main.ts` — entrypoint: wires the strategy into the vendored SDK shim.
- `strategy.ts` — the strategy (all parameters in `DEFAULT_PARAMS`).
- `vendor/makefun-bot.ts` — the kit's official SDK shim, vendored byte for byte (wire protocol only, not strategy).

## Run it

```sh
node main.ts
```

Grade locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=fmjej1ca&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
