# Imbalance M08 verification
**PARTIAL / RELEASE BLOCKED.** Exact development baseline: M07 PR #8 head 4709efe60502e3be072473230aeadda6193fa54e; not a production release. This document classifies implemented control-plane checks separately from live acceptance. Exact candidate CI run links and counts are recorded in the dedicated M08 PR after inspecting the final run (a new documentation commit would itself need a new exact-head run).

| Criterion | Status / scope |
|---|---|
| M08a private listing | PARTIAL: private creator draft, immutable binding and revisions; official competencies/certified public or employer-facing listing BLOCKED |
| M08b private hiring | BLOCKED: preflight denies, does not consume consent or create employment; M01 development invitation tests preserved |
| M08c terms | PARTIAL: strict proposed revision terms and creator-paid/manual USD metadata; accepted agreement NOT IMPLEMENTED |
| M08d deployment onboarding | BLOCKED: API production and worker gates prevent activation; no real environment |
| M08e lifecycle | PARTIAL: existing lifecycle and limited owner metadata export; no certified rehire/upgrade, full export or live cleanup reconciliation |
| M08f operations | PARTIAL: runbook and disposable real PostgreSQL backup recovery; production managed secrets/OIDC/backup/PITR/monitoring and live worker BLOCKED |
| M08g reference employee | PARTIAL: separate SDK harness and synthetic protocol fixtures; live execution and independently evaluated competence BLOCKED |
| M08h two-employer pilot | BLOCKED: no live sandbox, providers, certification, consent-bound certified hiring or external outcomes |
| M08i independent release verification | BLOCKED: development verification does not authorize production |

## Adversarial evidence
- Real PostgreSQL migrations 001–015 with checksum replay; owner-only draft/read, guessed identifiers, wrong candidate/ceiling, stale revision, duplicate/conflicting request and concurrent revision, immutable history, withdrawal, revoked credential, strict terms, and preflight denial before actual M01 consent consumption.
- Owner-only metadata export (including terminated employment); other employer/creator denied; unknown usage remains reserved and unconfirmed cleanup remains visible after termination. No proprietary payload emitted. Real infrastructure effects not claimed.
- API authenticates readiness and denies startup in production mode; worker gate preserved; no sandbox/provider invocation.
- Disposable cold-restore drill executed with Node 24/PG16: 13 test entries passed across M03 and M08 fixtures, 61 durable tables and 186 rows restored with exact sorted row digests, 1 reconciliation-required run retained, migration checksums replayed; runtime role and cross-tenant checks passed. Not proof of production PITR or RPO/RTO.
- Reference SDK protocol tests independently ran 11 new cases (29 total SDK test cases passed); no live external research or model output.
- Initial local fixture failure was reversed artifact/build ID parameters, causing a correct NOT_FOUND; corrected fixture setup. SQL containment originally needed explicit JSON operand parentheses; corrected after actual PG operator error. Existing security assertions unchanged.

## Commands
`npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run test:contracts`, `npm run test:boundaries`, `npm run test:secrets`, `npm run test:oidc-fixture`, `npm run test:auth`, `npm run test:benchmark:m05`, `npm run test:benchmark:m06`, `npm run db:migrate` (twice), `npm run test:integration`, authenticated Playwright desktop/mobile and `PG_BIN=/path/to/postgresql/bin npm run test:backup:m08` are the applicable development gates; CI checks exact candidate SHA. Test output—not the command list—establishes the result. Production-like tests remain unrun/blocked. No owner-approved new provider signup, costs or real employer data were used.

## Next gate
Authorize and independently prove real sandbox security including IPv4 and IPv6 egress deny, credential isolation, timeout/cleanup/budget readback, live provider connectors and managed secret recovery. Then implement and verify official certification, certified consent-bound transactional hiring and actual isolated two-employer pilot. Do not bypass M06's certificate constraint or enable the worker before that proof. M08 is not complete and no production release is recommended.

### Local development evidence before submission
Node 24 reproducible offline `npm ci`: 289 installed packages; offline audit reported 0 vulnerabilities (hosted fresh audit still required). Lint, typechecking, build and credential scan passed. Node suites: 174 unit/SDK, 35 contracts, 4 boundary, 6 OIDC fixture, 8 auth and 98 real PostgreSQL integration entries = **325/325**; 0 failed/skipped. The default compiled API start is now denied unless explicitly labeled development-only and never in production mode; regression harnesses use the explicit development-only flag, not relaxed authorization. Gate test rerun passed. M05 and M06 synthetic benchmark commands ran: M05 12/14 experienced vs 6/14 fresh with one regression; M06 comparison remained inconclusive (p=0.1796875, failed fixture). They establish neither live competence nor certification. M08-specific authenticated Chromium tests passed 2/2 on desktop/mobile, with actual backend and restricted database roles, explicit re-authentication after memory-only session reload, download scope and negative authorization. Full prior browser suite and exact-head hosted evidence must be inspected on the final PR. No paid resources used.

### Hosted CI runner correction
Initial candidate b8c36fd3cff89e595302dfb5d09366294f8b9744: [push run 51985501295](https://github.com/EO7dev/Imbalance/actions/runs/51985501295) and [PR run 51985526535](https://github.com/EO7dev/Imbalance/actions/runs/51985526535) both passed all 325 Node entries including 98 real PostgreSQL integrations and all 34 browser entries (359 total); zero failed/skipped tests. Both jobs nevertheless **failed** the required native physical backup/restore step: Ubuntu 26.04 was selected by the moving ubuntu-latest label and its repositories returned `Unable to locate package postgresql-16` (apt exit 100). Local physical PG16 restore had passed. Corrected the runner label to Ubuntu 24.04 (official image includes PostgreSQL 16), with explicit executable and major-version checks. No backup assertions, migrations, security protections or test gates changed or skipped. Re-run the full workflow against the corrected commit and inspect actual results before claiming hosted success.
