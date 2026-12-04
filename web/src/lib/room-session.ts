// The room a refresh should walk back into. sessionStorage is origin-scoped
// and dies with the tab. The peer id never goes in the URL.

import { normalizeCode } from './protocol';

const KEY = 'vydrop.room';

export interface RoomSession {
  code: string;
  peerId: string;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function store(): Store | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** 128-bit hex id, as issued by the server. */
function validPeerID(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
}

export function loadRoomSession(storage: Store | null = store()): RoomSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RoomSession>;
    const code = normalizeCode(parsed.code ?? '');
    if (!code || !validPeerID(parsed.peerId)) return null;
    return { code, peerId: parsed.peerId };
  } catch {
    return null;
  }
}

export function saveRoomSession(code: string, peerId: string, storage: Store | null = store()): void {
  if (!storage || !validPeerID(peerId)) return;
  const normal = normalizeCode(code);
  if (!normal) return;
  try {
    storage.setItem(KEY, JSON.stringify({ code: normal, peerId }));
  } catch {
    // Private mode can refuse storage. The URL still has the code.
  }
}

export function clearRoomSession(storage: Store | null = store()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // Ignore: a later refresh simply will not resume.
  }
}
