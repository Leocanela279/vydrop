package session

import (
	"errors"
	"strings"
	"testing"
)

func TestGenerateCode(t *testing.T) {
	seen := make(map[string]bool)
	for range 1000 {
		code, err := GenerateCode()
		if err != nil {
			t.Fatal(err)
		}
		if len(code) != CodeLength {
			t.Fatalf("code %q has length %d, want %d", code, len(code), CodeLength)
		}
		for _, c := range code {
			if !strings.ContainsRune(CodeAlphabet, c) {
				t.Fatalf("code %q contains %q, outside the alphabet", code, c)
			}
		}
		seen[code] = true
	}
	if len(seen) < 990 {
		t.Fatalf("only %d unique codes out of 1000: generator looks broken", len(seen))
	}
}

func TestNormalizeCode(t *testing.T) {
	tests := []struct {
		in   string
		want string
		ok   bool
	}{
		{"K7M4QX", "K7M4QX", true},
		{"  k7m4qx\n", "K7M4QX", true},
		{"K7M4Q", "", false},   // too short
		{"K7M4QXZ", "", false}, // too long
		{"K0M4QX", "", false},  // 0 is excluded
		{"KIM4QX", "", false},  // I is excluded
		{"", "", false},
	}
	for _, tt := range tests {
		got, ok := NormalizeCode(tt.in)
		if got != tt.want || ok != tt.ok {
			t.Errorf("NormalizeCode(%q) = %q, %v; want %q, %v", tt.in, got, ok, tt.want, tt.ok)
		}
	}
}

func TestRoomMembership(t *testing.T) {
	r := NewRoom("ABCDEF")
	if !r.Empty() {
		t.Fatal("new room should be empty")
	}
	if err := r.Add("a"); err != nil {
		t.Fatal(err)
	}
	if err := r.Add("a"); !errors.Is(err, ErrAlreadyInRoom) {
		t.Fatalf("adding twice: got %v, want ErrAlreadyInRoom", err)
	}
	if err := r.Add("b"); err != nil {
		t.Fatal(err)
	}
	if err := r.Add("c"); !errors.Is(err, ErrRoomFull) {
		t.Fatalf("third peer: got %v, want ErrRoomFull", err)
	}
	if got := r.Others("a"); len(got) != 1 || got[0] != "b" {
		t.Fatalf("Others(a) = %v, want [b]", got)
	}

	r.Remove("a")
	if r.Has("a") || !r.Has("b") || r.Full() {
		t.Fatalf("after removing a: peers = %v", r.Peers())
	}
	r.Remove("b")
	if !r.Empty() {
		t.Fatal("room should be empty")
	}
}
