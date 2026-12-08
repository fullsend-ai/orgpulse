# Dashboard Federation

**Status:** Implemented

Dashboard federation lets OrgPulse display a complete remote HTML dashboard. It
does not federate individual diagrams or metrics.

![Dashboard federation interaction overview](dashboard-federation-interaction-sequence.svg)

## Design

A federated dashboard is a normal OrgPulse dashboard whose target URL, audience,
optional view, and bearer token are configured by an administrator under
**Admin → Federated Dashboards**. The bearer token is stored server-side in the
dashboard-owned credential store and is never returned to the browser or API
client.
Deployment administrators configure only the federation gateway URL, UI origin,
signing key, and private-network policy.

Federated dashboards can optionally specify one or more authorization groups.
When groups are configured, only their members, operators, and administrators
can see the dashboard in the sidebar or access it through the gateway.

It can also set an optional, non-empty target-specific `view` identifier. The
gateway treats this dashboard configuration as authoritative: it ignores any
browser-supplied `federation_view` value and signs the configured view into the
delegation token.

The same OrgPulse backend serves two browser origins:

```text
https://dashboard.example.com/              OrgPulse UI
https://federation.dashboard.example.com/federation/   federation gateway
```

Both origins may route to the same Service, but must use separate, host-only
browser sessions. Remote content must never run on the OrgPulse UI origin.

Phase 1 supports mutually trusted federation targets on one gateway origin.
Before independently trusted targets are enabled, each target must receive its
own gateway origin, Route, and OAuth callback.

## Federation host constraints

### A. Framing policy blocks the federation iframe

The standard OrgPulse UI policy uses `Content-Security-Policy:
frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`. A federation
hostname is a different browser origin from the UI hostname, so that policy
would block the iframe.

The federation host must instead return a CSP that permits only the configured
UI origin as a frame ancestor, for example
`frame-ancestors https://dashboard.example.com`, and must omit
`X-Frame-Options`. The UI host must retain its existing framing policy. This
requires host-aware response headers in OrgPulse; adding a second Route alone
does not change the behavior.

### B. Iframe authentication is not safe without a federation session

Skipping oauth-proxy is unsafe: `authenticateRequest` treats
`X-Forwarded-User` and `X-Forwarded-Email` as trusted identity
(`internal/server/identity.go`). If oauth-proxy skips `/f/`, a browser could
supply those headers unless the gateway rejects them.

Federation uses a top-level login/bootstrap on the federation host before
rendering the iframe. oauth-proxy therefore authenticates every `/f/` request
and continues to be the only source of forwarded identity. Whether an existing
SSO session completes silently is a deployment and browser compatibility test;
it is not guaranteed by the application.

## Request flow

1. The UI redirects the browser to the federation host's top-level bootstrap
   endpoint. oauth-proxy establishes that host's session before the endpoint
   redirects to the UI.
2. The UI requests a short-lived iframe token bound to the selected dashboard.
3. The UI embeds the gateway with that token; the gateway authorizes the user
   and proxies the
   remote dashboard page and all of its resources.
4. For each upstream request, the gateway sends a server-side service
   credential and a short-lived signed delegation token for the current user.
5. The remote system validates the token against OrgPulse's published signing
   keys and authorizes the request.

The delegation token is audience-restricted to the target and includes a stable
user subject, the federated dashboard ID, its owner scope, issue and expiry
times, a unique token ID, and the configured view when set. Email and display
name are optional claims. The gateway does not forward OrgPulse cookies, API
keys, or raw forwarded-identity headers. Remote services validate the token
with the gateway's public key set at `/federation/.well-known/jwks.json`.

## Remote contract

Federated applications must support a path prefix and emit relative URLs. The
gateway maps every request below the iframe path to the configured upstream:

```text
/federation/f/<dashboard-id>/<frame-token>/                 remote HTML
/federation/f/<dashboard-id>/<frame-token>/assets/app.js    JavaScript and CSS
/federation/f/<dashboard-id>/<frame-token>/api/data         follow-up API calls
```

When a dashboard configures `view`, the initial remote HTML request receives
`federation_view=<url-encoded-view>`. The gateway replaces any browser-supplied
value with the configured one. Follow-up resource and API requests do not
receive this parameter, so targets must persist the initial selection in their
client state. Targets without view support must ignore the parameter.

Redirects remain inside the gateway. Streaming and WebSockets are optional
target capabilities. The first release does not support arbitrary third-party
assets or generic HTML/JavaScript URL rewriting.

## Security requirements

- Federation targets use SSRF-safe URL and redirect checks.
- Upstream credentials remain server-side; configure `CONFIG_ENCRYPTION_KEY` to
  encrypt them at rest.
- The gateway enforces dashboard authorization on every request.
- Tokens are signed, short lived, target-audience restricted, and never logged.
- Each iframe receives a short-lived token scoped to its dashboard, so a target
  cannot request another dashboard's gateway path.
- User-specific responses are not shared from cache.
- The federation origin exposes no OrgPulse UI or management APIs.
- Remote services must validate the delegation token's signature, issuer,
  audience, expiry, and `scope`. They must reject
  `orgpulse-federation-gateway` frame tokens.

## First release

Support HTML, CSS, JavaScript, images, fonts, relative API calls, and
same-target redirects for registered, path-prefix-aware applications. Add
streaming, WebSockets, and explicit third-party-origin support only when a
federated dashboard requires them.

## Staging demo

Set `FEDERATION_DEMO_ENABLED=true` to expose `/federation-demo` on the UI host.
It validates a delegated JWT and displays safe claim metadata without exposing
the JWT or service credential. Configure a target with audience
`federation-demo` and
`upstream_url: "http://127.0.0.1:9090/federation-demo"` so the gateway reaches
the application directly inside its pod rather than through oauth-proxy.
