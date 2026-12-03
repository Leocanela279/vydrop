// Where received bytes go (SPEC.md §4, "Receiving: the sink"). The transfer
// code only talks to FileSink, so storage can change (OPFS later) without
// touching it.

import { MIB } from './files';

export interface FileSink {
  write(chunk: ArrayBuffer): void | Promise<void>;
  /** Returns the complete file. The sink must not be used afterwards. */
  finish(): Promise<File>;
  /** Drops everything written so far. */
  abort(): void;
}

export type SinkFactory = (name: string) => FileSink;

/** Received files are always plain bytes: never let the browser render them. */
export const RECEIVED_MIME = 'application/octet-stream';

const CONSOLIDATE_EVERY = 16 * MIB;

/**
 * Keeps the file in memory. Every 16 MiB the loose chunks are folded into one
 * growing Blob, which keeps the JS heap small and lets browsers that support
 * it (Chrome) page the data out to disk.
 */
export class MemorySink implements FileSink {
  #name: string;
  #blob = new Blob([], { type: RECEIVED_MIME });
  #chunks: ArrayBuffer[] = [];
  #pending = 0;
  #done = false;

  constructor(name: string) {
    this.#name = name;
  }

  write(chunk: ArrayBuffer): void {
    if (this.#done) throw new Error('sink is closed');
    this.#chunks.push(chunk);
    this.#pending += chunk.byteLength;
    if (this.#pending >= CONSOLIDATE_EVERY) this.#consolidate();
  }

  async finish(): Promise<File> {
    if (this.#done) throw new Error('sink is closed');
    this.#consolidate();
    this.#done = true;
    return new File([this.#blob], this.#name, { type: RECEIVED_MIME });
  }

  abort(): void {
    this.#done = true;
    this.#chunks = [];
    this.#blob = new Blob([]);
  }

  #consolidate(): void {
    if (this.#chunks.length === 0) return;
    this.#blob = new Blob([this.#blob, ...this.#chunks], { type: RECEIVED_MIME });
    this.#chunks = [];
    this.#pending = 0;
  }
}

export const memorySink: SinkFactory = (name) => new MemorySink(name);
