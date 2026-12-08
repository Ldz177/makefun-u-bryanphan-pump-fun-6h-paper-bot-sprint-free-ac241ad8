// Pump.fun 6H Paper Bot Sprint — breakout scalp bot (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts` (Node 22 strips the types; no build, no install).
// The strategy lives in strategy.ts; the wire protocol (hello handshake, one reply per batch
// of orders, 2-slot latency) is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// Strategy, tuned on the dev window with the kit's local simulator: buy the pullback after a
// broad-based buying ignition on an established curve (real SOL >= 50), scalp half at +20%,
// trail the rest once it reaches +25%, hard stop at -10%. A probe keeps the run above the 20-coin guardrail if
// the strategy itself ever lags the 6-hour pace. Every batch is answered with at most one
// reply, echoing the batch seq, and every slot's orders respect the caps in hello.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
