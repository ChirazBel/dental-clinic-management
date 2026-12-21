import { describe, expect, it } from 'vitest';
import {
  ClockDriftError,
  HybridLogicalClock,
  MAX_COUNTER,
  compareHlc,
  decodeHlc,
  encodeHlc,
} from './hlc';

function fakeTime(start: number) {
  let t = start;
  return { now: () => t, set: (v: number) => (t = v) };
}

describe('HybridLogicalClock', () => {
  it('is monotonic even when the wall clock goes backwards', () => {
    const time = fakeTime(1_000_000);
    const clock = new HybridLogicalClock('deviceA', time.now);
    const a = clock.tick();
    time.set(500_000); // user changed the system clock
    const b = clock.tick();
    expect(compareHlc(a, b)).toBeLessThan(0);
    expect(b.wallMs).toBe(1_000_000);
    expect(b.counter).toBe(1);
  });

  it('orders an event after the remote event it observed', () => {
    const tA = fakeTime(2_000_000);
    const tB = fakeTime(1_999_000); // B is 1 s behind
    const a = new HybridLogicalClock('A', tA.now);
    const b = new HybridLogicalClock('B', tB.now);
    const sent = a.tick();
    const received = b.receive(sent);
    expect(compareHlc(sent, received)).toBeLessThan(0);
    expect(compareHlc(sent, b.tick())).toBeLessThan(0);
  });

  it('rejects remote timestamps too far in the future', () => {
    const clock = new HybridLogicalClock('A', () => 0, 1000);
    expect(() => clock.receive({ wallMs: 5000, counter: 0, nodeId: 'B' })).toThrow(ClockDriftError);
  });

  it('never overflows the counter', () => {
    const clock = new HybridLogicalClock('A', () => 10, undefined, {
      wallMs: 10,
      counter: MAX_COUNTER,
      nodeId: 'A',
    });
    const next = clock.tick();
    expect(next).toEqual({ wallMs: 11, counter: 0, nodeId: 'A' });
  });

  it('encodes to a lexicographically sortable string', () => {
    const clock = new HybridLogicalClock('A', () => 1_766_000_000_000);
    const stamps = Array.from({ length: 50 }, () => clock.tick());
    const encoded = stamps.map(encodeHlc);
    expect([...encoded].sort()).toEqual(encoded);
    expect(decodeHlc(encoded[3]!)).toEqual(stamps[3]);
    expect(() => decodeHlc('garbage')).toThrow(TypeError);
  });
});
