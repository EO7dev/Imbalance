# M01 verification runbook

M01 remains gated on the verification report. This runbook does not authorize M02.

## Recovery and dependencies

- The public repository is `EO7dev/Imbalance`. The initial `main` head was `38266dd986dc53c9bc4e596143ec91ee47f51358`, containing only the initial README. The exact original verification-ready archive was recovered and checked before changing any files.
- Node 24 and npm workspaces with the reviewed root `package-lock.json`. Run `npm ci`; do not silently regenerate a pinned dependency tree. The former manual lockfile-bootstrap workflow is superseded by the committed lockfile and normal acceptance workflow. Dependency changes require owner approval, a reviewed lockfile and the full acceptance suite.
- Never upload private employer data, production secrets or unrelated source. This public repository has no specified software license.

## PostgreSQL and auth

- Use a disposable, loopback PostgreSQL 16+ database named `imbalance`. Provision a separate migration owner and a restricted `imbalance_app` login. Neither ordinary API traffic nor tests impersonating API requests may use the migration owner. Both roles should be NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS; the migration role owns this disposable database.
- The runtime role has no role memberships or schema/database CREATE, no table or column mutations, no grant options, and executes only the explicitly allowed functions. It sees no consent digests. Use the verified principal for each transaction and close/rollback failed transactions. Never expose runtime database credentials to clients: the existing trust model treats the API process and its role credentials as privileged to establish actor context.
- Apply all migrations to an empty disposable database, then replay. The runner uses an advisory transaction lock, verifies filenames and checksums, and refuses modified/missing applied files. Pending changes and audit/ledger writes are atomic; after loss of commit acknowledgement, independently inspect the ledger and actual resource before any retry.
- The test-only HTTPS OIDC issuer signs real PKCE authorization-code tokens. The production verifier trusts only its configured HTTPS issuer/JWKS with bounded retrieval, verifies signature, audience, type and dates, and refuses invalid credentials. This fixture is isolated and explicitly opt-in; it is not a production fallback.
- A separate real managed-provider smoke test is REQUIRED: actual issuer/client/audience/callback configuration, sign-in at approved provider, two users, expiry and logout, revoked membership, correct isolation, and provider-specific revocation behavior. A known cached signing key can validate an otherwise valid unexpired bearer token during provider outage; no claim of upstream immediate revocation. Do not publish real credentials or claim fixture coverage constitutes live provider verification.

## Acceptance commands

```sh
npm ci
npm audit --audit-level high
npm run lint
npm run typecheck
npm run build
npm test
npm run test:contracts
npm run test:boundaries
npm run test:secrets
npm run test:oidc-fixture
npm run test:auth
npm run db:migrate
npm run db:migrate
npm run test:integration
npx playwright install --with-deps chromium
npm run test:e2e
npm run test:e2e:authenticated
```

Set `MIGRATION_DATABASE_URL`, `TEST_MIGRATION_DATABASE_URL` and `TEST_DATABASE_URL` to dedicated disposable role credentials. The authenticated browser harness starts the built production API, actual React app and synthetic issuer; it requires openssl and free loopback ports 3001, 3443, 5173. Test browser certificate exceptions exist only within the acceptance context. Local verification may use a preinstalled native Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE`; hosted CI installs the Playwright-managed browser. Do not use local or remote production data, and do not skip or retry failed checks into a passing aggregate.

## Release and recovery

- Inspect exact-head CI jobs and logs, the test counts, and the completed verification report; local correctness does not establish hosted CI.
- If any check is failed, skipped, cancelled, unexecuted or blocked, M01 is incomplete. Treat ambiguous writes as uncertain, reconcile original keys, and preserve evidence.
- Do not merge or close M01 before all acceptance gates pass and the owner approves. Do not start M02.
