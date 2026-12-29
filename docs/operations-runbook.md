# Operations runbook: isolated Actual Budget MCP

This runbook supplements the [GHCR/Komodo deployment guide](ghcr-komodo.md) and [privacy contract in the README](../README.md). It records the tested deployment pattern for a synthetic budget followed by an encrypted household budget. All hostnames, account names, IDs and paths below are examples; keep a separate, protected inventory of the actual deployment. Do not commit credentials, budget metadata, approved category mappings, snapshots, OAuth subjects, live Compose environments, private CA keys or database dumps.

## 1. Architecture and trust boundaries

```text
ChatGPT -- HTTPS/OAuth --> public reverse proxy --> HTTPS reader gateway
                                                   |
                                             Unix socket only
                                                   |
                                    isolated MCP reader (network none)
                                                   |
                                        read-only aggregate snapshot
                                                   ^
                                        exporter (isolated network)
                                                   |
                                     TLS restricted export gateway
                                                   |
                                          HTTPS Actual server

ChatGPT OAuth --> HTTPS Logto --> federated household identity provider
                     |
                   TLS PostgreSQL (private)
```

- The exporter processes decrypted financial records, so trust its image, host and operator. The reader has no Actual SDK, credentials, ledger, network or writable snapshot. The proxy has only the socket, not the snapshot.
- The Actual key is budget-specific; bank sync and admin privileges must be disabled. The restricted gateway permits only the SDK's necessary paths. The sync endpoint can carry writes; this is **not** proof that a compromised exporter is incapable of writes. The MCP reader exposes no write or transaction-level tools.
- The public Actual UI, if already in use, is a separate proxy host; never use that unrestricted UI origin as the exporter's server URL.
- TLS is used for TCP hops, with certificate and hostname verification at every upstream. The final local hop is a permission-restricted Unix socket, not TCP TLS. Keep private keys scoped to their respective endpoints. If using a CDN, it is a trusted TLS termination point; require verified HTTPS to the origin (Cloudflare Full (strict), not Flexible).
- The exporter uses a temporary directory under a RAM-backed /tmp. Enforce memory and swap limits, use encrypted swap or disable swap if limits cannot be enforced, and consider host dumps/backups as potential exposures.
- Reports expose only approved, visible categories for eligible closed UTC months. Monthly totals and savings rates are not necessarily whole-budget totals. Small-contributor amounts are suppressed; empty categories may return zero. The suppression scheme is not differential privacy.

## 2. Record the deployment privately

Record the following in a restricted host runbook or password manager (not Git):

| Item | Record |
| --- | --- |
| Images | Version, manifest digest and previous compatible digest for exporter, reader, Actual, Logto, database and gateways |
| Host and orchestration | Compose/Komodo stack names, working directories, Docker network names, internal DNS names and TLS ports |
| Private material | CA and leaf certificate locations, expiry dates, separate test/production key and passphrase references |
| Data policy | Budget Sync IDs, policy file digests, protected release-history locations and current watermark |
| Identity | OAuth issuer, resource URI, exact authorized subject, client ID, secret reference, registered redirect URI, JWKS key IDs |
| Recovery | Encrypted backup locations, restore test date, CA renewal and key rotation steps |

### Image release

Use an approved matching pair; do not deploy mutable latest tags or update the two images independently. The verified v1.15.1 example pair is:

```text
ghcr.io/tomwinterrose/actual-mcp-exporter:v1.15.1@sha256:9f45d1fb766748537ff8bae125331929b6f6ff2990c5572faf01fa0fe569ef42
ghcr.io/tomwinterrose/actual-mcp:v1.15.1@sha256:73739841cbed2234452a77fda862cbaaac67fb146d194c5d54e6af2687eee3db
```

These are reference digests, not a recommendation to remain on old versions indefinitely. Review updates and test on synthetic data before promotion. Pin other deployed images as well. Publish only after review and explicit approval; no budget data or secrets belong in CI.

## 3. TLS and network prerequisites

1. Back up the existing Actual deployment and Compose configuration before changing its TLS settings. Preserve the installed data volume, authentication settings and compatible image version; avoid accidentally pulling a newer mutable tag during a TLS-only change.
2. Create a local CA, store its private key securely offline, and issue distinct leaf certificates for the Actual backend, export gateway, reader gateway, and auth backend. Include their internal DNS names in SANs. Verify each leaf with `openssl verify -CAfile ca.crt -verify_hostname <name> <leaf.crt>`. Mount only the necessary leaf key/cert and CA trust bundle into each service.
3. Configure native Actual HTTPS using the supported configuration for the installed server version: see [Actual TLS](https://actualbudget.org/docs/config/https/) and [config reference](https://actualbudget.org/docs/config/). In the tested installation the `ACTUAL_HTTPS_KEY` and `ACTUAL_HTTPS_CERT` settings were certificate file paths; mount those files read-only and add `NODE_EXTRA_CA_CERTS` so the native health check trusts the CA. Include the health-check hostname in SANs. Verify `/health` returns `{"status":"UP"}` over verified TLS locally. Preserve any pre-existing Actual OpenID configuration.
4. If using a host-network Nginx Proxy Manager (NPM) for the normal Actual UI, update its upstream scheme from **http to https** when enabling native backend TLS. Set `proxy_ssl_server_name on`, `proxy_ssl_name` to the certificate's internal DNS name, `proxy_ssl_trusted_certificate` to the mounted CA, and `proxy_ssl_verify on`. Use a loopback listener where possible; preserve required LAN UI access through the normal proxy. Never turn off upstream verification to fix a 502.
5. Create the export-only Docker network after confirming isolated gateway-mode support on the installed Docker version:

```bash
docker network create --driver bridge --internal \
  --opt com.docker.network.bridge.gateway_mode_ipv4=isolated \
  actual-export-internal
```

Attach only the restricted export gateway and authorized exporters to this network. The gateway also needs controlled backend-network connectivity, but the exporter must not share the Actual backend's network, access the host gateway, or reach arbitrary destinations. Add and verify firewall/Docker network controls as needed; a network name alone does not enforce this. Do not publish the export gateway's TCP port to the host. Test direct backend connection failure from the exporter network.

6. Serve the export gateway using verified TLS at a dedicated internal DNS alias such as `actual-export-gateway.internal:8443`. Include the repository's [Actual gateway route allowlist](../actual-gateway.nginx.conf) inside the TLS server, substituting the real upstream and trusted certificate name; define `actual_backend` to resolve only to the Actual server over HTTPS. Keep the exact method restrictions, no redirects, disabled access logs, no request/response buffering to disk, and invalid route default-deny. The gateway is the only permitted exporter destination. Test without credentials: GET `/account/validate` reaches the authenticated upstream (401), while GET `/`, GET `/health`, GET `/admin`, POST `/sync/upload-user-file` and incorrect methods return 403. Test any bank-sync/admin routes separately.

## 4. Authorization and gateway services

Use a dedicated OAuth issuer rather than exposing ordinary browser forward-auth cookies. This setup used Logto federated to an existing TinyAuth OIDC identity provider; alternative providers must satisfy the same resource-server contract.

### Logto and PostgreSQL

- Install an approved, pinned Logto and compatible PostgreSQL release using [Logto OSS configuration](https://docs.logto.io/logto-oss/deployment-and-configuration). Restrict database connectivity to the application network. Initialize the schema using the release's documented initialization procedure, not a destructive reset on an existing volume.
- Keep public core and private admin listeners separate. Example core binding: `127.0.0.1:13001:3001`. Example admin binding: a separate loopback port, with matching `ADMIN_PORT` and `ADMIN_ENDPOINT` (for an HTTPS SSH tunnel, e.g. `https://localhost:13002`). Never publish admin to the internet. Use an SSH tunnel and verify the certificate (including localhost SAN if used). Ensure admin browser CORS origin matches the configured admin endpoint.
- Core `ENDPOINT` is the canonical auth origin, e.g. `https://auth.example.invalid`; issuer is `https://auth.example.invalid/oidc`. Native server TLS uses `HTTPS_CERT_PATH` and `HTTPS_KEY_PATH`. If trusting reverse-proxy headers (`TRUST_PROXY_HEADER=1`), make the trusted proxy overwrite `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-Port`, `X-Forwarded-For` and `X-Real-IP`; strip client-supplied `Forwarded`. Force the public hostname, HTTPS and public port on the public core proxy. Never allow incoming host/forwarded headers to select the admin tenant.
- On the public auth origin, allow the OIDC endpoints, sign-in assets/UI and exact federated callback. Keep management API paths private. For the tested Logto version, the public sign-in API exceptions are `/api/experience`, `/api/experience/…`, `/api/.well-known/sign-in-exp`, `/api/.well-known/phrases` and `/api/interaction/consent`. Restrict other `/api/` management traffic to a trusted direct LAN/admin path; block `/console` and public admin/demo interfaces. Verify route requirements for the installed version; don't broadly open management routes to resolve sign-in errors. Disable public auth access logs that could capture authorization codes and sensitive query parameters; protect remaining logs.
- Configure PostgreSQL TLS with a server leaf certificate and private key accessible only to its database service user (0600 key). Enforce SSL in `pg_hba.conf` using `hostnossl … reject` and narrowly scoped `hostssl … scram-sha-256` entries; preserve local admin recovery (e.g. peer auth). Configure Logto's database client for CA/hostname validation using the installed driver's supported settings, not a plaintext DSN or an option that disables verification. Confirm application sessions show `ssl = true` in `pg_stat_ssl` and that plaintext connections are refused. SSL status alone does not prove hostname/CA validation; verify those separately.

### Federated identity and OAuth client

1. Register the household OIDC connector in the upstream identity provider using the **exact** Logto connector callback URL. Enter matching client credentials in the connector, validate the upstream issuer/JWKS, and restrict sign-in/registration to authorized users. A recreated connector can have a new callback ID; update the upstream allowlist.
2. In Logto create an API resource using exactly the public MCP URL, e.g. `https://mcp.example.invalid/mcp`, with `budget.read`. Grant the resource permission only to the designated household user; pin that user's stable Logto `sub` in the reader. No admin or unrelated API permissions. Set access token TTL to 600 seconds (reader allows at most 900 seconds). Ensure the access token is RS256 and has `typ: at+jwt`; an ID token is not interchangeable.
3. Export the trusted public RSA signing keys as a JWKS file; verify a real test token locally against issuer, audience, subject, type, algorithm, expiry and scope. Stage keys before rotation, restart readers after updating the JWKS mount, and remove retired keys promptly. Offline JWT validation cannot immediately see revoked grants.
4. Create a third-party Traditional Web client for ChatGPT. Register the exact redirect URI from ChatGPT. When the issuer advertises RFC 9207 support and returns matching `iss` in success and error callbacks, the eligible stable callback is `https://chatgpt.com/connector_platform_oauth_redirect`; otherwise use the exact per-connection callback from ChatGPT. Always use S256 PKCE, resource indicators and the application ID/secret for a pre-registered client. Avoid DCR/CIMD assumptions where unsupported.
5. ChatGPT can request advertised identity scopes; the tested setup required `email` and `profile` in addition to `openid`, `offline_access` and `budget.read`. Enable only the necessary identity and API permissions; do not grant phone, address, organization or admin scopes to bypass an error. If refresh tokens are not issued, Logto's per-client **Always issue refresh token** option is a compatibility fallback for this third-party integration; keep rotation enabled and use bounded refresh-token/grant lifetimes (for example 14-day refresh-token TTL). Reauthorize to obtain fresh tokens. This setting issues refresh tokens even when normal OIDC consent/scope conditions are missing; prefer standard offline access when it works. Test again after the 600-second access token expires.
6. Configure ChatGPT's custom MCP plugin with the resource URL, OAuth client ID and secret. Complete the federated login and consent. No browser forward-auth or NPM Basic Auth in front of the OAuth endpoints or MCP endpoint.

References: [Logto application metadata](https://docs.logto.io/integrate-logto/application-data-structure), [third-party permissions](https://docs.logto.io/integrate-logto/third-party-applications/permission-management), [ChatGPT plugin authentication](https://developers.openai.com/plugins/build/auth), [custom MCP connection/runtime guidance](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

## 5. Per-budget deployment and policy

Use the [image Compose example](../compose.ghcr.yaml) as the baseline. Separate test and production stack directories, keys, encryption secrets, policies, snapshot stores, release histories and sockets. Example protected layout (actual files stay on host, not in the repository):

```text
/srv/actual-mcp/{test,production}/
  key                     # 0400, owned by service UID/GID 1000
  encryption              # 0400, only when budget is encrypted
  ca.crt                  # trusted public CA
  jwks.json               # public signing keys; protect integrity
  categories.review.json  # private review draft, never mounted as policy
  policy/categories.json  # reviewed mapping, read-only in exporter
  snapshot/               # 0700, writable exporter / read-only reader
    history.json           # release watermark, irreplaceable state
    report.json            # sanitized report
  socket/                 # 0770, reader/gateway group only
```

- Create directories owned by the dedicated service UID/GID (1000:1000 in the example). On SELinux hosts use private bind labels (`:Z`) for single-container secret/policy/CA mounts and shared labels (`:z`) for the snapshot and socket that are shared between the intended containers. Never recursively relabel unrelated host data. Mount credentials read-only; put secrets into files without echoing them, preferably provisioned from a password manager. Do not paste them into Compose, command arguments, chat or CI.
- Create a disposable synthetic budget, and issue **one budget-specific key** without bank sync/admin grants. Verify scope before downloading. Check `GET /account/validate` has a successful api-key login and `GET /sync/list-user-files` contains exactly one active entry whose `groupId` matches the intended Actual **Sync ID** (not the local Budget ID). The exporter calls `verifyAccess` before initializing the SDK. Do not print response bodies or bypass this gate.
- Build a private list of allowed category IDs. For inventory, run an ephemeral exporter-image container with the same isolated network, read-only filesystem/bind mounts, tmpfs, verified TLS, memory/swap limits and no snapshot or socket mounts. Validate scope with the image's `/app/build/private/access.js` before calling the Actual SDK. Initialize only a temp data directory under /tmp, call `downloadBudget(syncId, {password})` for an encrypted budget (read the passphrase from a file); enumerate only visible groups/categories using `getCategoryGroups()`. Shut down the SDK and remove its temporary directory in a finally block. Suppress SDK stdout/stderr at the child-process boundary and emit only category IDs and names into a local review file (disable Docker log persistence for this one-off task); never enumerate transactions for inventory. Use fresh approval before running this process against real data.
- Review and remove sensitive categories; rename names and group labels to avoid personal identifiers, employer names, medical details, etc. Include approved income categories if income and savings reports are desired. Labels must begin with a letter, consist solely of ASCII letters, digits, spaces and hyphens, have at most 40 characters, not collide with Object.prototype property names, and have unique category labels ignoring case/trim. Omitted categories do not count toward the release.

Example local policy (fictitious IDs only):

```json
{
  "example-category-id": { "category": "Groceries", "group": "Living Expenses" },
  "example-income-id": { "category": "Earnings", "group": "Income" }
}
```

Validate the review file offline using the **exact** pinned exporter image, not just a JSON syntax check. Example (set `BUDGET_DIR` and `EXPORTER_IMAGE` privately; do not override an existing active policy):

```bash
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  -v "$BUDGET_DIR/categories.review.json:/review.json:ro,Z" \
  --entrypoint node "$EXPORTER_IMAGE" --input-type=module -e '
    import fs from "node:fs";
    import { policy } from "/app/build/private/aggregate.js";
    const r = policy.safeParse(JSON.parse(fs.readFileSync("/review.json", "utf8")));
    if (!r.success || !Object.keys(r.data).length) process.exit(1);
    console.log("PASS: Valid category policy; count:", Object.keys(r.data).length);
  '
# Only after validation and human review, on first provisioning:
test ! -e "$BUDGET_DIR/policy/categories.json" &&
  sudo install -m 0444 "$BUDGET_DIR/categories.review.json" "$BUDGET_DIR/policy/categories.json"
sha256sum "$BUDGET_DIR/policy/categories.json"
```

Set the resulting policy digest in **both** reader and exporter. Keep the same currency and policy consistent with release history. Treat policy changes as a revocation event: stop access first, follow the [README](../README.md) procedure, and never delete or roll back history to force old amounts to reappear.

### Komodo deployments

Deploy test first. Use the following environment/mount layout, adapting the checked-in Compose example; the absolute host paths are supplied privately through Komodo, not committed. Keep the image default command (it refreshes immediately and sleeps six hours); do not add cron or another exporter for the same snapshot directory.

| Service | Required configuration |
| --- | --- |
| Exporter | UID/GID 1000, read-only root, cap-drop ALL, no-new-privileges, 1 CPU, 96 PIDs, 2 GiB memory and equal memory+swap limit, 1 GiB noexec/nosuid/nodev tmpfs at /tmp, internal export network only, restart unless-stopped |
| Exporter env | NODE_ENV=production, NODE_EXTRA_CA_CERTS=/tls/ca.crt, ACTUAL_SERVER_URL=restricted HTTPS origin, ACTUAL_BUDGET_SYNC_ID=the budget's Sync ID, CURRENCY=USD (or configured currency), ENCRYPTED=true for encrypted budgets, POLICY_SHA256=reviewed digest |
| Exporter mounts | policy directory → /config (ro), snapshot directory → /snapshot (rw), dedicated key → /run/secrets/key (ro), CA → /tls/ca.crt (ro); if encrypted, passphrase file → /run/secrets/encryption (ro) |
| Reader | Network mode none, UID/GID 1000, read-only root, cap-drop ALL, no-new-privileges, 1 CPU, 96 PIDs, 256 MiB memory and equal memory+swap limit, restart unless-stopped |
| Reader env | NODE_ENV=production, RESOURCE=public MCP URL, ISSUER=exact OAuth issuer, SUBJECT=authorized subject, POLICY_SHA256=same reviewed digest |
| Reader mounts | Trusted public JWKS → /config/jwks.json (ro), snapshot → /snapshot (ro), socket directory → /socket (rw); no CA private key, Actual credentials or policy |
| Reader gateway | Separate pinned Nginx, unprivileged UID/group with socket access, read-only socket mount, read-only leaf key/cert, read-only root and writable tmpfs for runtime files only; host binding `127.0.0.1:13003:8443`, no direct public port |

An optional exporter healthcheck can read only `refreshedAt` and the policy checksum (no amounts). This checks snapshot freshness, not whether the most recent refresh succeeded; alert on generic refresh failures too.

```yaml
healthcheck:
  test:
    - CMD
    - node
    - -e
    - >-
      const r = JSON.parse(require('fs').readFileSync('/snapshot/report.json', 'utf8'));
      const age = Date.now() - Date.parse(r.refreshedAt);
      process.exit(age >= 0 && age < 86400000 && r.policy === process.env.POLICY_SHA256 ? 0 : 1);
  interval: 5m
  timeout: 10s
  retries: 3
  start_period: 20m
```

## 6. Reader gateway and public proxy

Run the reader gateway separately so it can mount **only one** reader socket directory and its own TLS files. Example Nginx config (include in an appropriately hardened container config; arrange writable PID/cache temp directories on tmpfs):

```nginx
upstream mcp_reader {
    server unix:/socket/mcp.sock;
}
server {
    listen 8443 ssl;
    server_name actual-mcp-reader.internal;
    ssl_certificate /tls/reader.crt;
    ssl_certificate_key /tls/reader.key;
    access_log off;
    proxy_http_version 1.1;
    proxy_set_header Host mcp.example.invalid;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Origin $http_origin;
    proxy_set_header Forwarded "";
    proxy_buffering off;
    proxy_cache off;
    client_max_body_size 16k;
    proxy_read_timeout 30s;

    location = /mcp { proxy_pass http://mcp_reader; }
    location = /.well-known/oauth-protected-resource { proxy_pass http://mcp_reader; }
    location = /.well-known/oauth-protected-resource/mcp { proxy_pass http://mcp_reader; }
    location / { return 404; }
}
```

Public NPM host `mcp.example.invalid` forwards to `https://127.0.0.1:13003` (for NPM in host network mode). Use a publicly trusted edge certificate, force HTTPS, cache disabled, no additional browser authentication. In the appropriate proxy context:

```nginx
proxy_ssl_server_name on;
proxy_ssl_name actual-mcp-reader.internal;
proxy_ssl_trusted_certificate /data/actual-mcp-ca.crt;
proxy_ssl_verify on;
proxy_ssl_verify_depth 2;
location / {
    access_log off;
    proxy_pass https://127.0.0.1:13003;
    proxy_http_version 1.1;
    proxy_set_header Host mcp.example.invalid;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Forwarded "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 30s;
    client_max_body_size 16k;
}
```

Validate actual generated Nginx config and inheritance; don't blindly add a duplicate default location. Keep MCP discovery and the authorized endpoint available to server-to-server clients. The reader enforces an Origin check if a client sends Origin; do not strip that header or weaken the check to make a client work.

## 7. Acceptance and production cutover

Test externally as well as from the LAN (split DNS can hide public problems). Use the actual hostnames privately:

```bash
curl -fsS "$RESOURCE_BASE/.well-known/oauth-protected-resource/mcp" | jq
curl -fsS "$ISSUER/.well-known/openid-configuration" |
  jq '{issuer,authorization_endpoint,token_endpoint,code_challenge_methods_supported,scopes_supported}'
curl -sS -i -X POST "$RESOURCE" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}'
```

Required: matching canonical resource/issuer, S256 advertised, 401 with correct `WWW-Authenticate` challenge. Invalid token returns 401; wrong scope returns 403; unknown gateway paths return 404. Public auth management API is blocked. Validate token signature, typ, issuer, audience, subject, lifetime and scope with synthetic test tokens. Never paste a bearer token or OAuth code into shared logs. Validate that the reader has exactly four read-only tools and rejects transaction access; use test data to confirm arithmetic, stale/malformed response behavior and suppression. Retry after the 10-minute token expires without reauthorizing to ensure refresh works. Verify export gateway blocks prohibited paths and refuses direct backend connection from export network.

For production, get explicit approval, create a fresh independent set of policy/key/snapshot/socket files, validate scope and labels, then start the production exporter and networkless reader. Check local metadata only, before public access:

```bash
docker logs --tail 20 actual-mcp-production-exporter
jq '{refreshedAt,policy,reportingMonths:(.months|length)}' "$BUDGET_DIR/snapshot/report.json"
docker inspect actual-mcp-production-reader --format '{{.HostConfig.NetworkMode}}'
curl --unix-socket "$BUDGET_DIR/socket/mcp.sock" \
  -sS -o /dev/null -w '%{http_code}\n' -X POST http://localhost/mcp
```

Require a fresh timestamp, expected checksum, 1–12 released months, network mode `none` and unauthenticated 401. Keep test history intact. Obtain separate approval for public cutover and a scoped aggregate-only query. Change only the reader gateway's socket bind mount from the test directory to production (ro, shared SELinux label where applicable); recreate the gateway. Nginx config, resource URL, issuer, subject, client and TLS remain unchanged. Repeat Nginx validation, mount inspect, public 401, and an authorized aggregate-only query; do not display real amounts in deployment logs. Verify a later scheduled refresh preserves historical totals. Never run test and production writers against a shared history/snapshot.

## 8. Monitoring and troubleshooting

| Symptom | Check and action |
| --- | --- |
| NPM 502 after Actual TLS switch | Scheme is HTTPS; directly verify internal leaf hostname and CA; inspect generated upstream config; no insecure TLS fallback |
| Exporter `Refresh failed` | Generic failure is intentional. Check UID and SELinux mounts, read-only key/passphrase/CA, writable tmpfs/snapshot, policy hash, scoped API key/Sync ID, encrypted-budget passphrase, gateway DNS/TLS and allowed paths; never enable raw SDK logs with real data |
| 401 on anonymous MCP | Expected; check protected resource metadata challenge |
| 401 with valid OAuth | Check token type, issuer, audience/resource, subject, RS256/JWKS key ID, expiry, clock and scope. Never copy tokens into chat |
| ChatGPT cannot verify / Connect spins | Check public DNS and discovery via external network or public proxy IP (split DNS), TLS and CDN events; reload in fresh tab, inspect status/error only, not full authorize URL or headers |
| OAuth invalid_scope | Check advertised OIDC identity scopes and app's permitted scopes, not financial privileges |
| Incorrect redirect URI / invalid_client | Check exact callback, upstream connector ID, client ID and secret independently for TinyAuth→Logto and ChatGPT→Logto; inspect sanitized errors only |
| Refresh missing | Confirm offline_access, Logto always-issue fallback if needed, refresh rotation and TTL, reauthorize; test after expiry |
| Missing or stale report | Check exporter logs and `refreshedAt`; reports older than 24h reveal no amounts; verify subsequent six-hour refreshes, never delete history as a fix |
| Wrong/omitted totals | Verify approved policy, closed month availability, suppression, split handling, frozen monthly releases and report status; never recalculate previously released months |

Monitor certificate expirations, JWKS rotation, database health, exporter status and time since last successful refresh. The default exporter command waits six hours **after each attempt**; it is not a wall-clock schedule. An existing fresh report may keep healthcheck green even if a refresh failed. Consider alerting on generic `Refresh failed` and age approaching 24h. Avoid exposing a new unauthenticated status endpoint containing financial information.

## 9. Backup, restore, rollback and incident response

- **Backups:** protect Actual server's existing data separately (including its normal encrypted budget backup process). Export Logto's PostgreSQL DB using the database admin privilege, encrypt the dump immediately into a restricted destination (pipe directly into an authenticated encryption tool; verify the encrypting/backup command completed, use `set -o pipefail`, never leave plaintext dumps or log SQL). Include Logto configuration, user/role grants, signing/cookie key material and encrypted recovery credentials. Record versions/digests, ports, TLS cert configs and backup time. Store CA private key/passphrases and API/OAuth secrets in separately protected recovery storage (e.g. password manager/secure offline backup). Public CA/JWKS need integrity rather than secrecy. Test restore to an isolated environment before relying on any backup.
- **Release state:** preserve the latest `history.json` watermark together with matching policy digest and compatible report. Maintain a current, authenticated, encrypted copy in restricted storage, not ordinary host/Git backups. The release watermark must never be lost, overwritten or restored backward. If the current watermark cannot be established reliably, stop serving data until a conservative recovery plan is reviewed; do not start an empty history or recompute released months. A crash between checkpoint and publication can intentionally skip a month. A normal recovery is to restore/reconnect infrastructure around intact release state, not reinitialize it.
- **Restore order:** keep public MCP disabled while restoring. Verify Actual data and TLS; restore Logto DB into a compatible version (do not overwrite a live database), TLS, federation, same issuer and authorized subject; confirm JWKS and fresh token flow. Restore the latest trustworthy release state, review policy/digest and file permissions, restore credential files from secure storage. Recreate matching pinned images, isolated network and gateway. Repeat synthetic auth/isolation tests and production local metadata checks, then obtain cutover approval.
- **Rollback:** point the public reader gateway back to the test socket or disable the public host. For software upgrades, roll back both application image digests together if state compatibility is confirmed. Never roll back production snapshots/history to match old images; stop serving if compatibility is uncertain.
- **Revocation:** disable the public route/stop the reader first for immediate access cutoff. Revoke affected API keys and OAuth grants, rotate credentials, review signing keys and certificates, and rebuild from trusted images as necessary. Already-issued access JWTs may work against a reachable offline verifier until expiry; don't rely on upstream revocation alone. If category policy changes, stop the reader and exporter, retire previous reports as described in the README, update both policy digests, preserve the watermark, and re-test. Exposure cannot erase already released data.

Document restoration tests, change approvals and incident actions without recording private data. No automatic release, public package changes or live redeployment is authorized by this runbook.
