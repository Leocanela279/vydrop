// Package session models vydrop rooms: short-lived pairings of two peers
// identified by a human-friendly code. It holds no network state; the
// signaling hub owns the connections and the locking.
package session

import (
	"crypto/rand"
	"errors"
	"math/big"
	"slices"
	"strings"
	"time"
)

// CodeAlphabet excludes look-alike characters (0/O, 1/I/L).
const CodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

// CodeLength is the number of characters in a room code.
const CodeLength = 6

// MaxPeers is the room capacity.
const MaxPeers = 2

var (
	ErrRoomFull      = errors.New("room is full")
	ErrAlreadyInRoom = errors.New("peer already in room")
)

// Room is a pairing of up to MaxPeers peers. It is not safe for concurrent
// use; callers must synchronize access.
type Room struct {
	Code      string
	CreatedAt time.Time
	peers     []string
}

// NewRoom creates an empty room with the given code.
func NewRoom(code string) *Room {
	return &Room{Code: code, CreatedAt: time.Now()}
}

// Add puts a peer in the room.
func (r *Room) Add(peerID string) error {
	if r.Has(peerID) {
		return ErrAlreadyInRoom
	}
	if r.Full() {
		return ErrRoomFull
	}
	r.peers = append(r.peers, peerID)
	return nil
}

// Remove takes a peer out of the room. It is a no-op if the peer is absent.
func (r *Room) Remove(peerID string) {
	r.peers = slices.DeleteFunc(r.peers, func(id string) bool { return id == peerID })
}

// Has reports whether the peer is in the room.
func (r *Room) Has(peerID string) bool { return slices.Contains(r.peers, peerID) }

// Full reports whether the room has reached capacity.
func (r *Room) Full() bool { return len(r.peers) >= MaxPeers }

// Empty reports whether no peers are left.
func (r *Room) Empty() bool { return len(r.peers) == 0 }

// Peers returns a copy of the peer IDs in join order.
func (r *Room) Peers() []string { return slices.Clone(r.peers) }

// Others returns every peer except the given one.
func (r *Room) Others(peerID string) []string {
	return slices.DeleteFunc(r.Peers(), func(id string) bool { return id == peerID })
}

// GenerateCode returns a random room code using crypto/rand.
func GenerateCode() (string, error) {
	max := big.NewInt(int64(len(CodeAlphabet)))
	var b strings.Builder
	b.Grow(CodeLength)
	for range CodeLength {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b.WriteByte(CodeAlphabet[n.Int64()])
	}
	return b.String(), nil
}

// NormalizeCode upper-cases and trims user input. It returns false if the
// result cannot be a valid room code.
func NormalizeCode(input string) (string, bool) {
	code := strings.ToUpper(strings.TrimSpace(input))
	if len(code) != CodeLength {
		return "", false
	}
	for i := range len(code) {
		if !strings.ContainsRune(CodeAlphabet, rune(code[i])) {
			return "", false
		}
	}
	return code, true
}
