# M02 verification

**Status: full final source local and hosted verification PASSED on tested head `561bcae59c387efd240e7fb9a56a483ce4f99bd2`. This report-only follow-up requires its own exact-head CI. Live authenticated OpenRouter credential/probe and production managed secret-store configuration remain BLOCKED; M02 is incomplete under its strict full release gate. Do not merge as a verified live provider or begin M03 without owner review.**

## Baseline and approval

Main `48e6d393e56be7d61d38d7492b7065df80586924`, tree `306c46c5d7697989915e07f9aa6a9bba05efb114` is the owner-merged M01 tree. Verified exact main [workflow 51839011331](https://github.com/EO7dev/Imbalance/actions/runs/51839011331): all 28 steps, 52/52 Node and 16/16 browser. Owner approved additive M02 contracts, scoped secret vault and development-only activation on 25 December 2026. No new dependency, no changed lockfile, no production credentials.

See [M02 implementation and runbook](M02-IMPLEMENTATION.md). Source slices on dedicated branch `m02/configuration-deployment`: strict contracts/gateway/vault `a1c13ad8a9844e88fcdc91ee2a7371472c086754`; migrations/API/registry `9b863afed8acba9759cdfd329156b7905a9487a9`; Studio/regression workflow `3eedafe4b4a60ac5508e45ad978424197ede6832`; real public catalog correction `9dc4d97884d2737d5133c97d114cce75db63d3da`; explicit rollback `cb2c9d9586b32cc70a97cf89b915fb94bb53541a`; durable usage `96f5133c58dedab277958399aa121ada53d15360`; bounded UI reads `caeceee2fc26028f928c5a14c9aa0ce6d131cb4d`. All trees independently compared to local authorized blobs; main unchanged.

## Actual verification to date

- Clean Node 24.24.0 npm ci 272 packages; unchanged lock and npm audit 0 reported vulnerabilities.
- First full local code/UI suite ran migrations 001–005 and guarded replay, lint/typecheck/build, 87/87 Node (46/46 real PostgreSQL integrations) and 18/18 Playwright (M01 16/16; new M02 desktop/mobile 2/2), exit 0. All failure/cancelled/skipped counts zero in that suite. Initial browser run with concurrent builds was invalidated by Vite HMR and failed both; independent isolated browser suite passed unchanged safety assertions on both layouts. Initial new HTTP assertion expected status 409 for a grant escalation; actual typed FORBIDDEN 403 was correct. Corrected only the new status expectation while keeping exact unauthorized denial asserted, then 7/7 and expanded 8/8 passed.
- Actual public catalog exposed documented numeric field `discount:0`; focused missing-shape test failed before the correction and provider suite then passed 12/12. No actual credential or inference call was used, and discount never lowers the price ceiling.
- Additional deterministic HTTP upgrade/rollback test ran on a separate disposable DB: 9/9 M02 HTTP, 12/12 registry, 1/1 existing M01-to-M02 upgrade. Previous published version is reapproved without deleting immutable history; another employer remains unchanged. Combined rerun after catalog fix passed lint/typecheck/build, all 88 Node and M01 browser (16/16), M02 desktop; M02 mobile failed locating the revoke control after Studio navigation. Reproduced after seeding M01 data: actual provider inventory GET 503, Retry-After 60, Studio visible but card absent. Roughly 144 desktop + 145 mobile API responses by the final revoke, including 4 mobile 503s. Corrected lazy per-agent configuration reads, removed duplicate provider refetch/polling, added read-only refresh on failed inventory. Security cap unchanged. New test asserts no version reads for unopened agents and no rate-limit 503; verifies visible error and real readback after an injected failed read. Added private durable bounded probe usage evidence and late-old-result receipt without credential revival. Fresh M02 HTTP 9/9, registry 12/12, upgrade 1/1 passed. Final combined exact-input run: **89/89 Node, 18/18 Chromium cases** including unconfigured browser 2/2, original M01 authenticated browser 14/14, corrected M02 desktop and mobile 2/2. Desktop/mobile 32.8/32.9 seconds; 134 and 142 successful API responses plus one expected stale-approval 503 each; zero Retry-After on both; ten provider inventory GETs each, down from 17 before failed final read. Only selected agent version scope requested, explicit read-error recovery and revocation verified. All 14 test/build/migration command gates exit 0. Before/after SHA256 and Git-blob manifest of 69 non-document source/build inputs identical: `779ca18e164f02771bba56e51b46bb235c1c9b077f83476723aa3d357f25f7b4`. Full code tree above verified against local; disposable PG stopped.
- Provider fixture simulates upstream transport only. API, actual PostgreSQL, RLS, auth and Chromium are real. No agent execution or paid live calls.

## Executed final local commands

Actual PostgreSQL 16.16 (restricted runtime role, independent M01 upgrade DB) and Chromium. No real provider secrets, no live inference. Node 24.24.0, npm 11.21.3, pinned lock held byte-for-byte.

| Command | Observed |
|---|---|
| npm ci; npm audit --audit-level high | 272 packages; 0 vulnerabilities, unchanged lock |
| npm run db:migrate twice | Migrations 001–005 applied to empty DB; checksum replay passed |
| npm run lint; npm run typecheck; npm run build | All exit 0; architecture checks |
| npm test | 6/6 M01 domain, 12/12 M02 bounded provider/vault |
| npm run test:contracts | 7/7 strict shared schemas |
| npm run test:boundaries; npm run test:secrets | 3/3 boundary tests; defined secret scan passed |
| npm run test:oidc-fixture; npm run test:auth | 6/6 fixture, 8/8 token validation |
| npm run test:integration | 47/47 real PostgreSQL including 25 M01, 12 M02 SQL registry, 9 M02 actual HTTP/provider fixture, 1 upgrade with prior persisted M01 records |
| npm run test:e2e; npm run test:e2e:authenticated; npm run test:e2e:m02 | 2/2 unconfigured, 14/14 original authenticated, 2/2 new authenticated desktop/mobile |
 
No failed, skipped or cancelled tests in final local run; previous failures above retained. All 001–003 M01 migration blobs unchanged; 004/005 were candidate-only prior to merge and any prior disposable M02 candidate database must be recreated rather than rewrite an applied checksum ledger.

## Acceptance classification (observed local code scope)

| Slice | Evidence |
|---|---|
| M02a provider gateway | VERIFIED bounded deterministic transport/response tests and public catalog shape; BLOCKED actual authenticated live inference/tool proposal |
| M02b credential vault | VERIFIED AES-GCM binding, key/secret revision rotation/revocation, redaction, restricted real PostgreSQL and stale response protection; BLOCKED production managed key-store deployment |
| M02c professional configuration | VERIFIED strict schema/SQL bounds, Creator Studio submission |
| M02d immutable versions | VERIFIED canonical fingerprint, tamper checks, publication, explicit pinned version upgrade/rollback, creator-only private fields |
| M02e tool authority | VERIFIED fixed versioned metadata and subset grants, deny scope escalation, no execution; actual credential connectors and approval of executable actions NOT IMPLEMENTED (M03/M04) |
| M02f development deployment | VERIFIED actual real database/browser tests for one-use approval, concurrency, independent employer identities, current exact revision/expiry, suspend/restore/terminate and revocation; no autonomous runtime |
| M02g frontend | VERIFIED authenticated Chromium desktop/mobile, lost-response readback, credential secrecy, provider setup, version review and activation |
| M02h verification | VERIFIED full local and hosted exact-source suite on tested head `561bcae`; report-only follow-up CI and live smoke remain separate |
 
[Draft PR #2](https://github.com/EO7dev/Imbalance/pull/2); dedicated [branch](https://github.com/EO7dev/Imbalance/tree/m02/configuration-deployment). Superseded push [51846643523](https://github.com/EO7dev/Imbalance/actions/runs/51846643523) concluded success; later [51846696228](https://github.com/EO7dev/Imbalance/actions/runs/51846696228) reproduced the mobile revoke-control failure on exact `cb2c9d9`. Neither is final candidate evidence. No owner approval to merge. The final report-head SHA and actual Actions runs will be verified and linked in the PR; no successful checks inferred from queued runs.

## Exact hosted evidence (25 December 2026, 22:11 WAT)

Both hosted workflows on exact head `561bcae59c387efd240e7fb9a56a483ce4f99bd2` independently passed **29/29 steps**, including the exact candidate SHA printed in checkout. Inspected decoded logs, not just conclusions.

| Event | Run and job | Results |
|---|---|---|
| Push | [51847686095](https://github.com/EO7dev/Imbalance/actions/runs/51847686095) · [job 160292949597](https://github.com/EO7dev/Imbalance/actions/runs/51847686095/job/160292949597) | 89/89 Node, 18/18 Chromium, 272 packages, audit 0, no failed/skipped/cancelled; initially slow Chromium installation completed. |
| Pull request | [51847693200](https://github.com/EO7dev/Imbalance/actions/runs/51847693200) · [job 160292972399](https://github.com/EO7dev/Imbalance/actions/runs/51847693200/job/160292972399) | Identical 89/89 Node and 18/18 browser, zero failed/skipped/cancelled, audit 0. |

Both logs recorded M02 desktop 134 HTTP 200 + one intentional stale-approval HTTP 503, mobile 142 HTTP 200 + one intentional stale-approval HTTP 503, **zero rate-limit responses**, 10 provider inventory GETs and one selected version scope per layout. This report-only follow-up does not change runtime, dependencies, migrations, tests or workflow; its own SHA cannot be embedded recursively. [Draft PR #2 current checks](https://github.com/EO7dev/Imbalance/pull/2/checks) identify the final report commit and all actual runs. The live-provider and production managed key-store gates are not yet verified.
