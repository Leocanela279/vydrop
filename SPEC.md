# vydrop — v1 Specification

vydrop sends files directly between two browsers over WebRTC. Peers pair with a
room code. A small Go server introduces them to each other (signaling); after
that, file bytes flow peer-to-peer and never touch the server.

## 1. Decisions (v1)

| Topic        | Decision                                                                   |
|--------------|----------------------------------------------------------------------------|
| Clients      | Browser web app, served by the Go server as one binary                     |
| Frontend     | **Svelte 5 + TypeScript**, built by Vite (no SvelteKit). The build output is embedded with `go:embed` |
| Pairing      | Room code + shareable link (`/r/{code}`)                                   |
| Room size    | Exactly 2 peers                                                            |
| Transfer     | Multiple files per transfer, receiver accepts/rejects, progress + speed, cancel |
| Direction    | Either peer can send once connected                                        |
| NAT traversal| STUN only (public STUN servers, configurable). No TURN in v1               |
| Persistence  | None. All state is in memory; nothing is stored on the server              |

### Non-goals for v1
Local network / nearby device discovery (see §9), TURN relay, resuming
interrupted transfers, folders, more than 2 peers per room, accounts, a CLI
client, and server-side storage of any kind.

## 2. Architecture

```
 Browser A                 Go server                     Browser B
    | -- WS create-room -->  |                              |
    | <-- room-created ----- |                              |
    |                        | <------- WS join-room ------ |
    | <-- peer-joined ------ | -------- room-joined ------> |
    | -- signal(offer) ----> | -------- signal(offer) ----> |
    | <-- signal(answer) --- | <------- signal(answer) ---- |
    | <-> signal(candidate) <-> <-----> signal(candidate) <-> |
    |                                                       |
    | ===== RTCDataChannel "vydrop" (DTLS encrypted) =====> |
```

### HTTP routes

| Route            | Purpose                                                    |
|------------------|------------------------------------------------------------|
| `GET /`          | App shell (`index.html` from the Vite build)               |
| `GET /r/{code}`  | Same shell; the client reads the code from the URL and joins on load. A malformed code gets a 404 status, but the app still loads and shows a friendly error |
| `GET /assets/*`  | Vite's content-hashed JS/CSS, cached as `immutable`        |
| `GET /api/config`| `{ "iceServers": [...] }`, read once at startup            |
| `GET /ws`        | WebSocket signaling endpoint                               |
| `GET /health`    | Liveness check                                             |

## 3. Signaling protocol (WebSocket, JSON)

Each message is one JSON text frame using this envelope:

```json
{ "type": "string", "payload": { } }
```

The server sets `from` on relayed messages. Clients never choose their own ID.

### Client → Server

| type          | payload                         | Notes                                 |
|---------------|---------------------------------|---------------------------------------|
| `create-room` | `{}`                            | Creates a room and joins it           |
| `join-room`   | `{ "code": "K7M4QX" }`          |                                       |
| `signal`      | `{ "to": "<peerId>", "data": {...} }` | Opaque relay; `data` is `{kind:"offer"\|"answer", sdp}` or `{kind:"candidate", candidate}` |
| `leave-room`  | `{}`                            | Closing the socket also counts as leaving |

### Server → Client

| type           | payload                                              |
|----------------|------------------------------------------------------|
| `room-created` | `{ "code", "peerId" }`                               |
| `room-joined`  | `{ "code", "peerId", "peers": ["<peerId>"] }`        |
| `peer-joined`  | `{ "peerId" }`                                       |
| `peer-left`    | `{ "peerId" }`                                       |
| `signal`       | `{ "from": "<peerId>", "data": {...} }`              |
| `error`        | `{ "code": "room_not_found" \| "room_full" \| "bad_message" \| "not_in_room" \| "rate_limited", "message" }` |

The server does not parse or inspect `data` inside `signal`. It only checks that
`to` is in the same room as the sender.

### Who sends the offer
The peer that was **already in the room** creates the WebRTC offer when it gets
`peer-joined`. The joining peer only answers. Because one side always offers and
the other always answers, both sides never send offers at the same moment
("glare").

### Rooms
- **Code:** 6 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`. Ambiguous
  characters like 0/O and 1/I/L are left out. That gives about 887M combinations.
- **Capacity:** 2 peers. A third peer gets `room_full`.
- **Lifetime:** a room is deleted when its last peer leaves, or 10 minutes after
  it is created if nobody has joined. If one peer leaves, the other stays in the
  room and can wait for someone else to join.
- A peer is in at most one room. Sending `create-room` or `join-room` while
  already in a room leaves the old room first.

## 4. Transfer protocol (RTCDataChannel)

- There is one channel, labelled `vydrop`: `ordered: true`, reliable (the
  default), `binaryType = "arraybuffer"`.
- **String messages** are JSON control messages. **Binary messages** are file
  data for the file currently being sent.
- Only one transfer runs at a time on each connection, and files go one after
  another.

### Control messages

| type          | direction  | payload                                                   |
|---------------|------------|-----------------------------------------------------------|
| `offer`       | S → R      | `{ transferId, files: [{ fileId, name, size, mime }] }`   |
| `accept`      | R → S      | `{ transferId }`                                          |
| `reject`      | R → S      | `{ transferId }`                                          |
| `file-start`  | S → R      | `{ transferId, fileId }`                                  |
| `file-end`    | S → R      | `{ transferId, fileId }`                                  |
| `complete`    | S → R      | `{ transferId }`                                          |
| `cancel`      | either     | `{ transferId, reason }`                                  |
| `busy`        | R → S      | `{ transferId }` (sent when a transfer is already running) |

Flow: `offer` → `accept` → for each file: `file-start`, binary chunks, `file-end`
→ `complete`.

### Chunking and backpressure
- Chunk size: **64 KiB**, read from the `File` with `file.slice()` so the whole
  file never has to sit in memory on the sender's side.
- The sender stops when `channel.bufferedAmount > 4 MiB` and starts again on
  `bufferedamountlow`, with `bufferedAmountLowThreshold = 1 MiB`.
- Progress and speed come from bytes acknowledged locally: bytes sent minus
  `bufferedAmount` on the sender, bytes received on the receiver.

### Integrity
SCTP (reliable, ordered) running over DTLS already guarantees the bytes arrive
complete, in order and unmodified. On `file-end`, the receiver checks that
`receivedBytes === size` and reports an error if not. v1 has **no SHA-256
check**: WebCrypto cannot hash a file in pieces, so the check would need the
whole file in memory, and the transport already provides it.

### Receiving and saving
Chunks are collected into a `Blob`, then offered for download with an object
URL. Browsers can move large Blobs to disk, but very large files (multiple GB)
may hit memory limits on some browsers. Streaming straight to disk (File System
Access API) is planned for v2.

## 5. Web client

### Frontend stack
- **Svelte 5 (runes) + TypeScript, built by Vite.** We use plain Svelte rather
  than SvelteKit: Go is the server, so SvelteKit's server-side rendering and
  routing would go unused. `vite build` writes `web/dist/`, and Go embeds it,
  so a deploy is still a single binary.
- **Layout (`web/src/`):**

  | Path                         | Responsibility                                                   |
  |------------------------------|------------------------------------------------------------------|
  | `lib/protocol.ts`            | Signaling message types (mirrors `internal/protocol`), room code rules |
  | `lib/signaling.ts`           | Typed WebSocket client                                           |
  | `lib/rtc.ts`                 | `PeerLink`: `RTCPeerConnection` + DataChannel, offer/answer, ICE  |
  | `lib/transfer.ts`            | Transfer protocol (milestone 3)                                  |
  | `lib/vydrop.svelte.ts`       | App state (`$state`) and the room → connection flow. Components only read state and call methods |
  | `components/*.svelte`        | One component per screen: Home, Waiting, Status, Connected, ErrorScreen |
  | `app.css`                    | Design tokens (colors, `--ease-out`), shared classes             |

  `signaling.ts` and `rtc.ts` don't depend on Svelte.
- **Configuration at runtime:** the app fetches `/api/config` at startup. The
  room code comes from the URL (`/r/{code}`). Nothing is templated by the
  server.
- **CSP:** the shell has no inline scripts or styles, and a test checks this.
  Animations are plain CSS (`@starting-style` and transitions) rather than
  Svelte's `transition:` directives, because those inject inline styles that
  the CSP blocks.
- **Dev workflow:**
  - `make dev` runs Vite on :5173 with hot reload and forwards `/ws` and `/api`
    to `go run ./cmd/server` on :8000.
  - `make build` builds the frontend, then `bin/vydrop`.
- **Motion rules:**
  - Screens fade and rise in (200ms, `cubic-bezier(0.23, 1, 0.32, 1)`) and
    leave instantly.
  - Buttons press to `scale(0.97)`.
  - Hover styles apply only when the device has a real pointer
    (`(hover: hover) and (pointer: fine)`).
  - With reduced motion, the fades stay and the movement is dropped.

### Screens and states
1. **Home:** a "Send / Create room" button and a "Join" field for a code.
2. **Waiting:** shows the room code, a copyable link (`/r/{code}`) and a QR code
   (nice-to-have). The status is "Waiting for peer…".
3. **Connecting:** signaling is done and ICE is in progress.
4. **Connected:** a drop zone and a file picker.
5. **Incoming offer:** a dialog listing file names and sizes, with Accept and
   Reject buttons.
6. **Transferring:** progress, speed and ETA for each file, plus a Cancel button.
7. **Done / Error:** download links for received files, or a clear error.

Errors shown to the user: room not found, room full, the peer left, the
connection failed (STUN only: "Couldn't connect directly. One of you may be
behind a strict firewall."), and transfer cancelled or rejected.

## 6. Server design (Go)

```
cmd/server/main.go               wiring, config, HTTP server, graceful shutdown
internal/config/                 flags/env parsing
internal/protocol/message.go     envelope + payload types, error codes
internal/session/session.go      Room type, room code generation
internal/signaling/hub.go        room registry (mutex-protected map), join/leave/relay, room expiry
internal/signaling/peer.go       one WS connection: readPump / writePump, buffered send chan
internal/signaling/handler.go    HTTP → WebSocket upgrade, origin check
internal/web/                    app shell (/, /r/{code}), hashed assets, /api/config, security headers
web/embed.go                     //go:embed all:dist (dist/.gitkeep keeps a fresh clone compiling)
web/src/                         Svelte + TypeScript app (see §5)
web/dist/                        Vite build output (gitignored)
Makefile                         web, build, dev, test, check
```

- **Concurrency:** one read goroutine and one write goroutine per peer. gorilla
  needs a single writer, so all writes go through a buffered `send` channel. The
  hub uses a `sync.Mutex` around its rooms map. If a peer's send buffer is full,
  that peer is disconnected so it can't block the others.
- **Limits:**
  - Maximum incoming WS message: 64 KiB. SDP is a few KB.
  - Ping every 30s, pong timeout 60s, write timeout 10s.
  - Rate limit: about 20 messages/s per connection, and a cap on room creation
    per IP.
  - Origin check: allowed origins are configurable, with same-origin as the
    default.
- **Config (flags with env fallback):**

  | Setting                  | Default                         |
  |--------------------------|---------------------------------|
  | `VYDROP_ADDR`            | `:8000`                         |
  | `VYDROP_ALLOWED_ORIGINS` | same-origin                     |
  | `VYDROP_STUN_URLS`       | `stun:stun.l.google.com:19302`  |
- **Shutdown:** on SIGINT/SIGTERM the server stops accepting connections and
  closes the open ones.

## 7. Security notes
- The DataChannel is always encrypted (DTLS).
- The server relays SDP, so a malicious server could in theory sit in the middle
  of a connection. v1 trusts the server. v2 could show a short code derived from
  both DTLS fingerprints that users compare.
- Production must run over **HTTPS/WSS**, normally behind a reverse proxy.
  Several browser APIs, such as the clipboard, need a secure context.
- Room codes are not secrets meant to stand up to targeted guessing. Rooms are
  short-lived and capped at 2 peers, and creation is rate-limited.

## 8. Milestones
1. **Signaling server:** protocol types, rooms, relay, limits, and unit and
   integration tests (`httptest` + two WS clients).
2. **Web client, connection:** create/join room and a working
   `RTCPeerConnection` and DataChannel ("connected" shows on both sides).
3. **Single file transfer:** chunking, backpressure, progress, download.
4. **Full v1 transfer:** multiple files, accept/reject, cancel, busy, speed/ETA,
   error states.
5. **Hardening:** rate limits, room expiry, config, graceful shutdown, README
   with deploy notes.

## 9. Future work (not v1)
- **Local / nearby device discovery.** Browsers can't scan the local network,
  so this needs something outside the browser to do it. Options to evaluate
  later:
  - The hosted server groups peers by public IP. This is a guess, not an exact
    answer.
  - The Go binary runs on the LAN and announces itself via mDNS.
  - A native or CLI client (pion/webrtc) with real mDNS/UDP discovery.

  The signaling protocol should stay easy to extend with new message types, so
  that discovery can be added without breaking rooms.
- TURN relay for peers behind strict NATs.
- Resumable transfers, folders, streaming received files to disk.
- Checking DTLS fingerprints to detect a man-in-the-middle server.
