package server

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/fullsend-ai/orgpulse/internal/authz"
	"github.com/fullsend-ai/orgpulse/internal/database"
	"github.com/fullsend-ai/orgpulse/internal/netguard"
)

type FederationTarget struct {
	ID          string `json:"id"`
	UpstreamURL string `json:"upstream_url"`
	Audience    string `json:"audience"`
	TokenKey    string `json:"token_key"`
}

type FederationConfig struct {
	GatewayURL         string
	UIOrigin           string
	Targets            map[string]FederationTarget
	DemoEnabled        bool
	host               string
	gatewayPath        string
	gatewayEscapedPath string
	signer             federationSigner
	enabled            bool
	allowPrivate       bool
}

type federationSigner struct {
	private ed25519.PrivateKey
	public  ed25519.PublicKey
	kid     string
}

func LoadFederationConfig(gatewayURL, uiOrigin, signingKey, targetsJSON string, allowPrivate, demoEnabled bool) (FederationConfig, error) {
	if gatewayURL == "" && uiOrigin == "" && signingKey == "" && targetsJSON == "" {
		return FederationConfig{}, nil
	}
	if gatewayURL == "" || uiOrigin == "" || signingKey == "" || targetsJSON == "" {
		return FederationConfig{}, errors.New("FEDERATION_GATEWAY_URL, FEDERATION_UI_ORIGIN, FEDERATION_SIGNING_KEY, and FEDERATION_TARGETS must all be set")
	}
	gateway, err := federationGatewayURL(gatewayURL)
	if err != nil {
		return FederationConfig{}, fmt.Errorf("FEDERATION_GATEWAY_URL: %w", err)
	}
	ui, err := federationOrigin(uiOrigin)
	if err != nil {
		return FederationConfig{}, fmt.Errorf("FEDERATION_UI_ORIGIN: %w", err)
	}
	if strings.EqualFold(gateway.Hostname(), ui.Hostname()) {
		return FederationConfig{}, errors.New("federation gateway and UI must use different hosts")
	}
	private, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signingKey))
	if err != nil {
		return FederationConfig{}, errors.New("FEDERATION_SIGNING_KEY must be base64 encoded")
	}
	if len(private) == ed25519.SeedSize {
		private = ed25519.NewKeyFromSeed(private)
	}
	if len(private) != ed25519.PrivateKeySize || !bytes.Equal(ed25519.NewKeyFromSeed(private[:ed25519.SeedSize]), private) {
		return FederationConfig{}, errors.New("FEDERATION_SIGNING_KEY must contain an Ed25519 seed or private key")
	}
	var targets []FederationTarget
	if err := json.Unmarshal([]byte(targetsJSON), &targets); err != nil {
		return FederationConfig{}, fmt.Errorf("FEDERATION_TARGETS: %w", err)
	}
	if len(targets) == 0 {
		return FederationConfig{}, errors.New("FEDERATION_TARGETS must contain at least one target")
	}
	byID := make(map[string]FederationTarget, len(targets))
	for _, target := range targets {
		target.ID = strings.TrimSpace(target.ID)
		target.UpstreamURL = strings.TrimRight(strings.TrimSpace(target.UpstreamURL), "/")
		target.Audience = strings.TrimSpace(target.Audience)
		target.TokenKey = strings.TrimSpace(target.TokenKey)
		if target.ID == "" || target.UpstreamURL == "" || target.Audience == "" || target.TokenKey == "" {
			return FederationConfig{}, errors.New("each federation target requires id, upstream_url, audience, and token_key")
		}
		if _, ok := byID[target.ID]; ok {
			return FederationConfig{}, fmt.Errorf("duplicate federation target %q", target.ID)
		}
		if err := netguard.ValidateURL(target.UpstreamURL, allowPrivate); err != nil {
			return FederationConfig{}, fmt.Errorf("federation target %q: %w", target.ID, err)
		}
		byID[target.ID] = target
	}
	public := ed25519.PrivateKey(private).Public().(ed25519.PublicKey)
	sum := sha256.Sum256(public)
	return FederationConfig{
		GatewayURL:         gateway.String(),
		UIOrigin:           ui.String(),
		Targets:            byID,
		DemoEnabled:        demoEnabled,
		host:               gateway.Hostname(),
		gatewayPath:        gateway.Path,
		gatewayEscapedPath: gateway.EscapedPath(),
		enabled:            true,
		allowPrivate:       allowPrivate,
		signer: federationSigner{
			private: ed25519.PrivateKey(private),
			public:  public,
			kid:     hex.EncodeToString(sum[:8]),
		},
	}, nil
}

func federationOrigin(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return nil, errors.New("must be an absolute HTTP(S) origin")
	}
	if parsed.Path != "" && parsed.Path != "/" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("must not contain a path, query, or fragment")
	}
	parsed.Path = ""
	return parsed, nil
}

func federationGatewayURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return nil, errors.New("must be an absolute HTTP(S) URL")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("must not contain a query or fragment")
	}
	if parsed.Path == "" || parsed.Path == "/" {
		parsed.Path = "/federation"
	}
	if !strings.HasPrefix(parsed.Path, "/") || strings.Contains(parsed.Path, "..") {
		return nil, errors.New("must contain a valid absolute path")
	}
	return parsed, nil
}

func (c FederationConfig) Enabled() bool {
	return c.enabled
}

func (c FederationConfig) isGatewayHost(host string) bool {
	if splitHost, _, err := net.SplitHostPort(host); err == nil {
		host = splitHost
	}
	host = strings.TrimSpace(host)
	return strings.EqualFold(host, c.host)
}

func federationHostRouter(main, federation http.Handler, cfg FederationConfig) http.Handler {
	if !cfg.Enabled() {
		return main
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cfg.isGatewayHost(r.Host) {
			if !federationPathMatches(r.URL.Path, cfg.gatewayPath) {
				http.NotFound(w, r)
				return
			}
			stripped := r.Clone(r.Context())
			stripped.URL.Path = strings.TrimPrefix(r.URL.Path, cfg.gatewayPath)
			if stripped.URL.Path == "" {
				stripped.URL.Path = "/"
			}
			if r.URL.RawPath != "" {
				stripped.URL.RawPath = strings.TrimPrefix(r.URL.RawPath, cfg.gatewayEscapedPath)
				if stripped.URL.RawPath == "" {
					stripped.URL.RawPath = "/"
				}
			}
			federation.ServeHTTP(w, stripped)
			return
		}
		main.ServeHTTP(w, r)
	})
}

func federationPathMatches(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

func federationBootstrapHandler(cfg FederationConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		returnPath, err := url.Parse(r.URL.Query().Get("return"))
		if err != nil || returnPath.Host != "" || returnPath.Scheme != "" || !strings.HasPrefix(returnPath.Path, "/") || strings.HasPrefix(returnPath.Path, "//") {
			writeError(w, http.StatusBadRequest, "return must be an absolute path")
			return
		}
		destination, _ := url.Parse(cfg.UIOrigin)
		destination.Path = returnPath.Path
		destination.RawQuery = returnPath.RawQuery
		query := destination.Query()
		query.Set("federation_ready", "1")
		destination.RawQuery = query.Encode()
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, destination.String(), http.StatusSeeOther)
	}
}

func federationJWKSHandler(cfg FederationConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"keys": []map[string]string{{
				"kty": "OKP",
				"crv": "Ed25519",
				"use": "sig",
				"alg": "EdDSA",
				"kid": cfg.signer.kid,
				"x":   base64.RawURLEncoding.EncodeToString(cfg.signer.public),
			}},
		})
	}
}

type federationDelegation struct {
	Issuer      string   `json:"iss"`
	Audience    string   `json:"aud"`
	Subject     string   `json:"sub"`
	Username    string   `json:"username"`
	Email       string   `json:"email"`
	DashboardID string   `json:"dashboard_id"`
	OwnerType   string   `json:"owner_type"`
	OwnerID     string   `json:"owner_id"`
	View        string   `json:"view,omitempty"`
	Scope       []string `json:"scope"`
	IssuedAt    int64    `json:"iat"`
	ExpiresAt   int64    `json:"exp"`
	TokenID     string   `json:"jti"`
	GatewayID   int64    `json:"gateway_dashboard_id,omitempty"`
}

func (s federationSigner) verify(raw string) (federationDelegation, error) {
	var claims federationDelegation
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return claims, errors.New("invalid delegation token")
	}
	headerJSON, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return claims, errors.New("invalid delegation token")
	}
	var header struct {
		Algorithm string `json:"alg"`
		KeyID     string `json:"kid"`
	}
	if err := json.Unmarshal(headerJSON, &header); err != nil || header.Algorithm != "EdDSA" || header.KeyID != s.kid {
		return claims, errors.New("invalid delegation token")
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(s.public, []byte(parts[0]+"."+parts[1]), signature) {
		return claims, errors.New("invalid delegation token")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return claims, errors.New("invalid delegation token")
	}
	if err := json.Unmarshal(payload, &claims); err != nil {
		return claims, fmt.Errorf("decode delegation token: %w", err)
	}
	if claims.ExpiresAt <= time.Now().Unix() {
		return claims, errors.New("expired delegation token")
	}
	return claims, nil
}

var federationDemoTemplate = template.Must(template.New("federation-demo").Parse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Federation demo</title></head>
<body>
<h1>Federation demo</h1>
<p>This page validates the delegation token received by the remote service.</p>
<dl>
<dt>Subject</dt><dd>{{.Subject}}</dd>
<dt>Username</dt><dd>{{.Username}}</dd>
<dt>Email</dt><dd>{{.Email}}</dd>
<dt>Audience</dt><dd>{{.Audience}}</dd>
<dt>Dashboard</dt><dd>{{.DashboardID}}</dd>
<dt>Owner</dt><dd>{{.OwnerType}}: {{.OwnerID}}</dd>
<dt>Expires</dt><dd>{{.ExpiresAt}}</dd>
<dt>Service credential received</dt><dd>{{.ServiceCredential}}</dd>
</dl>
</body>
</html>`))

func federationDemoHandler(cfg FederationConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, err := cfg.signer.verify(r.Header.Get("X-OrgPulse-Delegation"))
		if err != nil {
			writeError(w, http.StatusUnauthorized, "valid federation delegation required")
			return
		}
		if !federationAudienceKnown(cfg, claims.Audience) {
			writeError(w, http.StatusForbidden, "unknown federation audience")
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if err := federationDemoTemplate.Execute(w, struct {
			federationDelegation
			ExpiresAt         string
			ServiceCredential bool
		}{
			federationDelegation: claims,
			ExpiresAt:            time.Unix(claims.ExpiresAt, 0).UTC().Format(time.RFC3339),
			ServiceCredential:    strings.HasPrefix(r.Header.Get("Authorization"), "Bearer "),
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to render federation demo")
		}
	}
}

func federationAudienceKnown(cfg FederationConfig, audience string) bool {
	for _, target := range cfg.Targets {
		if target.Audience == audience {
			return true
		}
	}
	return false
}

type federatedDashboardConfig struct {
	TargetID string  `json:"target_id"`
	View     *string `json:"view,omitempty"`
}

const federationTargetRequired = "federated dashboard config.target_id is required"
const federationViewInvalid = "federated dashboard config.view must be a non-empty string when set"

func federationProxyHandler(store database.ConfigStore, cfg FederationConfig) http.HandlerFunc {
	client := &http.Client{
		Timeout:   30 * time.Second,
		Transport: netguard.Transport(cfg.allowPrivate, false),
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	tokens, tokenStoreOK := store.(database.WorkflowTokenStore)

	return func(w http.ResponseWriter, r *http.Request) {
		if !tokenStoreOK {
			writeError(w, http.StatusServiceUnavailable, "federation token store is unavailable")
			return
		}
		dashboardID, err := pathInt64(r, "id")
		if err != nil || dashboardID < 1 {
			writeError(w, http.StatusBadRequest, "invalid dashboard id")
			return
		}
		dashboard, err := store.GetDashboardRow(r.Context(), dashboardID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "database error")
			return
		}
		if dashboard == nil || dashboard.Type != "federated" {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if !visible(w, r, func(g authz.Grant) bool {
			return canReadOwner(g, dashboard.OwnerType, dashboard.OwnerID)
		}) {
			return
		}
		var dashboardCfg federatedDashboardConfig
		if err := json.Unmarshal(dashboard.Config, &dashboardCfg); err != nil {
			writeError(w, http.StatusInternalServerError, "invalid federated dashboard configuration")
			return
		}
		target, ok := cfg.Targets[dashboardCfg.TargetID]
		if !ok {
			writeError(w, http.StatusBadGateway, "federation target is unavailable")
			return
		}
		serviceToken, err := tokens.ResolveWorkflowToken(r.Context(), target.TokenKey)
		if err != nil {
			writeError(w, http.StatusBadGateway, "federation credential is unavailable")
			return
		}
		identity, _ := identityFromContext(r.Context())
		frame, err := cfg.signer.verify(r.PathValue("token"))
		if err != nil || frame.Audience != "orgpulse-federation-gateway" || frame.GatewayID != dashboardID || frame.Subject != federationSubject(identity) {
			writeError(w, http.StatusForbidden, "invalid federation frame")
			return
		}
		resourcePath, escapedResourcePath, err := federationResourcePath(r, dashboardID, r.PathValue("token"))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid federation resource path")
			return
		}
		view := federationConfiguredView(dashboardCfg)
		delegation, err := cfg.signer.sign(identity, dashboard, target, view)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create federation delegation")
			return
		}
		upstream, err := federationUpstreamURL(target.UpstreamURL, resourcePath, escapedResourcePath, federationQueryForView(r.URL.RawQuery, resourcePath, view))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid federation resource path")
			return
		}
		upstreamRequest, err := http.NewRequestWithContext(r.Context(), r.Method, upstream.String(), r.Body)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create federation request")
			return
		}
		upstreamRequest.ContentLength = r.ContentLength
		copyFederationRequestHeaders(upstreamRequest.Header, r.Header)
		upstreamRequest.Header.Set("Authorization", "Bearer "+serviceToken)
		upstreamRequest.Header.Set("X-OrgPulse-Delegation", delegation)
		response, err := client.Do(upstreamRequest)
		if err != nil {
			writeError(w, http.StatusBadGateway, "federation service is unavailable")
			return
		}
		defer response.Body.Close()
		if response.ContentLength > maxUpstreamBody {
			writeError(w, http.StatusBadGateway, "federation response is too large")
			return
		}
		body, err := io.ReadAll(io.LimitReader(response.Body, maxUpstreamBody+1))
		if err != nil || len(body) > maxUpstreamBody {
			writeError(w, http.StatusBadGateway, "federation response is too large")
			return
		}
		if redirect := response.Header.Get("Location"); redirect != "" {
			location, err := federationRedirect(target.UpstreamURL, upstream, redirect, cfg.gatewayPath, dashboardID, r.PathValue("token"))
			if err != nil {
				writeError(w, http.StatusBadGateway, "federation service redirected outside its target")
				return
			}
			response.Header.Set("Location", location)
		}
		copyFederationResponseHeaders(w.Header(), response.Header)
		w.Header().Set("Cache-Control", "private, no-store")
		w.WriteHeader(response.StatusCode)
		_, _ = w.Write(body)
	}
}

func federationResourcePath(r *http.Request, dashboardID int64, token string) (string, string, error) {
	prefix := "/f/" + strconv.FormatInt(dashboardID, 10) + "/" + token + "/"
	escapedPath := r.URL.EscapedPath()
	if !strings.HasPrefix(escapedPath, prefix) {
		return "", "", errors.New("unexpected federation path")
	}
	escapedResourcePath := strings.TrimPrefix(escapedPath, prefix)
	resourcePath, err := url.PathUnescape(escapedResourcePath)
	if err != nil || strings.Contains(resourcePath, "..") {
		return "", "", errors.New("parent path is not allowed")
	}
	return resourcePath, escapedResourcePath, nil
}

func federationConfiguredView(config federatedDashboardConfig) string {
	if config.View == nil {
		return ""
	}
	return strings.TrimSpace(*config.View)
}

func federationQueryForView(rawQuery, resourcePath, view string) string {
	parts := make([]string, 0)
	if rawQuery != "" {
		for _, part := range strings.Split(rawQuery, "&") {
			key, _, _ := strings.Cut(part, "=")
			decodedKey, err := url.QueryUnescape(key)
			if err == nil && decodedKey == "federation_view" {
				continue
			}
			parts = append(parts, part)
		}
	}
	if resourcePath == "" && view != "" {
		parts = append(parts, "federation_view="+url.QueryEscape(view))
	}
	return strings.Join(parts, "&")
}

func redactFederationPath(path string) string {
	parts := strings.Split(path, "/")
	for i := 1; i+2 < len(parts); i++ {
		if parts[i] == "f" && parts[i+1] != "" && parts[i+2] != "" {
			if _, err := strconv.ParseInt(parts[i+1], 10, 64); err == nil {
				parts[i+2] = "[redacted]"
				return strings.Join(parts, "/")
			}
		}
	}
	return path
}

func federationUpstreamURL(rawBase, resourcePath, escapedResourcePath, rawQuery string) (*url.URL, error) {
	if strings.Contains(resourcePath, "..") {
		return nil, errors.New("parent path is not allowed")
	}
	base, err := url.Parse(rawBase)
	if err != nil {
		return nil, err
	}
	escapedBasePath := strings.TrimRight(base.EscapedPath(), "/")
	base.Path = strings.TrimRight(base.Path, "/") + "/" + strings.TrimLeft(resourcePath, "/")
	base.RawPath = escapedBasePath + "/" + strings.TrimLeft(escapedResourcePath, "/")
	base.RawQuery = rawQuery
	return base, nil
}

func federationRedirect(rawBase string, requestURL *url.URL, rawLocation, gatewayPath string, dashboardID int64, token string) (string, error) {
	base, err := url.Parse(rawBase)
	if err != nil {
		return "", err
	}
	location, err := url.Parse(rawLocation)
	if err != nil {
		return "", err
	}
	resolved := requestURL.ResolveReference(location)
	if !strings.EqualFold(resolved.Scheme, base.Scheme) || !strings.EqualFold(resolved.Host, base.Host) {
		return "", errors.New("unexpected redirect host")
	}
	prefix := strings.TrimRight(base.Path, "/")
	if prefix != "" && !strings.HasPrefix(resolved.Path, prefix+"/") && resolved.Path != prefix {
		return "", errors.New("unexpected redirect path")
	}
	resourcePath := strings.TrimPrefix(resolved.EscapedPath(), strings.TrimRight(base.EscapedPath(), "/"))
	return strings.TrimRight(gatewayPath, "/") + "/f/" + strconv.FormatInt(dashboardID, 10) + "/" + token + "/" + strings.TrimLeft(resourcePath, "/") + federationQuery(resolved.RawQuery), nil
}

func federationQuery(rawQuery string) string {
	if rawQuery == "" {
		return ""
	}
	return "?" + rawQuery
}

func copyFederationRequestHeaders(destination, source http.Header) {
	for _, key := range []string{"Accept", "Accept-Encoding", "Accept-Language", "Content-Type", "If-Modified-Since", "If-None-Match", "Range"} {
		if value := source.Values(key); len(value) > 0 {
			destination[key] = append([]string(nil), value...)
		}
	}
}

func copyFederationResponseHeaders(destination, source http.Header) {
	for key, values := range source {
		switch http.CanonicalHeaderKey(key) {
		case "Content-Length", "Content-Security-Policy", "Service-Worker-Allowed", "Set-Cookie", "X-Frame-Options", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade":
			continue
		}
		destination[key] = append([]string(nil), values...)
	}
}

func (s federationSigner) sign(identity Identity, dashboard *database.DashboardRow, target FederationTarget, view string) (string, error) {
	subject := federationSubject(identity)
	if subject == "" {
		return "", errors.New("authenticated user has no subject")
	}
	jtiBytes := make([]byte, 16)
	if _, err := rand.Read(jtiBytes); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	header, err := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": s.kid})
	if err != nil {
		return "", err
	}
	payload := map[string]any{
		"iss":          "orgpulse",
		"aud":          target.Audience,
		"sub":          subject,
		"username":     identity.Username,
		"email":        identity.Email,
		"dashboard_id": dashboard.DashboardID,
		"owner_type":   dashboard.OwnerType,
		"owner_id":     dashboard.OwnerID,
		"scope":        []string{"dashboard:view"},
		"iat":          now.Unix(),
		"exp":          now.Add(2 * time.Minute).Unix(),
		"jti":          base64.RawURLEncoding.EncodeToString(jtiBytes),
	}
	if view != "" {
		payload["view"] = view
	}
	payloadJSON, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	unsigned := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payloadJSON)
	signature := ed25519.Sign(s.private, []byte(unsigned))
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(signature), nil
}

func (s federationSigner) signFrame(identity Identity, dashboard *database.DashboardRow) (string, error) {
	subject := federationSubject(identity)
	if subject == "" {
		return "", errors.New("authenticated user has no subject")
	}
	jtiBytes := make([]byte, 16)
	if _, err := rand.Read(jtiBytes); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	header, err := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": s.kid})
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(federationDelegation{
		Issuer:    "orgpulse",
		Audience:  "orgpulse-federation-gateway",
		Subject:   subject,
		IssuedAt:  now.Unix(),
		ExpiresAt: now.Add(15 * time.Minute).Unix(),
		TokenID:   base64.RawURLEncoding.EncodeToString(jtiBytes),
		GatewayID: dashboard.AutoID,
	})
	if err != nil {
		return "", err
	}
	unsigned := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(s.private, []byte(unsigned))), nil
}

func federationSubject(identity Identity) string {
	if identity.Email != "" {
		return identity.Email
	}
	return identity.Username
}

func federationFrameTokenHandler(store database.ConfigStore, cfg FederationConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dashboardID, err := pathInt64(r, "id")
		if err != nil || dashboardID < 1 {
			writeError(w, http.StatusBadRequest, "invalid dashboard id")
			return
		}
		dashboard, err := store.GetDashboardRow(r.Context(), dashboardID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "database error")
			return
		}
		if dashboard == nil || dashboard.Type != "federated" {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if !visible(w, r, func(g authz.Grant) bool {
			return canReadOwner(g, dashboard.OwnerType, dashboard.OwnerID)
		}) {
			return
		}
		var dashboardCfg federatedDashboardConfig
		if err := json.Unmarshal(dashboard.Config, &dashboardCfg); err != nil {
			writeError(w, http.StatusInternalServerError, "invalid federated dashboard configuration")
			return
		}
		target, ok := cfg.Targets[dashboardCfg.TargetID]
		if !ok {
			writeError(w, http.StatusServiceUnavailable, "federation target is unavailable")
			return
		}
		tokens, ok := store.(database.WorkflowTokenStore)
		if !ok {
			writeError(w, http.StatusServiceUnavailable, "federation token store is unavailable")
			return
		}
		if _, err := tokens.ResolveWorkflowToken(r.Context(), target.TokenKey); err != nil {
			writeError(w, http.StatusServiceUnavailable, "federation credential is unavailable")
			return
		}
		identity, _ := identityFromContext(r.Context())
		token, err := cfg.signer.signFrame(identity, dashboard)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create federation frame")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]string{"token": token})
	}
}

func federationDashboardConfig(config json.RawMessage) string {
	var parsed federatedDashboardConfig
	if err := json.Unmarshal(config, &parsed); err != nil {
		var raw struct {
			View json.RawMessage `json:"view"`
		}
		if json.Unmarshal(config, &raw) == nil && len(raw.View) > 0 && string(raw.View) != "null" {
			return federationViewInvalid
		}
		return federationTargetRequired
	}
	if strings.TrimSpace(parsed.TargetID) == "" {
		return federationTargetRequired
	}
	if parsed.View != nil && strings.TrimSpace(*parsed.View) == "" {
		return federationViewInvalid
	}
	return ""
}

func federationDashboardDiagrams(diagrams []database.DiagramRow) string {
	if len(diagrams) > 0 {
		return "federated dashboards cannot have diagrams"
	}
	return ""
}
