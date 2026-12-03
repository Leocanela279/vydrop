import { describe, expect, it } from 'vitest';
import { MemorySink, RECEIVED_MIME } from './sink';
import { MIB } from './files';

function bytes(size: number, seed: number): ArrayBuffer {
  const a = new Uint8Array(size);
  for (let i = 0; i < size; i++) a[i] = (i * 31 + seed) & 0xff;
  return a.buffer;
}

describe('MemorySink', () => {
  it('reassembles chunks in order, across consolidations', async () => {
    const sink = new MemorySink('big.bin');
    const chunks = Array.from({ length: 40 }, (_, i) => bytes(MIB / 2 + i, i)); // ~20 MiB: crosses 16 MiB
    for (const c of chunks) sink.write(c);
    const file = await sink.finish();

    const expected = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let offset = 0;
    for (const c of chunks) {
      expected.set(new Uint8Array(c), offset);
      offset += c.byteLength;
    }
    expect(file.name).toBe('big.bin');
    expect(file.size).toBe(expected.length);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(expected);
  });

  it('always produces octet-stream so browsers never render received files', async () => {
    const sink = new MemorySink('page.html');
    sink.write(new TextEncoder().encode('<script>alert(1)</script>').buffer as ArrayBuffer);
    const file = await sink.finish();
    expect(file.type).toBe(RECEIVED_MIME);
  });

  it('handles empty files', async () => {
    const file = await new MemorySink('empty.txt').finish();
    expect(file.size).toBe(0);
  });

  it('refuses use after finish or abort', async () => {
    const done = new MemorySink('a');
    await done.finish();
    expect(() => done.write(new ArrayBuffer(1))).toThrow();

    const aborted = new MemorySink('b');
    aborted.abort();
    expect(() => aborted.write(new ArrayBuffer(1))).toThrow();
  });
});
