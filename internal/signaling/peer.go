package signaling

import (
	"time"

	"github.com/gorilla/websocket"

	"github.com/Leocanela279/vydrop/internal/protocol"
	"github.com/Leocanela279/vydrop/internal/session"
)

const (
	// maxMessageSize bounds incoming frames. SDP is a few KB.
	maxMessageSize = 64 << 10
	// writeWait is the time allowed to write one message.
	writeWait = 10 * time.Second
	// pongWait is how long we wait for a pong before dropping the peer.
	pongWait = 60 * time.Second
	// pingPeriod must be shorter than pongWait.
	pingPeriod = 30 * time.Second
	// sendBuffer is the number of outgoing messages queued per peer.
	sendBuffer = 32
)

// Peer is one WebSocket connection. Gorilla allows one concurrent reader and
// one concurrent writer, so readPump and writePump each own one side.
type Peer struct {
	id   string
	hub  *Hub
	conn *websocket.Conn
	send chan []byte

	// Guarded by hub.mu.
	room   *session.Room
	closed bool
}

func newPeer(hub *Hub, conn *websocket.Conn) *Peer {
	return &Peer{
		id:   newPeerID(),
		hub:  hub,
		conn: conn,
		send: make(chan []byte, sendBuffer),
	}
}

// readPump reads messages until the connection fails, then unregisters the
// peer.
func (p *Peer) readPump() {
	defer func() {
		p.hub.unregister(p)
		p.conn.Close()
	}()

	p.conn.SetReadLimit(maxMessageSize)
	_ = p.conn.SetReadDeadline(time.Now().Add(pongWait))
	p.conn.SetPongHandler(func(string) error {
		return p.conn.SetReadDeadline(time.Now().Add(pongWait))
	})

	for {
		msgType, data, err := p.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				p.hub.log.Debug("read error", "peer", p.id, "err", err)
			}
			return
		}
		if msgType != websocket.TextMessage {
			p.hub.sendError(p, protocol.ErrBadMessage, "only text messages are accepted")
			continue
		}
		p.hub.handleMessage(p, data)
	}
}

// writePump writes queued messages and keepalive pings. It exits, closing the
// socket, when the hub closes p.send or a write fails.
func (p *Peer) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		p.conn.Close()
	}()

	for {
		select {
		case msg, ok := <-p.send:
			_ = p.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				_ = p.conn.WriteMessage(websocket.CloseMessage,
					websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""))
				return
			}
			if err := p.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = p.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := p.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
