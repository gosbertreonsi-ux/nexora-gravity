# Gravity Phase 15 — safe local status service

The original enterprise engine is not used in this recovery workflow. It has hardcoded credential defaults, broad network exposure, schema inconsistencies and a destructive init-db script. Do not execute src/server/init-db.ts, the legacy deploy workflow, or legacy Docker Compose configuration to test this service. Rotate any previously exposed credentials before reusing the legacy system.

Use Windows PowerShell and a maintained Node runtime:

```powershell
npm.cmd ci --ignore-scripts --include=dev
npm.cmd run test:status
$env:GRAVITY_STATUS_PORT = "8081"
npm.cmd run status
```

The status service starts without Docker and without a database. Health: http://127.0.0.1:8081/health. Readiness: http://127.0.0.1:8081/ready returns 503 until a local database is configured and both expected public tables exist.

To check an existing local PostgreSQL database, set GRAVITY_STATUS_DATABASE_URL in the same terminal using an authorized local PostgreSQL account, ideally a dedicated least-privilege login. The URL must contain explicit credentials, a loopback host and database name, with no query parameters. Never commit the URL. Restart the status process after configuring it. This service never creates tables, executes migrations, reads row data, or resets the database. It runs one fixed SELECT for table existence using a read-only default transaction setting. Table existence does not validate full schema or prove legacy business functionality.

The legacy Gravity API, billing, authentication, telemetry and centralized task persistence remain outside this phase. Live database testing and a reviewed migration strategy are required. No production deployment.


## Phase 16 isolated local accounts

With the status service stopped, initialize the administrator once using npm.cmd run accounts:init with GRAVITY_ADMIN_USERNAME and GRAVITY_ADMIN_PASSWORD in the process environment. Use a unique password of at least 12 characters; remove the environment password immediately afterward. Never commit it. The initializer refuses to overwrite existing accounts. Start the status service with GRAVITY_ACCOUNTS_ENABLED=1. Users are stored in gitignored .gravity-data/accounts.json as salted scrypt hashes. Sessions are random, hashed in server memory, expire after one hour and are revoked on logout/disable/restart. Only the administrator can list, create or disable members. No public signup or password reset; a single admin and up to 49 members. Run one process per directory and use OS account permissions to protect the file. Accounts are independent of JARVIS tokens, memory, task plans and native capabilities; no account role authorizes those. Account data is not yet migrated to PostgreSQL. This is a loopback-only prototype, not a production multi-tenant service.


## Source-backed architecture review

```mermaid
flowchart LR
N0["Local client"] --> N1["Loopback status service"] --> N2["Read-only database readiness"]
```

## Actual selected project structure

```text
nexora-gravity/
src/
  ai/
  crypto/
  telemetry/
  server/
    accounts.cjs
    index.ts
    init-accounts.cjs
    init-db.ts
    local-status.cjs
  test-billing-stress.ts
  test-client.ts
tests/
  accounts.test.cjs
  local-status.test.cjs
prisma/
prisma.config.ts
Dockerfile
Dockerfile.txt
docker-compose.yml
package.json
package-lock.json
README.md
```

Selected source paths from repository listings; unexpanded directories and ancillary root configuration are omitted.

## Engineering findings and release gates

Health and readiness routes confirmed in local-status.cjs. Keep legacy initialization disabled; review credentials and migration strategy. Prisma client and CLI major versions differ in manifest. Account storage remains separate from PostgreSQL per existing documentation.

```powershell
npm.cmd run test:status
```

Follow the existing local installation instructions above. No verified public deployment; preserve loopback-only operation. Capture genuine screenshots and verify live local behavior before claiming completion. This audit inspected source entry points and manifests; no runtime tests or application changes performed.
