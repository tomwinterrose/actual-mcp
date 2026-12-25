# Household budget MCP

This fork replaces the upstream CLI, SSE, stdio, prompts, resources and write flags. Only the four tools below ship in the MCP image. Upstream modules and tests remain for reference and reuse. Legacy registry metadata, docs and e2e scripts describe the upstream interface and should not be used for deployment.

## Reports

Pass `{"month":"2025-02"}` to monthly tools. Pass `{"start":"2025-01","end":"2025-03"}` to category_trends. Ranges are inclusive, at most 12 contiguous months. No filters or extra arguments.

| Tool | Result |
| --- | --- |
| monthly_summary | Income, expenses, net and savings rate (net / positive income, otherwise null) |
| monthly_spending | Net spending by public category and group |
| monthly_budget | Category budgeted, spent and remaining (budgeted minus spent, excluding rollover) |
| category_trends | Monthly series for all included expense categories |

All amounts are signed integer cents (1234 USD cents means $12.34). Use a two-decimal currency. Each successful response includes currency, unit, UTC refreshedAt and reporting months. Only completed UTC months are exported. The exporter uses the latest 12 available months. Totals cover **only allowlisted, visible categories**. Unclassified activity, off-budget accounts, opening balances and linked transfers are omitted. Income follows Actual's income groups. Refunds reduce expense totals and can produce negative spending. Split legs replace parents.

A single contributing purchase in a category or single income event is suppressed together with dependent sums and rates (null). Budget allocations remain visible. Missing months return unavailable. After 24 hours the service returns stale metadata without amounts. Missing, malformed or future-dated files produce a generic tool error. Check refreshedAt and status before using results.

## Private deployment after review

1. Copy compose.example.yaml to compose.yaml outside version control in this checkout. Create private/snapshot and private/socket owned by UID/GID 1000 with mode 0700 and 0770 respectively. Keep private/ out of backups, logs and build contexts. Grant the TLS proxy group access only to the socket directory. Use a dedicated host identity or adjust both containers and directories together.
2. Provide an isolated internal Docker network named actual-export-internal with only the exporter and an HTTPS gateway restricted to Actual. Configure DNS, valid TLS and firewall rules denying other destinations. Set ACTUAL_SERVER_URL, ACTUAL_BUDGET_SYNC_ID and CURRENCY on the exporter. No service publishes a port.
3. Provision a dedicated Actual API key restricted to this one budget, without bank sync or admin permissions. Prefer read-only permissions. Verify restrictions at issuance and test against a disposable budget first. The pinned SDK passes the key as sessionToken. It cannot prove the server's grant restrictions. If the server cannot enforce those restrictions or accept keys through this API, stop. Do not substitute a user session or password. Mount private/key as a UID 1000 readable secret (0400), optionally provisioned by 1Password. For encrypted budgets set ENCRYPTED to "true" and add an exporter-only Compose secret named encryption mounted at /run/secrets/encryption with the budget passphrase.
4. Create private/categories.json on the exporter side. Map Actual category IDs to unique safe public labels. Include income categories too. Omit sensitive IDs entirely. Never put personal information or identifiers in aliases. Example with fictitious keys

```json
{
  "example-food": { "category": "Groceries", "group": "Living" },
  "example-income": { "category": "Earnings", "group": "Income" }
}
```

5. Configure an OAuth authorization server supporting discovery, authorization code with PKCE S256, resource indicators, and a registered ChatGPT client with its exact callback URI. Use TinyAuth directly only if it meets these requirements, otherwise federate it through a compatible authorization server. Browser forward-auth cookies and ID tokens are insufficient. Set ISSUER exactly, SUBJECT to the authorized household user's stable sub, and RESOURCE to the canonical HTTPS URL ending in /mcp. Issue short-lived RS256 access tokens with typ at+jwt, matching iss, sub and aud, iat, exp and space-delimited scope budget.read. Install only trusted public signing keys in private/jwks.json as a JWKS. Stage new keys before rotation, recreate MCP after file changes and remove retired keys promptly. Offline verification cannot see revocation before expiry.
6. Run `docker compose build` then `docker compose up -d` only after review. The exporter runs immediately and sleeps six hours between attempts. It downloads into tmpfs, validates and atomically replaces report.json. A failed refresh leaves the previous file intact. Monitor snapshot age and generic failure messages. Stop MCP and remove old snapshots before tightening exclusions, then verify a successful refresh before restarting it.
7. Route /mcp and /.well-known/oauth-protected-resource (including its /mcp suffix) through the TLS proxy to the Unix socket mcp.sock. Preserve Authorization, WWW-Authenticate and Accept. Disable caching and request/response logging, rate limit and enforce the canonical host. Omit Origin for server clients or use the resource origin. Discovery alone is public. Verify anonymous POST returns 401 with resource_metadata and a scoped client lists exactly four tools before connecting ChatGPT.

## Threat model and maintenance

Treat the exporter, its dependencies, operator, host and authorization server as trusted. The exporter sees decrypted records and may inherit write authority if Actual grants it. The MCP container has no network interface beyond loopback, Actual client, credentials or ledger mounts. It reads only the sanitized snapshot and public verification keys. A compromised reader or authorized AI can still disclose the entire snapshot. Repeated comparisons after historical corrections, small groups, known purchases and alias choices can reveal personal facts. Suppression is not differential privacy. Avoid sensitive labels, restrict client retention, protect bearer tokens and revoke access if compromised.

Use npm ci, npm run build, npm run quality and npm test with synthetic data. For upgrades pin exact package and Node image versions, regenerate and review the lockfile, rebuild both targets, retest a disposable budget including key restrictions, check network and mount isolation and repeat OAuth discovery and denial tests before promotion. Never use production data for tests.
