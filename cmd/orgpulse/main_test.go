package main

import (
	"io"
	"log/slog"
	"testing"
)

func TestPrivateEndpointsAllowed(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	for _, tc := range []struct {
		name, block, legacyAllow string
		want                     bool
	}{
		{name: "default allows", want: true},
		{name: "block true", block: "true", want: false},
		{name: "block false", block: "false", want: true},
		{name: "legacy allow true", legacyAllow: "true", want: true},
		{name: "legacy allow false still blocks", legacyAllow: "false", want: false},
		{name: "block wins over legacy allow", block: "true", legacyAllow: "true", want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DEVLAKE_BLOCK_PRIVATE_ENDPOINTS", tc.block)
			t.Setenv("DEVLAKE_ALLOW_PRIVATE_ENDPOINTS", tc.legacyAllow)
			if got := privateEndpointsAllowed(logger); got != tc.want {
				t.Fatalf("privateEndpointsAllowed() = %v, want %v", got, tc.want)
			}
		})
	}
}
