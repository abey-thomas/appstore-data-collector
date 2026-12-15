# App Store Data Collector (ASC adapter)

Generic, dependency-free Apple search rank collection over HTTPS. A private service supplies tasks and persists results through the existing task/result protocol. No tracked keywords, portfolio details, credentials, or output are included here. Logs contain only generic success/failure messages. No workflow artifacts are generated.

## Setup

Use Node 22 and run `node --test` for offline tests.

Configure Actions repository secrets `ASC_MCP_URL` (HTTPS origin only) and `RANK_JOB_TOKEN` (the scoped rank API token, at least 32 characters). Do not use an App Store Connect key or Cloudflare token. Set the Actions repository variable `ASC_COLLECTION_ENABLED=true` only when ready. The workflow runs at 04:00 UTC daily, supports manual dispatch, pins actions by commit, grants read-only contents permission, and only collects from main. Protect main against untrusted changes. Never enable secret-bearing fork workflows.

## Acceptance and cutover

1. Verify offline tests and inspect workflow source. Run manually after configuring the secrets and enabling the variable.
2. Inspect public run logs and confirm no private terms, response bodies, app IDs or credentials are present. Platform run metadata and generic success/failure are visible.
3. Compare private keyword observations by storefront and term, verify date/coverage, and confirm missing/failed results are not stored as unranked. Live Apple endpoint behavior must be verified; offline tests alone do not establish parity.
4. Disable the old schedule only once public collection has succeeded and private coverage is verified. Avoid overlapping writer runs. Update health monitoring. To roll back, set `ASC_COLLECTION_ENABLED=false` and restore the old workflow when capacity is available.

## Radar adapter

Not yet included. Use an operation-scoped authenticated task/result interface rather than providing a direct database-edit credential to this repository. Keep private research configuration and results separate.


## Radar collection (staged)

The generic Radar runner is a separate workflow from ASC. It does not contain private search terms, source data, Cloudflare API tokens or D1 identifiers. It requires repository secrets `RADAR_MCP_URL` (HTTPS origin only) and `RADAR_JOB_TOKEN` (dedicated 32+ character credential matching the private collector service). Never paste their values into issues, commits, job inputs or logs.

Before merging or activating, verify the private service locally and deploy it through its authorized deployment process. The workflow is manual-only until an accepted live run confirms private source coverage, recovery, quotas and public-log privacy. Run `node --test` to test the transport without real credentials. Use the manual workflow on main with `wide_scan=auto`; the private service determines which targets are pending. A failed/incomplete run must be investigated via private diagnostics, never by printing raw task payloads. No workflow artifacts or caches store research. Only after acceptance should the owner add the regular weekly collection and catch-up schedule, then retire the previous scheduled runner.
