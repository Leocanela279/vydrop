// The DataChannel transfer protocol (SPEC.md §4), for one connection.
//
// Milestone 3: one file per transfer, one transfer at a time in either
// direction. The wire format already carries a `files` array so multiple
// files can be added without a protocol change.

import { localMaxFileSize, sanitizeFileName } from './files';
import { randomId } from './id';
import { memorySink, type FileSink, type SinkFactory } from './sink';

export const CHUNK_SIZE = 64 * 1024;
/** Pause reading the file while this much is queued in the channel. */
export const BUFFER_HIGH = 4 * 1024 * 1024;
/** Progress updates reach the UI at most this often. */
const PROGRESS_INTERVAL_MS = 100;

// --- wire format --------------------------------------------------------------

export interface FileMeta {
  fileId: string;
  name: string;
  size: number;
  mime: string;
}

export type RejectReason = 'declined' | 'too_large' | 'busy';

export type ControlMessage =
  | { type: 'hello'; maxFileSize: number }
  | { type: 'offer'; transferId: string; files: FileMeta[] }
  | { type: 'accept'; transferId: string }
  | { type: 'reject'; transferId: string; reason: RejectReason }
  | { type: 'file-start'; transferId: string; fileId: string }
  | { type: 'file-end'; transferId: string; fileId: string }
  | { type: 'complete'; transferId: string }
  | { type: 'received'; transferId: string };

// --- state reported to the UI -------------------------------------------------

export type OutgoingStatus =
  | 'awaiting-accept'
  | 'sending'
  | 'delivered'
  | 'declined'
  | 'too_large'
  | 'busy'
  | 'failed';

export interface OutgoingTransfer {
  transferId: string;
  file: FileMeta;
  /** Bytes that have left this device. */
  sent: number;
  status: OutgoingStatus;
}

export type IncomingStatus = 'offered' | 'receiving' | 'done' | 'failed';

export interface IncomingTransfer {
  transferId: string;
  /** `name` is already sanitized. */
  file: FileMeta;
  received: number;
  status: IncomingStatus;
}

export interface TransferEvents {
  /** The peer told us the largest file it accepts. */
  remoteLimit?: (maxFileSize: number) => void;
  outgoing?: (transfer: OutgoingTransfer | null) => void;
  incoming?: (transfer: IncomingTransfer | null) => void;
  /** A file arrived complete and verified. */
  fileReceived?: (file: File, meta: FileMeta) => void;
  /** Something the user should know that isn't tied to a visible transfer. */
  notice?: (message: string) => void;
}

/** What the session needs from the connection; PeerLink implements it. */
export interface TransferChannel {
  send(data: string | ArrayBuffer): void;
  readonly bufferedAmount: number;
  waitForDrain(): Promise<void>;
}

export interface TransferSessionOptions {
  maxFileSize?: number;
  sinkFactory?: SinkFactory;
  events: TransferEvents;
}

/** Thrown inside the send loop when the session is torn down. */
class Disposed extends Error {}

export class TransferSession {
  readonly maxFileSize: number;
  #remoteMaxFileSize: number | null = null;

  #channel: TransferChannel;
  #events: TransferEvents;
  #sinkFactory: SinkFactory;
  #disposed = false;

  #out: OutgoingTransfer | null = null;
  #answer: ((answer: 'accept' | RejectReason | 'failed') => void) | null = null;
  #delivered: (() => void) | null = null;

  #in: IncomingTransfer | null = null;
  #sink: FileSink | null = null;
  #lastIncomingEmit = 0;

  /** Messages are handled strictly one at a time, in arrival order. */
  #inbox: Promise<void> = Promise.resolve();

  constructor(channel: TransferChannel, { maxFileSize, sinkFactory, events }: TransferSessionOptions) {
    this.#channel = channel;
    this.#events = events;
    this.#sinkFactory = sinkFactory ?? memorySink;
    this.maxFileSize = maxFileSize ?? localMaxFileSize();
  }

  /** Call once the channel is open. */
  start(): void {
    this.#sendControl({ type: 'hello', maxFileSize: this.maxFileSize });
  }

  get remoteMaxFileSize(): number | null {
    return this.#remoteMaxFileSize;
  }

  /** A transfer is in progress in either direction. */
  get busy(): boolean {
    const outActive = this.#out !== null && (this.#out.status === 'awaiting-accept' || this.#out.status === 'sending');
    const inActive = this.#in !== null && (this.#in.status === 'offered' || this.#in.status === 'receiving');
    return outActive || inActive;
  }

  // --- sending -----------------------------------------------------------------

  /** Offers `file` to the peer and, if accepted, streams it. Resolves when finished either way. */
  async send(file: File): Promise<void> {
    if (this.#disposed) return;
    if (this.busy) throw new Error('A transfer is already in progress.');
    if (this.#remoteMaxFileSize === null) throw new Error('The other device is not ready yet.');

    const meta: FileMeta = {
      fileId: randomId(),
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
    };
    const transfer: OutgoingTransfer = {
      transferId: randomId(),
      file: meta,
      sent: 0,
      status: 'awaiting-accept',
    };

    if (file.size > this.#remoteMaxFileSize) {
      // Refuse locally: no point offering what the receiver must reject.
      this.#setOut({ ...transfer, status: 'too_large' });
      return;
    }

    this.#setOut(transfer);
    const answer = await new Promise<'accept' | RejectReason | 'failed'>((resolve) => {
      this.#answer = resolve;
      this.#sendControl({ type: 'offer', transferId: transfer.transferId, files: [meta] });
    });
    this.#answer = null;
    if (answer !== 'accept') {
      if (!this.#disposed) this.#setOut({ ...transfer, status: answer });
      return;
    }

    const ticker = setInterval(() => this.#reportSent(), PROGRESS_INTERVAL_MS);
    let queued = 0;
    try {
      this.#setOut({ ...transfer, status: 'sending' });
      this.#sendControl({ type: 'file-start', transferId: transfer.transferId, fileId: meta.fileId });

      while (queued < file.size) {
        if (this.#channel.bufferedAmount > BUFFER_HIGH) await this.#channel.waitForDrain();
        if (this.#disposed) throw new Disposed();
        const chunk = await file.slice(queued, queued + CHUNK_SIZE).arrayBuffer();
        if (this.#disposed) throw new Disposed();
        this.#channel.send(chunk);
        queued += chunk.byteLength;
        this.#queued = queued;
      }

      const delivered = new Promise<void>((resolve) => (this.#delivered = resolve));
      this.#sendControl({ type: 'file-end', transferId: transfer.transferId, fileId: meta.fileId });
      this.#sendControl({ type: 'complete', transferId: transfer.transferId });
      await delivered;
      if (this.#disposed) throw new Disposed();
      this.#setOut({ ...this.#out!, sent: meta.size, status: 'delivered' });
    } catch (err) {
      if (!(err instanceof Disposed)) console.warn('vydrop: send failed', err);
      if (this.#out?.transferId === transfer.transferId) {
        this.#setOut({ ...this.#out, status: 'failed' });
      }
    } finally {
      clearInterval(ticker);
      this.#delivered = null;
      this.#queued = 0;
    }
  }

  /** Clears a finished outgoing transfer from view. */
  dismissOutgoing(): void {
    if (this.#out && !this.busy) this.#setOut(null);
  }

  #queued = 0;

  #reportSent(): void {
    if (!this.#out || this.#out.status !== 'sending') return;
    const sent = Math.max(0, Math.min(this.#out.file.size, this.#queued - this.#channel.bufferedAmount));
    if (sent !== this.#out.sent) this.#setOut({ ...this.#out, sent });
  }

  #setOut(transfer: OutgoingTransfer | null): void {
    this.#out = transfer;
    // Copies: the UI must never hold the objects this session mutates.
    this.#events.outgoing?.(transfer && { ...transfer, file: { ...transfer.file } });
  }

  // --- receiving ---------------------------------------------------------------

  /** The user's answer to an incoming offer. */
  respond(transferId: string, accept: boolean): void {
    const incoming = this.#in;
    if (!incoming || incoming.transferId !== transferId || incoming.status !== 'offered') return;
    if (accept) {
      this.#setIn({ ...incoming, status: 'receiving' });
      this.#sendControl({ type: 'accept', transferId });
    } else {
      this.#setIn(null);
      this.#sendControl({ type: 'reject', transferId, reason: 'declined' });
    }
  }

  /** Clears a finished incoming transfer from view. */
  dismissIncoming(): void {
    if (this.#in && (this.#in.status === 'done' || this.#in.status === 'failed')) this.#setIn(null);
  }

  #onOffer(transferId: string, files: unknown): void {
    const meta = parseSingleFile(files);
    if (!meta) {
      // Malformed, or several files (milestone 4).
      this.#sendControl({ type: 'reject', transferId, reason: 'declined' });
      return;
    }
    if (this.busy) {
      this.#sendControl({ type: 'reject', transferId, reason: 'busy' });
      return;
    }
    if (meta.size > this.maxFileSize) {
      this.#sendControl({ type: 'reject', transferId, reason: 'too_large' });
      this.#events.notice?.(`The other device tried to send “${meta.name}”, which is larger than this device accepts.`);
      return;
    }
    this.#setIn({ transferId, file: meta, received: 0, status: 'offered' });
  }

  #onFileStart(transferId: string, fileId: string): void {
    const incoming = this.#in;
    if (!incoming || incoming.transferId !== transferId || incoming.file.fileId !== fileId || incoming.status !== 'receiving' || this.#sink) {
      console.warn('vydrop: unexpected file-start');
      return;
    }
    this.#sink = this.#sinkFactory(incoming.file.name);
    this.#lastIncomingEmit = 0;
  }

  #onChunk(chunk: ArrayBuffer): void {
    const incoming = this.#in;
    if (!incoming || !this.#sink) {
      console.warn('vydrop: binary data outside a file, ignored');
      return;
    }
    const received = incoming.received + chunk.byteLength;
    if (received > incoming.file.size) {
      this.#failIncoming('The other device sent more data than announced.');
      return;
    }
    this.#sink.write(chunk);
    incoming.received = received; // emitting on every chunk would flood the UI
    const now = performance.now();
    if (now - this.#lastIncomingEmit >= PROGRESS_INTERVAL_MS) {
      this.#lastIncomingEmit = now;
      this.#setIn(incoming);
    }
  }

  async #onFileEnd(transferId: string, fileId: string): Promise<void> {
    const incoming = this.#in;
    const sink = this.#sink;
    if (!incoming || !sink || incoming.transferId !== transferId || incoming.file.fileId !== fileId) {
      console.warn('vydrop: unexpected file-end');
      return;
    }
    this.#sink = null;
    if (incoming.received !== incoming.file.size) {
      sink.abort();
      this.#failIncoming('The file arrived incomplete.');
      return;
    }
    const file = await sink.finish();
    this.#setIn({ ...incoming, status: 'done' });
    this.#events.fileReceived?.(file, incoming.file);
  }

  #onComplete(transferId: string): void {
    if (this.#in?.transferId === transferId && this.#in.status === 'done') {
      this.#sendControl({ type: 'received', transferId });
    }
  }

  #failIncoming(reason: string): void {
    this.#sink?.abort();
    this.#sink = null;
    if (this.#in) this.#setIn({ ...this.#in, status: 'failed' });
    console.warn('vydrop: receive failed:', reason);
  }

  #setIn(transfer: IncomingTransfer | null): void {
    this.#in = transfer;
    this.#events.incoming?.(transfer && { ...transfer, file: { ...transfer.file } });
  }

  // --- channel plumbing --------------------------------------------------------

  /** Feed every DataChannel message here. */
  handleMessage(data: string | ArrayBuffer): void {
    // file-end finishes asynchronously; queueing keeps a following `complete`
    // (or the next file's chunks) from overtaking it.
    this.#inbox = this.#inbox
      .then(() => this.#dispatch(data))
      .catch((err) => console.error('vydrop: transfer message failed', err));
  }

  async #dispatch(data: string | ArrayBuffer): Promise<void> {
    if (this.#disposed) return;
    if (typeof data !== 'string') {
      this.#onChunk(data);
      return;
    }

    let msg: ControlMessage;
    try {
      msg = JSON.parse(data);
    } catch {
      console.warn('vydrop: malformed control message', data);
      return;
    }

    switch (msg?.type) {
      case 'hello':
        if (Number.isFinite(msg.maxFileSize) && msg.maxFileSize > 0) {
          this.#remoteMaxFileSize = msg.maxFileSize;
          this.#events.remoteLimit?.(msg.maxFileSize);
        }
        break;
      case 'offer':
        this.#onOffer(msg.transferId, msg.files);
        break;
      case 'accept':
      case 'reject':
        if (this.#out?.transferId === msg.transferId && this.#answer) {
          this.#answer(msg.type === 'accept' ? 'accept' : validReason(msg.reason));
        }
        break;
      case 'file-start':
        this.#onFileStart(msg.transferId, msg.fileId);
        break;
      case 'file-end':
        await this.#onFileEnd(msg.transferId, msg.fileId);
        break;
      case 'complete':
        this.#onComplete(msg.transferId);
        break;
      case 'received':
        if (this.#out?.transferId === msg.transferId) this.#delivered?.();
        break;
      default:
        console.warn('vydrop: unknown control message', msg);
    }
  }

  /**
   * The connection is gone. Unfinished transfers fail; returns true if one
   * was in progress, so the UI can say so.
   */
  dispose(): boolean {
    if (this.#disposed) return false;
    const interrupted = this.busy;
    this.#disposed = true;

    this.#answer?.('failed');
    this.#delivered?.();
    if (this.#out && (this.#out.status === 'awaiting-accept' || this.#out.status === 'sending')) {
      this.#setOut({ ...this.#out, status: 'failed' });
    }
    if (this.#in && (this.#in.status === 'offered' || this.#in.status === 'receiving')) {
      this.#sink?.abort();
      this.#sink = null;
      this.#setIn({ ...this.#in, status: 'failed' });
    }
    return interrupted;
  }

  #sendControl(msg: ControlMessage): void {
    try {
      this.#channel.send(JSON.stringify(msg));
    } catch (err) {
      console.warn('vydrop: could not send control message', err);
    }
  }
}

function validReason(reason: unknown): RejectReason {
  return reason === 'too_large' || reason === 'busy' ? reason : 'declined';
}

/** Validates an offer's file list. Milestone 3 accepts exactly one file. */
function parseSingleFile(files: unknown): FileMeta | null {
  if (!Array.isArray(files) || files.length !== 1) return null;
  const f = files[0] as Partial<FileMeta> | null;
  if (!f || typeof f.fileId !== 'string' || !f.fileId) return null;
  if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0) return null;
  return {
    fileId: f.fileId,
    name: sanitizeFileName(f.name),
    size: f.size,
    mime: typeof f.mime === 'string' ? f.mime.slice(0, 100) : 'application/octet-stream',
  };
}
