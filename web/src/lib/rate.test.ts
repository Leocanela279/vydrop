import { describe, expect, it } from 'vitest';
import { RateTracker, formatEta, formatRate, rateLabel } from './rate';

describe('RateTracker', () => {
  it('waits for a long enough window before reporting a rate', () => {
    const tracker = new RateTracker();
    tracker.push(0, 0);
    tracker.push(1000, 100);
    expect(tracker.bytesPerSecond(100)).toBeNull();
    tracker.push(500_000, 1000);
    // 500000 bytes in 1s.
    expect(tracker.bytesPerSecond(1000)).toBe(500_000);
  });

  it('drops samples older than the window, keeping the rate recent', () => {
    const tracker = new RateTracker();
    tracker.push(0, 0);
    tracker.push(3_000_000, 3000);
    tracker.push(3_100_000, 4000);
    // The t=0 sample is outside the 3s window. 100000 bytes over the last 1s.
    expect(tracker.bytesPerSecond(4000)).toBe(100_000);
  });

  it('starts over when the byte count goes backwards', () => {
    const tracker = new RateTracker();
    tracker.push(0, 0);
    tracker.push(1_000_000, 1000);
    tracker.push(0, 1500);
    tracker.push(10, 1600);
    expect(tracker.bytesPerSecond(1600)).toBeNull();
  });
});

describe('formatEta', () => {
  it('rounds into a short phrase', () => {
    expect(formatEta(0.2)).toBe('a few seconds left');
    expect(formatEta(12.2)).toBe('12s left');
    expect(formatEta(90)).toBe('2 min left');
    expect(formatEta(3600)).toBe('1 h left');
    expect(formatEta(5400)).toBe('1 h 30 min left');
  });
});

describe('rateLabel', () => {
  it('joins the rate and the remaining time', () => {
    expect(formatRate(1536)).toBe('1.5 KB/s');
    expect(rateLabel(1000, 10_000)).toBe('1000 B/s · 10s left');
    expect(rateLabel(1000, 0)).toBe('1000 B/s');
  });
});
