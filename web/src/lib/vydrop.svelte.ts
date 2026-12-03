// App state and the room → WebRTC connection flow. Components read the
// reactive fields and call the methods; they never touch signaling or WebRTC.

import { normalizeCode, type ClientConfig, type ErrorCode } from './protocol';
import { PeerLink, describePath } from './rtc';
import { Signaling, signalingURL } from './signaling';
import { formatBytes } from './files';
import { TransferSession, type IncomingTransfer, type OutgoingTransfer } from './transfer';

export type Screen = 'loading' | 'home' | 'waiting' | 'connecting' | 'connected' | 'error';

const ERROR_MESSAGES: Record<ErrorCode | 'invalid_code', string> = {
  room_not_found: 'No room with that code. It may have closed.',
  room_full: 'That room already has two devices.',
  invalid_code: "That link doesn't contain a valid room code.",
  bad_message: 'Something went wrong talking to the server.',
  not_in_room: 'The other device is no longer in the room.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
};


export interface ReceivedFile {
  id: string;
  name: string;
  size: number;
  file: File;
  saved: boolean;
}

export class Vydrop {
  // --- reactive state read by components ---
  screen = $state<Screen>('loading');
  roomCode = $state<string | null>(null);
  /** Why we're back to waiting, if the other device went away. */
  waitingReason = $state<string | null>(null);
  homeError = $state<string | null>(null);
  errorMessage = $state('');
  connectionPath = $state('');
  serverLost = $state(false);
  /** A create/join request is in flight: ignore repeat clicks. */
  pending = $state(false);

  // --- file transfer ---
  /** Largest file the connected peer accepts; null until its hello arrives. */
  remoteMaxFileSize = $state<number | null>(null);
  outgoing = $state<OutgoingTransfer | null>(null);
  incoming = $state<IncomingTransfer | null>(null);
  /** Kept across peers and rooms until saved or removed. */
  received = $state<ReceivedFile[]>([]);
  /** A one-line message about transfers, e.g. a local refusal. */
  notice = $state<string | null>(null);
  /** The local File behind `outgoing`, for its thumbnail. */
  outgoingSource = $state.raw<File | null>(null);

  roomLink = $derived(this.roomCode ? `${location.origin}/r/${this.roomCode}` : '');
  transferActive = $derived(
    this.outgoing?.status === 'awaiting-accept' ||
      this.outgoing?.status === 'sending' ||
      this.incoming?.status === 'offered' ||
      this.incoming?.status === 'receiving',
  );
  unsavedCount = $derived(this.received.filter((f) => !f.saved).length);

  // --- non-reactive internals ---
  #signaling = new Signaling();
  #iceServers: RTCIceServer[] = [];
  #link: PeerLink | null = null;
  #remoteId: string | null = null;
  #transfers: TransferSession | null = null;

  async start(): Promise<void> {
    if (!('RTCPeerConnection' in window)) {
      this.#fail("This browser doesn't support WebRTC, which vydrop needs.");
      return;
    }

    // A /r/{code} link joins that room right away.
    const match = location.pathname.match(/^\/r\/([^/]+)\/?$/);
    const linkCode = match ? normalizeCode(decodeURIComponent(match[1]!)) : null;
    if (match) history.replaceState(null, '', '/');

    // Unsaved files live only in this tab: warn before it closes.
    window.addEventListener('beforeunload', (event) => {
      if (this.unsavedCount > 0 || this.transferActive) event.preventDefault();
    });

    this.#bindSignaling();
    try {
      const [config] = await Promise.all([loadConfig(), this.#signaling.connect(signalingURL())]);
      this.#iceServers = config.iceServers;
    } catch (err) {
      this.#fail(err instanceof Error ? err.message : 'Could not reach the vydrop server.');
      return;
    }

    if (match && !linkCode) {
      this.homeError = ERROR_MESSAGES.invalid_code;
      this.screen = 'home';
    } else if (linkCode) {
      this.joinRoom(linkCode);
    } else {
      this.screen = 'home';
    }
  }

  createRoom(): void {
    if (this.pending) return;
    this.homeError = null;
    this.pending = this.#signaling.send('create-room', {});
  }

  joinRoom(input: string): void {
    if (this.pending) return;
    this.homeError = null;
    const code = normalizeCode(input);
    if (!code) {
      this.homeError = 'Room codes are 6 letters and numbers.';
      this.screen = 'home';
      return;
    }
    this.pending = this.#signaling.send('join-room', { code });
  }

  leaveRoom(): void {
    this.#signaling.send('leave-room', {});
    this.#closeLink();
    this.roomCode = null;
    this.screen = 'home';
  }

  restart(): void {
    location.href = '/';
  }

  // --- file transfer actions ---

  /** Sends one file to the connected peer. */
  async sendFile(file: File): Promise<void> {
    const transfers = this.#transfers;
    if (!transfers || this.transferActive) return;
    this.notice = null;
    if (this.remoteMaxFileSize !== null && file.size > this.remoteMaxFileSize) {
      this.notice = `“${file.name}” is ${formatBytes(file.size)}. The other device accepts files up to ${formatBytes(this.remoteMaxFileSize)}.`;
      return;
    }
    this.outgoingSource = file;
    await transfers.send(file);
  }

  /** The user's answer to the incoming offer. */
  respondToOffer(accept: boolean): void {
    if (this.incoming && this.#transfers) this.#transfers.respond(this.incoming.transferId, accept);
  }

  /** Clears a finished transfer from view (the session emits null). */
  dismissOutgoing(): void {
    if (this.#transfers) this.#transfers.dismissOutgoing();
    else this.outgoing = null;
  }

  dismissIncoming(): void {
    if (this.#transfers) this.#transfers.dismissIncoming();
    else this.incoming = null;
  }

  /** Downloads a received file. Requires a user gesture (the Save click). */
  saveFile(id: string): void {
    const item = this.received.find((f) => f.id === id);
    if (!item) return;
    const url = URL.createObjectURL(item.file);
    const a = document.createElement('a');
    a.href = url;
    a.download = item.name;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
    // Revoking right away can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    item.saved = true;
  }

  /** Forgets a received file, freeing its memory. */
  removeFile(id: string): void {
    this.received = this.received.filter((f) => f.id !== id);
  }

  // --- signaling events ---

  #bindSignaling(): void {
    const s = this.#signaling;

    s.on('room-created', ({ code }) => {
      this.pending = false;
      this.roomCode = code;
      this.#waitForPeer(null);
    });

    s.on('room-joined', ({ code, peers }) => {
      this.pending = false;
      this.roomCode = code;
      const [first] = peers;
      if (!first) {
        this.#waitForPeer(null);
        return;
      }
      // We joined second: the peer already here sends the offer, we answer.
      this.#startLink(first, false);
    });

    // We were here first: we create the offer.
    s.on('peer-joined', ({ peerId }) => this.#startLink(peerId, true));

    s.on('peer-left', ({ peerId }) => {
      if (peerId === this.#remoteId) this.#waitForPeer('The other device left.');
    });

    s.on('signal', ({ from, data }) => {
      if (this.#link && from === this.#remoteId) this.#link.handleSignal(data);
    });

    s.on('error', ({ code, message }) => {
      this.pending = false;
      if (code === 'room_not_found' || code === 'room_full') {
        this.homeError = ERROR_MESSAGES[code];
        this.screen = 'home';
        return;
      }
      console.warn('vydrop: server error', code, message);
    });

    s.onDisconnect(() => {
      if (this.#link?.isOpen) {
        // The DataChannel does not need the server any more.
        this.serverLost = true;
        return;
      }
      this.#closeLink();
      this.#fail('Lost connection to the vydrop server.');
    });
  }

  // --- WebRTC ---

  #startLink(remoteId: string, initiator: boolean): void {
    this.#closeLink();
    this.#remoteId = remoteId;
    this.screen = 'connecting';

    const link: PeerLink = new PeerLink({
      iceServers: this.#iceServers,
      initiator,
      sendSignal: (data) => this.#signaling.send('signal', { to: remoteId, data }),
      events: {
        open: async () => {
          this.#startTransfers(link);
          this.connectionPath = '';
          this.screen = 'connected';
          try {
            this.connectionPath = describePath(await link.connectionPath());
          } catch {
            // Stats are informational only.
          }
        },
        message: (data) => {
          if (this.#link === link) this.#transfers?.handleMessage(data);
        },
        close: () => {
          if (this.#link === link) this.#waitForPeer('The other device disconnected.');
        },
        failed: () => {
          if (this.#link !== link) return;
          this.#closeLink();
          this.#signaling.send('leave-room', {});
          this.roomCode = null;
          this.#fail("Couldn't connect directly to the other device. One of you may be behind a strict firewall.");
        },
      },
    });
    this.#link = link;
  }

  #waitForPeer(reason: string | null): void {
    this.#closeLink();
    this.waitingReason = reason;
    this.screen = 'waiting';
  }

  #closeLink(): void {
    if (this.#transfers?.dispose()) {
      this.notice = 'The connection dropped before the transfer finished.';
    }
    this.#transfers = null;
    this.remoteMaxFileSize = null;
    this.outgoing = null;
    this.incoming = null;
    this.#link?.close();
    this.#link = null;
    this.#remoteId = null;
  }

  #startTransfers(link: PeerLink): void {
    const transfers = new TransferSession(link, {
      events: {
        remoteLimit: (max) => (this.remoteMaxFileSize = max),
        outgoing: (t) => {
          if (this.#transfers === transfers) this.outgoing = t;
        },
        incoming: (t) => {
          if (this.#transfers === transfers) this.incoming = t;
        },
        fileReceived: (file, meta) => {
          this.received = [
            { id: meta.fileId, name: meta.name, size: meta.size, file, saved: false },
            ...this.received,
          ];
        },
        notice: (message) => (this.notice = message),
      },
    });
    this.#transfers = transfers;
    this.notice = null;
    transfers.start();
  }

  #fail(message: string): void {
    this.errorMessage = message;
    this.screen = 'error';
  }
}

async function loadConfig(): Promise<ClientConfig> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error('Could not load the vydrop configuration.');
  return res.json();
}
