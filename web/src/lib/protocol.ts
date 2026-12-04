// Signaling protocol types. Mirrors internal/protocol/message.go (SPEC.md §3).

export type ErrorCode =
  | 'room_not_found'
  | 'room_full'
  | 'bad_message'
  | 'not_in_room'
  | 'rate_limited';

/** Opaque WebRTC data relayed through the server. */
export type SignalData =
  | { kind: 'offer' | 'answer'; sdp: string }
  | { kind: 'candidate'; candidate: RTCIceCandidateInit };

/** Messages the server sends, keyed by type. */
export interface ServerMessages {
  'room-created': { code: string; peerId: string };
  'room-joined': { code: string; peerId: string; peers: string[] };
  'peer-joined': { peerId: string };
  'peer-left': { peerId: string };
  'peer-reconnecting': { peerId: string };
  signal: { from: string; data: SignalData };
  error: { code: ErrorCode; message: string };
}

/** Messages the client sends, keyed by type. */
export interface ClientMessages {
  'create-room': Record<string, never>;
  'join-room': { code: string; peerId?: string };
  'leave-room': Record<string, never>;
  signal: { to: string; data: SignalData };
}

/** Served by GET /api/config. */
export interface ClientConfig {
  iceServers: RTCIceServer[];
}

// Room codes: mirrors internal/session.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

/** Upper-cases and trims input; returns null if it can't be a room code. */
export function normalizeCode(input: string): string | null {
  const code = input.trim().toUpperCase();
  if (code.length !== CODE_LENGTH) return null;
  for (const c of code) if (!CODE_ALPHABET.includes(c)) return null;
  return code;
}
