// Package web serves the vydrop browser client (the Vite build embedded in
// package github.com/Leocanela279/vydrop/web) and its runtime config.
package web

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"

	"github.com/Leocanela279/vydrop/internal/session"
	assets "github.com/Leocanela279/vydrop/web"
)

// ICEServer mirrors the browser's RTCIceServer dictionary.
type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// clientConfig is served by GET /api/config and read by the app at startup.
type clientConfig struct {
	ICEServers []ICEServer `json:"iceServers"`
}

// Content-Security-Policy for the app: only our own scripts and styles,
// same-origin fetch/WebSocket.
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
	"connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

// Handler serves the app shell, its assets and the config endpoint.
type Handler struct {
	log    *slog.Logger
	index  []byte // nil when the frontend has not been built
	assets http.Handler
	config []byte
}

// New loads the embedded build. A missing build is not an error: the server
// still runs (useful for Go-only work) and the page explains how to build.
func New(log *slog.Logger, iceServers []ICEServer) (*Handler, error) {
	if log == nil {
		log = slog.Default()
	}
	dist, err := fs.Sub(assets.Dist, "dist")
	if err != nil {
		return nil, fmt.Errorf("embedded frontend: %w", err)
	}
	index, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		log.Warn("frontend not built: run `make web`")
		index = nil
	}
	if iceServers == nil {
		iceServers = []ICEServer{}
	}
	config, err := json.Marshal(clientConfig{ICEServers: iceServers})
	if err != nil {
		return nil, fmt.Errorf("encode client config: %w", err)
	}
	return &Handler{
		log:    log,
		index:  index,
		assets: http.FileServerFS(dist),
		config: config,
	}, nil
}

// Register adds the app routes to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /{$}", h.app)
	mux.HandleFunc("GET /r/{code}", h.room)
	mux.HandleFunc("GET /assets/", h.asset)
	mux.HandleFunc("GET /api/config", h.clientConfig)
}

func (h *Handler) app(w http.ResponseWriter, r *http.Request) {
	h.serveIndex(w, http.StatusOK)
}

// room serves the app for /r/{code}; the client reads the code from the URL.
// Whether the room exists is checked over the WebSocket, so the response
// never reveals which codes are live.
func (h *Handler) room(w http.ResponseWriter, r *http.Request) {
	status := http.StatusOK
	if _, ok := session.NormalizeCode(r.PathValue("code")); !ok {
		status = http.StatusNotFound
	}
	h.serveIndex(w, status)
}

func (h *Handler) serveIndex(w http.ResponseWriter, status int) {
	if h.index == nil {
		http.Error(w, "vydrop frontend is not built: run `make web`, then rebuild the server", http.StatusServiceUnavailable)
		return
	}
	hdr := w.Header()
	hdr.Set("Content-Type", "text/html; charset=utf-8")
	hdr.Set("Content-Security-Policy", csp)
	// Room codes live in the URL: don't leak them through Referer.
	hdr.Set("Referrer-Policy", "no-referrer")
	hdr.Set("X-Content-Type-Options", "nosniff")
	// The shell must always be fresh so it points at the current asset hashes.
	hdr.Set("Cache-Control", "no-cache")
	w.WriteHeader(status)
	_, _ = w.Write(h.index)
}

// asset serves Vite's content-hashed files, which never change once built.
func (h *Handler) asset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	h.assets.ServeHTTP(w, r)
}

func (h *Handler) clientConfig(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(h.config)
}
