import { describe, expect, it } from 'vitest';
import { clearRoomSession, loadRoomSession, saveRoomSession } from './room-session';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (key) => data.delete(key),
    setItem: (key, value) => data.set(key, value),
  };
}

describe('room session', () => {
  it('round-trips a code and a server-issued peer id', () => {
    const storage = memory();
    saveRoomSession('k7m4qx', 'ab'.repeat(16), storage);
    expect(loadRoomSession(storage)).toEqual({ code: 'K7M4QX', peerId: 'ab'.repeat(16) });
  });

  it('rejects a missing, short, or chosen-looking peer id', () => {
    const storage = memory();
    saveRoomSession('K7M4QX', 'not-a-peer', storage);
    expect(loadRoomSession(storage)).toBeNull();
    storage.setItem('vydrop.room', JSON.stringify({ code: 'K7M4QX' }));
    expect(loadRoomSession(storage)).toBeNull();
    storage.setItem('vydrop.room', '{');
    expect(loadRoomSession(storage)).toBeNull();
  });

  it('clears', () => {
    const storage = memory();
    saveRoomSession('K7M4QX', 'cd'.repeat(16), storage);
    clearRoomSession(storage);
    expect(loadRoomSession(storage)).toBeNull();
  });
});
