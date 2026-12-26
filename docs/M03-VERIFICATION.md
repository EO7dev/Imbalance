# M03 verification — PARTIAL / release blocked

M03 is a creator-owned execution infrastructure, **not a universal agent framework**. Owner approved the additive contracts and E2B-first provider on 26 Dec 2026 00:29 WAT; approved exact dependency e2b@2.68.0 at 00:37 WAT. No M04 execution, marketplace, professional learning or production deployment.

## Baseline and candidate

- M01/M02 main `fa1408feb61728ff2889ea8741b9b481273ca9f2` has 107/107 tests and 29/29 exact hosted job steps verified from [run 51858858584](https://github.com/EO7dev/Imbalance/actions/runs/51858858584). Its tree was independently checked: all 79 blobs. Previously applied migration 001–005 and old M01/M02 tests are unchanged; the boundary test file only gains an additional M03 case.
- M03 source candidate `6adcadf22cb68e1788f2bd9bd36bc4472704664f`, tree `6b2d1f11a970e561896aa2d384e8e55e2c7c5281`: all 120 blobs checked against staged input manifest. Docs contract commit `0d15014e463d088f439748e1ae017bca67e58cd6`. Source grouped as coherent tested candidate (no intermediate removal of test gates, no force-push).
- Clean Node 24.24.0/npm 11.21.3 `npm ci`: 289 packages; reviewed lock diff adds the SDK workspace and owner-approved e2b exact dependency/transitive graph, no existing resolution version changed. `npm audit --audit-level high` found 0 vulnerabilities. Lock SHA256 `01ceb572329e9fbb82b1f00443d9db1454b9318d831b933e71d5c973deb7d0fa`. No new secret in source.
- Real PostgreSQL 16 disposable cluster with separate app, migrator, worker roles, migrations 001–008, exact checksum replay. Chromium 158 desktop/mobile. Final full run 00:39:20–00:43:39 WAT, all command gates exit 0. Initial Chromium binary missing and provider CDN returned 403; isolated Chromium executable recovered outside repo. Tests and assertions preserved.

## Executed evidence

| Gate | Actual result |
|---|---|
| npm run db:migrate twice | VERIFIED: clean migrations 001–008 and identical checksum replay |
| npm run lint; npm run typecheck; npm run build | VERIFIED full app and SDK, boundary rules |
| npm test | VERIFIED 6 domain + 12 M02 + 28 M03 artifact/sandbox/worker + 10 SDK/reference = 56/56 |
| npm run test:contracts | VERIFIED 12/12 strict contracts including M03 protocol |
| npm run test:boundaries; npm run test:secrets | VERIFIED 4/4 architecture checks; defined secret pattern scan passed |
| npm run test:oidc-fixture; npm run test:auth | VERIFIED 6/6 + 8/8 |
| npm run test:integration | VERIFIED 53/53 real PostgreSQL, including 47 prior integration, 5 runtime and 1 registry aggregate/subtests |
| npm run test:e2e; npm run test:e2e:authenticated; npm run test:e2e:m02; npm run test:e2e:m03 | VERIFIED 2 + 14 + 2 + 2 = 20/20 actual browser, two M03 desktop/mobile blocked-state cases |
| total | **139/139 Node and 20/20 browser**, no failed, skipped or cancelled |
| GitHub Actions exact report-head | PENDING; report this only after actual workflow result |

Tests for SDK, E2B lifecycle adapter and provider calls use explicit deterministic fixtures, not production fallback. Reference agents used real trusted local stdio processes because they are repository-authored synthetic examples; this does not establish hosted execution of untrusted creator code. PG/browser tests exercise actual backend, DB roles, OIDC fixture sign-in, isolated memberships, GitHub consent blocked artifact request, lost response readback and foreign scope denial. Runtime SQL fixture uses synthetic installation and ready-artifact test rows only; no actual provider authorization or execution claim. The untouched M02 real-model and production vault smoke remained owner-deferred.

## Acceptance classification

| Slice | Classification and evidence |
|---|---|
| M03a SDK/contract | VERIFIED strict bounded protocol, CAS checkpoints, assignment/message/scheduled handler, typed capability requests, progress/deliverable, explicit failures; references actual stdio and independent harnesses |
| M03b artifact packaging | PARTIAL: VERIFIED exact Git source/tree/lockfile/path bounds, registry-only immutable source and content digest, worker-only storage verification, actual GitHub REST/npm reader interfaces and adversarial transport fixtures. BLOCKED live GitHub installation approval and secure token injection, provider-attested separate isolated build adapter/locked offline dependency staging and trusted regular output extraction. Creator UI requests explicitly blocked, not fake ready. |
| M03c sandbox | PARTIAL: VERIFIED provider-independent port and actual pinned E2B SDK structural composition, fixture strict policy, TTL, no ingress/egress/secrets, bounded staging, wrong scope/unknown create and cleanup. BLOCKED actual provider account/template attestation, external isolation, kill/readback, resource and cost checks. Unverified environment cannot start worker. |
| M03d durable execution | VERIFIED actual PG task idempotency, two employments, scheduler dedup/no burst, fenced leases, bounded restart and checkpoint CAS, cancellation/suspension. BLOCKED real sandbox execution and uncertain external reconciliation release. |
| M03e capability authority | PARTIAL: VERIFIED strict gateway request/type/ordinal binding, live scope checks, default-deny, distinct worker role, no network or credential fallback. NOT IMPLEMENTED actual approved external connector and model dispatch, argument-bound approval execution/settlement (refused). M02 provider probe does not count as general inference gateway. |
| M03f budgets | PARTIAL: VERIFIED aggregate lifetime reservations and M02 per-run ceiling intersection, bounded conservative resource reservation, uncertain outcomes keep budget and further runs blocked. BLOCKED actual sandbox billing receipt and reconciliation, model/tool spend. |
| M03g deliverables/evidence | PARTIAL: VERIFIED scope/fence/ordinal, content hash, bounded storage, submitted vs verified distinction, actual DB persistence. BLOCKED independent verification of real sandbox outcomes; no production success claims. |
| M03h frontend | PARTIAL: VERIFIED actual desktop/mobile tests for blocked artifact request/response reconciliation, isolation across two employers and unavailable work, typed pin/approval/schedule/task UI. BLOCKED real executable deployment and successful runtime workflows. |
| M03i | PARTIAL: reference agents, 139 Node + 20 browser passed. Real E2B malicious-code isolation tests and two-employer real execution not independently verified. |

## Live access and remaining gates

Owner allowed EO7dev GitHub identity for free-only isolated E2B testing at 00:40 WAT. Sign-in succeeded with read-only profile/email OAuth scopes; E2B Hobby dashboard verified **$100 available credits, $0 usage, no cards, no invoice**, zero sandboxes. No new paid upgrade or duplicated account. Local secure ephemeral test input could not be reached by the remote browser loopback (connection refused); no E2B API key created or exposed, no live provision attempted, no credit consumption. A separately approved, narrow temporary CI secret/diagnostic is a possible next step, not permission to deploy long-running or production agents. Provider test must inspect current project readback and strict denial of all IPv4/IPv6, DNS, private ingress, actual resource caps, bounded TTL and cleanup; a diagnostic default template must never be treated as production Node 24 attestation. Production still blocked if any guarantee fails. No worker secret or provider attestation may be minted based solely on fixture evidence.

Open dedicated draft PR; do not merge/close M03 until all required gates pass or owner explicitly revises scope. No M04, production or live OpenRouter started.
