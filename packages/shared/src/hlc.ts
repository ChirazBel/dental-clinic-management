/**
 * Hybrid Logical Clock (Kulkarni et al., 2014).
 *
 * Wall clocks on clinic computers drift and can be changed by users, so they cannot order
 * events reliably. An HLC combines physical time with a logical counter: it never goes
 * backwards, stays close to real time, and captures causality between devices (an event
 * created after receiving another always has a larger timestamp).
 *
 * Encoded form (lexicographically sortable):
 *   "<wall ms, 13 digits>-<counter, 4 hex>-<node id>"
 */

export interface HlcTimestamp {
  wallMs: number;
  counter: number;
  nodeId: string;
}

export class ClockDriftError extends Error {
  constructor(
    readonly remoteWallMs: number,
    readonly localWallMs: number,
  ) {
    super(`Remote clock is ${remoteWallMs - localWallMs} ms ahead of local clock`);
    this.name = 'ClockDriftError';
  }
}

export const MAX_COUNTER = 0xffff;
/** Remote timestamps further than this in the future are rejected (default 5 minutes). */
export const DEFAULT_MAX_DRIFT_MS = 5 * 60 * 1000;

const NODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function encodeHlc(ts: HlcTimestamp): string {
  return `${String(ts.wallMs).padStart(13, '0')}-${ts.counter.toString(16).padStart(4, '0')}-${ts.nodeId}`;
}

export function decodeHlc(value: string): HlcTimestamp {
  const match = /^(\d{13})-([0-9a-f]{4})-([A-Za-z0-9_-]{1,64})$/.exec(value);
  if (!match) throw new TypeError(`Invalid HLC timestamp: ${value}`);
  return { wallMs: Number(match[1]), counter: parseInt(match[2]!, 16), nodeId: match[3]! };
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs < b.wallMs ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
}

export class HybridLogicalClock {
  private wallMs: number;
  private counter: number;

  constructor(
    readonly nodeId: string,
    private readonly now: () => number = Date.now,
    private readonly maxDriftMs: number = DEFAULT_MAX_DRIFT_MS,
    last?: HlcTimestamp,
  ) {
    if (!NODE_ID_RE.test(nodeId)) throw new TypeError(`Invalid HLC node id: ${nodeId}`);
    this.wallMs = last?.wallMs ?? 0;
    this.counter = last?.counter ?? 0;
  }

  /** Timestamp for a local event. */
  tick(): HlcTimestamp {
    const physical = this.now();
    if (physical > this.wallMs) {
      this.wallMs = physical;
      this.counter = 0;
    } else {
      this.bumpCounter();
    }
    return this.current();
  }

  /** Merges a timestamp received from another device; returns the new local timestamp. */
  receive(remote: HlcTimestamp): HlcTimestamp {
    const physical = this.now();
    if (remote.wallMs - physical > this.maxDriftMs) {
      throw new ClockDriftError(remote.wallMs, physical);
    }
    const previousWall = this.wallMs;
    const nextWall = Math.max(previousWall, remote.wallMs, physical);
    if (nextWall === previousWall && nextWall === remote.wallMs) {
      this.counter = Math.max(this.counter, remote.counter);
      this.wallMs = nextWall;
      this.bumpCounter();
    } else if (nextWall === previousWall) {
      this.bumpCounter();
    } else if (nextWall === remote.wallMs) {
      this.wallMs = nextWall;
      this.counter = remote.counter;
      this.bumpCounter();
    } else {
      this.wallMs = nextWall;
      this.counter = 0;
    }
    return this.current();
  }

  private bumpCounter(): void {
    if (this.counter >= MAX_COUNTER) {
      // Counter exhausted within one millisecond: advance logical wall time instead of overflowing.
      this.wallMs += 1;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
  }

  private current(): HlcTimestamp {
    return { wallMs: this.wallMs, counter: this.counter, nodeId: this.nodeId };
  }
}
