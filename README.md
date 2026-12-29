# Household budget MCP

This fork replaces the upstream CLI, SSE, stdio, prompts, resources and write flags. Only the four tools below ship in the MCP image. Upstream modules and tests remain for reference and reuse. The upstream registry manifest and publishing workflow have been removed; this fork has its own opt-in GHCR workflow. Legacy docs and e2e scripts describe the old interface and should not be used for deployment.

## Reports

Pass `{"month":"2025-02"}` to monthly tools. Pass `{"start":"2025-01","end":"2025-03"}` to category_trends. Ranges are inclusive, at most 12 contiguous months. No filters or extra arguments.

| Tool | Result |
| --- | --- |
| monthly_summary | Income, expenses, net and savings rate (net / positive income, otherwise null) |
| monthly_spending | Net spending by public category and group |
| monthly_budget | Category budgeted, spent and remaining (budgeted minus spent, excluding rollover) |
| category_trends | Monthly series for all included expense categories |

All amounts are signed integer cents (1234 USD cents means $12.34). Use a two-decimal currency. Each successful response includes currency, unit, UTC refreshedAt and reporting months. Months are eligible seven full UTC days after closing. The exporter retains up to 12 released months. Each month is computed once. Late corrections stay in Actual and never modify a previously released total. refreshedAt means the latest successful exporter check. Totals cover **only allowlisted, visible categories**. Unclassified activity, off-budget accounts, opening balances and linked transfers are omitted. Income follows Actual's income groups. Refunds reduce expense totals and can produce negative spending. Split legs replace parents.

Income and category spending with one or two distinct nonzero parent contributions are suppressed together with dependent sums and rates (null). This includes two-paycheck months. Split contributions are netted per parent before counting. Budget allocations remain visible. Missing months return unavailable. After 24 hours the service returns stale metadata without amounts. Missing, malformed or future-dated files produce a generic tool error. Check refreshedAt and status before using results.

## Container releases

The [GHCR and Komodo deployment guide](docs/ghcr-komodo.md) covers publishing and installing the two separate images. The existing source-build instructions below remain available for development. Use the image-based Compose file for registry deployments; do not mix versions of the exporter and reader.

The [operations and recovery runbook](docs/operations-runbook.md) documents TLS, OAuth, encrypted budgets, separate test and production deployments, scheduled refreshes, cutover, backup and rollback.

## Private deployment after review

1. Copy compose.example.yaml to compose.yaml outside version control in this checkout. Create private/snapshot and private/socket owned by UID/GID 1000 with mode 0700 and 0770 respectively. Keep private/ out of backups, logs and build contexts. Grant the TLS proxy group access only to the socket directory. Use a dedicated host identity or adjust both containers and directories together.
2. Provide an isolated internal Docker network named actual-export-internal with only the exporter and a dedicated HTTPS gateway restricted to Actual. Include actual-gateway.nginx.conf in an isolated Nginx TLS virtual host, define the actual_backend upstream and replace both example hostnames with the upstream certificate name. Use a dedicated origin without a path prefix. Allow no other locations, redirects, access logs or routes to Actual. The SDK requires the sync endpoint, which may permit writes. Verify all bank provider paths are denied even for budget-specific credentials. Configure DNS, valid TLS and firewall rules denying other destinations. Set ACTUAL_SERVER_URL, ACTUAL_BUDGET_SYNC_ID and CURRENCY on the exporter. No service publishes a port.
3. Provision a dedicated Actual API key restricted to this one budget, without bank sync or admin permissions. Prefer read-only permissions. Verify restrictions at issuance and test against a disposable budget first. Before SDK initialization, the exporter requires API-key authentication and exactly one visible, active budget matching the sync ID. The SDK receives the key via sessionToken. Actual 26.12 does not expose global bank-sync grant status in validation. Leave that permission disabled at issuance and enforce the gateway allowlist independently. If the server cannot enforce those restrictions or accept keys through this API, stop. Do not substitute a user session or password. Mount private/key as a UID 1000 readable secret (0400), optionally provisioned by 1Password. For encrypted budgets set ENCRYPTED to "true" and add an exporter-only Compose secret named encryption mounted at /run/secrets/encryption with the budget passphrase.
4. Create private/policy/categories.json on the exporter side. Map Actual category IDs to unique safe public labels. Include income categories too. Omit sensitive IDs entirely. Never put personal information or identifiers in aliases. Example with fictitious keys

```json
{
  "example-food": { "category": "Groceries", "group": "Living" },
  "example-income": { "category": "Earnings", "group": "Income" }
}
```

5. Set the policy checksum in the Compose environment before starting either component. Run `export POLICY_SHA256=$(shasum -a 256 private/policy/categories.json | cut -d ' ' -f 1)`. The reader rejects mismatched reports. The exporter removes the report if it detects a missing or changed policy at refresh. For immediate revocation stop the reader first, update the policy and digest, then recreate both containers. Any byte change retires prior history. Reports resume with the next newly eligible month. Never delete or roll back history.json, run concurrent exporters, or reuse a snapshot directory for a different budget. Losing this file can defeat the freeze. Keep a protected copy of the watermark. This version rejects unversioned reports.
6. Configure an OAuth authorization server supporting discovery, authorization code with PKCE S256, resource indicators, and a registered ChatGPT client with its exact callback URI. Use TinyAuth directly only if it meets these requirements, otherwise federate it through a compatible authorization server. Browser forward-auth cookies and ID tokens are insufficient. Set ISSUER exactly, SUBJECT to the authorized household user's stable sub, and RESOURCE to the canonical HTTPS URL ending in /mcp. Issue RS256 tokens with a lifetime of at most 900 seconds. Require access tokens with typ at+jwt, matching iss, sub and aud, iat, exp and space-delimited scope budget.read. Install only trusted public signing keys in private/jwks.json as a JWKS. Stage new keys before rotation, recreate MCP after file changes and remove retired keys promptly. Offline verification cannot see revocation before expiry.
7. Run `docker compose build` then `docker compose up -d` only after review. The exporter runs immediately and sleeps six hours between attempts. It downloads into tmpfs, validates and atomically replaces report.json. A network failure preserves the last release. A crash between checkpoint and publication can skip a month to prevent releasing it twice. Monitor snapshot age and generic failure messages.
8. Route /mcp and /.well-known/oauth-protected-resource (including its /mcp suffix) through the TLS proxy to the Unix socket mcp.sock. Preserve Authorization, WWW-Authenticate and Accept. Disable caching and request/response logging, rate limit and enforce the canonical host. Omit Origin for server clients or use the resource origin. Discovery alone is public. Verify anonymous POST returns 401 with resource_metadata and a scoped client lists exactly four tools before connecting ChatGPT.

## Threat model and maintenance

Treat the exporter, its dependencies, operator, host and authorization server as trusted. The exporter sees decrypted records and may inherit write authority if Actual grants it. The MCP container has no network interface beyond loopback, Actual client, credentials or ledger mounts. It reads only the sanitized snapshot and public verification keys. A compromised reader or authorized AI can still disclose the entire snapshot. Lost or rolled-back release history, small groups, known purchases and alias choices can reveal personal facts. Suppression is not differential privacy. Avoid sensitive labels, restrict client retention, protect bearer tokens and revoke access if compromised.

Verify cgroup memory and swap limits on the host. The example sets equal memory and memory-plus-swap limits. Disable swap or use encrypted swap on hosts that cannot enforce them. The exporter worker runs with standard streams discarded, including SDK diagnostics.

Use npm ci, npm run build, npm run quality and npm test with synthetic data. For upgrades pin exact package and Node image versions, regenerate and review the lockfile, rebuild both targets, retest a disposable budget including key restrictions, check network and mount isolation and repeat OAuth discovery and denial tests before promotion. Never use production data for tests.
