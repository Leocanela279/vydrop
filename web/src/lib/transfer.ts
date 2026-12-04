// The DataChannel transfer protocol (SPEC.md §4), for one connection.
//
// One transfer at a time, in either direction. An offer may list several
// files; they are sent one after another on the same channel. Cancel stops
// the transfer and keeps the channel open. A dropped connection does not:
// files already verified stay, and the one in progress is discarded.

import { formatBytes, localMaxFileSize, sanitizeFileName } from './files';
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
  | { type: 'received'; transferId: string }
  | { type: 'cancel'; transferId: string; reason: 'user' };

// --- state reported to the UI -------------------------------------------------

export type OutgoingStatus =
  | 'awaiting-accept'
  | 'sending'
  | 'delivered'
  | 'declined'
  | 'too_large'
  | 'busy'
  | 'cancelled'
  | 'failed';

export interface OutgoingTransfer {
  transferId: string;
  files: FileMeta[];
  /** The file the sender is reading. The UI follows bytes actually sent instead. */
  file: FileMeta;
  fileIndex: number;
  /** Bytes of the whole transfer that have left this device. */
  sent: number;
  /** Files whose file-end has been queued. */
  filesDone: number;
  status: OutgoingStatus;
  /** Set when status is cancelled. */
  cancelOrigin?: 'local' | 'peer';
}

export type IncomingStatus = 'offered' | 'receiving' | 'done' | 'failed' | 'cancelled';

export interface IncomingTransfer {
  transferId: string;
  files: FileMeta[];
  /** File currently being received, or the last file once they are all in. */
  file: FileMeta;
  /** Next file index to receive. Equals files.length once every file has ended. */
  fileIndex: number;
  /** Bytes of the current file received so far. */
  received: number;
  /** Files that passed the size check and were saved. */
  filesDone: number;
  status: IncomingStatus;
  cancelOrigin?: 'local' | 'peer';
}

export type TransferTone = 'waiting' | 'progress' | 'success' | 'error';

export interface TransferView {
  tone: TransferTone;
  message: string;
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

export interface DisposeResult {
  interrupted: boolean;
  /** Why an in-progress transfer stopped, or null when nothing was running. */
  notice: string | null;
}

type Answer = 'accept' | RejectReason | 'failed' | 'cancelled';

/** Thrown inside the send loop when the session is torn down or cancelled. */
class Stopped extends Error {
  constructor(readonly reason: 'disposed' | 'cancelled') {
    super(reason);
  }
}

export class TransferSession {
  readonly maxFileSize: number;
  #remoteMaxFileSize: number | null = null;

  #channel: TransferChannel;
  #events: TransferEvents;
  #sinkFactory: SinkFactory;
  #disposed = false;
  #cancelRequested = false;
  #cancelOrigin: 'local' | 'peer' = 'local';
  #stopListeners = new Set<() => void>();

  #out: OutgoingTransfer | null = null;
  #answer: ((answer: Answer) => void) | null = null;
  #delivered: (() => void) | null = null;

  #in: IncomingTransfer | null = null;
  #sink: FileSink | null = null;
  #lastIncomingEmit = 0;

  /** Messages are handled strictly one at a time, in arrival order. */
  #inbox: Promise<void> = Promise.resolve();
  #totalQueued = 0;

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

  /**
   * Offers `files` to the peer and, if accepted, streams them in order.
   * One File is fine. Resolves when the transfer finishes either way.
   */
  async send(input: File | readonly File[]): Promise<void> {
    const files = Array.isArray(input) ? input : [input];
    if (this.#disposed || files.length === 0) return;
    if (this.busy) throw new Error('A transfer is already in progress.');
    if (this.#remoteMaxFileSize === null) throw new Error('The other device is not ready yet.');

    this.#cancelRequested = false;
    const metas: FileMeta[] = files.map((file) => ({
      fileId: randomId(),
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
    }));
    const transfer: OutgoingTransfer = {
      transferId: randomId(),
      files: metas,
      file: metas[0]!,
      fileIndex: 0,
      sent: 0,
      filesDone: 0,
      status: 'awaiting-accept',
    };

    if (metas.some((meta) => meta.size > this.#remoteMaxFileSize!)) {
      // Refuse locally: no point offering what the receiver must reject.
      this.#setOut({ ...transfer, status: 'too_large' });
      return;
    }

    this.#setOut(transfer);
    const answer = await new Promise<Answer>((resolve) => {
      this.#answer = resolve;
      this.#sendControl({ type: 'offer', transferId: transfer.transferId, files: metas });
    });
    this.#answer = null;
    if (answer !== 'accept') {
      if (!this.#disposed) {
        this.#setOut({
          ...transfer,
          status: answer,
          cancelOrigin: answer === 'cancelled' ? this.#cancelOrigin : undefined,
        });
      }
      return;
    }

    const ticker = setInterval(() => this.#reportSent(), PROGRESS_INTERVAL_MS);
    this.#totalQueued = 0;
    try {
      this.#setOut({ ...transfer, status: 'sending' });
      for (let i = 0; i < files.length; i++) {
        this.#checkStop();
        const meta = metas[i]!;
        const file = files[i]!;
        this.#setOut({ ...this.#out!, status: 'sending', fileIndex: i, file: meta });
        this.#sendControl({ type: 'file-start', transferId: transfer.transferId, fileId: meta.fileId });

        let queued = 0;
        while (queued < file.size) {
          if (this.#channel.bufferedAmount > BUFFER_HIGH) await this.#pauseForBuffer();
          this.#checkStop();
          const chunk = await file.slice(queued, queued + CHUNK_SIZE).arrayBuffer();
          this.#checkStop();
          this.#channel.send(chunk);
          queued += chunk.byteLength;
          this.#totalQueued += chunk.byteLength;
        }

        this.#checkStop();
        this.#sendControl({ type: 'file-end', transferId: transfer.transferId, fileId: meta.fileId });
        this.#setOut({ ...this.#out!, filesDone: i + 1 });
      }

      await this.#waitForReceived(transfer.transferId);
      this.#checkStop();
      const total = totalSize(metas);
      const last = metas[metas.length - 1]!;
      this.#setOut({
        ...this.#out!,
        sent: total,
        filesDone: metas.length,
        fileIndex: metas.length - 1,
        file: last,
        status: 'delivered',
      });
    } catch (err) {
      if (err instanceof Stopped && err.reason === 'disposed') return;
      if (this.#cancelRequested || (err instanceof Stopped && err.reason === 'cancelled')) {
        if (this.#out && this.#out.transferId === transfer.transferId && this.#out.status !== 'cancelled') {
          this.#setOut({ ...this.#out, status: 'cancelled', cancelOrigin: this.#cancelOrigin });
        }
        return;
      }
      console.warn('vydrop: send failed', err);
      if (this.#out?.transferId === transfer.transferId && this.#out.status !== 'failed') {
        this.#setOut({ ...this.#out, status: 'failed' });
      }
    } finally {
      clearInterval(ticker);
      this.#delivered = null;
      this.#totalQueued = 0;
    }
  }

  /** Stops the in-progress transfer. The connection stays open. */
  cancel(): void {
    if (this.#disposed || !this.busy || this.#cancelRequested || this.#allFilesSettled()) return;
    const transferId = this.#activeTransferId();
    if (!transferId) return;
    this.#sendControl({ type: 'cancel', transferId, reason: 'user' });
    this.#markCancelled('local');
  }

  /** Clears a finished outgoing transfer from view. */
  dismissOutgoing(): void {
    if (this.#out && !this.busy) this.#setOut(null);
  }

  #reportSent(): void {
    if (!this.#out || this.#out.status !== 'sending') return;
    const total = totalSize(this.#out.files);
    const sent = Math.max(0, Math.min(total, this.#totalQueued - this.#channel.bufferedAmount));
    if (sent !== this.#out.sent) this.#setOut({ ...this.#out, sent });
  }

  #setOut(transfer: OutgoingTransfer | null): void {
    this.#out = transfer;
    // Copies: the UI must never hold the objects this session mutates.
    this.#events.outgoing?.(transfer && copyOutgoing(transfer));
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
    const status = this.#in?.status;
    if (status === 'done' || status === 'failed' || status === 'cancelled') this.#setIn(null);
  }

  #onOffer(transferId: string, files: unknown): void {
    const metas = parseFileList(files);
    if (!metas) {
      this.#sendControl({ type: 'reject', transferId, reason: 'declined' });
      return;
    }
    if (this.busy) {
      this.#sendControl({ type: 'reject', transferId, reason: 'busy' });
      return;
    }
    const oversized = metas.find((meta) => meta.size > this.maxFileSize);
    if (oversized) {
      this.#sendControl({ type: 'reject', transferId, reason: 'too_large' });
      const lead =
        metas.length === 1
          ? `The other device tried to send “${oversized.name}”`
          : `The other device tried to send ${metas.length} files, including “${oversized.name}”,`;
      this.#events.notice?.(`${lead}, which is larger than this device accepts.`);
      return;
    }
    this.#cancelRequested = false;
    this.#setIn({
      transferId,
      files: metas,
      file: metas[0]!,
      fileIndex: 0,
      received: 0,
      filesDone: 0,
      status: 'offered',
    });
  }

  #onFileStart(transferId: string, fileId: string): void {
    const incoming = this.#in;
    if (incoming?.status === 'cancelled' || incoming?.status === 'failed') return;
    if (!incoming || incoming.transferId !== transferId || incoming.status !== 'receiving' || this.#sink) {
      console.warn('vydrop: unexpected file-start');
      return;
    }
    const expected = incoming.files[incoming.fileIndex];
    if (!expected || expected.fileId !== fileId) {
      this.#failIncoming('The other device sent files out of order.');
      return;
    }
    this.#sink = this.#sinkFactory(expected.name);
    this.#lastIncomingEmit = 0;
  }

  #onChunk(chunk: ArrayBuffer): void {
    const incoming = this.#in;
    if (incoming?.status === 'cancelled' || incoming?.status === 'failed') return;
    if (!incoming || !this.#sink) {
      console.warn('vydrop: binary data outside a file, ignored');
      return;
    }
    const file = incoming.files[incoming.fileIndex];
    if (!file) return;
    const received = incoming.received + chunk.byteLength;
    if (received > file.size) {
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
    if (incoming?.status === 'cancelled' || incoming?.status === 'failed') return;
    const sink = this.#sink;
    const file = incoming?.files[incoming.fileIndex];
    if (!incoming || !sink || !file || incoming.transferId !== transferId || file.fileId !== fileId) {
      console.warn('vydrop: unexpected file-end');
      return;
    }
    this.#sink = null;
    if (incoming.received !== file.size) {
      sink.abort();
      this.#failIncoming('The file arrived incomplete.');
      return;
    }
    const done = await sink.finish();
    const filesDone = incoming.filesDone + 1;
    const fileIndex = incoming.fileIndex + 1;
    const shown = incoming.files[Math.min(fileIndex, incoming.files.length - 1)]!;
    this.#setIn({ ...incoming, file: shown, fileIndex, filesDone, received: 0, status: 'receiving' });
    this.#events.fileReceived?.(done, file);
  }

  #onComplete(transferId: string): void {
    const incoming = this.#in;
    if (!incoming || incoming.transferId !== transferId || this.#sink) return;
    if (incoming.status === 'receiving' && incoming.filesDone === incoming.files.length) {
      const last = incoming.files[incoming.files.length - 1]!;
      this.#setIn({ ...incoming, file: last, fileIndex: incoming.files.length, status: 'done' });
      this.#sendControl({ type: 'received', transferId });
    }
  }

  #failIncoming(reason: string): void {
    this.#sink?.abort();
    this.#sink = null;
    if (this.#in && this.#in.status !== 'failed') this.#setIn({ ...this.#in, status: 'failed' });
    console.warn('vydrop: receive failed:', reason);
  }

  #setIn(transfer: IncomingTransfer | null): void {
    this.#in = transfer;
    this.#events.incoming?.(transfer && copyIncoming(transfer));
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
        if (this.#out?.transferId === msg.transferId && !this.#cancelRequested) this.#delivered?.();
        break;
      case 'cancel':
        if (typeof msg.transferId === 'string') this.#onCancel(msg.transferId);
        break;
      default:
        console.warn('vydrop: unknown control message', msg);
    }
  }

  /**
   * The connection is gone. Unfinished transfers fail. Files already verified
   * stay saved; this does not try to resume.
   */
  dispose(): DisposeResult {
    if (this.#disposed) return { interrupted: false, notice: null };
    const outActive = this.#out !== null && (this.#out.status === 'awaiting-accept' || this.#out.status === 'sending');
    const inActive = this.#in !== null && (this.#in.status === 'offered' || this.#in.status === 'receiving');
    const interrupted = outActive || inActive;
    let notice: string | null = null;
    if (outActive && this.#out) notice = connectionDroppedNotice('send', this.#out.files.length, this.#out.filesDone);
    else if (inActive && this.#in) notice = connectionDroppedNotice('receive', this.#in.files.length, this.#in.filesDone);

    this.#disposed = true;
    this.#fireStop();
    this.#answer?.('failed');
    this.#delivered?.();

    if (outActive && this.#out) this.#setOut({ ...this.#out, status: 'failed' });
    if (inActive && this.#in) {
      this.#sink?.abort();
      this.#sink = null;
      this.#setIn({ ...this.#in, status: 'failed' });
    }
    return { interrupted, notice };
  }

  #sendControl(msg: ControlMessage): void {
    try {
      this.#channel.send(JSON.stringify(msg));
    } catch (err) {
      console.warn('vydrop: could not send control message', err);
    }
  }

  #onCancel(transferId: string): void {
    if (this.#out?.transferId !== transferId && this.#in?.transferId !== transferId) return;
    this.#markCancelled('peer');
  }

  #markCancelled(origin: 'local' | 'peer'): void {
    if (this.#disposed || this.#cancelRequested || this.#allFilesSettled()) return;
    this.#cancelRequested = true;
    this.#cancelOrigin = origin;
    this.#fireStop();

    // The send() call is waiting for this and records the status itself.
    if (this.#answer) {
      const answer = this.#answer;
      this.#answer = null;
      answer('cancelled');
      return;
    }

    if (this.#out && (this.#out.status === 'awaiting-accept' || this.#out.status === 'sending')) {
      this.#setOut({ ...this.#out, status: 'cancelled', cancelOrigin: origin });
    }
    if (this.#in && (this.#in.status === 'offered' || this.#in.status === 'receiving')) {
      this.#sink?.abort();
      this.#sink = null;
      this.#setIn({ ...this.#in, status: 'cancelled', cancelOrigin: origin });
    }
  }

  /** Every file has been handed off. Cancel must not undo a finished batch. */
  #allFilesSettled(): boolean {
    const out = this.#out;
    if (out && out.status === 'sending' && out.files.length > 0 && out.filesDone >= out.files.length) return true;
    const incoming = this.#in;
    if (incoming && incoming.files.length > 0 && incoming.filesDone >= incoming.files.length) return true;
    return false;
  }

  #activeTransferId(): string | null {
    if (this.#out && (this.#out.status === 'awaiting-accept' || this.#out.status === 'sending')) return this.#out.transferId;
    if (this.#in && (this.#in.status === 'offered' || this.#in.status === 'receiving')) return this.#in.transferId;
    return null;
  }

  #onStop(cb: () => void): () => void {
    this.#stopListeners.add(cb);
    return () => this.#stopListeners.delete(cb);
  }

  #fireStop(): void {
    for (const cb of [...this.#stopListeners]) cb();
  }

  #stopped(): Stopped | null {
    if (this.#disposed) return new Stopped('disposed');
    if (this.#cancelRequested) return new Stopped('cancelled');
    return null;
  }

  #checkStop(): void {
    const stop = this.#stopped();
    if (stop) throw stop;
  }

  async #pauseForBuffer(): Promise<void> {
    if (this.#channel.bufferedAmount <= BUFFER_HIGH) return;
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        off();
        if (err) reject(err);
        else resolve();
      };
      const off = this.#onStop(() => finish(this.#stopped() ?? new Stopped('cancelled')));
      this.#channel.waitForDrain().then(
        () => finish(this.#stopped() ?? undefined),
        (err) => finish(err),
      );
    });
  }

  #waitForReceived(transferId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = (err?: Stopped) => {
        if (done) return;
        done = true;
        this.#delivered = null;
        off();
        if (err) reject(err);
        else resolve();
      };
      const off = this.#onStop(() => finish(this.#stopped() ?? new Stopped('cancelled')));
      this.#delivered = () => finish();
      this.#sendControl({ type: 'complete', transferId });
      const stop = this.#stopped();
      if (stop) finish(stop);
    });
  }
}

function validReason(reason: unknown): RejectReason {
  return reason === 'too_large' || reason === 'busy' ? reason : 'declined';
}

/** Validates an offer's file list. Empty, duplicate, or malformed lists are declined. */
function parseFileList(files: unknown): FileMeta[] | null {
  if (!Array.isArray(files) || files.length === 0) return null;
  const ids = new Set<string>();
  const out: FileMeta[] = [];
  for (const raw of files) {
    const meta = parseFile(raw);
    if (!meta || ids.has(meta.fileId)) return null;
    ids.add(meta.fileId);
    out.push(meta);
  }
  return out;
}

function parseFile(raw: unknown): FileMeta | null {
  const f = raw as Partial<FileMeta> | null;
  if (!f || typeof f.fileId !== 'string' || !f.fileId) return null;
  if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0) return null;
  return {
    fileId: f.fileId,
    name: sanitizeFileName(f.name),
    size: f.size,
    mime: typeof f.mime === 'string' ? f.mime.slice(0, 100) : 'application/octet-stream',
  };
}

function copyOutgoing(transfer: OutgoingTransfer): OutgoingTransfer {
  return { ...transfer, file: { ...transfer.file }, files: transfer.files.map((file) => ({ ...file })) };
}

function copyIncoming(transfer: IncomingTransfer): IncomingTransfer {
  return { ...transfer, file: { ...transfer.file }, files: transfer.files.map((file) => ({ ...file })) };
}

export function totalSize(files: readonly FileMeta[]): number {
  let n = 0;
  for (const file of files) n += file.size;
  return n;
}

/** Sum of file sizes before `index`. */
export function bytesBefore(files: readonly FileMeta[], index: number): number {
  let n = 0;
  for (let i = 0; i < index && i < files.length; i++) n += files[i]!.size;
  return n;
}

/** Which file `bytes` of overall progress falls in. */
export function indexForBytes(files: readonly FileMeta[], bytes: number): number {
  if (files.length === 0) return 0;
  let acc = 0;
  for (let i = 0; i < files.length; i++) {
    const size = files[i]!.size;
    if (i === files.length - 1) return i;
    if (size === 0) {
      if (bytes === acc) return i;
      continue;
    }
    if (bytes < acc + size) return i;
    acc += size;
  }
  return files.length - 1;
}

export interface FileProgress {
  index: number;
  file: FileMeta;
  /** Bytes of the current file. */
  done: number;
  fileSize: number;
  overallDone: number;
  overallSize: number;
}

export function outgoingProgress(transfer: OutgoingTransfer): FileProgress {
  const overallSize = totalSize(transfer.files);
  const overallDone = transfer.status === 'delivered' ? overallSize : Math.min(transfer.sent, overallSize);
  const index = transfer.status === 'awaiting-accept' ? 0 : indexForBytes(transfer.files, overallDone);
  const file = transfer.files[index] ?? transfer.file;
  const done = Math.max(0, Math.min(file.size, overallDone - bytesBefore(transfer.files, index)));
  return { index, file, done, fileSize: file.size, overallDone, overallSize };
}

export function incomingProgress(transfer: IncomingTransfer): FileProgress {
  const overallSize = totalSize(transfer.files);
  if (transfer.status === 'done' || transfer.fileIndex >= transfer.files.length) {
    const last = transfer.files[transfer.files.length - 1] ?? transfer.file;
    return {
      index: Math.max(0, transfer.files.length - 1),
      file: last,
      done: last.size,
      fileSize: last.size,
      overallDone: overallSize,
      overallSize,
    };
  }
  const file = transfer.files[transfer.fileIndex] ?? transfer.file;
  const overallDone = bytesBefore(transfer.files, transfer.fileIndex) + transfer.received;
  return {
    index: transfer.fileIndex,
    file,
    done: transfer.received,
    fileSize: file.size,
    overallDone,
    overallSize,
  };
}

export function positionLabel(index: number, count: number): string {
  return count > 1 ? `${index + 1} of ${count}` : '';
}

/** Cancel is for a transfer that still has a file in progress. Decline covers an offer. */
export function canCancel(transfer: { status: string; filesDone: number; files: readonly unknown[] }): boolean {
  const active = transfer.status === 'awaiting-accept' || transfer.status === 'sending' || transfer.status === 'receiving';
  return active && transfer.filesDone < transfer.files.length;
}

export function connectionDroppedNotice(role: 'send' | 'receive', fileCount: number, filesDone: number): string {
  if (filesDone > 0 && filesDone < fileCount) {
    const verb = role === 'receive' ? 'arrived' : filesDone === 1 ? 'was sent' : 'were sent';
    return `${filesDone} of ${fileCount} files ${verb}. The connection dropped.`;
  }
  if (role === 'send' && fileCount > 0 && filesDone >= fileCount) {
    return 'The connection dropped before delivery was confirmed.';
  }
  return 'The connection dropped before the transfer finished.';
}

function partialClause(done: number, total: number, verb: string): string {
  if (done <= 0 || done >= total) return '';
  return ` ${done} of ${total} files ${verb}.`;
}

export function outgoingStatusMessage(transfer: OutgoingTransfer, limit: number | null): TransferView {
  const many = transfer.files.length > 1;
  switch (transfer.status) {
    case 'awaiting-accept':
      return {
        tone: 'waiting',
        message: many
          ? `Waiting for the other device to accept ${transfer.files.length} files…`
          : 'Waiting for the other device to accept…',
      };
    case 'sending':
      return { tone: 'progress', message: 'Sending' };
    case 'delivered':
      return { tone: 'success', message: many ? `${transfer.files.length} files delivered` : 'Delivered' };
    case 'declined':
      return { tone: 'error', message: many ? 'The other device declined the files.' : 'The other device declined the file.' };
    case 'too_large':
      return {
        tone: 'error',
        message: limit ? `Too large: the other device accepts up to ${formatBytes(limit)}.` : 'Too large for the other device.',
      };
    case 'busy':
      return { tone: 'error', message: 'The other device is busy with another transfer. Try again in a moment.' };
    case 'cancelled':
      return {
        tone: 'error',
        message: cancelMessage(transfer.cancelOrigin, transfer.filesDone, transfer.files.length, 'send'),
      };
    case 'failed':
      return {
        tone: 'error',
        message: `Sending failed.${partialClause(transfer.filesDone, transfer.files.length, transfer.filesDone === 1 ? 'was sent' : 'were sent')}`,
      };
  }
}

export function incomingStatusMessage(transfer: IncomingTransfer): TransferView {
  switch (transfer.status) {
    case 'receiving':
      return { tone: 'progress', message: 'Receiving' };
    case 'cancelled':
      return {
        tone: 'error',
        message: cancelMessage(transfer.cancelOrigin, transfer.filesDone, transfer.files.length, 'receive'),
      };
    case 'failed':
      return {
        tone: 'error',
        message: `Receiving failed.${partialClause(transfer.filesDone, transfer.files.length, 'arrived')}`,
      };
    default:
      return { tone: 'waiting', message: '' };
  }
}

function cancelMessage(origin: 'local' | 'peer' | undefined, done: number, total: number, role: 'send' | 'receive'): string {
  const who = origin === 'local' ? 'You cancelled the transfer.' : 'The other device cancelled the transfer.';
  if (done <= 0 || done >= total) return who;
  const verb = role === 'receive' ? 'arrived' : done === 1 ? 'was sent' : 'were sent';
  return `${who} ${done} of ${total} files ${verb}.`;
}

