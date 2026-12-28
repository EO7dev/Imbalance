# Imbalance — MVP engineering build plan

Version 0.2 | Status: M03 owner-approved correction | 26 December 2026

This plan implements the [PRD](PRD.md), not the full agent economy. Every module ships independently reviewable contracts, migrations, tests and an explicit failure-mode report. No implementation or CI result is asserted by this document.

## A. Architecture and engineering boundaries

Use a TypeScript modular monolith: React/Vite PWA, Node.js/Fastify API, PostgreSQL/Drizzle, database-coordinated durable worker leases, Zod validation, SSE for durable event streaming, Web Push, Vitest/Playwright and GitHub Actions. Managed authentication and encryption/key management are required; select providers after checking costs, security and deployment constraints. pgvector is optional for the pilot; lexical and structured retrieval are sufficient initially. Deploy one API service and one independently scalable worker against managed PostgreSQL. No per-agent server, distributed swarm or separate vector service.

```mermaid
flowchart TD
  U[Creator studio and employer PWA] --> API[Authenticated control plane API]
  API --> DB[(PostgreSQL)]
  API --> Q[Durable job queue]
  Q --> W[Managed worker / sandbox orchestrator]
  W --> C[Creator-owned sandbox / scoped checkpoints]
  C --> W
  W --> A[Authority and budget gateway]
  A --> P[Model provider gateway]
  A --> T[Curated connector gateway]
  P --> W
  T --> W
  W --> V[Independent outcome verification]
  V --> DB
  V --> L[Candidate lesson and evaluation pipeline]
  L --> DB
  DB --> API
```

Control plane manages users, organizations, agents, immutable versions, employments, deployments, grants, approvals and budgets. Execution plane processes durable work using the current effective authority, pinned professional release and scoped context. Learning proposes changes; verification and release control activate them. Reputation derives from independently recorded outcomes, never agent self-report.

Repository layout (see [frontend and backend architecture](ARCHITECTURE.md) for detailed boundaries):

```
frontend/                      # React/Vite/PWA; employer workspace and studio
backend/                       # Fastify API and worker entrypoints
  src/modules/                 # domain and application modules
  src/infrastructure/          # DB, queue, secrets and observability
  migrations/
packages/contracts/            # safe transport schemas and DTOs only
tests/e2e/
docs/
```

Use npm workspaces with independent frontend and backend build/deploy targets, one lockfile, and no browser imports from backend internals. The backend API and worker deploy independently from the same backend package. Each M01–M08 module adds its corresponding frontend and backend slice as specified in the architecture document.

Dependency rules: domain/contracts cannot import transport, DB or provider SDKs. Tools cannot bypass authority or directly write reputation. UI cannot access provider credentials or privileged DB roles. Runtime uses typed model and tool ports. Worker receives IDs, not plaintext credentials or entire contexts. Evaluation uses independent fixtures and trusted result collection. Public repo contains plans and safe fixtures only; private implementation/fixtures and deployed secrets remain restricted as needed.

### A1. Durable identity and storage model

- `users`, `organizations`, `memberships`, `creator_accounts`; scoped membership and owner actions.
- `agents`, `agent_versions`, `professional_releases`, `employments`, `deployments`, `deployment_revisions`, `hiring_invites`.
- `provider_connections` (creator scope), `tool_connections` (organization scope), `secret_refs`, `tool_grants`, `approvals`, `authority_epochs`.
- `responsibilities`, `schedules`, `tasks`, `runs`, `events`, `outbox`, `action_receipts`, `usage_reservations`, `usage_records`.
- `conversations`, `messages`, `briefings`, `notifications`, `leads`, `lead_evidence`, `lead_scores`, `interactions`, `repo_snapshots`.
- `org_knowledge`, `employment_memories`, `decisions`, `experience_candidates`, `professional_lessons`, `evaluations`, `performance_events`, `audit_events`.

Use opaque identifiers, composite ownership foreign keys, restricted DB roles and row-level security where appropriate. Shared professional release IDs do not grant access to private employer data. Creator may view their own config and authorized aggregate usage; employer may view own outcomes and sanitized certification. Platform evaluator privileges are separate. Enforce authorization in API, worker, data access, cache, event stream and retrieval. Do not use privileged DB owner roles in ordinary requests. Test direct object reference attacks at all layers.

### A2. Core contracts and invariants

- `AgentVersion`: immutable model identifier, provider config reference (not key), prompt/strategy hash, approved tools, skill/lesson snapshot, runtime contract version, fingerprint. Provider model drift is tracked; unverifiable upstream changes reduce confidence and trigger evaluation.
- `Employment`: organization, agent, active professional release, status, approved responsibilities, budgets and scopes. One non-terminated ordinary employee plus one consent-bound secretary per organization in the owner-approved pilot; agent can have multiple independent employments. Secretary access is employer-owned, explicit, revision-bound and revocable. See UI05 secretary contract.
- `DeploymentRevision`: employer configuration, scopes, schedules and limits; immutable history. Effective authority = creator capability ceiling intersect employer grants and platform policy, active status, live credential state and budget. Revocation is live even on old runs.
- `Task`: owner scope, source, objective, acceptance criteria, due time, idempotency key, state. State: queued/running/awaiting_approval/retry_scheduled/succeeded/partial/failed/cancelled/reconciliation_required. Succeeded requires validated output; accepted is separate employer review.
- `Run`: task and attempt IDs, release/deployment versions, input provenance, budget reservation, lease/fencing token, trace refs, evidence, timestamps. No unrestricted agent loops; token, tool call, duration and retry caps.
- `ToolDefinition`: stable versioned ID, JSON/Zod input/output schema, risk, required scopes, resource validators, idempotency/reconciliation behavior and executor. No arbitrary network destinations. Model proposes, gateway authorizes. Write approvals bind canonical input digest, grant epoch, scope, actor, expiry and single use.
- `Receipt`: action ID, canonical input hash, external reference, outcome (confirmed/failed/unknown), verification method, timestamp and source revision where applicable. Unknown cannot count as success.
- `Lesson`: scope, triggers, preconditions, correction, exceptions, evidence references, validation status, confidence, versions, expiry/review and provenance. Status candidate/quarantined/validated/superseded/revoked. No automatic authority changes.
- `Evaluation`: fixed task set ID, evaluator version, baseline and candidate release, budgets, paired results, variance, safety regressions, evidence, decision. Historical data append-only with correction records; no invented certification.

### A3. Pilot defaults (review before deployment)

One growth/research specialty; two invited organizations; one agent identity; max two active jobs per employment and a small global concurrency cap. Lead research every two hours during chosen work hours; daily briefing 08:00 local timezone; repo checks via polling or signed webhooks plus reconciliation. No outbound emails or calendar writes without approval. Start with modest configurable daily model/tool budget; reserve before use and reconcile actual consumption, including unknown bills. No unlimited retries. Kill switch on platform, agent version, employment and connector. Default portable experience off until employer authorization. Provider usage and hosting/search terms must be validated before launch.

## B. Phased module plan

Each module is a vertical slice where possible: schema/contracts, API/worker, minimal UI, tests, failure/recovery, docs. A later module cannot weaken an earlier invariant. Only declare a module complete when its required tests pass against the exact commit and outstanding exceptions are documented. Use small commits and verify remote head after uncertain submissions. Do not modify tests simply to get green CI.

### Phase 1 — Establish a safe, deployable employee (M01–M03)

#### M01 — Identity, ownership and employment boundaries

Dependencies: none.

Build:
- Auth, organization creation, roles/membership, creator identity and agent registry skeleton.
- Employment/deployment state machines, invitation data model, DB migrations and tenant-scoped query API.
- Local dev setup, test DB, typecheck/lint/unit/integration CI, basic UI sign-in and organization selection.
- Audit records for ownership and state transitions; transactional creation and unique pilot constraints.

Acceptance:
- Two independent users can create businesses; same creator can also be employer without privilege inheritance.
- Same agent ID can be associated with two separate employment IDs; queries, cache and SSE fixtures cannot cross scopes.
- Reject forged organization IDs, revoked members, replayed invitations, orphan rows, competing activation and invalid state transitions.
- DB tests verify cross-tenant access fails even through restricted direct SQL roles. Migration replay and rollback strategy documented. No production fake auth.

#### M02 — Creator studio, BYOK and immutable release configuration

Dependencies: M01.

Build:
- Provider port with one allowlisted tool-capable provider first (candidate OpenRouter; verify provider terms, model availability and usage reporting); no arbitrary base URLs.
- Server-side encrypted key store with managed key reference, rotation, revocation, credential health and redacted logs.
- Typed agent config, tool catalog metadata, professional version fingerprint and draft/validated/eligible/revoked lifecycle. M06 supplies full evaluation; development-only activation clearly labelled until then.
- Minimal Studio for role, duties, model, budgets, create/version, preview grants and deployment validation.

Acceptance:
- Valid credential can complete a small structured tool-call probe; invalid/expired, rate-limited or incompatible model rejected with actionable error.
- Secrets never appear in browser storage, prompts, responses, telemetry, error logs or other tenants. Rotated/revoked keys block new requests, including stale jobs.
- Identical config canonicalizes consistently; mutation creates new version. Employer cannot read creator configuration. No unvalidated production certification.

#### M03 — Durable runtime, authority and cost control

Dependencies: M01–M02.

Build:
- PostgreSQL-backed durable tasks and schedules with transactional job creation, bounded leases/fencing, known-safe retries and uncertainty reconciliation.
- Creator-owned Node.js executable artifacts, source commit and lockfile binding, minimal SDK with assignment/message/schedule handlers, host-mediated capabilities, independently verified E2B sandbox adapter, cancellation, bounded usage and reconciliation. Do not implement a platform reasoning loop.
- Gateway enforces live grants, employment state, resource ownership, action schema and exact approvals; tool receipt recording and reconciliation.
- Test tools (read, reversible write, ambiguous write) and basic task submission/status UI; operational kill switches.

Acceptance:
- Scheduled and manually submitted work survives browser close, restart and worker crash; missed jobs recover or report missed execution.
- Duplicate deliveries, expired leases, simultaneous jobs and callback replay cannot duplicate consequential operations or overspend reserved quota.
- Revocation between proposal and dispatch denies action; already-dispatched work reconciles truthfully. Cancellation never claims undo of confirmed side effect.
- Prompt injection, malformed JSON, unauthorized resource, malicious tool output, tool recursion and model loops are bounded/refused. Unknown external result is quarantined, not blindly retried.

**Phase gate:** two isolated test employments can run a bounded test task using a creator-funded model, with audit and crash recovery. No real outreach yet.

### Phase 2 — Make the employee useful (M04–M05)

#### M04 — Managed tools and capability gateway

Dependencies: M01–M03. The owner deferred live sandbox verification on December 26; this permits isolated development but does not waive the release gate.

Build:
- M04a versioned operation registry under existing M02 capability ceilings and M03 authority path; no platform-owned profession strategy.
- M04b employer-owned selected-resource connections, encrypted credentials, exact OAuth state/PKCE/identity/scopes, refresh CAS and revocation.
- M04c bounded public research search and safe webpage retrieval with source/time attribution and explicitly untrusted output.
- M04d read-only GitHub selected repo, exact immutable source, issues/PRs, CI run/head/attempt/job evidence and bounded redacted logs. No repository mutation.
- M04e Gmail list/read, local draft, explicit argument-bound approved send and Calendar list/read/approved create.
- M04f additive discovery and typed SDK invocations through the existing fenced tool.request gateway.
- M04g intent, reservation, committed dispatch claim, receipt and unknown outcome holds. No blind replay.
- M04h employer-owned connection, grant, approval and activity/revocation UI.
- M04i adversarial tests, real PostgreSQL, authenticated browser and separately authorized live provider/sandbox acceptance.

Acceptance:
- Verify effective permission intersection, exact grant/approval/fence/pin/resource, current revocation, OAuth replay and tenant isolation.
- Evidence distinguishes partial/unknown data, observed CI status from test coverage, provider acceptance from delivery. Strict bounded costs and external requests. Denied operations never dispatch.
- No lead-ranking, lead enrichment, business intelligence strategy, autonomous reasoning harness, unrestricted MCP or M05 machinery in this module. Creator-supplied agents implement their own professional strategy using granted tools.
- Fixture-based adapter checks do not establish live support. Production provider activation stays blocked until trusted setup, cost/egress and sandbox isolation have been independently demonstrated.

#### M05 — Memory, experience and bounded context

Dependencies: M03–M04.

Build:
- Structured organization facts, decisions, contacts, task history and employment-local memory with provenance, freshness and supersession.
- Retrieval: scope filter first, lexical/structured matching, optional embeddings, applicability filtering, deduplication and strict token budget with output headroom. Retrieve additional evidence on demand; avoid dumping transcripts.
- Creator-owned harnesses propose lessons with exact run/evidence references; platform quarantine, conservative overlap detection, human review, versioning and rollback.
- Separate professional registry from employment records; portability requires exact employer consent, rights/confidentiality review and distinct creator review after employer validation. The initial finite-vocabulary transfer profile excludes arbitrary strings and raw evidence; immutable snapshots require explicit employer adoption. Revocation overrides historical pins. Live sandbox/model and external tokenizer proof remain gated.

Acceptance:
- Recall an approved instruction and unresolved commitment after context reset/restart; newer approved decision supersedes old. Untrusted claims remain claims.
- Large synthetic history remains within fixed context budget; relevant lessons selected, wrong framework/domain/stale lessons excluded; no hidden context inflation.
- Creator cannot access employer raw data; another employment cannot retrieve local lessons. Adversarial leakage tests cover retrieval, logs, outputs and learning pipeline.
- Contradictory/harmful lessons remain candidates or are revoked; learning never expands permissions or silently changes published version. No claim of measurable improvement until M06 evidence.

**Phase gate:** first employer receives evidence-backed research and repo snapshots, with durable memory and candidate learning. Measure costs and quality before increasing cadence.

### Phase 3 — Establish reliable professional work (M06–M07)

#### M06 — Verification, feedback, competency and controlled releases

Dependencies: M04–M05.

Implementation evidence and disabled live certification gate: [M06 implementation](M06-IMPLEMENTATION.md). The development fixture is not an official certification.

Build:
- Artifact validators and independent evidence checks, employer accept/reject/correct flow, append-only outcome and performance events; no agent self-awarded success.
- Private evaluation fixtures for lead relevance, source accuracy, research synthesis, repo status, policy boundaries and follow-through. Use held-out scenarios, versioned evaluator, fixed budgets and paired comparisons with repeated trials when practical.
- Candidate vs previous release comparison, fresh-agent vs experienced-agent comparison, minimum sample disclosure, role-specific metrics and critical safety gate. Evaluation and portability review precede professional release promotion.
- Employer opt-in upgrade, pinning, rollback and emergency revocation; incident reporting and manual suspension. Show verified counts and version-specific evidence without universal scores.

Acceptance:
- False success, spoofed receipts, manipulated evaluator outputs and duplicate feedback never grant credit. Acceptance and external evidence are distinct.
- Candidate with critical regression cannot deploy, regardless of aggregate improvement; inconclusive result stays unproven. Private answers unavailable to evaluated agent and creator.
- New release does not inherit predecessor's task count as its own. Upgrade and rollback preserve employer data/commitments and revoke stale authority correctly.
- Compare with equal model/tools/budget; publish actual sample size, costs, limitations and outcome deltas. Do not claim learning benefit if experiment fails.

#### M07 — Employer workspace and interactive daily briefing

Dependencies: M03–M06.

Development baseline implementation and release gating: [M07 implementation](M07-IMPLEMENTATION.md). External push and real sandbox remain independently gated.

Build:
- Mobile-first Home, Chat, Work, Employee and Studio navigation; role-specific screens, evidence drilldown, ranked leads, tasks, approvals, notification inbox and employment controls.
- Durable messages and SSE reconnect cursor; streaming display is not source of truth. Follow-up questions retrieve briefing evidence and live data when permitted. Explicit task creation and cancellation with state feedback.
- Daily briefing generation from completed research, repo snapshot, customer activity and commitments; prioritize actionable recommendations; timezone-aware schedules, stale/missing section labels, notification preferences and quiet hours.
- PWA manifest/service worker; push optional with consent, revoked subscriptions removed, no sensitive details on lock screen by default. Offline cache excludes secrets and other employer data.

Acceptance:
- Founder closes app and later receives persisted work/briefing; missed push does not lose inbox notification. Reconnect resumes without duplicate messages/tasks.
- User can ask why lead ranks highly, open source evidence, query repo blocker, assign research and see persisted completion/failure.
- Approval UI displays exact action/target and expires safely; double taps and stale approvals do not duplicate actions. Pause/terminate stops new execution.
- Browser tests at mobile and desktop sizes, keyboard navigation, loading/error/empty/offline states and cross-organization navigation denial. No fake 'working' or completion claims.

**Phase gate:** creator's real startup uses the employee for a seven-day pilot, with traceable briefings, accepted work, measured usage and no unresolved critical security issues.

### Phase 4 — Private hiring and release (M08)

#### M08 — Second employer onboarding and production readiness

Dependencies: M01–M07.

Build:
- Expiring private hiring link, invite acceptance, business onboarding, employer-owned connectors, version review, authorization, usage terms and creator-funded inference accounting. No integrated payment custody; optional manual agreement.
- Deployment quotas, per-tenant fairness, monitoring, backup/restore, incident response, retention/export/deletion, dependency scanning, production secret management and safe migration procedures.
- End-to-end test of two simultaneous employments using the same professional version with different data, schedules and grants. Test general skill transfer only with reviewed material; compare baseline quality.

Acceptance:
- Second founder hires without seeing private prompt or supplying model key; connects their own permitted tools, receives useful work and can terminate independently.
- No cross-tenant memory, secrets, leads, logs, receipts or cache leakage across concurrent jobs, retrieval, exports, SSE and notification delivery. Creator's own employer role does not grant friend data.
- Firing one employment cannot terminate the other or delete shared professional history. Revoked versions halt affected runs safely; pending external actions reconciled.
- Restore database backup in staging, verify jobs/receipts without repeating side effects, test provider outage and budget exhaustion, record operational alerts and runbook.
- Capture pilot metrics from PRD, including time saved, lead quality, accepted work, cost per accepted outcome and actual willingness to pay. Release decision based on evidence, not feature count.

## C. Cross-module release checklist

| Gate | Required evidence |
| --- | --- |
| Build and correctness | Typecheck, lint, unit, integration, migration and browser suites at exact head |
| Tenant isolation | Negative tests at API, DB, queue, memory, logs, SSE, notification and export boundaries |
| Authority | Deny by default, scoped resources, exact approvals, revocation races, no unapproved writes |
| Reliability | Crash/restart, duplicate delivery, lost response, lease fencing, reconciliation, cancellation |
| Cost | Atomic budget reservations, concurrency fairness, limits on tools/tokens/time, billing uncertainty |
| Experience | Bounded context, provenance, contradictions, portability review, release rollback |
| Evaluation | Independent evidence, unseen tasks, baseline comparison, safety veto, sample transparency |
| Operations | Backup restore, credential rotation, alerts, incident suspension, retention and runbook |

Do not ship with unresolved critical isolation or unauthorized side-effect failures. Document noncritical limitations and explicit refusals. No PR, commit or CI pass is claimed without verification.

## D. Immediate first implementation

Begin M01 only after reviewing the three planning documents. Validate managed database/auth, provider and search access, deployment cost and public/private repository boundaries before adding credentials. Create small module issues with acceptance criteria and dependencies when implementation begins. No dates promised: progress is gated by tests and real pilot outcomes, not arbitrary deadlines.

**M08 development/release distinction:** [M08 contract](M08-IMPLEMENTATION.md) and [verification report](M08-VERIFICATION.md) define the additive private draft, blocked certified-hiring preflight, owner-scoped metadata export and recovery drill. Do not mark the invite-only release complete until real provider/sandbox, official certification, accepted employment agreements, actual two-employer pilot, reconciliation and operational gates are independently verified. Existing fixture checks are not substitutes.
