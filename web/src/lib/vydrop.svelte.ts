// App state and the room → WebRTC connection flow. Components read the
// reactive fields and call the methods; they never touch signaling or WebRTC.

import { normalizeCode, type ClientConfig, type ErrorCode } from './protocol';
import { clearRoomSession, loadRoomSession, saveRoomSession } from './room-session';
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
  /** Local files behind `outgoing`, in offer order, for thumbnails. */
  outgoingSources = $state.raw<readonly File[]>([]);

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
  /** Code of the join currently in flight, so a rejection does not wipe another room. */
  #joining: string | null = null;

  async start(): Promise<void> {
    if (!('RTCPeerConnection' in window)) {
      this.#fail("This browser doesn't support WebRTC, which vydrop needs.");
      return;
    }

    // A /r/{code} link joins that room right away. A refresh of this tab
    // rejoins the same seat when sessionStorage still has the server's peer id.
    const match = location.pathname.match(/^\/r\/([^/]+)\/?$/);
    const linkCode = match ? normalizeCode(decodeURIComponent(match[1]!)) : null;
    const saved = loadRoomSession();
    if (linkCode && saved && saved.code !== linkCode) clearRoomSession();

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
      this.joinRoom(linkCode, saved?.code === linkCode ? saved.peerId : undefined);
    } else if (saved) {
      this.#showRoom(saved.code);
      this.joinRoom(saved.code, saved.peerId);
    } else {
      this.screen = 'home';
    }
  }

  createRoom(): void {
    if (this.pending) return;
    this.homeError = null;
    this.pending = this.#signaling.send('create-room', {});
  }

  joinRoom(input: string, peerId?: string): void {
    if (this.pending) return;
    this.homeError = null;
    const code = normalizeCode(input);
    if (!code) {
      this.homeError = 'Room codes are 6 letters and numbers.';
      this.screen = 'home';
      return;
    }
    const saved = loadRoomSession();
    const resume = peerId ?? (saved?.code === code ? saved.peerId : undefined);
    this.#joining = code;
    this.pending = this.#signaling.send('join-room', resume ? { code, peerId: resume } : { code });
  }

  leaveRoom(): void {
    clearRoomSession();
    this.#showRoom(null);
    this.#signaling.send('leave-room', {});
    this.#closeLink();
    this.#awayPeer = null;
    this.roomCode = null;
    this.screen = 'home';
  }

  restart(): void {
    location.href = '/';
  }

  // --- file transfer actions ---

  /** Offers `files` to the connected peer. One file or several, as one transfer. */
  async sendFiles(files: readonly File[]): Promise<void> {
    const transfers = this.#transfers;
    if (!transfers || this.transferActive || files.length === 0) return;
    this.notice = null;
    const limit = this.remoteMaxFileSize;
    if (limit === null) {
      this.notice = 'The other device is not ready yet.';
      return;
    }
    const tooBig = files.filter((file) => file.size > limit);
    if (tooBig.length > 0) {
      const shown = tooBig
        .slice(0, 3)
        .map((file) => `“${file.name}”`)
        .join(', ');
      const extra = tooBig.length > 3 ? ` and ${tooBig.length - 3} more` : '';
      this.notice =
        files.length === 1
          ? `“${files[0]!.name}” is ${formatBytes(files[0]!.size)}. The other device accepts files up to ${formatBytes(limit)}.`
          : `${shown}${extra} ${tooBig.length === 1 ? 'is' : 'are'} larger than ${formatBytes(limit)}, which is all the other device accepts. Nothing was sent.`;
      return;
    }
    this.outgoingSources = files;
    await transfers.send(files);
  }

  /** The user's answer to the incoming offer. */
  respondToOffer(accept: boolean): void {
    if (this.incoming && this.#transfers) this.#transfers.respond(this.incoming.transferId, accept);
  }

  /** Stops the in-progress transfer without leaving the room. */
  cancelTransfer(): void {
    this.#transfers?.cancel();
  }

  /** Clears a finished transfer from view (the session emits null). */
  dismissOutgoing(): void {
    this.outgoingSources = [];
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

    s.on('room-created', ({ code, peerId }) => {
      saveRoomSession(code, peerId);
      this.#showRoom(code);
      this.pending = false;
      this.roomCode = code;
      this.#waitForPeer(null);
    });

    s.on('room-joined', ({ code, peerId, peers }) => {
      saveRoomSession(code, peerId);
      this.#showRoom(code);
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
    s.on('peer-joined', ({ peerId }) => {
      this.#awayPeer = null;
      this.#startLink(peerId, true);
    });

    s.on('peer-reconnecting', ({ peerId }) => {
      if (peerId === this.#remoteId || peerId === this.#awayPeer) this.#waitForPeer('Reconnecting…');
    });

    s.on('peer-left', ({ peerId }) => {
      if (peerId === this.#remoteId || peerId === this.#awayPeer) {
        this.#awayPeer = null;
        this.#waitForPeer('The other device left.');
      }
    });

    s.on('signal', ({ from, data }) => {
      if (this.#link && from === this.#remoteId) this.#link.handleSignal(data);
    });

    s.on('error', ({ code, message }) => {
      this.pending = false;
      if (code === 'room_not_found' || code === 'room_full') {
        const saved = loadRoomSession();
        if (!saved || saved.code === this.#joining) clearRoomSession();
        this.#showRoom(null);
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
          // A refresh closes the channel before the server's "reconnecting"
          // message arrives. "Left" is reserved for an explicit peer-left.
          if (this.#link === link) this.#waitForPeer('Reconnecting…');
        },
        failed: () => {
          if (this.#link !== link) return;
          clearRoomSession();
          this.#showRoom(null);
          this.#closeLink();
          this.#signaling.send('leave-room', {});
          this.roomCode = null;
          this.#fail("Couldn't connect directly to the other device. One of you may be behind a strict firewall.");
        },
      },
    });
    this.#link = link;
  }

  /** The peer we are waiting to hear "left" about, after their channel closed. */
  #awayPeer: string | null = null;

  #waitForPeer(reason: string | null): void {
    if (this.#remoteId) this.#awayPeer = this.#remoteId;
    this.#closeLink();
    this.waitingReason = reason;
    this.screen = 'waiting';
  }

  /** Keeps /r/{code} in the address bar so a refresh still knows the room. Null clears it. */
  #showRoom(code: string | null): void {
    const path = code ? `/r/${code}` : '/';
    if (location.pathname !== path) history.replaceState(null, '', path);
  }

  #closeLink(): void {
    const ended = this.#transfers?.dispose();
    if (ended?.interrupted && ended.notice) this.notice = ended.notice;
    this.#transfers = null;
    this.remoteMaxFileSize = null;
    this.outgoing = null;
    this.incoming = null;
    this.outgoingSources = [];
    const link = this.#link;
    this.#link = null;
    this.#remoteId = null;
    link?.close();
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
