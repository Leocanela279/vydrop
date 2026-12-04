// Package protocol defines the JSON messages exchanged between browsers and
// the vydrop signaling server over WebSocket. See SPEC.md §3.
package protocol

import "encoding/json"

// Envelope wraps every signaling message.
type Envelope struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// Client → server message types.
const (
	TypeCreateRoom = "create-room"
	TypeJoinRoom   = "join-room"
	TypeLeaveRoom  = "leave-room"
	TypeSignal     = "signal" // also server → client
)

// Server → client message types.
const (
	TypeRoomCreated      = "room-created"
	TypeRoomJoined       = "room-joined"
	TypePeerJoined       = "peer-joined"
	TypePeerLeft         = "peer-left"
	TypePeerReconnecting = "peer-reconnecting"
	TypeError            = "error"
)

// Error codes sent in ErrorPayload.Code.
const (
	ErrRoomNotFound = "room_not_found"
	ErrRoomFull     = "room_full"
	ErrBadMessage   = "bad_message"
	ErrNotInRoom    = "not_in_room"
	ErrRateLimited  = "rate_limited"
)

// JoinRoomPayload is sent by a client to join an existing room.
// PeerID, when set, asks to reclaim a seat that was just disconnected
// (a page refresh). The server only honors an id it issued and is still holding.
type JoinRoomPayload struct {
	Code   string `json:"code"`
	PeerID string `json:"peerId,omitempty"`
}

// SignalPayload carries opaque WebRTC signaling data (SDP offer/answer or ICE
// candidate). Clients set To; the server replaces it with From when relaying.
type SignalPayload struct {
	To   string          `json:"to,omitempty"`
	From string          `json:"from,omitempty"`
	Data json.RawMessage `json:"data"`
}

// RoomCreatedPayload answers create-room.
type RoomCreatedPayload struct {
	Code   string `json:"code"`
	PeerID string `json:"peerId"`
}

// RoomJoinedPayload answers join-room. Peers lists the other peers already in
// the room.
type RoomJoinedPayload struct {
	Code   string   `json:"code"`
	PeerID string   `json:"peerId"`
	Peers  []string `json:"peers"`
}

// PeerPayload announces that a peer joined or left the room.
type PeerPayload struct {
	PeerID string `json:"peerId"`
}

// ErrorPayload reports a failed request.
type ErrorPayload struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Encode builds a complete envelope ready to be written to the socket.
func Encode(msgType string, payload any) ([]byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	return json.Marshal(Envelope{Type: msgType, Payload: raw})
}
