# GHCR releases and Komodo deployment

This is a two-image system: the exporter processes the ledger and the MCP reader serves sanitized snapshots. Do not deploy the upstream image or run the exporter as the remote MCP endpoint.

For a full worked deployment, troubleshooting, recurring refresh, production cutover and recovery procedure, see the [operations runbook](operations-runbook.md).

## Publish after approval

The **Publish isolated GHCR images** workflow uses one Linux x86-64 runner, a commit-pinned checkout action, Docker's existing build cache within that run, and the repository's built-in GITHUB_TOKEN. It runs only on stable version tags or manual dispatch; it does not publish on a PR or ordinary branch push. No Actual credentials, live budget, or private deployment files belong in CI.

- For a first versioned publication after merging and reviewing main, choose a new stable tag (for example `v1.15.1` if unused), tag the reviewed commit on main, and push that tag. Both packages receive the version tag and `latest`.
- To publish a testable build without changing `latest`, use Actions > Publish isolated GHCR images > Run workflow on main. Both packages receive `sha-<full commit SHA>`. A manual run selecting a stable tag instead follows the version-tag behavior.
- Wait for the entire workflow to succeed before using a tag. Both images must exist for the same revision. Registry pushes are not atomic across packages; never deploy midway through a release. Treat version tags as immutable, do not reuse or republish old tags to move `latest` backwards.
- The first push creates the GHCR packages. Keep their existing visibility; no visibility changes are needed. For private packages, grant the publishing repository access if needed and configure a separate read-only GHCR credential in Komodo/on the deployment host (GitHub classic PAT with `read:packages`, not a write credential). Store it securely; never add it to Compose. Each package may need its own access configured.

Images:
- `ghcr.io/tomwinterrose/actual-mcp-exporter:<tag>`
- `ghcr.io/tomwinterrose/actual-mcp:<tag>`

See [GitHub's registry publishing documentation](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).

## Prepare a stack on Ghastly (no live deployment until separately approved)

1. Follow **Private deployment after review** in [README](../README.md), including the dedicated Actual API key, gateway, allowlist and OAuth prerequisites. Use a disposable synthetic budget first. A regular Actual password or session token is not an acceptable substitute. The gateway must also deny bank-sync and admin paths.
2. Create a dedicated local Komodo stack directory on Ghastly. Copy `compose.ghcr.yaml` into it as `compose.yaml`; copy `.env.example` to `.env` with restrictive permissions. Keep the environment file, credentials, policy, snapshots and socket off Git and out of shared logs/ordinary backups. Set `ACTUAL_MCP_IMAGE_TAG` to a successfully published version or SHA tag (not latest), and fill in the non-secret settings. Set the checksum from the exact bytes of the policy file.
3. In that directory provision `private/policy/categories.json`, `private/key` (0400, readable by UID 1000), `private/jwks.json` (trusted public verification keys), `private/snapshot` (0700) and `private/socket` (0770). Ensure the exporter and reader can access only their intended mounts. If encrypted, set ENCRYPTED=true and add the exporter-only `encryption` secret as described in the README. Preserve history.json permanently and protect its watermark. Do not restore stale copies or start multiple exporters against one snapshot.
4. Create the external internal Docker network `actual-export-internal` and dedicated HTTPS allowlist gateway only after reviewing the network plan. The exporter is on that network; the reader has network_mode: none and listens only on its Unix socket. Do not publish TCP ports or add the reader to a proxy network.
5. In Komodo create a Compose stack targeting Ghastly using the local stack directory and compose.yaml. Provide the same environment settings via the stack environment or its local .env. Verify relative bind/secret files resolve from the Compose project directory, and configure access to **both** private registry packages if necessary. Validate with `docker compose config --quiet` and pull with `docker compose pull` from the same directory before deployment. Review the resolved configuration privately; never print it into shared logs. Deploy only after separate approval.
6. Route the canonical HTTPS /mcp and OAuth protected-resource discovery paths via a TLS reverse proxy to the reader's Unix socket (the proxy needs access to the socket only). With Nginx Proxy Manager or TinyAuth, verify Unix-socket proxy support, OAuth compatibility and Authorization header preservation; ordinary browser forward-auth is not enough. Do not expose the exporter, mount the policy/key/snapshot into the proxy, or bypass the reader's OAuth validation.
7. With synthetic data, verify anonymous MCP POST returns 401, authorized tools/list contains exactly the four read-only tools, access tokens have the expected issuer, audience, subject, scope and lifetime, and malformed/stale snapshots disclose no amounts. Confirm the reader has no network, Actual SDK, credentials or writable snapshot; verify the exporter can reach only the gateway. Repeat the checks before allowing any real budget connection.

## Upgrade and rollback

Record both image digests and retain the exact approved matching tag for the previous version. Update both images together by changing the single tag setting, pulling, and recreating the stack. Verify isolation and OAuth again before promotion. Roll back both image tags together if necessary, **never** roll back the snapshot history or reset the release watermark; confirm compatibility or stop serving reports. Stop the reader before changing category policy and follow the revocation steps in the README. Do not change package visibility or deploy automatically as part of publication.
