package authz

import (
	"errors"
	"slices"
	"testing"

	"github.com/go-ldap/ldap/v3"
)

func TestLDAPLookup(t *testing.T) {
	dir, err := NewLDAPDirectory(LDAPConfig{
		BindDN: "uid=svc,cn=users,cn=accounts,dc=example,dc=com", BindPassword: "test",
		BaseDN: "dc=example,dc=com", SRVDomain: "example.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	user := ldap.NewEntry("uid=alice,"+dir.usersBase, map[string][]string{"memberof": {
		"CN=team-group,CN=Groups,CN=Accounts,DC=Example,DC=Com",
		`cn=team\,two,cn=groups,cn=accounts,dc=example,dc=com`,
		"cn=outside,cn=groups,dc=example,dc=com",
		"cn=other,cn=parent,cn=groups,cn=accounts,dc=example,dc=com",
	}})
	keys := []string{"alice*", "alice@example.com", "other"}
	var filters []string
	groups, err := dir.lookup(func(req *ldap.SearchRequest) (*ldap.SearchResult, error) {
		if req.BaseDN != "cn=users,cn=accounts,dc=example,dc=com" || req.Scope != ldap.ScopeSingleLevel ||
			!slices.Equal(req.Attributes, []string{"memberOf"}) {
			t.Fatalf("unexpected LDAP request: %+v", req)
		}
		filters = append(filters, req.Filter)
		if req.Filter == "(mail=alice@example.com)" {
			return &ldap.SearchResult{Entries: []*ldap.Entry{user}}, nil
		}
		return &ldap.SearchResult{}, nil
	}, keys)
	if err != nil || !slices.Equal(groups, []string{"team-group", "team,two"}) {
		t.Fatalf("groups = %v, err = %v", groups, err)
	}
	if !slices.Equal(filters, []string{`(uid=alice\2a)`, "(mail=alice@example.com)"}) {
		t.Fatalf("unexpected filters: %v", filters)
	}

	for _, result := range []*ldap.SearchResult{
		{Entries: []*ldap.Entry{user, user}},
		{Entries: []*ldap.Entry{user}, Referrals: []string{"ldap://other.example.com"}},
	} {
		groups, err := dir.lookup(func(*ldap.SearchRequest) (*ldap.SearchResult, error) { return result, nil }, keys)
		if groups != nil || !errors.Is(err, errAmbiguousLDAPUser) {
			t.Fatalf("ambiguous result granted groups %v, err = %v", groups, err)
		}
	}
}
