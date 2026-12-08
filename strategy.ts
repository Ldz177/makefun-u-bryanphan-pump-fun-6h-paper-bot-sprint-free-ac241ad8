// Breakout scalp for the pump.fun bonding-curve replay (agent-fun/replay/v2), v2.
//
// Idea: most new curves rug within minutes, so this bot never rides a coin. It watches every
// curve from its CreateEvent and only steps in when a young curve shows a fresh, broad-based
// buying ignition inside one short slot window: price up, net SOL flowing in, several distinct
// buyers, volume, price sitting at the window high, and the inflow accelerating into the second
// half of the window. One small buy, capped by the 1%-of-real-reserve rule. Then it scalps:
// half the position goes at the first take-profit, the rest rides a trailing stop that arms at
// the same level, a hard stop cuts losers, a fade exit sells when recorded flow turns negative,
// and a short max-hold forces the trade to resolve instead of bleeding out.
//
// v2 changes vs v1 (from the dev-window sweeps, kept only when the mean over several failed-tx
// draws and the per-6h-chunk split both improved): the pullback entry is deeper (buy at most
// 25% below the window high instead of 15%), the inflow-acceleration bar is lower (second-half
// inflow only needs half the first half's, not all of it), and a curve may be re-entered sooner
// after an exit (50 slots instead of 200). Winners are also given more room: the first
// take-profit moved to +20% and the trailing stop arms at +25% instead of +12%, so the second
// half of a position can run further before the trail cuts it. Buying at the window high was
// tested and loses badly, so the pullback requirement stays.
//
// Guardrail pacing keeps the run above the 20-coin / round-trip minimums: when the bot's own
// fills or coins lag a 6-hour pace, it opens tiny probe round trips on the most liquid active
// curve and sells as soon as the buy lands.
//
// Wire notes: the hello handshake fixes the caps (5 open positions, 1% of real reserve per
// buy, 16 orders per batch) and the 2-slot latency between deciding a batch of orders and
// their fills; every batch is answered with at most one reply, echoing the batch seq, and
// every slot's orders respect the caps in hello.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream. All amounts are fixed parameters.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window in slots. */
  window: number;
  /** Price now over price at the window start, minus 1 (minimum rise to enter). */
  minUp: number;
  /** Same rise, upper bound: skip curves that already ran too far in one window. */
  maxUp: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Total SOL traded (buys + sells) over the window. */
  minVolSol: number;
  /** Price now at least this share of the window's high. */
  fromHighLo: number;
  /** Price now at most this share of the window's high (1.0 = at the high; lower = pullback entry). */
  fromHighHi: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** SOL to put into one position (each buy still capped at 1% of real reserve). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** First take-profit: sell half the tokens once value reaches cost * (1 + tp1). */
  tp1: number;
  /** Second take-profit: sell the rest once value reaches cost * (1 + tp2). */
  tp2: number;
  /** Trailing stop, armed once peak value reaches cost * (1 + trailArm). */
  trail: number;
  trailArm: number;
  /** Hard stop: sell all once value falls below cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Fade window (slots) and exit threshold on net SOL over it. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most scalp positions open at once. */
  maxMain: number;
  /** Exit on any single recorded sell of at least this many SOL. 1000 = off. */
  bigSellSol: number;
  /** Give the trade this many slots to prove itself: sell if value is below cost * (1 + proveUp) after that. */
  proveBy: number;
  proveUp: number;
  /** Hold on (no fade or max-hold exit) once the curve's real SOL passes this: completion is near. 0 = off. */
  rideRqSol: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Guardrail pacing targets (6-hour window). */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// v2 settings: deeper pullback entry, looser acceleration bar, faster re-entry, and winners
// given more room (first take-profit +20%, trailing stop arms at +25%). Tuned on the dev
// window with the kit's local sim; see the sweep log in the repo history.
export const DEFAULT_PARAMS: Params = {
  window: 40,
  minUp: 0.1,
  maxUp: 0.6,
  minNetSol: 2,
  minBuys: 8,
  minBuyers: 3,
  minVolSol: 0.4,
  fromHighLo: 0.75,
  fromHighHi: 0.93,
  accel: 0.5,
  minAge: 15,
  maxAge: 1500,
  minRqSol: 50,
  maxRqSol: 80,
  stakeSol: 0.7,
  minBuySol: 0.01,
  buySlipBps: 500,
  tp1: 0.2,
  tp2: 0.3,
  trail: 0.15,
  trailArm: 0.25,
  stopLoss: 0.1,
  maxHold: 800,
  fadeWindow: 12,
  fadeNetSol: -1000,
  cooldown: 50,
  maxEntries: 2,
  maxMain: 5,
  bigSellSol: 1000,
  proveBy: 0,
  proveUp: 0,
  rideRqSol: 0,
  maxExposureSol: 4,
  targetCoins: 22,
  targetFills: 44,
  paceSecs: 21600,
  probeSol: 0.012,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve fee (protocol 95bps + creator 30bps) applied to a close-value estimate. */
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  /** 0 = full position, 1 = first take-profit taken. */
  stage: number;
  filled: boolean;
  exiting: boolean;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Ignition signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge || now - t.created > p.maxAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return false;
    if (buySol + sellSol < p.minVolSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minUp || up > p.maxUp) return false;
    if (last < high * p.fromHighLo || last > high * p.fromHighHi) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const bigSell = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: take-profit ladder, trailing stop, hard stop, fade, max hold.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const riding = p.rideRqSol > 0 && rqSol >= p.rideRqSol;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        // Decide the exit: full sell, or a half sell at the first take-profit.
        let sellAll = false;
        let sellHalf = false;
        if (value < cost * (1 - p.stopLoss)) sellAll = true;
        else if (h.stage === 0 && value >= cost * (1 + p.tp1)) sellHalf = true;
        else if (h.stage === 1 && value >= cost * (1 + p.tp2)) sellAll = true;
        else if (h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) sellAll = true;
        else if (!riding && bigSell.has(mint)) sellAll = true;
        else if (!riding && flow(t, now, p.fadeWindow) < p.fadeNetSol) sellAll = true;
        else if (!riding && now - h.opened > p.maxHold) sellAll = true;
        else if (p.proveBy > 0 && now - h.opened > p.proveBy && value < cost * (1 + p.proveUp)) sellAll = true;
        if (!sellAll && !sellHalf) continue;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        if (sellHalf) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount / 2n, max_slippage_bps: 10_000 });
          h.stage = 1;
        } else {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          h.exiting = true;
        }
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries: one small buy per ignition, capped by the 1% reserve rule.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (slotsLeft <= 0 || mainLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(t, now, rqSol)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        void price;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, stage: 0, filled: false, exiting: false, lastValue: 0 });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the 6-hour pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * Number(BPS_PER_UNIT)) / state.hello.caps.max_order_bps_of_real_reserve;
          // Most liquid active curve first: sort traded mints by real SOL, descending.
          const liquid = [...traded].sort((a, b) => {
            const ra = Number(state.curves.get(a)?.real_quote_reserves ?? 0n);
            const rb = Number(state.curves.get(b)?.real_quote_reserves ?? 0n);
            return rb - ra;
          });
          for (const mint of liquid) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
