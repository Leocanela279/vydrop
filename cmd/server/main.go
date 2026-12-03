package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Leocanela279/vydrop/internal/signaling"
	"github.com/Leocanela279/vydrop/internal/web"
)

// Configurable in milestone 5.
const addr = ":8000"

var iceServers = []web.ICEServer{{URLs: []string{"stun:stun.l.google.com:19302"}}}

func main() {
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))

	hub := signaling.NewHub(log)

	pages, err := web.New(log, iceServers)
	if err != nil {
		log.Error("load web client", "err", err)
		os.Exit(1)
	}

	mux := http.NewServeMux()
	pages.Register(mux)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "vydrop running")
	})
	mux.Handle("GET /ws", signaling.NewHandler(hub))

	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Info("vydrop listening", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("server failed", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	log.Info("shutting down")

	// WebSocket connections are hijacked, so http.Server.Shutdown does not
	// track them: close them through the hub.
	hub.Shutdown()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Error("shutdown", "err", err)
	}
}
