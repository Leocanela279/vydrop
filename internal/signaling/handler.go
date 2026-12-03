package signaling

import (
	"net/http"

	"github.com/gorilla/websocket"
)

// Handler upgrades HTTP requests to WebSocket connections and hands them to
// the hub.
type Handler struct {
	hub      *Hub
	upgrader websocket.Upgrader
}

// NewHandler returns the /ws handler. With a nil CheckOrigin, gorilla only
// accepts same-origin browser requests (configurable origins: milestone 5).
func NewHandler(hub *Hub) *Handler {
	return &Handler{
		hub: hub,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
		},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		// Upgrade already wrote an HTTP error response. One bad request
		// must never take the server down.
		h.hub.log.Debug("websocket upgrade failed", "remote", r.RemoteAddr, "err", err)
		return
	}

	p := newPeer(h.hub, conn)
	if !h.hub.register(p) {
		_ = conn.WriteMessage(websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.CloseGoingAway, "server shutting down"))
		conn.Close()
		return
	}
	h.hub.log.Debug("peer connected", "peer", p.id, "remote", r.RemoteAddr)

	go p.writePump()
	go p.readPump()
}
