package authz

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-ldap/ldap/v3"
)

const (
	ldapLookupTimeout  = 5 * time.Second
	ldapReplicaTimeout = 2 * time.Second
)

var errAmbiguousLDAPUser = errors.New("IPA LDAP user search returned referrals or multiple matches")

type LDAPConfig struct {
	BindDN       string
	BindPassword string
	BaseDN       string
	SRVDomain    string
	URLs         []string
	CABundlePath string
}

type LDAPDirectory struct {
	cfg       LDAPConfig
	usersBase string
	groupsDN  *ldap.DN
	tlsConfig *tls.Config
	endpoints []ldapEndpoint
}

type ldapEndpoint struct {
	host     string
	port     string
	startTLS bool
}

func NewLDAPDirectory(cfg LDAPConfig) (*LDAPDirectory, error) {
	bindDN, err := ldap.ParseDN(cfg.BindDN)
	if err != nil || len(bindDN.RDNs) == 0 || cfg.BindPassword == "" {
		return nil, errors.New("ROVER_LDAP_BIND_DN and ROVER_LDAP_BIND_PASSWORD are required; use a full bind DN")
	}
	base, err := ldap.ParseDN(cfg.BaseDN)
	if err != nil || len(base.RDNs) == 0 {
		return nil, errors.New("ROVER_LDAP_BASE_DN must be a valid IPA base DN")
	}
	groupsDN, err := ldap.ParseDN("cn=groups,cn=accounts," + base.String())
	if err != nil {
		return nil, fmt.Errorf("construct IPA groups DN: %w", err)
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if cfg.CABundlePath != "" {
		roots, err := x509.SystemCertPool()
		if err != nil {
			return nil, fmt.Errorf("load system CA certificates: %w", err)
		}
		pem, err := os.ReadFile(cfg.CABundlePath)
		if err != nil {
			return nil, fmt.Errorf("read ROVER_LDAP_CA_BUNDLE_PATH: %w", err)
		}
		if !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("ROVER_LDAP_CA_BUNDLE_PATH contains no valid PEM certificates")
		}
		tlsConfig.RootCAs = roots
	}
	var endpoints []ldapEndpoint
	for _, address := range cfg.URLs {
		u, err := url.Parse(address)
		if err != nil || (u.Scheme != "ldap" && u.Scheme != "ldaps") || u.Hostname() == "" ||
			u.User != nil || (u.Path != "" && u.Path != "/") || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
			return nil, errors.New("ROVER_LDAP_URLS must contain ldap:// or ldaps:// server URLs without credentials or search parameters")
		}
		startTLS := u.Scheme == "ldap"
		port := u.Port()
		switch {
		case port == "" && startTLS:
			port = "389"
		case port == "":
			port = "636"
		}
		if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
			return nil, errors.New("ROVER_LDAP_URLS contains an invalid port")
		}
		endpoints = append(endpoints, ldapEndpoint{host: u.Hostname(), port: port, startTLS: startTLS})
	}
	if len(endpoints) == 0 && cfg.SRVDomain == "" {
		return nil, errors.New("ROVER_LDAP_SRV_DOMAIN or ROVER_LDAP_URLS is required")
	}
	return &LDAPDirectory{
		cfg: cfg, usersBase: "cn=users,cn=accounts," + base.String(),
		groupsDN: groupsDN, tlsConfig: tlsConfig, endpoints: endpoints,
	}, nil
}

func (d *LDAPDirectory) discover(ctx context.Context) ([]ldapEndpoint, error) {
	if len(d.endpoints) > 0 {
		return d.endpoints, nil
	}
	// LookupSRV orders records by priority and weight.
	_, records, err := net.DefaultResolver.LookupSRV(ctx, "ldap", "tcp", d.cfg.SRVDomain)
	if err != nil {
		return nil, fmt.Errorf("discover IPA replicas: %w", err)
	}
	var endpoints []ldapEndpoint
	for _, record := range records {
		host := strings.TrimSuffix(record.Target, ".")
		if host != "" && record.Port != 0 {
			endpoints = append(endpoints, ldapEndpoint{host: host, port: strconv.Itoa(int(record.Port)), startTLS: true})
		}
	}
	if len(endpoints) == 0 {
		return nil, errors.New("IPA LDAP SRV lookup returned no usable replicas")
	}
	return endpoints, nil
}

func (d *LDAPDirectory) Groups(ctx context.Context, keys ...string) ([]string, error) {
	if len(keys) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, ldapLookupTimeout)
	defer cancel()
	endpoints, err := d.discover(ctx)
	if err != nil {
		return nil, err
	}
	var lastErr error
	for _, endpoint := range endpoints {
		attempt, cancel := context.WithTimeout(ctx, ldapReplicaTimeout)
		groups, queryErr := d.queryReplica(attempt, endpoint, keys)
		cancel()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if queryErr == nil {
			return groups, nil
		}
		if errors.Is(queryErr, errAmbiguousLDAPUser) || ldap.IsErrorWithCode(queryErr, ldap.LDAPResultInvalidCredentials) {
			return nil, queryErr
		}
		lastErr = queryErr
	}
	return nil, fmt.Errorf("IPA LDAP replicas exhausted: %w", lastErr)
}

func (d *LDAPDirectory) queryReplica(ctx context.Context, endpoint ldapEndpoint, keys []string) ([]string, error) {
	raw, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(endpoint.host, endpoint.port))
	if err != nil {
		return nil, fmt.Errorf("connect to replica: %w", err)
	}
	defer raw.Close()
	stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
	defer stop()

	config := d.tlsConfig.Clone()
	config.ServerName = endpoint.host
	transport := raw
	if !endpoint.startTLS {
		secure := tls.Client(raw, config)
		if err := secure.HandshakeContext(ctx); err != nil {
			return nil, fmt.Errorf("verify LDAPS connection: %w", err)
		}
		transport = secure
	}
	conn := ldap.NewConn(transport, !endpoint.startTLS)
	conn.Start()
	defer conn.Close()
	if endpoint.startTLS {
		if err := conn.StartTLS(config); err != nil {
			return nil, ldapOperationError("negotiate LDAP StartTLS", err)
		}
	}
	if err := conn.Bind(d.cfg.BindDN, d.cfg.BindPassword); err != nil {
		return nil, ldapOperationError("bind IPA service account", err)
	}
	return d.lookup(conn.Search, keys)
}

func (d *LDAPDirectory) lookup(search func(*ldap.SearchRequest) (*ldap.SearchResult, error), keys []string) ([]string, error) {
	for _, key := range keys {
		attr := "uid"
		if strings.Contains(key, "@") {
			attr = "mail"
		}
		result, err := search(ldap.NewSearchRequest(d.usersBase, ldap.ScopeSingleLevel, ldap.NeverDerefAliases, 2, 0, false,
			"("+attr+"="+ldap.EscapeFilter(key)+")", []string{"memberOf"}, nil))
		if err != nil {
			if ldap.IsErrorAnyOf(err, ldap.LDAPResultSizeLimitExceeded, ldap.LDAPResultReferral) {
				return nil, errAmbiguousLDAPUser
			}
			return nil, ldapOperationError("search IPA users", err)
		}
		if len(result.Referrals) != 0 || len(result.Entries) > 1 {
			return nil, errAmbiguousLDAPUser
		}
		if len(result.Entries) == 1 {
			return d.groupNames(result.Entries[0].GetEqualFoldAttributeValues("memberOf")), nil
		}
	}
	return nil, nil
}

func ldapOperationError(operation string, err error) error {
	// LDAP diagnostics can contain account details. Only keep the result code.
	var result *ldap.Error
	if errors.As(err, &result) {
		return ldap.NewError(result.ResultCode, errors.New(operation))
	}
	return errors.New(operation)
}

func (d *LDAPDirectory) groupNames(memberships []string) []string {
	var groups []string
	for _, membership := range memberships {
		dn, err := ldap.ParseDN(membership)
		if err != nil || len(dn.RDNs) != len(d.groupsDN.RDNs)+1 || !d.groupsDN.AncestorOfFold(dn) {
			continue
		}
		attrs := dn.RDNs[0].Attributes
		if len(attrs) == 1 && strings.EqualFold(attrs[0].Type, "cn") {
			groups = append(groups, attrs[0].Value)
		}
	}
	return groups
}
