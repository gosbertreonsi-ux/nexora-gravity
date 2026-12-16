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

