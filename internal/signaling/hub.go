package signaling

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/Leocanela279/vydrop/internal/protocol"
	"github.com/Leocanela279/vydrop/internal/session"
)

// reconnectGrace is how long a dropped socket keeps its seat. A refresh
// reconnects inside this window; Leave room does not use it.
const reconnectGrace = 15 * time.Second

// Hub tracks connected peers and rooms, and routes signaling messages
// between peers that share a room. All state is guarded by mu.
type Hub struct {
	log *slog.Logger

	mu       sync.Mutex
	peers    map[string]*Peer
	rooms    map[string]*session.Room
	held     map[string]*heldSeat // peer id -> seat kept after an unexpected disconnect
	grace    time.Duration
	shutdown bool
}

// heldSeat is a room member whose socket is gone but who may reconnect.
type heldSeat struct {
	room  *session.Room
	timer *time.Timer
}

// NewHub creates an empty hub.
func NewHub(log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	return &Hub{
		log:   log,
		peers: make(map[string]*Peer),
		rooms: make(map[string]*session.Room),
		held:  make(map[string]*heldSeat),
		grace: reconnectGrace,
	}
}

// register adds a newly connected peer. It returns false if the hub is
// shutting down.
func (h *Hub) register(p *Peer) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.shutdown {
		return false
	}
	h.peers[p.id] = p
	return true
}

// unregister removes a peer after its connection ended. An unexpected drop
// keeps the room seat for h.grace so a refresh can reclaim it. An explicit
// leave already cleared p.room, and that one is final.
func (h *Hub) unregister(p *Peer) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if p.closed {
		return
	}
	if h.shutdown || p.room == nil || h.grace <= 0 {
		h.dropLocked(p)
		return
	}
	h.holdLocked(p)
}

// Shutdown disconnects every peer and refuses new ones.
func (h *Hub) Shutdown() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.shutdown = true
	for id, seat := range h.held {
		seat.timer.Stop()
		delete(h.held, id)
		h.forgetIDLocked(seat.room, id)
	}
	for _, p := range h.peers {
		h.dropLocked(p)
	}
}

// handleMessage decodes and dispatches one message from a peer.
func (h *Hub) handleMessage(p *Peer, data []byte) {
	var env protocol.Envelope
	if err := json.Unmarshal(data, &env); err != nil {
		h.sendError(p, protocol.ErrBadMessage, "invalid JSON envelope")
		return
	}

	switch env.Type {
	case protocol.TypeCreateRoom:
		h.createRoom(p)

	case protocol.TypeJoinRoom:
		var req protocol.JoinRoomPayload
		if err := json.Unmarshal(env.Payload, &req); err != nil {
			h.sendError(p, protocol.ErrBadMessage, "invalid join-room payload")
			return
		}
		h.joinRoom(p, req.Code, req.PeerID)

	case protocol.TypeLeaveRoom:
		h.mu.Lock()
		h.leaveRoomLocked(p)
		h.mu.Unlock()

	case protocol.TypeSignal:
		var req protocol.SignalPayload
		if err := json.Unmarshal(env.Payload, &req); err != nil || req.To == "" || !isJSONObject(req.Data) {
			h.sendError(p, protocol.ErrBadMessage, "signal needs 'to' and an object 'data'")
			return
		}
		h.relay(p, req.To, req.Data)

	default:
		h.sendError(p, protocol.ErrBadMessage, "unknown message type")
	}
}

func (h *Hub) createRoom(p *Peer) {
	h.mu.Lock()
	defer h.mu.Unlock()

	h.leaveRoomLocked(p) // a peer is in at most one room

	var code string
	for {
		c, err := session.GenerateCode()
		if err != nil {
			h.log.Error("generate room code", "err", err)
			h.sendErrorLocked(p, protocol.ErrBadMessage, "could not create room")
			return
		}
		if _, taken := h.rooms[c]; !taken {
			code = c
			break
		}
	}

	room := session.NewRoom(code)
	_ = room.Add(p.id) // empty room: cannot fail
	h.rooms[code] = room
	p.room = room

	h.log.Info("room created", "room", code, "peer", p.id)
	h.sendLocked(p, protocol.TypeRoomCreated, protocol.RoomCreatedPayload{Code: code, PeerID: p.id})
}

func (h *Hub) joinRoom(p *Peer, input, resumeID string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	code, ok := session.NormalizeCode(input)
	room := h.rooms[code]
	if !ok || room == nil {
		h.sendErrorLocked(p, protocol.ErrRoomNotFound, "no room with that code")
		return
	}
	if seat := h.held[resumeID]; resumeID != "" && seat != nil && seat.room == room {
		h.reclaimLocked(p, resumeID, seat)
		return
	}
	if p.room == room {
		// Already here: just repeat the answer.
		h.sendLocked(p, protocol.TypeRoomJoined, protocol.RoomJoinedPayload{
			Code: code, PeerID: p.id, Peers: room.Others(p.id),
		})
		return
	}
	if room.Full() {
		h.sendErrorLocked(p, protocol.ErrRoomFull, "room already has two peers")
		return
	}

	h.leaveRoomLocked(p)
	others := room.Peers()
	_ = room.Add(p.id) // checked Full above
	p.room = room

	h.log.Info("room joined", "room", code, "peer", p.id)
	h.sendLocked(p, protocol.TypeRoomJoined, protocol.RoomJoinedPayload{Code: code, PeerID: p.id, Peers: others})
	for _, id := range others {
		if other := h.peers[id]; other != nil {
			h.sendLocked(other, protocol.TypePeerJoined, protocol.PeerPayload{PeerID: p.id})
		}
	}
}

func (h *Hub) relay(from *Peer, to string, data json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if from.room == nil || to == from.id || !from.room.Has(to) {
		h.sendErrorLocked(from, protocol.ErrNotInRoom, "target peer is not in your room")
		return
	}
	target := h.peers[to]
	if target == nil {
		h.sendErrorLocked(from, protocol.ErrNotInRoom, "target peer is not connected")
		return
	}
	h.sendLocked(target, protocol.TypeSignal, protocol.SignalPayload{From: from.id, Data: data})
}

// leaveRoomLocked removes p from its room, notifies the others and deletes
// the room once empty.
func (h *Hub) leaveRoomLocked(p *Peer) {
	room := p.room
	if room == nil {
		return
	}
	p.room = nil
	room.Remove(p.id)

	if room.Empty() {
		delete(h.rooms, room.Code)
		h.log.Info("room closed", "room", room.Code)
		return
	}
	if h.shutdown {
		// The server is going away, not the other device: a "peer-left" here
		// would make clients close DataChannels that still work without us.
		return
	}
	for _, id := range room.Peers() {
		if other := h.peers[id]; other != nil {
			h.sendLocked(other, protocol.TypePeerLeft, protocol.PeerPayload{PeerID: p.id})
		}
	}
}

// dropLocked disconnects p: it leaves its room, is forgotten by the hub, and
// its send channel is closed so writePump closes the socket. Idempotent.
func (h *Hub) dropLocked(p *Peer) {
	if p.closed {
		return
	}
	p.closed = true
	delete(h.peers, p.id)
	close(p.send)
	h.leaveRoomLocked(p)
}

// sendLocked queues a message for p. A peer whose buffer is full is too slow
// to keep up and gets disconnected instead of blocking the hub.
func (h *Hub) sendLocked(p *Peer, msgType string, payload any) {
	if p.closed {
		return
	}
	msg, err := protocol.Encode(msgType, payload)
	if err != nil {
		h.log.Error("encode message", "type", msgType, "err", err)
		return
	}
	select {
	case p.send <- msg:
	default:
		h.log.Warn("peer send buffer full, disconnecting", "peer", p.id)
		h.dropLocked(p)
	}
}

func (h *Hub) sendError(p *Peer, code, message string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sendErrorLocked(p, code, message)
}

func (h *Hub) sendErrorLocked(p *Peer, code, message string) {
	h.sendLocked(p, protocol.TypeError, protocol.ErrorPayload{Code: code, Message: message})
}

// isJSONObject reports whether raw (already valid JSON) is an object.
func isJSONObject(raw json.RawMessage) bool {
	raw = bytes.TrimSpace(raw)
	return len(raw) > 0 && raw[0] == '{'
}

// holdLocked detaches p's socket but leaves its id in the room until the
// grace timer fires. The other peer is told, so it can show "Reconnecting…".
func (h *Hub) holdLocked(p *Peer) {
	room := p.room
	id := p.id
	p.closed = true
	p.room = nil
	delete(h.peers, id)
	close(p.send)

	seat := &heldSeat{room: room}
	seat.timer = time.AfterFunc(h.grace, func() { h.expireSeat(id) })
	h.held[id] = seat
	h.log.Info("peer reconnecting", "room", room.Code, "peer", id)
	for _, otherID := range room.Others(id) {
		if other := h.peers[otherID]; other != nil {
			h.sendLocked(other, protocol.TypePeerReconnecting, protocol.PeerPayload{PeerID: id})
		}
	}
}

// expireSeat drops a seat whose owner did not come back. Safe to call twice.
func (h *Hub) expireSeat(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	seat := h.held[id]
	if seat == nil {
		return
	}
	delete(h.held, id)
	h.log.Info("reconnect grace expired", "room", seat.room.Code, "peer", id)
	h.forgetIDLocked(seat.room, id)
}

// reclaimLocked gives the new socket the held id and tells the room it is back.
func (h *Hub) reclaimLocked(p *Peer, resumeID string, seat *heldSeat) {
	seat.timer.Stop()
	delete(h.held, resumeID)
	room := seat.room
	if p.id != resumeID {
		delete(h.peers, p.id)
		p.id = resumeID
		h.peers[resumeID] = p
	}
	p.room = room
	h.log.Info("peer resumed", "room", room.Code, "peer", resumeID)
	others := room.Others(p.id)
	h.sendLocked(p, protocol.TypeRoomJoined, protocol.RoomJoinedPayload{Code: room.Code, PeerID: p.id, Peers: others})
	for _, id := range others {
		if other := h.peers[id]; other != nil {
			h.sendLocked(other, protocol.TypePeerJoined, protocol.PeerPayload{PeerID: p.id})
		}
	}
}

// forgetIDLocked removes an id that has no live socket. No "peer-left" while
// the hub is shutting down.
func (h *Hub) forgetIDLocked(room *session.Room, id string) {
	if room == nil || !room.Has(id) {
		return
	}
	room.Remove(id)
	if room.Empty() {
		delete(h.rooms, room.Code)
		h.log.Info("room closed", "room", room.Code)
		return
	}
	if h.shutdown {
		return
	}
	for _, otherID := range room.Peers() {
		if other := h.peers[otherID]; other != nil {
			h.sendLocked(other, protocol.TypePeerLeft, protocol.PeerPayload{PeerID: id})
		}
	}
}

// newPeerID returns a random 128-bit hex identifier.
func newPeerID() string {
	var b [16]byte
	_, _ = rand.Read(b[:]) // crypto/rand.Read never fails on supported platforms
	return hex.EncodeToString(b[:])
}
