# ADR: Tenant access from Rover groups

## Status

Accepted (2026-10-27)

## Context

SSO (`X-Forwarded-User` / `X-Forwarded-Email`) proves who the caller is. It does not say which organization, product, or team they may see. Each org, product, and team already stores a Rover group in `auth_group`. The onboarding wizards collect that value. Until this change, the assembled config endpoints and the live workflow routes returned data for every team.

The initial deployment used a membership file exported from Rover. IPA LDAP now supplies live memberships.

## Decision

The `Directory` looks up the forwarded username (IPA `uid`), exact email (`mail`), or the email local part (`uid`) allowed by `AUTH_EMAIL_DOMAINS`, in that order. It uses the first unique account found and reads the group names from its `memberOf` DNs under `cn=groups,cn=accounts` in the configured IPA tree.

Lookups use a service-account bind over verified TLS. By default IPA replicas are discovered through DNS SRV; operators can configure a list of servers instead. Each grant resolution uses a bounded lookup without caching memberships. See [local testing and configuration](../../README.md#testing-live-rover-authorization-with-ipa).

Matching is case-insensitive. Use the group's IPA LDAP common name (`cn`) in `auth_group` and `OPERATOR_ROVER_GROUPS`. The common name can differ from the name displayed in Rover or used in a CSV export. A blank `auth_group` matches nobody. An unknown or ambiguous user or a failed LDAP lookup receives no directory-based grants.

- A team group sees that team. Parent org and product names stay visible so the person can navigate. Sibling teams and product or org aggregate dashboards stay hidden.
- A product group sees that product and every team in it, including the product aggregate.
- An org group sees that org and everything under it.
- Grants union. Where they overlap, the wider level wins.
- `OPERATOR_ROVER_GROUPS` sees every configured org and can change Rover groups there. Operators are not platform admins.
- `ADMIN_USERS`, `DEV_ADMIN_OVERRIDE`, and `is_admin` API keys remain a full bypass.
- A non-admin API key is tenant-scoped only when `scoped_user` is set. Otherwise it sees no tenant data.
- `AUTH_TEST_GROUPS` supplies extra groups for `AUTH_TEST_MODE` so local development can work offline.

Contact email remains the owner of subscriptions and alerts. It does not grant visibility. Deletes of orgs, products, and teams stay admin-only.

Live workflow routes authenticate and reject a metric body unless every repository and work-item project belongs to a granted team.

## Consequences

Membership changes take effect when the IPA replica used for the next lookup reflects them. An IPA outage temporarily removes directory-based access; platform administrator access remains available.
