package web

import (
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	assets "github.com/Leocanela279/vydrop/web"
)

func newTestServer(t *testing.T, ice []ICEServer) *httptest.Server {
	t.Helper()
	h, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), ice)
	if err != nil {
		t.Fatal(err)
	}
	if h.index == nil {
		t.Skip("frontend not built (run `make web`)")
	}
	mux := http.NewServeMux()
	h.Register(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func get(t *testing.T, url string) (*http.Response, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, string(body)
}

func TestAppShell(t *testing.T) {
	srv := newTestServer(t, nil)

	for _, path := range []string{"/", "/r/k7m4qx"} {
		resp, body := get(t, srv.URL+path)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status = %d", path, resp.StatusCode)
		}
		if !strings.Contains(body, `<div id="app">`) {
			t.Fatalf("%s: not the app shell:\n%s", path, body)
		}
		if resp.Header.Get("Content-Security-Policy") == "" || resp.Header.Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("%s: missing security headers", path)
		}
	}
}

func TestInvalidRoomLinkIs404(t *testing.T) {
	srv := newTestServer(t, nil)
	for _, path := range []string{"/r/nope", "/r/O0O0O0"} {
		resp, body := get(t, srv.URL+path)
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%s: status = %d, want 404", path, resp.StatusCode)
		}
		// Still the app, which shows a friendly error.
		if !strings.Contains(body, `<div id="app">`) {
			t.Fatalf("%s: expected the app shell", path)
		}
	}
}

func TestClientConfig(t *testing.T) {
	ice := []ICEServer{{URLs: []string{"stun:stun.example.org:3478"}}}
	srv := newTestServer(t, ice)

	resp, body := get(t, srv.URL+"/api/config")
	if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content type = %q", ct)
	}
	var cfg clientConfig
	if err := json.Unmarshal([]byte(body), &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.ICEServers) != 1 || cfg.ICEServers[0].URLs[0] != "stun:stun.example.org:3478" {
		t.Fatalf("config = %s", body)
	}
}

func TestAssetsReferencedByShell(t *testing.T) {
	srv := newTestServer(t, nil)
	_, body := get(t, srv.URL+"/")

	refs := regexp.MustCompile(`(?:src|href)="(/assets/[^"]+)"`).FindAllStringSubmatch(body, -1)
	if len(refs) == 0 {
		t.Fatal("shell references no assets")
	}
	for _, ref := range refs {
		resp, _ := get(t, srv.URL+ref[1])
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status = %d", ref[1], resp.StatusCode)
		}
		if !strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
			t.Fatalf("%s: hashed asset should be cached as immutable", ref[1])
		}
		ct := resp.Header.Get("Content-Type")
		if strings.HasSuffix(ref[1], ".js") && !strings.HasPrefix(ct, "text/javascript") {
			t.Fatalf("%s: content type = %q (ES modules need a JS MIME type)", ref[1], ct)
		}
	}
}

func TestUnknownPath(t *testing.T) {
	srv := newTestServer(t, nil)
	resp, _ := get(t, srv.URL+"/nope")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", resp.StatusCode)
	}
}

// The shell must not contain inline scripts or styles: the CSP forbids them.
func TestShellHasNoInlineCode(t *testing.T) {
	index, err := fs.ReadFile(assets.Dist, "dist/index.html")
	if err != nil {
		t.Skip("frontend not built")
	}
	html := string(index)
	if regexp.MustCompile(`<script(?:\s+type="module")?\s*>`).MatchString(html) || strings.Contains(html, "<style") || strings.Contains(html, "style=") {
		t.Fatalf("inline code in shell would be blocked by CSP:\n%s", html)
	}
}
