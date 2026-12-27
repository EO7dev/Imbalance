# Production enablement v1

Scope approved in the P01–P06 execution request. Preserve the public M03 wire protocol, existing migrations, test isolation and operator boundaries. No automatic cloud provisioning, real credentials in CI or production data in development.

1. P01 accepts validated text requests from a fenced run. Resolve the current creator credential inside the worker. Reserve the full catalog context and capped completion before dispatch. Only free routes are allowed in the initial composition. Persist the request digest and provider reference, never the prompt or key. An uncertain reply retains its reservation and blocks replay.
2. P02 requires exact sandbox identity, cleanup and independent usage evidence. Keep uncertain runs in reconciliation. No employment access for evaluation or development.
3. P03 permits only individually verified connections and a separately configured employer vault. Recheck grants at dispatch. Never replay an ambiguous write.
4. P04 requires independent held-out evidence, a current version binding, expiry and revocation. A fixture is never an official evaluation.
5. P05 requires exact listing revision, certificate, invitation, creator and employer consent before transactional activation. Recheck authority on every run.
6. P06 requires separate restricted processes, reproducible builds, migration replay and recovery evidence. Deny production when any mandatory evidence is absent. Pilot execution is outside this change.

Test denied, stale, conflicting, revoked, over-budget, expired and ambiguous paths alongside successful paths. Existing unavailable and reconciliation states remain authoritative. See verification notes for implementation boundaries.

## Running the candidate

Use Node 24 and PostgreSQL 16. The existing deployment runbook covers roles, OIDC, backups and incident handling. Apply migrations with the isolated owner job, then replay to verify checksums. For a fresh deployment use a clean database. Keep fixture identities and unsigned development employments out of it.

Build with the root lockfile using `npm ci` and `npm run build`. The Dockerfile takes only the four public Vite OIDC build arguments shown in the frontend example. Preserve all generated dist directories and the lockfile in the same immutable image. Run the API and worker in different services. Serve frontend/dist from HTTPS static hosting with same-origin /api and streaming proxy support. Send /auth/callback to the SPA. Serve /google-callback.html and /google-callback.js directly without navigation fallback. Disable query logging and caching for authorization callbacks.

The release CLI and certificate importer are one-shot operator jobs. They use the migration owner connection and must run outside API and worker environments. Keep all signing keys outside Imbalance. The trusted operator must independently verify evidence before import. SQL alone does not validate the Ed25519 signatures. Do not allow online services to inherit owner credentials.

## Evidence and commands

The evidence envelope is a JSON object with a payload string and base64url signature over the exact UTF-8 payload bytes. Public keys use Ed25519 PEM. Timestamps are Unix milliseconds. Digests use lowercase SHA-256 hex. The exact schemas are in backend/src/infrastructure/attestations.ts, backend/src/modules/evaluation/release-gate.ts and the respective entrypoints. Never sign fixture output as live evidence.

| Command under backend/dist/entrypoints | Required inputs and behavior |
| --- | --- |
| node import-build.js receipt.json package.json | P02_BUILD_PUBLIC_KEY, P02_BUILD_IMAGE and M03_WORKER_DATABASE_URL. A trusted isolated builder supplies the signed receipt and registration plus ordered base64 files. Requires an existing repository authorization and blocked build request. |
| node worker.js trial ticket.json package.json | Run isolated development or evaluation assignments using P02_TRIAL_API_KEY, P02_TRIAL_POLICY_KEY, P02_TRIAL_POLICY, P02_TRIAL_PUBLIC_KEY and P02_TRIAL_DIRECTORY. No database credentials. A private durable single-host volume must preserve reservations. Never reuse a run ID or delete an uncertain reservation. Trials have no employer access, model inference, tools or persistent memory. They cannot issue certificates. |
| node certify.js report.json | P04_PUBLIC_KEY, P04_SUITE and P04_EVALUATOR. Accept only an independent report for the current binding. The initial threshold requires at least three distinct held-out cases with two trials each, all passing. A certificate lasts at most 30 days. These thresholds need owner review before launch. |
| node certify.js evidence.json outcome | P04_OUTCOME_PUBLIC_KEY. Require a matching settled run, usage receipt, exact deliverable and independently verified outcome. |
| node release.js digest | Compute the artifact digest on the immutable built image. Record the container digest separately. |
| node release.js install | Use NODE_ENV=production and read-only /run/imbalance/release.pub and /run/imbalance/release.json. Require independent verification of every named gate. The registration expires in at most 24 hours. Drain work and reconcile outstanding reservations before rotating. |
| node api.js | Production identity settings, DATABASE_URL, M02 model configuration and optional M04 Google configuration. Require the registered signed release. |
| node worker.js | Dedicated worker role, E2B policy and API key, M02 vault and exact free routes, P02_USAGE_PUBLIC_KEY and P02_USAGE_DIRECTORY. Optional P03_CLEARANCE and P03_PUBLIC_KEY enable individual providers with the employer vault. |

The release policy must match the E2B evidence digest. The usageKey and routeConfig digests bind the exact worker PEM and routes JSON bytes. Revocation by the offline owner uses `UPDATE imbalance.p06_release SET revoked=true WHERE singleton`. Keep the row to prevent development fallback. Stop dispatch and check active sandboxes separately. A revoked certificate requires an append-only m06_certificate_revocations row. Rollback requires a fresh deployment approval, execution pin and a matching valid certificate. Only snapshot-free releases are executable. Check the runtime state after confirmation. Historical certification does not override revoked authority.

## Remaining external work and limitations

- No real accounts, employer data, signing keys, live certification or cloud resources were used. No release was installed. Provision and verify OIDC, managed secrets, private PostgreSQL, E2B isolation, Google OAuth, external tools, operator monitoring and off-host recovery before onboarding.
- An external builder, evaluator and billing observer must produce genuine receipts. They are not supplied as managed services. The worker reads a final signed usage receipt named by run UUID with a .json extension after cleanup. Delayed receipts, failed cleanup and ambiguous external effects require operator reconciliation. Do not retry charges or writes blindly.
- Inference supports non-streaming text only with zero advertised price and zero cost reported. The conservative token reservation covers the catalog context plus output, so some large-context models cannot fit the current creator cap. No paid fallback is enabled.
- Google consent and manual refresh use the current authenticated workspace. Automated renewal, remote revocation, non-Google credential onboarding and independent reconciliation of external writes still require work.
- Recheck multi-worker operation, signed billing integration, real certification trials, deployment rollback, connector failures and a two-employer pilot. The runtime release gate admits an independently authorized pilot. Public readiness stays false pending P07.
