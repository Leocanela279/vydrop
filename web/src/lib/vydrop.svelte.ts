// App state and the room → WebRTC connection flow. Components read the
// reactive fields and call the methods; they never touch signaling or WebRTC.

import { normalizeCode, type ClientConfig, type ErrorCode } from './protocol';
import { PeerLink, describePath } from './rtc';
import { Signaling, signalingURL } from './signaling';

export type Screen = 'loading' | 'home' | 'waiting' | 'connecting' | 'connected' | 'error';

const ERROR_MESSAGES: Record<ErrorCode | 'invalid_code', string> = {
  room_not_found: 'No room with that code. It may have closed.',
  room_full: 'That room already has two devices.',
  invalid_code: "That link doesn't contain a valid room code.",
  bad_message: 'Something went wrong talking to the server.',
  not_in_room: 'The other device is no longer in the room.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
};

const WAITING = 'Waiting for the other device…';

export class Vydrop {
  // --- reactive state read by components ---
  screen = $state<Screen>('loading');
  roomCode = $state<string | null>(null);
  waitingStatus = $state(WAITING);
  homeError = $state<string | null>(null);
  errorMessage = $state('');
  connectionPath = $state('');
  serverLost = $state(false);
  /** A create/join request is in flight: ignore repeat clicks. */
  pending = $state(false);

  roomLink = $derived(this.roomCode ? `${location.origin}/r/${this.roomCode}` : '');

  // --- non-reactive internals ---
  #signaling = new Signaling();
  #iceServers: RTCIceServer[] = [];
  #link: PeerLink | null = null;
  #remoteId: string | null = null;

  async start(): Promise<void> {
    if (!('RTCPeerConnection' in window)) {
      this.#fail("This browser doesn't support WebRTC, which vydrop needs.");
      return;
    }

    // A /r/{code} link joins that room right away.
    const match = location.pathname.match(/^\/r\/([^/]+)\/?$/);
    const linkCode = match ? normalizeCode(decodeURIComponent(match[1]!)) : null;
    if (match) history.replaceState(null, '', '/');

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

  // --- signaling events ---

  #bindSignaling(): void {
    const s = this.#signaling;

    s.on('room-created', ({ code }) => {
      this.pending = false;
      this.roomCode = code;
      this.#waitForPeer(WAITING);
    });

    s.on('room-joined', ({ code, peers }) => {
      this.pending = false;
      this.roomCode = code;
      const [first] = peers;
      if (!first) {
        this.#waitForPeer(WAITING);
        return;
      }
      // We joined second: the peer already here sends the offer, we answer.
      this.#startLink(first, false);
    });

    // We were here first: we create the offer.
    s.on('peer-joined', ({ peerId }) => this.#startLink(peerId, true));

    s.on('peer-left', ({ peerId }) => {
      if (peerId === this.#remoteId) this.#waitForPeer('The other device left. Waiting for someone to join…');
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
          this.connectionPath = '';
          this.screen = 'connected';
          try {
            this.connectionPath = describePath(await link.connectionPath());
          } catch {
            // Stats are informational only.
          }
        },
        close: () => {
          if (this.#link === link) this.#waitForPeer('The other device disconnected. Waiting for someone to join…');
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

  #waitForPeer(status: string): void {
    this.#closeLink();
    this.waitingStatus = status;
    this.screen = 'waiting';
  }

  #closeLink(): void {
    this.#link?.close();
    this.#link = null;
    this.#remoteId = null;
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
