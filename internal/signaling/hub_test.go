package signaling

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Leocanela279/vydrop/internal/protocol"
)

// --- test helpers ---------------------------------------------------------

type client struct {
	t    *testing.T
	conn *websocket.Conn
}

func newServer(t *testing.T) (*httptest.Server, *Hub) {
	t.Helper()
	hub := NewHub(slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv := httptest.NewServer(NewHandler(hub))
	t.Cleanup(func() {
		hub.Shutdown()
		srv.Close()
	})
	return srv, hub
}

func dial(t *testing.T, srv *httptest.Server) *client {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	return &client{t: t, conn: conn}
}

func (c *client) send(msgType string, payload any) {
	c.t.Helper()
	msg, err := protocol.Encode(msgType, payload)
	if err != nil {
		c.t.Fatal(err)
	}
	c.sendRaw(msg)
}

func (c *client) sendRaw(msg []byte) {
	c.t.Helper()
	if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
		c.t.Fatalf("write: %v", err)
	}
}

// expect reads the next message, checks its type and decodes its payload.
func (c *client) expect(msgType string, out any) {
	c.t.Helper()
	_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, data, err := c.conn.ReadMessage()
	if err != nil {
		c.t.Fatalf("waiting for %q: %v", msgType, err)
	}
	var env protocol.Envelope
	if err := json.Unmarshal(data, &env); err != nil {
		c.t.Fatalf("bad envelope %s: %v", data, err)
	}
	if env.Type != msgType {
		c.t.Fatalf("got message %s, want type %q", data, msgType)
	}
	if out != nil {
		if err := json.Unmarshal(env.Payload, out); err != nil {
			c.t.Fatalf("decode %q payload: %v", msgType, err)
		}
	}
}

func (c *client) expectError(code string) {
	c.t.Helper()
	var e protocol.ErrorPayload
	c.expect(protocol.TypeError, &e)
	if e.Code != code {
		c.t.Fatalf("error code = %q, want %q (%s)", e.Code, code, e.Message)
	}
}

// expectClosed asserts the server closes the connection.
func (c *client) expectClosed() {
	c.t.Helper()
	_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		if _, _, err := c.conn.ReadMessage(); err != nil {
			if ne, ok := err.(interface{ Timeout() bool }); ok && ne.Timeout() {
				c.t.Fatal("connection still open")
			}
			return
		}
	}
}

func (c *client) createRoom() protocol.RoomCreatedPayload {
	c.t.Helper()
	c.send(protocol.TypeCreateRoom, struct{}{})
	var created protocol.RoomCreatedPayload
	c.expect(protocol.TypeRoomCreated, &created)
	return created
}

// pair creates a room with a and joins it with b.
func pair(t *testing.T, a, b *client) (code, idA, idB string) {
	t.Helper()
	created := a.createRoom()
	b.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: created.Code})
	var joined protocol.RoomJoinedPayload
	b.expect(protocol.TypeRoomJoined, &joined)
	var pj protocol.PeerPayload
	a.expect(protocol.TypePeerJoined, &pj)
	if pj.PeerID != joined.PeerID {
		t.Fatalf("peer-joined id %q != joiner id %q", pj.PeerID, joined.PeerID)
	}
	return created.Code, created.PeerID, joined.PeerID
}

// --- tests ----------------------------------------------------------------

func TestCreateAndJoinRoom(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)

	created := a.createRoom()
	if len(created.Code) != 6 || created.PeerID == "" {
		t.Fatalf("bad room-created payload: %+v", created)
	}

	// Lower-case input is accepted.
	b.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: strings.ToLower(created.Code)})
	var joined protocol.RoomJoinedPayload
	b.expect(protocol.TypeRoomJoined, &joined)
	if joined.Code != created.Code || len(joined.Peers) != 1 || joined.Peers[0] != created.PeerID {
		t.Fatalf("room-joined = %+v, want code %s with peers [%s]", joined, created.Code, created.PeerID)
	}

	var pj protocol.PeerPayload
	a.expect(protocol.TypePeerJoined, &pj)
	if pj.PeerID != joined.PeerID {
		t.Fatalf("peer-joined = %q, want %q", pj.PeerID, joined.PeerID)
	}
}

func TestSignalRelay(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	_, idA, idB := pair(t, a, b)

	offer := json.RawMessage(`{"kind":"offer","sdp":"v=0..."}`)
	a.send(protocol.TypeSignal, protocol.SignalPayload{To: idB, Data: offer})
	var got protocol.SignalPayload
	b.expect(protocol.TypeSignal, &got)
	if got.From != idA || got.To != "" || string(got.Data) != string(offer) {
		t.Fatalf("relayed signal = %+v", got)
	}

	answer := json.RawMessage(`{"kind":"answer","sdp":"v=0..."}`)
	b.send(protocol.TypeSignal, protocol.SignalPayload{To: idA, Data: answer})
	a.expect(protocol.TypeSignal, &got)
	if got.From != idB || string(got.Data) != string(answer) {
		t.Fatalf("relayed signal = %+v", got)
	}
}

func TestSignalOutsideRoomIsRejected(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	c, d := dial(t, srv), dial(t, srv)
	_, idA, _ := pair(t, a, b)
	_, _, idD := pair(t, c, d)

	data := json.RawMessage(`{"kind":"candidate"}`)

	// Peer in another room.
	a.send(protocol.TypeSignal, protocol.SignalPayload{To: idD, Data: data})
	a.expectError(protocol.ErrNotInRoom)

	// Yourself.
	a.send(protocol.TypeSignal, protocol.SignalPayload{To: idA, Data: data})
	a.expectError(protocol.ErrNotInRoom)

	// Not in a room at all.
	e := dial(t, srv)
	e.send(protocol.TypeSignal, protocol.SignalPayload{To: idA, Data: data})
	e.expectError(protocol.ErrNotInRoom)
}

func TestRoomFull(t *testing.T) {
	srv, _ := newServer(t)
	a, b, c := dial(t, srv), dial(t, srv), dial(t, srv)
	code, _, _ := pair(t, a, b)

	c.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code})
	c.expectError(protocol.ErrRoomFull)
}

func TestRoomNotFound(t *testing.T) {
	srv, _ := newServer(t)
	a := dial(t, srv)

	for _, code := range []string{"ZZZZZZ", "bad", ""} {
		a.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code})
		a.expectError(protocol.ErrRoomNotFound)
	}
}

func TestDisconnectHoldsSeat(t *testing.T) {
	srv, hub := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	code, _, idB := pair(t, a, b)

	b.conn.Close()
	var gone protocol.PeerPayload
	a.expect(protocol.TypePeerReconnecting, &gone)
	if gone.PeerID != idB {
		t.Fatalf("peer-reconnecting = %q, want %q", gone.PeerID, idB)
	}

	// The seat is still taken, so a new device cannot slip in.
	c := dial(t, srv)
	c.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code})
	c.expectError(protocol.ErrRoomFull)

	hub.expireSeat(idB)
	a.expect(protocol.TypePeerLeft, &gone)
	if gone.PeerID != idB {
		t.Fatalf("peer-left = %q, want %q", gone.PeerID, idB)
	}

	// After the grace period the room stays open for someone else.
	c.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code})
	c.expect(protocol.TypeRoomJoined, nil)
}

func TestRefreshReclaimsSeat(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	code, idA, idB := pair(t, a, b)

	b.conn.Close()
	var gone protocol.PeerPayload
	a.expect(protocol.TypePeerReconnecting, &gone)

	// The refreshed page is a new socket that presents the old peer id.
	b2 := dial(t, srv)
	b2.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code, PeerID: idB})
	var joined protocol.RoomJoinedPayload
	b2.expect(protocol.TypeRoomJoined, &joined)
	if joined.PeerID != idB || len(joined.Peers) != 1 || joined.Peers[0] != idA {
		t.Fatalf("room-joined = %+v, want peer %s with [%s]", joined, idB, idA)
	}
	var back protocol.PeerPayload
	a.expect(protocol.TypePeerJoined, &back)
	if back.PeerID != idB {
		t.Fatalf("peer-joined = %q, want %q", back.PeerID, idB)
	}
}

func waitForSeat(t *testing.T, hub *Hub, id string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		hub.mu.Lock()
		_, ok := hub.held[id]
		hub.mu.Unlock()
		if ok {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("seat %s was not held", id)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestStalePeerIDDoesNotReclaim(t *testing.T) {
	srv, hub := newServer(t)
	a := dial(t, srv)
	created := a.createRoom()

	a.conn.Close()
	waitForSeat(t, hub, created.PeerID)
	hub.expireSeat(created.PeerID)

	b := dial(t, srv)
	b.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: created.Code, PeerID: created.PeerID})
	b.expectError(protocol.ErrRoomNotFound)
}

func TestLeaveRoom(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	code, idA, _ := pair(t, a, b)

	a.send(protocol.TypeLeaveRoom, struct{}{})
	var left protocol.PeerPayload
	b.expect(protocol.TypePeerLeft, &left)
	if left.PeerID != idA {
		t.Fatalf("peer-left = %q, want %q", left.PeerID, idA)
	}

	// Last peer leaves: the room is deleted.
	b.send(protocol.TypeLeaveRoom, struct{}{})
	c := dial(t, srv)
	c.send(protocol.TypeJoinRoom, protocol.JoinRoomPayload{Code: code})
	c.expectError(protocol.ErrRoomNotFound)
}

func TestCreateRoomLeavesPreviousRoom(t *testing.T) {
	srv, _ := newServer(t)
	a, b := dial(t, srv), dial(t, srv)
	_, idA, _ := pair(t, a, b)

	created := a.createRoom()
	if created.PeerID != idA {
		t.Fatalf("peer id changed: %q -> %q", idA, created.PeerID)
	}
	var left protocol.PeerPayload
	b.expect(protocol.TypePeerLeft, &left)
	if left.PeerID != idA {
		t.Fatalf("peer-left = %q, want %q", left.PeerID, idA)
	}
}

func TestBadMessages(t *testing.T) {
	srv, _ := newServer(t)
	a := dial(t, srv)

	a.sendRaw([]byte("not json"))
	a.expectError(protocol.ErrBadMessage)

	a.send("no-such-type", struct{}{})
	a.expectError(protocol.ErrBadMessage)

	a.send(protocol.TypeSignal, protocol.SignalPayload{To: "x"}) // missing data
	a.expectError(protocol.ErrBadMessage)

	if err := a.conn.WriteMessage(websocket.BinaryMessage, []byte{1, 2, 3}); err != nil {
		t.Fatal(err)
	}
	a.expectError(protocol.ErrBadMessage)

	// The connection is still usable after errors.
	a.createRoom()
}

func TestOversizedMessageClosesConnection(t *testing.T) {
	srv, _ := newServer(t)
	a := dial(t, srv)

	a.sendRaw([]byte(`{"type":"signal","payload":"` + strings.Repeat("x", maxMessageSize) + `"}`))
	a.expectClosed()
}

func TestShutdownClosesPeers(t *testing.T) {
	srv, hub := newServer(t)
	a := dial(t, srv)
	a.createRoom()

	hub.Shutdown()
	a.expectClosed()
}

// Shutdown must not report the other peer as gone: paired browsers keep their
// direct connection and only lose the server.
func TestShutdownDoesNotSendPeerLeft(t *testing.T) {
	srv, hub := newServer(t)
	a := dial(t, srv)
	b := dial(t, srv)
	pair(t, a, b)

	hub.Shutdown()
	for _, c := range []*client{a, b} {
		_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		for {
			_, msg, err := c.conn.ReadMessage()
			if err != nil {
				if ne, ok := err.(interface{ Timeout() bool }); ok && ne.Timeout() {
					t.Fatal("connection still open")
				}
				break
			}
			if strings.Contains(string(msg), protocol.TypePeerLeft) {
				t.Fatalf("got %s during shutdown", msg)
			}
		}
	}
}
