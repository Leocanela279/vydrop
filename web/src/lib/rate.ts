// Transfer speed and ETA, smoothed over a few seconds of byte samples.

import { formatBytes } from './files';

const WINDOW_MS = 3000;
/** Ignore a burst that is too short to be a rate. */
const MIN_SPAN_MS = 400;

export class RateTracker {
  #samples: { t: number; bytes: number }[] = [];

  /** `now` is `performance.now()` in the app, and a fake clock in tests. */
  push(bytes: number, now: number): void {
    const last = this.#samples[this.#samples.length - 1];
    if (last && now < last.t) return;
    // A new transfer counts from zero. Don't let that look like rewind.
    if (last && bytes < last.bytes) this.#samples = [];
    this.#samples.push({ t: now, bytes });
    const cutoff = now - WINDOW_MS;
    while (this.#samples.length > 2 && this.#samples[0]!.t < cutoff) this.#samples.shift();
  }

  /** Bytes per second, or null until the window is long enough to mean something. */
  bytesPerSecond(now: number): number | null {
    const first = this.#samples[0];
    const last = this.#samples[this.#samples.length - 1];
    if (!first || !last) return null;
    const span = last.t - first.t;
    if (span < MIN_SPAN_MS) return null;
    const delta = last.bytes - first.bytes;
    if (delta <= 0) return null;
    return (delta * 1000) / span;
  }
}

export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) return 'a few seconds left';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hours} h left` : `${hours} h ${rem} min left`;
}

/** "12 MB/s · 40s left", for the bytes still to go in this transfer. */
export function rateLabel(bytesPerSecond: number, remainingBytes: number): string {
  const rate = formatRate(bytesPerSecond);
  if (remainingBytes <= 0) return rate;
  return `${rate} · ${formatEta(remainingBytes / bytesPerSecond)}`;
}
