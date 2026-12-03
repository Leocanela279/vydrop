import { describe, expect, it, vi } from 'vitest';
import {
  TransferSession,
  type IncomingTransfer,
  type OutgoingTransfer,
  type TransferChannel,
  type ControlMessage,
} from './transfer';
import { RECEIVED_MIME } from './sink';

/** One end of an in-memory, ordered, asynchronous channel. */
class FakeChannel implements TransferChannel {
  peer: FakeChannel | null = null;
  onmessage: (data: string | ArrayBuffer) => void = () => {};
  closed = false;
  sent: (string | ArrayBuffer)[] = [];
  bufferedAmount = 0;
  /** Messages beyond this count are silently lost, like a link that went dead. */
  deliveryLimit = Infinity;

  send(data: string | ArrayBuffer): void {
    if (this.closed) throw new Error('closed');
    this.sent.push(data);
    if (this.sent.length > this.deliveryLimit) return;
    const peer = this.peer;
    // Copy binary data like a real channel would, and deliver asynchronously.
    const copy = typeof data === 'string' ? data : data.slice(0);
    setTimeout(() => peer && !peer.closed && peer.onmessage(copy), 0);
  }
  waitForDrain(): Promise<void> {
    return this.closed ? Promise.reject(new Error('closed')) : Promise.resolve();
  }
}

interface Side {
  session: TransferSession;
  channel: FakeChannel;
  outgoing: (OutgoingTransfer | null)[];
  incoming: (IncomingTransfer | null)[];
  files: File[];
  notices: string[];
  remoteLimit: number | null;
}

function side(maxFileSize: number): Side {
  const channel = new FakeChannel();
  const s: Side = { channel, outgoing: [], incoming: [], files: [], notices: [], remoteLimit: null } as unknown as Side;
  s.session = new TransferSession(channel, {
    maxFileSize,
    events: {
      remoteLimit: (max) => (s.remoteLimit = max),
      outgoing: (t) => s.outgoing.push(t),
      incoming: (t) => s.incoming.push(t),
      fileReceived: (file) => s.files.push(file),
      notice: (m) => s.notices.push(m),
    },
  });
  channel.onmessage = (data) => s.session.handleMessage(data);
  return s;
}

async function connect(maxA = 1 << 30, maxB = 1 << 30): Promise<[Side, Side]> {
  const a = side(maxA);
  const b = side(maxB);
  a.channel.peer = b.channel;
  b.channel.peer = a.channel;
  a.session.start();
  b.session.start();
  await vi.waitFor(() => expect(a.remoteLimit && b.remoteLimit).toBeTruthy());
  return [a, b];
}

function randomFile(size: number, name = 'data.bin', type = 'application/x-test'): File {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
  return new File([bytes], name, { type });
}

const last = <T>(xs: T[]) => xs[xs.length - 1];

/** Waits for the receiver to see an offer, then answers it. */
async function answer(b: Side, accept: boolean): Promise<IncomingTransfer> {
  await vi.waitFor(() => expect(last(b.incoming)?.status).toBe('offered'));
  const offer = last(b.incoming)!;
  b.session.respond(offer.transferId, accept);
  return offer;
}

describe('TransferSession', () => {
  it('exchanges size limits on start', async () => {
    const [a, b] = await connect(2000, 500);
    expect(a.remoteLimit).toBe(500);
    expect(b.remoteLimit).toBe(2000);
    expect(a.session.remoteMaxFileSize).toBe(500);
  });

  it('sends a file that arrives byte-for-byte identical', async () => {
    const [a, b] = await connect();
    const file = randomFile(1_000_003, 'photo.jpg', 'image/jpeg'); // not a multiple of the chunk size

    const sending = a.session.send(file);
    const offer = await answer(b, true);
    expect(offer.file).toMatchObject({ name: 'photo.jpg', size: file.size, mime: 'image/jpeg' });
    await sending;

    expect(last(a.outgoing)?.status).toBe('delivered');
    expect(last(a.outgoing)?.sent).toBe(file.size);
    expect(last(b.incoming)?.status).toBe('done');
    expect(b.files).toHaveLength(1);
    const got = b.files[0]!;
    expect(got.name).toBe('photo.jpg');
    expect(got.type).toBe(RECEIVED_MIME);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(new Uint8Array(await file.arrayBuffer()));
    expect(a.session.busy || b.session.busy).toBe(false);
  });

  it('sends empty files', async () => {
    const [a, b] = await connect();
    const sending = a.session.send(new File([], 'empty.txt'));
    await answer(b, true);
    await sending;
    expect(last(a.outgoing)?.status).toBe('delivered');
    expect(b.files[0]?.size).toBe(0);
  });

  it('reports progress while sending', async () => {
    const [a, b] = await connect();
    const sending = a.session.send(randomFile(3_000_000));
    await answer(b, true);
    await sending;
    const statuses = a.outgoing.map((t) => t?.status);
    expect(statuses).toContain('awaiting-accept');
    expect(statuses).toContain('sending');
    expect(statuses.at(-1)).toBe('delivered');
  });

  it('lets the receiver decline', async () => {
    const [a, b] = await connect();
    const sending = a.session.send(randomFile(1000));
    await answer(b, false);
    await sending;
    expect(last(a.outgoing)?.status).toBe('declined');
    expect(last(b.incoming)).toBeNull();
    expect(b.files).toHaveLength(0);
    // No file data was sent.
    expect(a.channel.sent.some((m) => typeof m !== 'string')).toBe(false);
  });

  it('refuses locally a file above the receiver limit, without offering it', async () => {
    const [a, b] = await connect(1 << 30, 500);
    await a.session.send(randomFile(501));
    expect(last(a.outgoing)?.status).toBe('too_large');
    expect(a.channel.sent.map((m) => (typeof m === 'string' ? JSON.parse(m).type : 'binary'))).toEqual(['hello']);
    expect(b.incoming).toHaveLength(0);
  });

  it('receiver enforces its own limit even if the sender ignores it', async () => {
    const [a, b] = await connect(1 << 30, 500);
    const offer: ControlMessage = {
      type: 'offer',
      transferId: 't1',
      files: [{ fileId: 'f1', name: 'huge.iso', size: 10_000, mime: 'application/octet-stream' }],
    };
    a.channel.send(JSON.stringify(offer)); // a modified sender
    await vi.waitFor(() => expect(a.channel.peer!.sent.length).toBeGreaterThan(1));
    const reply = JSON.parse(b.channel.sent.at(-1) as string);
    expect(reply).toEqual({ type: 'reject', transferId: 't1', reason: 'too_large' });
    expect(b.incoming).toHaveLength(0);
    expect(b.notices[0]).toContain('huge.iso');
  });

  it('answers busy while a transfer is pending', async () => {
    const [a, b] = await connect();
    const first = a.session.send(randomFile(1000, 'one.bin'));
    await vi.waitFor(() => expect(last(b.incoming)?.status).toBe('offered'));

    // b tries to send while it has an unanswered offer → refused locally.
    await expect(b.session.send(randomFile(10))).rejects.toThrow(/in progress/);

    // A raw second offer from a gets "busy".
    a.channel.send(JSON.stringify({ type: 'offer', transferId: 't2', files: [{ fileId: 'f2', name: 'two', size: 1, mime: '' }] }));
    await vi.waitFor(() => expect(JSON.parse(b.channel.sent.at(-1) as string)).toMatchObject({ type: 'reject', reason: 'busy' }));

    await answer(b, true);
    await first;
    expect(last(a.outgoing)?.status).toBe('delivered');
  });

  it('sanitizes the offered file name', async () => {
    const [a, b] = await connect();
    const sending = a.session.send(randomFile(10, '../../evil<script>.html'));
    const offer = await answer(b, true);
    expect(offer.file.name).toBe('evilscript.html');
    await sending;
    expect(b.files[0]?.name).toBe('evilscript.html');
    expect(b.files[0]?.type).toBe(RECEIVED_MIME);
  });

  it('rejects offers with several files (milestone 4) or bad metadata', async () => {
    const [a, b] = await connect();
    const bad = [
      { fileId: 'x', name: 'a', size: 1, mime: '' },
      { fileId: 'y', name: 'b', size: 1, mime: '' },
    ];
    for (const files of [bad, [], [{ fileId: 'z', name: 'n', size: -1, mime: '' }], 'nope']) {
      a.channel.send(JSON.stringify({ type: 'offer', transferId: 'bad', files }));
    }
    await vi.waitFor(() => expect(b.channel.sent.filter((m) => typeof m === 'string' && m.includes('"reject"'))).toHaveLength(4));
    expect(b.incoming).toHaveLength(0);
  });

  it('fails the receive when more data arrives than announced', async () => {
    const [a, b] = await connect();
    a.channel.send(JSON.stringify({ type: 'offer', transferId: 't', files: [{ fileId: 'f', name: 'x', size: 4, mime: '' }] }));
    await answer(b, true);
    a.channel.send(JSON.stringify({ type: 'file-start', transferId: 't', fileId: 'f' }));
    a.channel.send(new Uint8Array(10).buffer);
    await vi.waitFor(() => expect(last(b.incoming)?.status).toBe('failed'));
    expect(b.files).toHaveLength(0);
  });

  it('fails the receive when the file arrives incomplete', async () => {
    const [a, b] = await connect();
    a.channel.send(JSON.stringify({ type: 'offer', transferId: 't', files: [{ fileId: 'f', name: 'x', size: 10, mime: '' }] }));
    await answer(b, true);
    a.channel.send(JSON.stringify({ type: 'file-start', transferId: 't', fileId: 'f' }));
    a.channel.send(new Uint8Array(4).buffer);
    a.channel.send(JSON.stringify({ type: 'file-end', transferId: 't', fileId: 'f' }));
    a.channel.send(JSON.stringify({ type: 'complete', transferId: 't' }));
    await vi.waitFor(() => expect(last(b.incoming)?.status).toBe('failed'));
    expect(b.files).toHaveLength(0);
    // No "received" confirmation for a broken file.
    expect(b.channel.sent.some((m) => typeof m === 'string' && m.includes('"received"'))).toBe(false);
  });

  it('ignores binary data outside a file and malformed messages', async () => {
    const [a, b] = await connect();
    a.channel.send(new Uint8Array(8).buffer);
    a.channel.send('not json');
    a.channel.send(JSON.stringify({ type: 'mystery' }));
    // Still works afterwards.
    const sending = a.session.send(randomFile(100));
    await answer(b, true);
    await sending;
    expect(last(a.outgoing)?.status).toBe('delivered');
  });

  it('fails both sides cleanly when the connection drops mid-transfer', async () => {
    const [a, b] = await connect();
    // The link dies after: offer, file-start and 3 chunks.
    a.channel.deliveryLimit = a.channel.sent.length + 5;
    const sending = a.session.send(randomFile(5_000_000));
    await answer(b, true);
    await vi.waitFor(() => expect(a.channel.sent.length).toBeGreaterThan(a.channel.deliveryLimit));
    await new Promise((r) => setTimeout(r, 20)); // let the delivered chunks land

    a.channel.closed = true;
    b.channel.closed = true;
    expect(a.session.dispose()).toBe(true);
    expect(b.session.dispose()).toBe(true);
    await sending; // must not hang

    expect(last(a.outgoing)?.status).toBe('failed');
    expect(last(b.incoming)?.status).toBe('failed');
    expect(b.files).toHaveLength(0);
  });

  it('does not hang a sender waiting for an answer when disposed', async () => {
    const [a] = await connect();
    const sending = a.session.send(randomFile(10));
    await vi.waitFor(() => expect(last(a.outgoing)?.status).toBe('awaiting-accept'));
    a.session.dispose();
    await sending;
    expect(last(a.outgoing)?.status).toBe('failed');
  });

  it('works without crypto.randomUUID, which plain-http pages lack', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), 'randomUUID')!;
    Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', { value: undefined, configurable: true });
    try {
      const [a, b] = await connect();
      const sending = a.session.send(randomFile(1000));
      await answer(b, true);
      await sending;
      expect(last(a.outgoing)?.status).toBe('delivered');
    } finally {
      Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', descriptor);
    }
  });

  it('can send another file after one is delivered, in either direction', async () => {
    const [a, b] = await connect();
    let sending = a.session.send(randomFile(100, 'first'));
    await answer(b, true);
    await sending;

    sending = b.session.send(randomFile(200, 'second'));
    await vi.waitFor(() => expect(last(a.incoming)?.status).toBe('offered'));
    a.session.respond(last(a.incoming)!.transferId, true);
    await sending;
    expect(last(b.outgoing)?.status).toBe('delivered');
    expect(a.files[0]?.name).toBe('second');
  });
});
