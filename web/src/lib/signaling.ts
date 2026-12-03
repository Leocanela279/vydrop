// WebSocket client for the vydrop signaling server (SPEC.md §3).

import type { ClientMessages, ServerMessages } from './protocol';

type Handler<T> = (payload: T) => void;

export class Signaling {
  #ws: WebSocket | null = null;
  #handlers = new Map<string, Set<Handler<never>>>();
  #onDisconnect: (() => void) | null = null;

  /** Opens the socket. Resolves once connected. */
  connect(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.#ws = ws;
      let opened = false;

      ws.addEventListener('open', () => {
        opened = true;
        resolve();
      });

      ws.addEventListener('message', (event) => {
        let msg: { type?: unknown; payload?: unknown };
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          console.warn('vydrop: ignoring malformed server message', event.data);
          return;
        }
        if (typeof msg?.type !== 'string') return;
        for (const handler of this.#handlers.get(msg.type) ?? []) {
          (handler as Handler<unknown>)(msg.payload ?? {});
        }
      });

      ws.addEventListener('close', () => {
        if (!opened) {
          reject(new Error('Could not reach the vydrop server.'));
          return;
        }
        this.#onDisconnect?.();
      });
    });
  }

  /** Subscribes to one server message type. Returns an unsubscribe function. */
  on<K extends keyof ServerMessages>(type: K, handler: Handler<ServerMessages[K]>): () => void {
    let set = this.#handlers.get(type);
    if (!set) this.#handlers.set(type, (set = new Set()));
    set.add(handler as Handler<never>);
    return () => set.delete(handler as Handler<never>);
  }

  /** Called if the socket closes after it was open. */
  onDisconnect(handler: () => void): void {
    this.#onDisconnect = handler;
  }

  get connected(): boolean {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  /** Sends one message. Returns false if the socket is not open. */
  send<K extends keyof ClientMessages>(type: K, payload: ClientMessages[K]): boolean {
    if (!this.connected) return false;
    this.#ws!.send(JSON.stringify({ type, payload }));
    return true;
  }

  close(): void {
    this.#ws?.close();
  }
}

/** The /ws URL for the current page, ws:// or wss:// to match http(s). */
export function signalingURL(): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/ws`;
}
