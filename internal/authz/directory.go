package authz

import (
	"context"
	"slices"
	"strings"
)

// Directory returns the Rover groups for the first matching identity key.
// Keys are IPA usernames or full email addresses, in order of preference.
type Directory interface {
	Groups(ctx context.Context, keys ...string) ([]string, error)
}

// MapDirectory is an in-memory directory keyed by lowercase username or email.
type MapDirectory map[string][]string

func (m MapDirectory) Groups(ctx context.Context, keys ...string) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for _, key := range keys {
		if groups, ok := m[strings.ToLower(strings.TrimSpace(key))]; ok {
			return slices.Clone(groups), nil
		}
	}
	return nil, nil
}
