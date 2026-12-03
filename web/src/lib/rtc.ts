// One WebRTC connection to one remote peer, with the "vydrop" DataChannel.
//
// The initiator (the peer already in the room) creates the channel and the
// offer; the other side only answers (SPEC.md §3, "Who sends the offer").

import type { SignalData } from './protocol';

export const CHANNEL_LABEL = 'vydrop';

/** bufferedamountlow fires when the send buffer drains below this. */
export const BUFFER_LOW = 1024 * 1024;

export interface PeerLinkEvents {
  /** DataChannel is open: the peers are connected. */
  open?: () => void;
  /** DataChannel closed. */
  close?: () => void;
  /** ICE found no path between the peers, or negotiation broke. */
  failed?: () => void;
  /** A DataChannel message (string or ArrayBuffer). */
  message?: (data: string | ArrayBuffer) => void;
}

export interface PeerLinkOptions {
  iceServers: RTCIceServer[];
  /** true: create the channel and the offer. */
  initiator: boolean;
  /** Relays signaling data to the remote peer. */
  sendSignal: (data: SignalData) => void;
  events: PeerLinkEvents;
}

export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay';
export interface ConnectionPath {
  local?: CandidateType;
  remote?: CandidateType;
}

export class PeerLink {
  #pc: RTCPeerConnection;
  #channel: RTCDataChannel | null = null;
  #sendSignal: (data: SignalData) => void;
  #events: PeerLinkEvents;
  #queue: Promise<void> = Promise.resolve();
  #pendingCandidates: RTCIceCandidateInit[] = [];
  #closed = false;

  constructor({ iceServers, initiator, sendSignal, events }: PeerLinkOptions) {
    this.#sendSignal = sendSignal;
    this.#events = events;
    this.#pc = new RTCPeerConnection({ iceServers });

    this.#pc.addEventListener('icecandidate', ({ candidate }) => {
      // A null candidate means gathering finished; nothing to send.
      if (candidate) this.#sendSignal({ kind: 'candidate', candidate: candidate.toJSON() });
    });

    this.#pc.addEventListener('connectionstatechange', () => {
      if (this.#pc.connectionState === 'failed') this.#emit('failed');
    });

    if (initiator) {
      this.#pc.addEventListener('negotiationneeded', () => {
        this.#enqueue(async () => {
          await this.#pc.setLocalDescription();
          this.#sendSignal({ kind: 'offer', sdp: this.#pc.localDescription!.sdp });
        });
      });
      this.#setupChannel(this.#pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
    } else {
      this.#pc.addEventListener('datachannel', ({ channel }) => {
        if (channel.label === CHANNEL_LABEL) this.#setupChannel(channel);
      });
    }
  }

  /** Applies signaling data relayed from the remote peer. */
  handleSignal(data: SignalData): void {
    this.#enqueue(() => this.#applySignal(data));
  }

  get isOpen(): boolean {
    return this.#channel?.readyState === 'open';
  }

  send(data: string | ArrayBuffer): void {
    if (!this.#channel || !this.isOpen) throw new Error('DataChannel is not open');
    this.#channel.send(data as ArrayBuffer);
  }

  /** Bytes queued in the DataChannel but not yet handed to the network. */
  get bufferedAmount(): number {
    return this.#channel?.bufferedAmount ?? 0;
  }

  /**
   * Resolves once the send buffer drops to BUFFER_LOW. Rejects if the channel
   * closes first, so a sender waiting here never hangs on a dead peer.
   */
  waitForDrain(): Promise<void> {
    const channel = this.#channel;
    if (!channel || channel.readyState !== 'open') return Promise.reject(new Error('DataChannel is not open'));
    if (channel.bufferedAmount <= channel.bufferedAmountLowThreshold) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
      };
      const onLow = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new Error('DataChannel closed'));
      };
      channel.addEventListener('bufferedamountlow', onLow);
      channel.addEventListener('close', onClose);
    });
  }

  /** The candidate types of the selected ICE pair, or null if none yet. */
  async connectionPath(): Promise<ConnectionPath | null> {
    const stats = await this.#pc.getStats();
    let pair: RTCIceCandidatePairStats | undefined;
    stats.forEach((report) => {
      if (report.type === 'transport' && report.selectedCandidatePairId) {
        pair = stats.get(report.selectedCandidatePairId);
      }
    });
    if (!pair) {
      // Firefox does not expose selectedCandidatePairId.
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && (report.selected || report.nominated)) {
          pair = report;
        }
      });
    }
    if (!pair) return null;
    return {
      local: stats.get(pair.localCandidateId)?.candidateType,
      remote: stats.get(pair.remoteCandidateId)?.candidateType,
    };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#channel?.close();
    this.#pc.close();
  }

  async #applySignal(data: SignalData): Promise<void> {
    switch (data.kind) {
      case 'offer':
      case 'answer':
        await this.#pc.setRemoteDescription({ type: data.kind, sdp: data.sdp });
        await this.#flushCandidates();
        if (data.kind === 'offer') {
          await this.#pc.setLocalDescription();
          this.#sendSignal({ kind: 'answer', sdp: this.#pc.localDescription!.sdp });
        }
        break;
      case 'candidate':
        // Candidates can only be added after the remote description.
        if (!this.#pc.remoteDescription) {
          this.#pendingCandidates.push(data.candidate);
        } else {
          await this.#addCandidate(data.candidate);
        }
        break;
      default:
        console.warn('vydrop: unknown signal', data);
    }
  }

  async #flushCandidates(): Promise<void> {
    const pending = this.#pendingCandidates;
    this.#pendingCandidates = [];
    for (const candidate of pending) await this.#addCandidate(candidate);
  }

  async #addCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.#pc.addIceCandidate(candidate);
    } catch (err) {
      // One bad candidate must not break the connection; others may work.
      console.warn('vydrop: could not add ICE candidate', err);
    }
  }

  #setupChannel(channel: RTCDataChannel): void {
    this.#channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFER_LOW;
    channel.addEventListener('open', () => this.#emit('open'));
    channel.addEventListener('close', () => this.#emit('close'));
    channel.addEventListener('message', ({ data }) => {
      if (!this.#closed) this.#events.message?.(data);
    });
  }

  /** Runs signaling steps one at a time, in arrival order. */
  #enqueue(step: () => Promise<void>): void {
    this.#queue = this.#queue
      .then(() => (this.#closed ? undefined : step()))
      .catch((error) => {
        console.error('vydrop: signaling step failed', error);
        this.#emit('failed');
      });
  }

  #emit(event: 'open' | 'close' | 'failed'): void {
    if (!this.#closed) this.#events[event]?.();
  }
}

/** Human-readable description of a connectionPath() result. */
export function describePath(path: ConnectionPath | null): string {
  if (!path) return 'Direct peer-to-peer connection';
  const { local, remote } = path;
  if (local === 'relay' || remote === 'relay') return 'Connected through a relay server';
  const isLocal = (type?: CandidateType) => type === 'host' || type === 'prflx';
  if (isLocal(local) && isLocal(remote)) return 'Direct connection over your local network';
  return 'Direct peer-to-peer connection over the internet';
}
