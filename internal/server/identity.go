package server

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

// Identity is the caller identity determined by forwarded proxy headers,
// dev/test overrides, or API keys.
type Identity struct {
	Username string   `json:"username"`
	Email    string   `json:"email"`
	IsAdmin  bool     `json:"is_admin"`
	IsAPIKey bool     `json:"is_api_key"`
	KeyName  string   `json:"key_name,omitempty"`
	Roles    []string `json:"roles"`

	unscopedAPIKey bool
}

// Known reports whether the identity has been authenticated (via proxy, dev override,
// test mode, or API key).
func (id Identity) Known() bool {
	return id.Username != "" || id.Email != "" || id.IsAPIKey
}

// HasRole reports whether the identity possesses the specified role (case-insensitive).
func (id Identity) HasRole(role string) bool {
	for _, r := range id.Roles {
		if strings.EqualFold(r, role) {
			return true
		}
	}
	return false
}

// checkAdminUser checks whether the given username or email matches any entry in adminUsers.
// Supports case-insensitive matching, email prefix matching, and wildcard "*".
func checkAdminUser(username, email string, adminUsers []string) bool {
	return matchAdminUser(username, email, adminUsers, nil)
}

// matchAdminUser is checkAdminUser with the email-prefix match limited to
// emailDomains. An empty emailDomains keeps prefix matching for every domain.
func matchAdminUser(username, email string, adminUsers, emailDomains []string) bool {
	username = strings.TrimSpace(username)
	email = strings.TrimSpace(email)
	for _, admin := range adminUsers {
		admin = strings.TrimSpace(admin)
		if admin == "" {
			continue
		}
		if admin == "*" {
			return true
		}
		if username != "" && strings.EqualFold(admin, username) {
			return true
		}
		if email != "" {
			if strings.EqualFold(admin, email) {
				return true
			}
			if local, ok := emailLocalPart(email, emailDomains); ok && strings.EqualFold(admin, local) {
				return true
			}
		}
	}
	return false
}

// emailLocalPart returns the part of email before "@" when its domain is in
// domains, or when domains is empty. Email local-part matching for admin and
// Rover authorization uses this rule.
func emailLocalPart(email string, domains []string) (string, bool) {
	local, domain, found := strings.Cut(strings.TrimSpace(email), "@")
	if !found {
		return local, len(domains) == 0
	}
	if len(domains) == 0 {
		return local, true
	}
	for _, d := range domains {
		if strings.EqualFold(strings.TrimPrefix(strings.TrimSpace(d), "@"), domain) {
			return local, true
		}
	}
	return "", false
}

// identityFromRequest reads the identity the auth-proxy sidecar forwards on
// every request it has already authenticated.
func identityFromRequest(r *http.Request) Identity {
	return Identity{
		Username: strings.TrimSpace(r.Header.Get("X-Forwarded-User")),
		Email:    strings.TrimSpace(r.Header.Get("X-Forwarded-Email")),
	}
}

// AuthConfig defines authorization and identity evaluation configuration.
type AuthConfig struct {
	AdminUsers       []string
	DevAdminOverride bool
	TestMode         bool
	TestEmail        string
	TestIsAdmin      bool
	TestGroups       []string
	OperatorGroups   []string
	// EmailDomains limits email-prefix matching against ADMIN_USERS and the
	// Rover directory to these domains (AUTH_EMAIL_DOMAINS). Empty keeps the
	// legacy behaviour of matching the prefix of any domain.
	EmailDomains []string
	// TrustedProxyCIDRs are additional addresses allowed to supply forwarded
	// identity headers (AUTH_TRUSTED_PROXY_CIDRS). Loopback is always trusted;
	// the auth-proxy sidecar reaches the app over loopback.
	TrustedProxyCIDRs []netip.Prefix
}

// ParseTrustedProxyCIDRs parses a comma-separated list of IP addresses or CIDR
// prefixes for AUTH_TRUSTED_PROXY_CIDRS. An empty value returns nil.
func ParseTrustedProxyCIDRs(value string) ([]netip.Prefix, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	var res []netip.Prefix
	for _, part := range strings.Split(value, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if strings.Contains(part, "/") {
			prefix, err := netip.ParsePrefix(part)
			if err != nil {
				return nil, fmt.Errorf("invalid CIDR %q: %w", part, err)
			}
			// Request sources are unmapped before matching, so normalize
			// IPv4-mapped IPv6 prefixes to their IPv4 equivalent.
			if prefix.Addr().Is4In6() {
				if prefix.Bits() < 96 {
					return nil, fmt.Errorf("ipv4-mapped ipv6 CIDR is too broad: %q", part)
				}
				prefix = netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()-96)
			}
			prefix = prefix.Masked()
			if prefix.Bits() == 0 {
				return nil, fmt.Errorf("refusing to trust every address: %q", part)
			}
			res = append(res, prefix)
			continue
		}
		addr, err := netip.ParseAddr(part)
		if err != nil {
			return nil, fmt.Errorf("invalid IP address %q: %w", part, err)
		}
		addr = addr.WithZone("").Unmap()
		res = append(res, netip.PrefixFrom(addr, addr.BitLen()))
	}
	if coversAllAddresses(res, 32) {
		return nil, fmt.Errorf("refusing to trust every IPv4 address")
	}
	if coversAllAddresses(res, 128) {
		return nil, fmt.Errorf("refusing to trust every IPv6 address")
	}
	return res, nil
}

// coversAllAddresses reports whether the union of prefixes covers an entire
// address family. CIDR blocks are laminar: after removing prefixes contained
// in another prefix, repeatedly merging sibling prefixes reaches /0 exactly
// when the union covers the family.
func coversAllAddresses(prefixes []netip.Prefix, familyBits int) bool {
	set := make(map[netip.Prefix]bool)
	for _, prefix := range prefixes {
		if prefix.Addr().BitLen() == familyBits {
			set[prefix.Masked()] = true
		}
	}
	for prefix := range set {
		for other := range set {
			if prefix != other && other.Bits() < prefix.Bits() && other.Contains(prefix.Addr()) {
				delete(set, prefix)
				break
			}
		}
	}
	for len(set) > 0 {
		merged := false
		for prefix := range set {
			if prefix.Bits() == 0 {
				return true
			}
			sibling := siblingPrefix(prefix)
			if set[sibling] {
				delete(set, prefix)
				delete(set, sibling)
				set[netip.PrefixFrom(prefix.Addr(), prefix.Bits()-1).Masked()] = true
				merged = true
				break
			}
		}
		if !merged {
			return false
		}
	}
	return false
}

// siblingPrefix returns the other half of the parent prefix.
func siblingPrefix(prefix netip.Prefix) netip.Prefix {
	prefix = prefix.Masked()
	bit := prefix.Bits() - 1
	if prefix.Addr().Is4() {
		addr := prefix.Addr().As4()
		addr[bit/8] ^= 0x80 >> uint(bit%8)
		return netip.PrefixFrom(netip.AddrFrom4(addr), prefix.Bits())
	}
	addr := prefix.Addr().As16()
	addr[bit/8] ^= 0x80 >> uint(bit%8)
	return netip.PrefixFrom(netip.AddrFrom16(addr), prefix.Bits())
}

// remoteAddrIP extracts the source IP from an http.Request RemoteAddr.
func remoteAddrIP(remoteAddr string) (netip.Addr, bool) {
	host := remoteAddr
	if parsed, _, err := net.SplitHostPort(remoteAddr); err == nil {
		host = parsed
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.WithZone("").Unmap(), true
}

// forwardedIdentityTrusted reports whether forwarded identity headers may be
// trusted for this request. The auth-proxy sidecar connects over loopback; any
// other source is untrusted unless explicitly listed in
// AUTH_TRUSTED_PROXY_CIDRS.
func forwardedIdentityTrusted(r *http.Request, cfg AuthConfig) bool {
	addr, ok := remoteAddrIP(r.RemoteAddr)
	if !ok {
		return false
	}
	if addr.IsLoopback() {
		return true
	}
	for _, prefix := range cfg.TrustedProxyCIDRs {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

var forwardedIdentityHeaders = []string{
	"X-Forwarded-User",
	"X-Forwarded-Email",
	"X-Forwarded-Groups",
	"X-Forwarded-Preferred-Username",
	"X-Forwarded-Access-Token",
	"X-Auth-Request-User",
	"X-Auth-Request-Email",
	"X-Auth-Request-Groups",
	"X-Auth-Request-Access-Token",
}

// isForwardedIdentityHeader reports whether name is an identity assertion
// header that only the auth proxy may set.
func isForwardedIdentityHeader(name string) bool {
	for _, header := range forwardedIdentityHeaders {
		if strings.EqualFold(name, header) {
			return true
		}
	}
	return false
}

func hasForwardedIdentityHeaders(header http.Header) bool {
	for _, name := range forwardedIdentityHeaders {
		if header.Get(name) != "" {
			return true
		}
	}
	return false
}

// stripForwardedIdentityHeaders removes identity headers from untrusted
// requests so downstream code cannot mistake them for an authenticated
// identity.
func stripForwardedIdentityHeaders(r *http.Request) {
	for _, name := range forwardedIdentityHeaders {
		r.Header.Del(name)
	}
}

var untrustedForwardedIdentityWarn struct {
	sync.Mutex
	last time.Time
}

// warnUntrustedForwardedIdentity logs at most once a minute so a misconfigured
// proxy is visible without letting spoofed requests flood the log.
func warnUntrustedForwardedIdentity(remoteAddr string) {
	untrustedForwardedIdentityWarn.Lock()
	if time.Since(untrustedForwardedIdentityWarn.last) < time.Minute {
		untrustedForwardedIdentityWarn.Unlock()
		return
	}
	untrustedForwardedIdentityWarn.last = time.Now()
	untrustedForwardedIdentityWarn.Unlock()
	slog.Warn("ignoring forwarded identity headers from untrusted source; set AUTH_TRUSTED_PROXY_CIDRS if the auth proxy is not on loopback", "remote_addr", remoteAddr)
}

// ParseAdminUsers splits a comma-separated string of usernames into a slice.
func ParseAdminUsers(s string) []string {
	var res []string
	for _, part := range strings.Split(s, ",") {
		part = strings.TrimSpace(part)
		part = strings.Trim(part, `"'`)
		part = strings.TrimSpace(part)
		if part != "" {
			res = append(res, part)
		}
	}
	return res
}

// authenticateRequest evaluates the caller identity from the request according to the RBAC hierarchy:
// 1. Dev Admin Override
// 2. Test Mode
// 3. Forwarded Identity (X-Forwarded-User, X-Forwarded-Email)
// 4. API Key Auth
// 5. Anonymous Fallback
func authenticateRequest(r *http.Request, store database.ConfigStore, cfg AuthConfig) (Identity, error) {
	// Forwarded identity headers are only trusted from the auth proxy. Strip
	// them from untrusted requests so the direct API route cannot be used to
	// impersonate a user.
	if !forwardedIdentityTrusted(r, cfg) {
		if hasForwardedIdentityHeaders(r.Header) {
			warnUntrustedForwardedIdentity(r.RemoteAddr)
		}
		stripForwardedIdentityHeaders(r)
	}

	// 1. Dev Admin Override
	if cfg.DevAdminOverride {
		fwdUser := strings.TrimSpace(r.Header.Get("X-Forwarded-User"))
		fwdEmail := strings.TrimSpace(r.Header.Get("X-Forwarded-Email"))
		username := fwdUser
		email := fwdEmail
		if username == "" && email == "" {
			if cfg.TestMode && cfg.TestEmail != "" {
				username = cfg.TestEmail
				email = cfg.TestEmail
			} else {
				username = "dev-admin"
				email = "dev-admin@example.com"
			}
		} else if email == "" && strings.Contains(username, "@") {
			email = username
		}
		return Identity{
			Username: username,
			Email:    email,
			IsAdmin:  true,
			Roles:    []string{"admin", "contributor"},
		}, nil
	}

	// 2. Test Mode
	if cfg.TestMode {
		isAdmin := cfg.TestIsAdmin || matchAdminUser(cfg.TestEmail, cfg.TestEmail, cfg.AdminUsers, cfg.EmailDomains)
		roles := []string{"contributor"}
		if isAdmin {
			roles = []string{"admin", "contributor"}
		}
		return Identity{
			Username: cfg.TestEmail,
			Email:    cfg.TestEmail,
			IsAdmin:  isAdmin,
			Roles:    roles,
		}, nil
	}

	// 3. Forwarded Identity from the auth proxy (trusted sources only; headers
	// were stripped above for untrusted requests).
	fwdUser := strings.TrimSpace(r.Header.Get("X-Forwarded-User"))
	fwdEmail := strings.TrimSpace(r.Header.Get("X-Forwarded-Email"))
	if fwdUser != "" || fwdEmail != "" {
		isAdmin := matchAdminUser(fwdUser, fwdEmail, cfg.AdminUsers, cfg.EmailDomains)
		roles := []string{"contributor"}
		if isAdmin {
			roles = []string{"admin", "contributor"}
		}
		return Identity{
			Username: fwdUser,
			Email:    fwdEmail,
			IsAdmin:  isAdmin,
			Roles:    roles,
		}, nil
	}

	// 4. API Key Auth
	key := extractAPIKey(r)
	if key != "" && store != nil {
		info, err := store.ValidateAPIKey(r.Context(), database.HashAPIKey(key))
		if err != nil {
			return Identity{}, err
		}
		if info != nil {
			roles := []string{"contributor"}
			if info.IsAdmin {
				roles = []string{"admin", "contributor"}
			}
			username := info.Name
			email := ""
			if info.ScopedUser != "" {
				username = info.ScopedUser
				if strings.Contains(info.ScopedUser, "@") {
					email = info.ScopedUser
				}
				isAdmin := info.IsAdmin || matchAdminUser(username, email, cfg.AdminUsers, cfg.EmailDomains)
				if isAdmin {
					roles = []string{"admin", "contributor"}
				}
			}
			return Identity{
				Username:       username,
				Email:          email,
				IsAdmin:        info.IsAdmin,
				IsAPIKey:       true,
				KeyName:        info.Name,
				Roles:          roles,
				unscopedAPIKey: info.ScopedUser == "",
			}, nil
		}
	}

	// 5. Anonymous Fallback
	return Identity{
		Roles: []string{"anonymous"},
	}, nil
}

type identityContextKey struct{}

func withIdentity(ctx context.Context, id Identity) context.Context {
	return context.WithValue(ctx, identityContextKey{}, id)
}

// identityFromContext returns the identity apiKeyAuth/RBAC attached to the
// request context, if any.
func identityFromContext(ctx context.Context) (Identity, bool) {
	id, ok := ctx.Value(identityContextKey{}).(Identity)
	return id, ok
}
