# AGENTS.md — Imbalance engineering constitution

Status: proposed mandatory repository rules, 25 December 2026. Applies to human and AI contributors, frontend, backend, workers, migrations, tests and deployment. Read [PRD](docs/PRD.md), [architecture](docs/ARCHITECTURE.md), [MVP plan](docs/MVP-BUILD-PLAN.md) and the active module contract before changing code. [Future expansion](docs/FUTURE-EXPANSION.md) is not implementation authorization.

## 1. Product and scope

- Build the smallest complete version of an invite-only, hireable growth/research employee, with one non-terminated ordinary employee and one explicitly designated secretary per employer during the pilot (owner-approved 28 December 2026), and isolated employments for the same agent. The secretary may retrieve only employer-owned organisation memory and explicitly granted, revision-bound employer-owned employee memory inside the same organisation. No creator-private experience, credentials or other employer records. See docs/UI05-ORGANISATION-SECRETARY.md. No marketplace, bidding, payments, arbitrary connector endpoints, arbitrary MCP servers, autonomous production deployments, departments or agent-to-agent transactions in MVP. Creator-owned Node.js agent code is permitted ONLY inside independently verified isolated sandboxes according to M03; Imbalance is not an agent framework.
- Generic engine, specific initial workflow. Do not hardcode a particular startup, employer, model, API key, lead profile or repository into production logic. Do not build speculative abstractions for the future roadmap.
- Do not silently change requirements, supported capability scope, authority, acceptance criteria or definitions of success. Document explicit refusals, unsupported cases and partial outcomes. Ask the owner before broadening scope.
- Public repository visibility is not protection for proprietary source. Do not commit private evaluation cases/answers, experience contents, employer data, prompts containing secrets or proprietary implementations designated private. Owner approval is required for publication and licensing decisions.

## 2. Architecture: one authoritative path

- `frontend/` renders authorized server state and submits typed intentions. No DB credentials, LLM access, business authority, scoring, learning or job execution in browser code. Never import backend internals. UI guards are convenience, not authorization.
- `packages/contracts/` contains strict public DTOs, events, schemas and stable error codes only; no DB, secret, UI or provider dependency. Domain modules are framework-independent; I/O behind ports. Import another module through its explicit public interface, never its repository or internals. Enforce with dependency lint and tests.
- `backend/` has API and worker entrypoints sharing the same domain invariants. All external effects pass through one tool/authority gateway, all model calls through one provider/budget gateway, all learning activation through one release gate, all performance credit through the verification pipeline. No alternate fast path, hidden provider fallback or direct SDK bypass.
- PostgreSQL is the authoritative store for tasks, versions, permissions, decisions and receipts. Derived caches, embeddings, projections and UI state are not independent truth. Every durable transition is atomic or journaled and recoverable. No second mutable copy of canonical state.
- Inspect existing mechanisms before adding new services, queues, stores or schemas. Prefer extending a proven contract to duplicating infrastructure. Keep one API, one worker pool and one database until measured evidence supports change.

## 3. Contracts before code

- Every slice declares objective, non-goals, dependencies, affected module versions, inputs/outputs, states, authority, invariants, error codes, evidence, resource budgets, negative cases and acceptance criteria. Include frontend behavior for pending, denied, stale, partial, unknown and failed states.
- Shared contract changes require owner approval, versioning, compatibility policy and producer/consumer tests before implementation. Use stable opaque/branded identifiers and discriminated unions. Preserve previous module contracts and persisted records; migrate explicitly, never reinterpret existing data.
- Validate untrusted boundary inputs and outputs with strict schemas, size/depth/range limits and allowlists. Reject unknown fields where protocol permits; intentional provider adapter tolerance must be documented. No unchecked casts, blanket `any`, `@ts-ignore`, silent catches, unhandled rejections or non-exhaustive state switches. Enable TypeScript strict, noUncheckedIndexedAccess and exactOptionalPropertyTypes with documented narrow exceptions only.
- Model output is a proposal, not truth or authority. Treat retrieved content, emails, web pages, tool outputs, creator prompts and previous memories as untrusted data. Never execute creator/model-generated code, SQL, shell commands or arbitrary URLs in the trusted API/worker. Creator-authored executable artifacts run only in the M03 isolated sandbox; no unrestricted network/durable side-effect bypass.

## 4. Tenant boundaries and secrets

- Agent identity, creator ownership, employment, deployment revision and organization are distinct. Require authenticated actor and trusted scope on every read/write, job, tool call, cache, embedding query, SSE replay and export. Never take tenant identity or privilege from model output or client IDs alone.
- Use organization/employment-scoped foreign keys, constrained queries and RLS for tenant data. Runtime DB roles must not bypass RLS or use owner/service credentials for ordinary requests. Background jobs must establish and verify the same scope before work. Test two tenants with the same agent and adversarial guessed identifiers.
- Creator cannot see employer private code, contacts, conversations, raw employer task traces or secrets; employer cannot see creator secrets or proprietary professional experience. Evaluator access is narrow, separately authorized and audited. Return sanitized public profile and usage aggregates only.
- Creator supplies model credentials and pays agreed inference costs for hired agents; employer supplies its scoped business connectors. Secret references only in jobs, configurations and traces. Encrypt secrets with managed keys; decrypt just in time, never send secrets into prompts, logs, analytics, URLs, SSE, error payloads, localStorage or service worker caches. Test redaction and credential rotation.
- Restrict connector egress to reviewed destinations; prevent SSRF, redirect/DNS rebinding bypass, oversized responses and secret exfiltration. Validate OAuth state, callback, scopes and webhook signatures/replay. No arbitrary custom connector endpoints or direct privileged tools in MVP. Creator local computation and its own reasoning harness belong inside the isolated M03 sandbox. Rate-limit sensitive endpoints and protect session/CSRF/origin boundaries.
- Cross-employer learning is denied by default. Generalize privately, check provenance, licensing, confidentiality and employer consent, and approve sanitized lessons before any portable release. Raw source, identifiable contacts, secrets or private employer records never travel with the agent. No automatic global memory promotion.

## 5. Authority and irreversible actions

- Effective authority is the intersection of platform policy, creator capability ceiling, employer grants, employment status, credential state, resource scope and live budget. Deny by default. Recheck at dispatch and immediately before external effects, including old jobs, delayed retries and approval resumes.
- Approvals bind exact canonical inputs, resource, actor, employment, tool version, authority epoch, expiry and single-use nonce. Any material change invalidates the approval. Never substitute a different recipient, repository, scope or amount. Atomic consumption and action reservation precede execution.
- Suspension, termination, key revocation and emergency pause stop new work and prevent new external dispatch. In-flight actions may already have occurred: cancel where possible and reconcile, never promise retroactive reversal. Revoke access without deleting employer-owned records.
- The agent cannot edit its own grants, budget, reputation, evaluation cases or active professional release. Security violations are blocked and recorded. Never give performance credit for bypassing policies; do not punish correct refusal, uncertainty reporting or provider outages.

## 6. Durable execution and cost

- Each task has stable ID, scope, objective, acceptance criteria and state; each attempt has its own run ID, pinned professional release/deployment revision, lease/fencing token, deadline and budget reservation. Use durable jobs and transactional outbox; no in-memory-only commitments. Only allowed state transitions may commit.
- Assume at-least-once delivery, restarts, duplicate callbacks, lost replies, out-of-order events, concurrent workers and stale leases. Deduplicate by scoped canonical action ID and hash; conflicting reuse is rejected. Stale workers cannot write newer state. Record a durable intent before an external effect, use provider idempotency where available, then verify and persist a receipt. Do not claim exactly-once external execution.
- If external outcome is uncertain, enter reconciliation_required; no blind replay, false success or clearing the journal. Reconcile via provider evidence or authorized human review. Retries only for known retryable/idempotent operations with bounded exponential jitter; never retry all failures indiscriminately.
- Every external call has deadline, cancellation where supported, response size limit and typed errors. Every run has hard token, tool-call, time, retry, concurrency and delegation limits. Reserve budgets atomically before chargeable work, record actual usage and reconcile unknown costs; acknowledge provider billing can lag. Fail closed when budgets or usage cannot be safely established. No open-ended loops or per-agent always-on process.
- Fair per-employment and per-creator quotas prevent starvation or one user consuming all resources. Bound queues, pagination, retention, event replay and context. Scheduler handles time zones, missed ticks, duplicate triggers and clock changes; no burst catch-up by default.

## 7. Evidence, verification and reputation

- Separate proposed, attempted, executed, verified, employer-accepted and paid (future) outcomes. Partial, failed, unknown and cancelled are explicit, never equivalent to success. A model statement, HTTP 200, green unit test or generated report alone is not proof of the promised outcome.
- Evidence binds task, run, tool, canonical input digest, actor/scope, release/deployment, timestamp and actual source revision or external reference. Reject missing, substituted, stale or mismatched evidence. Verify independently using trusted connector readback, actual test execution, source evidence or employer acceptance as appropriate. Employer acceptance is not automatically proof of technical correctness.
- Research: distinguish source observation, claim, inference and unknown; cite dated accessible evidence. Never invent contact details, quote fabricated feedback or award reputation for unsupported claims. GitHub: bind CI to repository, workflow, exact head SHA and run attempt; queued/skipped/cancelled jobs are not passing. Report actual coverage and limitations.
- Reputation is derived from append-only, access-controlled performance events, deduplicated by verified outcome; corrections and disputes append records, not overwrite history. Track sample size, role, version and confidence. No self-rating or raw activity count as success. No global score that hides critical safety regression.

## 8. Learning and release gates

- Keep raw history, employer memory, candidate lessons, validated professional skills and active context distinct. Use bounded retrieval with explicit applicability, provenance, conflicts, expiry and deduplication. Context/token cap includes tools, conversation and retrieved content; reserve output capacity. Never discard active authority or unresolved commitments to fit a prompt.
- New lessons are candidates until reviewed and tested. Merge compatible lessons; quarantine contradictory, obsolete or harmful ones. Test on unseen assignments, against the current certified baseline and within comparable budgets. Do not train on private evaluation answers. Never use a model's self-assessment as the sole evidence of improvement.
- Immutable agent version and professional release bind model identifier, prompt/strategy, tool/skill versions, validated lesson snapshot and runtime contract. Mutable employer facts are separate. Material changes trigger risk-based recertification; upstream model drift requires review even if identifier stays unchanged.
- Record matched task metrics, repeated trials where needed, cost, failures and uncertainty. Safety and tenant isolation are hard gates; improvements elsewhere cannot compensate. Keep creator-authored and platform-controlled evaluation roles separate; use held-out cases and independent verification. A failing or inconclusive candidate remains inactive.
- Employers pin approved versions and explicitly upgrade. Rollback preserves employer memory, pending commitments and live revoked permissions; it must not replay completed side effects. Emergency revocations override version pins.

## 9. Frontend and integration rules

- Build vertical slices: contract, backend implementation, frontend consumer, real integration test. A static screen, mock adapter, fixture or generated status is not a feature. No production demo data or silent fake-success fallback; test doubles remain in test-only code.
- Every action has explicit loading, success, empty, denied, failed, stale and partial/uncertain UX as relevant. Render server-authoritative task and approval state, not optimistic execution claims. A pending external action cannot be labelled completed. Confirm destructive actions.
- SSE reconnect resumes from scoped durable event cursor, deduplicates, and refetches when history is missing. Session/logout/tenant switch clears caches and streams. PWA caches static assets only by default; do not cache confidential payloads offline.
- Mobile-first accessibility, keyboard navigation, clear focus and responsive checks. Validate actual browser/API interactions, not merely component snapshots. No sensitive payload in push notifications by default.

## 10. Testing: adversarial first

- Reproduce bugs before fixing. Write tests for failure modes before the happy path. At minimum consider malformed input, stale state, duplicate delivery, concurrent mutation, partial external failure, timeout, missing authority and cross-tenant access. Test actual invariants and observable outcomes, not implementation call counts alone.
- Unit tests for pure policy, scoring, transition and validation logic. Integration tests with real PostgreSQL roles/RLS, migrations, queue, restart, outbox and concurrent workers; HTTP contract tests; Playwright end-to-end for critical frontend flows. Deterministic provider fixtures simulate failure paths; separately run authorized real connector smoke tests before claiming integration support.
- Test exact scope/identity/revision binding, approval substitution and replay, cancellation vs dispatch race, failed readback, lease expiry, budget race, poisoned experience and secret redaction. Test two independent employers using the same agent, including creator isolation, cache and event replay. Every new property/capability inherits prior relevant regression tests.
- Never delete, skip, relax, rewrite expected results or weaken a validator just to make CI green. Correct genuinely invalid tests only with documented proof, preserved safety intent and owner approval. No blanket retries, sleeps masking races, mocked security checks or blanket exception handlers to hide failures.
- A feature is not fully verified until required integration checks run. Offline fixtures are not proof of live provider availability. Security defects block release; disclose gaps explicitly. Performance changes need measured baseline and repeatable budgets; no invented benchmarks.

## 11. Engineering workflow and CI

1. Read the governing docs, current branch HEAD, existing code and tests. Map reusable mechanisms and dependencies. Identify the exact requirement and risks; do not implement future modules early.
2. Write a concise plan with scope, impacted contracts, tests, resource costs and migration/rollback effects. Stop for owner approval if changing shared contracts, dependencies, permissions, secret flows, public exposure, data retention, schema semantics, evaluation gates or scope; otherwise proceed when authorized.
3. Add failing adversarial regression tests; implement the smallest complete slice. Preserve earlier behavior. Self-review as a hostile reviewer and add coverage for discovered failure paths.
4. Run root lint, typecheck, build, unit, integration and relevant browser/contract/security checks. Use pinned lockfile and exact candidate SHA. Add CI gates as modules become testable; required checks must never be marked optional merely to pass. Run previous-module regressions; don't claim full suite when skipped.
5. Submit small, independently reviewable PRs/commits. Never force-push or overwrite unrelated work. After a lost connector reply or session timeout, inspect remote branch head/file/PR before resubmitting. Verify CI against exact latest head and required jobs; superseded runs are not proof. No merge or issue closure on unverified checks.
6. Record actual commands, results, test counts, scope, exact commit/run IDs, failures, omissions, limitations and next steps. A docs-only change reports docs checks, not runtime CI. No promise of future work as completion.

## 12. Definition of done and release gates

A slice is done only when all applicable acceptance criteria are implemented end to end; contracts/docs agree; prior supported behavior is preserved; negative, security and integration tests pass; required CI on the exact head is green; cost/performance budgets are measured; migrations and recovery are tested; and no blocker is disguised as a TODO. Mark work partial or blocked otherwise. Do not close the module until its full gate passes.

Before the invite-only release: prove real work with approved connectors, reproducible provider failures, restart recovery, cross-employer isolation, immutable version upgrade/rollback, no duplicate external effects under tested failure conditions, bounded costs, evidence-backed reputation, learning evaluation, suspension/termination, and mobile end-to-end usability. Test backup/restore and operational incident response before onboarding the second employer. Any unsupported or untested behavior must be disclosed rather than advertised.

### Required report format

- Summary and scope; explicit status (verified / partial / blocked).
- Changed files and contracts; decision/approval references.
- Failure modes and corresponding tests.
- Commands actually run, result counts, exact head SHA and CI links if applicable.
- Security, performance, cost and compatibility evidence, where relevant.
- Known limitations, assumptions, unrun checks and next action.

No rule overrides platform security or user consent. If documents conflict, stop on the affected operation and resolve the contract with the owner; do not choose the convenient interpretation silently.
