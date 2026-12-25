# M01 verification report

**Status: LOCAL AND HOSTED CODE VERIFICATION PASSED on the tested candidate; the isolated managed-provider acceptance smoke passed within the documented M01 scope.** The documentation-only follow-up itself still requires exact-head CI before final sign-off. No M02 work is authorized by this report. This report distinguishes actual executions from intended behavior. The owner has not approved merging.

## Initial repository and recovery

- Public repository: [EO7dev/Imbalance](https://github.com/EO7dev/Imbalance).
- Initial remote: only `main`, at `38266dd986dc53c9bc4e596143ec91ee47f51358`, one initial commit/README, no M01 files or Actions runs. Independently inspected remote branches, commit, recursive file tree, workflow runs and cloned the exact initial main.
- Original source: `Imbalance-M01-verification-ready.zip` (96,262 bytes, SHA-256 `1073dd8b3e28c3e2f4703256e66a5446676be49bcc0d3c0a404ae870e9136481`), recovered exactly. Archive path traversal and symlink checks passed. The remote README contained only the heading; richer recovered README preserves that heading. No unrelated remote files overwritten.
- Dedicated branch: `m01/verification`. Governing docs commit `10d35fce4bc52c1e7cc093af53cefc963571b20d`; workspace lock commit `e506e47e12335a24a46cbf35f62c1dea797082a6`; backend recovery `45de10032b6e341cc44c501d5c99bbe0e0395795`; frontend recovery `f44fc764c17a75fe19fb19bb7be29963bbd7baf8`. Each commit was verified against its remote branch head and recursive tree. Main untouched. Adversarial test commits: `463259afe4c94c4ce10a4ef3a824c284e4088199` and `fbe95a98124efffd777aeaa667750beb8d9f6cbf`. Tested release candidate `65be8655c7b67ad4cd6269900e2dda2696388517` (tree `d6b510a2d0d526d9f8d019f38d5c88ee6c246f95`), 60/60 local tracked blobs hash-matched the complete remote recursive tree. [Draft PR #1](https://github.com/EO7dev/Imbalance/pull/1) is open; main remains at its initial commit.

## Owner-approved changes and observed defects

| Defect / initial blocker | Minimal correction and evidence |
|---|---|
| Interrupted uploads; M01 absent | Exact source recovered; branch-only, individually hash-verified blobs and small fast-forward commits. |
| No Node 24 lock/install | Node 24.24.0, npm 11.21.3. Generated lock from declared workspaces, verified registry integrity/optional bundled packages and workspace links. Clean npm ci installed 272 packages. |
| High-severity Drizzle identifier SQL injection advisory [GHSA-gpj5-g38j-94v9](https://github.com/advisories/GHSA-gpj5-g38j-94v9) | Owner approved only Drizzle 0.45.4 (from 0.44.7). Reviewed lock diff: only backend manifest resolution and Drizzle package changed. npm ci passed; npm audit reported **0 vulnerabilities** at verification time. Patched lock SHA-256 `38f67ddb660058f66f181a695f98485ee398c3250a205aa300ae5f90654cc5c4`. |
| Compilation/lint failures | Fastify error handler treated unknown as typed error; Drizzle row generic claimed arbitrary row shape; lint errors on redundant Boolean and immutable test variables. Narrow unknown/row validation, no unsafe casts or suppression. Strict semantic checks include tests/configs. |
| ID probing and grant replay | Owner approved scoped consent and revision-bound membership. New 256-bit one-use consent codes, hashed storage, exact agent/org scope, 15-minute expiry, bounded issuance, no raw code in DB/audit. Migration 002 removes legacy bare-ID mutation functions. Migration 003 refuses pending legacy invites without consent but preserves accepted IDs/replay. Revision-bound revoke/regrant and atomic audits. |
| Runtime role startup not sufficiently restrictive | Reject owner/migration role, privileged role flags/memberships, database/schema CREATE, table/column mutation and grant options, unexpected executable functions and missing RLS/consent protections. Real permission perturbation regressions. |
| SQL timestamp representation rejected by strict DTOs | Real PostgreSQL initial primary suite produced 3 pass/3 fail; installed Drizzle returns raw timestamp text (native pg can return Date). Explicit UTC ISO projection in SQL preserves strict DTO validation; subsequent primary suite 15/15. |
| Signed claim and key fetch weaknesses | Reject impossible dates/future iat, malformed subjects, malformed audience and invalid issuer configuration. Bounded decoded JWKS 64 KiB and four-second retrieval, no redirect; known outages fail closed with typed UNAVAILABLE. Existing 5-second clock tolerance and key cache documented. |
| Unknown client mutation outcome | One in-form command reconciliation hook retains exact input/key and refuses substituting a different creation/grant after uncertain transport; no automatic retries or persisted consent codes. Explicit unknown status. |
| Migration failure recovery and DB durability | Checked immutable applied checksums, missing file, bounded contiguous migration filenames, committed messages only after acknowledged transaction. Failure and lost commit/rollback uncertainty surfaced. Tested rollback, connection termination and API process restart. |
| Browser initially unable to complete synthetic sign-in | Independent real browser run: 4/14 authenticated cases passed; 10 failed after fixture account selection. Chromium diagnostic identified CSP form-action self blocking the cross-origin redirect to the configured callback. Test-only CSP corrected to permit only the fixed configured local callback in addition to self; the fixture continues to reject other redirects. A separately authored state-substitution test was corrected to modify the actual issuer 303 response (Playwright route on redirect destination did not intercept); assertions remained unchanged. Independent browser rerun passed 14/14 and final root rerun passed 14/14 including explicit viewport geometry checks. |

## Executed final local verification

**Exact patched source and dependency manifest:** SHA-256 source manifest was identical before/after the 19:42–19:44 WAT complete local rerun. Runtime/test/package/config source manifest (excluding docs and the subsequent workflow-only exact-checkout change) was independently hashed. Tested implementation/test branch commit: `fbe95a98124efffd777aeaa667750beb8d9f6cbf`. Local complete suite exit 0. The initial 19:36–19:38 run and its failures are preserved. All checks below use real installed dependencies (Node 24.24.0), actual PostgreSQL 16.16, and native Chromium 158.0.8127.0. No skipped/cancelled Node tests. Both layouts explicitly observed no horizontal viewport overflow, visible controls and minimum 44px action height in actual workflows.

| Gate and command | Observed result |
|---|---|
| `npm install --package-lock-only --ignore-scripts`, approved `npm install -w @imbalance/backend drizzle-orm@0.45.4 --save-exact --package-lock-only --ignore-scripts`, `npm ci` | VERIFIED; exact lock reviewed, 272 packages installed |
| `npm audit --json` | VERIFIED; high advisory present before approved update, 0 reported after update |
| `npm run lint`, `npm run typecheck`, `npm run build` | VERIFIED; full application / test semantic checks and frontend/backend/contracts build |
| `npm test` | VERIFIED; 6/6 domain lifecycle tests |
| `npm run test:contracts` | VERIFIED; 4/4 strict shared-schema tests |
| `npm run test:boundaries` | VERIFIED; 3/3 source and package boundary tests |
| `npm run test:secrets` | VERIFIED defined patterns/manual placeholder review; no real secrets supplied or found (not a claim that any scanner proves absence) |
| `npm run test:oidc-fixture` | VERIFIED; 6/6 TLS fixture/PKCE tests, exact redirect CSP regression |
| `npm run test:auth` | VERIFIED; 8/8 signed-token / real HTTPS key fetch tests |
| `npm run db:migrate` twice | VERIFIED; fresh migrations 001–003 and checksum-guarded rerun |
| `npm run test:integration` | VERIFIED; **25/25** Node integration tests, includes 15 primary HTTP/SQL, 9 DB/migration, 1 real compiled API process restart. No failed/skipped. |
| `npm run test:e2e -- --workers=1` | VERIFIED; 2/2 unconfigured auth refusal (desktop and mobile) |
| `npm run test:e2e:authenticated` | VERIFIED after correction. Initial run 4 pass /10 fail; independent corrected 14/14, final root 14/14 (7 desktop, 7 mobile), explicit viewport geometry. No skipped/cancelled. |
| GitHub Actions exact final SHA | VERIFIED on source candidate `65be8655c7b67ad4cd6269900e2dda2696388517`: push and PR workflows succeeded, all 28 job steps success in each, checkout verified SHA, decoded logs reviewed. See hosted evidence below. |
| Actual managed-provider smoke test | VERIFIED with owner-approved isolated Auth0 development tenant; see live evidence below. |

Local aggregate: Node reports 52/52 across six suites; Playwright 16/16 across two profiles/suites (2 unconfigured, 14 authenticated); all 14 command gates returned exit 0. Actionlint 1.7.11 verified the workflow YAML. The actual local test runner used the existing native Chromium via PLAYWRIGHT_CHROMIUM_EXECUTABLE; GitHub CI uses its managed Chromium.

## Acceptance matrix

| Requirement | Classification / actual evidence |
|---|---|
| Source recovery, independent agent identity and creator ownership | VERIFIED; actual authenticated creation, same-agent employment linkage and scoped queries |
| Server-authoritative organization resource ownership and independent agent/employment/deployment records | VERIFIED; real SQL composite FKs, separate IDs, owner/membership checks and creator isolation |
| One agent employed by two organizations; one non-terminated employment per organization | VERIFIED; independent actual relationships, concurrent accepts and partial unique index; suspended relationship retains slot |
| Targeted expiring consent and invitation expiration/revocation/single-use/legacy refusal | VERIFIED; real SQL/API tests include wrong scope, unknown ID probing, same command replay, concurrent accept/revoke, consumed consent and legacy pending denial |
| Server-side authentication and token verification | VERIFIED for missing/malformed/expired/forged, wrong issuer/audience/type/signature, impossible dates, malformed subjects and remote TLS failures; bearer tokens remain valid until expiration where signing key is trusted |
| Invalid OAuth redirect and state / consumed callback | VERIFIED actual signed-code state substitution and consumed callback replay in desktop/mobile tests, fixture invalid redirect/PKCE and missing-state refusal; live managed-provider smoke separately verified below. |
| Provider-specific managed-provider login, expiry, logout and revocation | VERIFIED: real Auth0 login/exchange, logout, blocked new login (provider audit), original bearer expiry, immediate employer membership revocation on new requests. |
| Immediate global invalidation of an already-issued bearer, sender-constrained tokens, refresh rotation | NOT IMPLEMENTED; these are not capabilities of the approved M01 short-lived bearer contract. Provider account blocking does not invalidate an already-issued otherwise-valid bearer. No refresh token issued; offline access disabled. |
| Real PostgreSQL restricted runtime role and scoped RLS | VERIFIED within documented threat model; ordinary role lacks grants, ownership, RLS bypass, role memberships; same physical pooled connection local actor settings erased on commit/rollback |
| Tenant A/B and creator/employer boundaries, guessed IDs and unauthorized error redaction | VERIFIED API/SQL adversarial cases using multiple independent users; foreign resource 404, bilateral consent without existence oracle; no employer-private agent configuration API exists in M01 |
| Membership revocation, delayed grant replay and authorization immediately on new requests | VERIFIED real DB/API revision and consent tests and real browser collaborator grant/revocation. |
| Idempotent commands, conflicting keys, simultaneous organization creation/acceptance, stale lifecycle updates | VERIFIED; same-key replay, duplicate accept, one-slot constraint and audit counts |
| Concurrent suspension/termination, valid/invalid restore and irreversible terminate | VERIFIED real API/DB concurrency, revision transitions and original consumed invite replay |
| Non-executable deployment records | VERIFIED domain invariant, DB draft-only check, orphan rejection; no agent execution process in scope |
| Transactional audit records, interruption/rollback and migration recovery | VERIFIED database role, one audit per effect, pre-commit rollback, terminated connection, failed pending migration, corruption/missing-file refusal and replay |
| Application restart | VERIFIED via two genuinely distinct compiled API processes, local TLS identity provider, renewed token, persisted ID and exact idempotency; foreign actor still denied |
| Strict schemas, frontend/backend/shared contracts | VERIFIED lint, semantic TS, boundary and contract tests; no test-only issuer in production source |
| Real authenticated E2E desktop/mobile, organization switching, consent, employer isolation and revocation, lifecycle, page reload | VERIFIED both browser profiles after correction and independent complete rerun; actual sign-in, workspace creation/switching, creator agent, targeted consent/acceptance, independent employers, collaborator revocation, suspend/restore/terminate, reload/reauth identity/data and lost-response reconciliation. Explicit layout assertions for viewport width, no horizontal overflow and 44px actions. |
| Secret exposure and reproducible install, full build | VERIFIED defined scan, reviewed lock with no non-placeholder credentials, current audit 0 and build |
| Exact final GitHub Actions, final commit, pull request | VERIFIED for source candidate `65be8655c7b67ad4cd6269900e2dda2696388517` and draft PR #1; documentation-only follow-up must itself rerun CI on its new head. No merge authorized. |

## Hosted evidence on the verified source candidate

Observed 25 December 2026, 19:49 WAT. Both GitHub-hosted runs checked out the exact candidate `65be8655c7b67ad4cd6269900e2dda2696388517`; source SHA explicitly printed and matched the PR branch head. Verified every job and step (all 28 each completed successfully), then inspected decoded logs, not just the green conclusion.

| Event | Exact run and job | Log results |
|---|---|---|
| Push | [Run 51831402054](https://github.com/EO7dev/Imbalance/actions/runs/51831402054), [job 160240833481](https://github.com/EO7dev/Imbalance/actions/runs/51831402054/job/160240833481) | 52/52 Node, 2/2 unconfigured + 14/14 authenticated browser; 0 failures, skips, cancellations; npm ci 272; audit 0; all migrations and replay, lint/typecheck/build passed. |
| Pull request | [Run 51831428876](https://github.com/EO7dev/Imbalance/actions/runs/51831428876), [job 160240918841](https://github.com/EO7dev/Imbalance/actions/runs/51831428876/job/160240918841) | Same exact candidate SHA and results: 52/52 Node, 16/16 Playwright; 0 failures, skips, cancellations; audit 0; all 28 steps passed. |

The full runtime/test/lock/CI source revision is recorded above. This documentation follow-up records actual verified runs, and is not a change to code, dependencies, migration, tests or workflow. Its own commit SHA cannot be recursively embedded in the document; [current draft head and checks](https://github.com/EO7dev/Imbalance/pull/1/checks) will identify its separate exact-head CI. No claim of approval to release or merge.

The subsequent report-only head `c0bcf1e0f42eb797ecb5d86e04886419c14c7427` also passed both fully executed workflows: [push 51831894468](https://github.com/EO7dev/Imbalance/actions/runs/51831894468), [PR 51831898507](https://github.com/EO7dev/Imbalance/actions/runs/51831898507). Each exact checkout logged 52/52 Node and 16/16 Playwright, audit 0 and all 28 successful steps.

## Live managed identity provider (25 December 2026, WAT)

Separately from the synthetic issuer suite, the owner approved a dedicated Auth0 development tenant, test-only public SPA and isolated API. No production credentials, real employers, card or paid feature were used. Actual hosted discovery returned HTTP 200 and S256 support. The SPA used the exact loopback callback, origin and logout URL, authorization-code/PKCE with state, explicit dedicated audience, RS256 RFC 9068 `at+jwt` token and 120-second lifetime. No client-credentials grant, no refresh/offline access and no public registration were enabled for this test. Deployment settings and public signup/email verification for a production rollout are not verified by the sandbox.

Execution: fresh disposable PostgreSQL 16.16 with separate nonprivileged app and migration roles; `npm run db:migrate` twice; `node backend/dist/entrypoints/api.js`; run actual frontend via `node ../node_modules/vite/bin/vite.js` in frontend, supplying the dedicated issuer/audience/client settings from the runbook. Use the actual Chromium browser and separate contexts with synthetic accounts; no substituted provider responses, backend mocks, or weakened TLS validation. Browser proxy initially failed transport/TLS; the environment's configured root CA was installed in the isolated browser trust store, then actual hosted authorization succeeded.

| Live check | Evidence |
|---|---|
| Authentication | Three independent synthetic subject identities; actual provider token exchanges HTTP 200; issuer, audience, client, PKCE S256, RS256 type and 120s expiration checked; no refresh token returned. Real API /me HTTP 200. |
| Tenant and employment boundaries | Two real organizations; same agent employed by both with distinct deployment records. Foreign organization before consent and after bilateral consent HTTP 404; collaborator before grant 404, after acknowledged grant 200, first request after acknowledged revoke 404 while the same bearer still authenticates /me 200. |
| Lifecycle | Suspended, restored, and terminated one employment; the other employer remained unchanged. |
| Logout | Local sign-out hid private UI; actual upstream SSO and explicit test-application consent allowed reauthentication with the persisted workspace. Actual provider OIDC logout yielded HTTP 302 and the next authorization required credentials. Provider audit confirmed successful logout. |
| Provider account blocking | Administrator blocked the synthetic collaborator; provider dashboard confirmed the state. At 20:13:44 WAT its actual audit event recorded Failed Login, reason user is blocked, for this synthetic user and test SPA. An already-issued original bearer still returned /me 200 with 93 seconds remaining, as expected. No claim of instantaneous bearer revocation. |
| Original issued bearer expiry | A distinct isolated live employer session acquired the original actual token; /me HTTP 200 before expiry. After its actual expiration plus six seconds (124-second wait), replay of that identical bearer returned HTTP 401; focused smoke exited 0. |
| Test cleanup | All three synthetic test accounts are blocked; verified their provider status. Disposable API/frontend and database processes stopped. The test tenant remains isolated for a future owner-authorized retest; no credentials in the repository. |

Initial live browser orchestration failed on a grant read before the acknowledged mutation, on an unnecessarily strict document load event, and on expecting the blocked-user message in browser DOM; these are preserved as failed diagnostic runs, not counted as successful executions. The acknowledged grant/revoke and full lifecycle passed after fixing the diagnostic synchronization; actual Auth0 audit independently establishes the denied blocked login. The stable code/test/CI tree was not changed to accommodate the managed provider. Live smoke is a separate evidence-based acceptance exercise, not added to the 52+16 automated suite counts. Production deployment still requires its own approved identity configuration.

## Trust and limitations

- RLS protects properly scoped and accidentally unscoped runtime queries. A compromised backend or stolen runtime DB credentials can establish arbitrary custom GUC actor claims; this is explicitly the existing trust architecture, not defense against credential compromise. Keep DB behind private networking, use TLS and restricted credentials (no browser access). Role guard tests do not claim independent malicious SQL principals cannot forge the trusted API context.
- No general durable command ledger across page reload (M03); UI locks unknown in-form operations to reconcile the same key; after navigation loss of key inspect authoritative records before a new request. No arbitrary new scopes, provider fallback, payment or agent execution.
- Single-process rate limits bound request/authentication abuse; no distributed global rate limit or load-balancer proxy trust assumption. Scope and resource constraints are enforced at the database.
- The fixture is not a managed provider; independent live Auth0 evidence above verifies the approved isolated configuration. No instantaneous global bearer revocation or refresh-token rotation is implemented. The provider block stops new authentication, not a previously issued unexpired token; organization membership is verified immediately against authoritative database state. A production deployment requires production HTTPS, dedicated identity settings, and a fresh deployment smoke.
- The verified source candidate SHA and actual Actions run links are recorded above. This report-only follow-up must have fresh exact-head CI before release. Current PR checks identify the final report commit; the owner receives the exact final SHA and observed run links separately.
