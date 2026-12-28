# Imbalance — frontend and backend architecture

Version 0.2 | M03 owner-approved correction | 26 December 2026

Read with [PRD](PRD.md), [MVP build plan](MVP-BUILD-PLAN.md) and [future expansion](FUTURE-EXPANSION.md). This document specifies boundaries and deployment topology, not implemented software. It supersedes the earlier suggested `apps/` directory layout only; the M01–M08 module scope and release gates remain unchanged.

## 1. Decisions

- One Git repository with independent `frontend/` and `backend/` workspace packages and a small `packages/contracts/` package. npm workspaces, one root lockfile, explicit package boundaries. Separate build, test, environment and deployment entry points.
- Frontend: React, Vite, TypeScript, Tailwind CSS, Lucide, React Router, TanStack Query for remote state, Zod for boundary validation. Mobile-first PWA. Keep local interaction state in React; do not duplicate server data in a global store.
- Backend: Node.js 24, TypeScript, Fastify, PostgreSQL, Drizzle, pg-boss, Zod. One modular application with independent API and worker process entry points. A scheduler/reconciliation process starts as part of the worker with database coordination; no new service per employee.
- Communication: versioned JSON HTTP API, authenticated SSE event stream (with replay), Web Push as optional notification transport. All authority, secrets, professional experience, scheduling, billing measurements and outcomes are server-owned.
- Use managed auth and key management; providers are selected after deployment and cost checks. Prefer same-origin `/api` proxy for the UI/API; direct cross-origin hosting requires strict origin and session configuration. No arbitrary client-supplied provider URLs or custom executable tools in MVP.
- A single agent identity can have multiple independently scoped employments. One non-terminated ordinary employee and one separately consent-bound secretary per organization are pilot constraints, not the shape of the runtime (owner-approved UI05). Secretary messaging uses the existing M07/M03 pipeline; explicit revocable, revision-bound M05 grants gate same-organization employee memory.

## 2. Repository structure

```text
Imbalance/
├── package.json                   # npm workspaces and aggregate commands
├── package-lock.json
├── tsconfig.base.json
├── .gitignore
├── .github/workflows/
│   ├── ci.yml
│   └── deploy.yml                 # only after environment setup
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   ├── .env.example              # public settings only
│   ├── public/
│   ├── src/
│   │   ├── app/                  # router, layout, providers, session bootstrap
│   │   ├── routes/               # thin route-level composition
│   │   ├── features/
│   │   │   ├── auth/
│   │   │   ├── organizations/
│   │   │   ├── onboarding/
│   │   │   ├── home/
│   │   │   ├── chat/
│   │   │   ├── work/
│   │   │   ├── leads/
│   │   │   ├── approvals/
│   │   │   ├── employee/
│   │   │   ├── studio/
│   │   │   ├── hiring/
│   │   │   └── notifications/
│   │   ├── components/ui/       # generic accessible primitives
│   │   ├── lib/                  # API client, query keys, SSE, error mapping
│   │   ├── styles/
│   │   └── pwa/                  # manifest, service worker registration
│   └── tests/                    # component and browser tests
├── backend/
│   ├── package.json
│   ├── .env.example              # variable names, no real secrets
│   ├── drizzle.config.ts
│   ├── migrations/
│   ├── src/
│   │   ├── entrypoints/
│   │   │   ├── api.ts
│   │   │   └── worker.ts
│   │   ├── bootstrap/            # dependency wiring, config validation
│   │   ├── http/                 # routes, auth middleware, SSE, webhook ingress
│   │   ├── modules/
│   │   │   ├── identity/
│   │   │   ├── organizations/
│   │   │   ├── registry/
│   │   │   ├── employment/
│   │   │   ├── authority/
│   │   │   ├── tasks/
│   │   │   ├── runtime/
│   │   │   ├── providers/
│   │   │   ├── connectors/
│   │   │   ├── knowledge/
│   │   │   ├── experience/
│   │   │   ├── evaluation/
│   │   │   ├── reputation/
│   │   │   ├── responsibilities/
│   │   │   ├── communication/
│   │   │   └── usage/
│   │   ├── infrastructure/       # db, queue, secrets, logging, clock
│   │   └── jobs/                 # queue handlers, scheduler, reconciliation
│   └── tests/                    # domain, integration, adversarial, worker
├── packages/
│   └── contracts/                # safe public request/response/event schemas
├── tests/e2e/                     # full-stack two-organization journeys
└── docs/
```

Create folders as their modules are implemented; no empty framework scaffold for future marketplaces. All workspace imports use package exports, never `../../backend/src` or deep imports into another module. Shared contracts have no DB, runtime, secret, provider or React dependencies. Root commands: `dev`, `build`, `typecheck`, `lint`, `test`, `test:e2e`; app-specific commands via workspace filters. API and worker each expose independent health/readiness diagnostics. Production builds consume a pinned lockfile and artifact/release identifier.

## 3. Frontend architecture

### 3.1 Experiences and navigation

Use one application with role-sensitive routes, not two separate products. The same human may act as creator and employer, with an explicit workspace switch. Server authorization always supersedes UI route guards.

| Surface | Main responsibilities |
| --- | --- |
| `/login`, `/onboarding` | Session, business setup, role choice, explicit invite acceptance |
| `/org/:orgId/home` | Briefings, attention inbox, recent work, significant changes |
| `/org/:orgId/chat/:conversationId` | Durable chat, evidence references, interactive follow-up, assign work |
| `/org/:orgId/work` | Task list, status, deliverables, leads, approval requests, filters |
| `/org/:orgId/work/:taskId` | Acceptance criteria, evidence, attempt history, cost summary, accept/correct |
| `/org/:orgId/employee` | Certified version, responsibilities, connector grants, pause/fire, opt-in upgrade |
| `/studio` and `/studio/agents/:agentId` | Creator-owned configurations, BYOK, capabilities, versions, evaluations, publish and invite |
| `/hire/:invite` | Review role, version, usage terms, scoped access; accept after authentication |

Home/Chat/Work/Employee are the employer navigation; Studio is exposed only for creators. Leads and approvals are Work subviews. Studio should not expose customer data, raw prompts sent for other employers, credentials, or private benchmark answers. In a solo-founder organization, the founder may access their employer data through the employer role, not through an implied creator privilege.

### 3.2 Layering

```text
Route -> feature components/hooks -> typed API client -> backend
       -> shared accessible primitives
       -> remote query cache / durable event listener
```

- Use query keys scoped to authenticated identity, organization and employment. On scope changes or sign-out, abort old requests, close event streams and clear sensitive caches. Late responses must not populate the new scope.
- Forms use shared request validation for user feedback; backend repeats validation and verifies permissions. Render model-produced Markdown/links as untrusted content; sanitize HTML, reject dangerous URLs, never execute remote scripts. Display sources with timestamps and confidence/unknown states.
- Chat shows persisted messages, pending server acknowledgments, streamed text and actual task status. It does not implement the agent loop. A message may lead to a durable task; display the confirmed task ID and state, not a local simulated success. Retry transport using idempotency keys. A disconnected stream is not a failed task.
- Approval UI shows exact recipient, resource, action, payload, scope, expiry and expected consequence. Confirmation is a server transaction; disable duplicate UI submissions for convenience but do not rely on the UI for enforcement.
- PWA caches only safe static assets by default. No offline caching of business content, secrets or invite tokens in the pilot. Push payloads contain generic notices with authenticated deep links; the durable inbox is the source of truth.
- Accessibility: keyboard navigation, labels, focus handling, reduced motion, touch targets, mobile/desktop breakpoints, honest loading/empty/partial/error states. No fake agent activity indicators.

## 4. Backend architecture

Each module can use a small `domain/`, `application/`, `ports/` and `adapters/` structure where warranted. Avoid ceremonial layers for tiny modules. Domain rules are independent of Fastify, ORM and provider SDKs. Application use cases enforce transactions and authority; infrastructure implements typed ports. HTTP and job handlers are thin entry points using the same application services.

| Module | Ownership and boundary |
| --- | --- |
| Identity / organizations | Authenticated actors, membership, tenant scope; no inferred privileges |
| Registry / employment | Agent ownership, immutable versions, publish, hires, deployment revisions, lifecycle |
| Authority | Effective grants, approval digests, revocation epochs, live checks, emergency stops |
| Tasks / runtime | Durable task/run states, creator-owned sandbox code, checkpoints, leases and recovery |
| Providers | Creator-owned key references, fixed provider adapters, usage capture, capability tests |
| Connectors | Typed tools, authorized employer accounts, minimal scopes, rate limits, reconciliation |
| Knowledge | Organization facts, decisions, commitments and employment-local memory |
| Experience | Private professional lessons, candidate extraction, consolidation, applicability and token budget |
| Evaluation / reputation | Independent evidence collection, version comparisons, performance events, corrections |
| Responsibilities | Creator-owned agent harness and professional strategy; platform provides scoped tools and evidence |
| Communication | Messages, notifications, inbox, briefing artifacts, event publication |
| Usage | Atomic reservations, limits, reconciliation and scoped aggregate accounting |

The runtime may request a tool call but cannot call an external integration directly. The tool gateway validates schemas and resource ownership, checks active employment/version, fresh grants and spending reservations, enforces exact approval where required, then dispatches. Persist receipts independently. No provider API keys or raw employer credentials in prompts, logs, task payloads or creator-visible history. A model output can propose a memory, task or procedure but cannot grant authority or award itself reputation.

### M04 managed capability boundary

M04 extends the M03 fenced runtime, not a second gateway. Creator ceilings and the immutable executable pin are insufficient by themselves: the worker resolves the exact employer operation/version/resource grant, current connection and credential revision, approval and run budget. The connection vault is distinct from the creator BYOK vault. Guest requests carry no credential or trusted tenant identity. Each dispatch is reserved and journaled before network access; unknown effects and costs remain held, not retried. Recheck grants before dispatch and before delivering the result. The SDK returns typed untrusted observations, not platform-authored reasoning or lead scores. Owner-only management projections exclude raw credentials; connection display metadata is not a live-readiness certificate.

Credentialed operations are disabled in the production worker composition for this candidate. Provider adapters and OAuth orchestration are fixture-tested; actual scoped connector authorization, provider pricing/egress and live isolated runtime remain release gates. Public research retrieval validates HTTPS destinations, all DNS answers and pinned addresses; it does not constitute comprehensive data-loss prevention. See M04 implementation and verification reports for exact bounds.

### M05 professional learning boundary

The approved M05 contract adds bounded, revisioned organization and employment records, immutable lesson proposals linked to scoped execution evidence, and an employer review gate. The creator sees only explicitly consented generalized vocabulary, not the original lesson or evidence. Source-employer consent and distinct creator review precede immutable portable snapshot publication. Employers explicitly opt into a snapshot with a revision-bound exact execution pin; the worker records its snapshot at claim. Revocation and expiry override pins. A snapshot does not contain grants, provider credentials, task history or another employer’s content.

Scope and authority are applied before local structured/semantic retrieval; bounded response, request count, storage and reserved-token policies are enforced outside creator code. Results are untrusted data, not automatically injected prompts. Creator harnesses decide how they learn. Free-form employer-derived portable text is not supported in the initial safety profile. No external embedding provider, fine-tuning, certification, professional score or universal learning loop. Live sandbox, live model/tokenizer and connector verification remain separate gates.

M06 adds an independent trust control plane: immutable candidate/baseline bindings and synthetic evaluation reports, separate least-privilege evaluator recording, employer-private revision-bound feedback, and distinct certification/career ledgers. Creator/agent/app/worker cannot award official credit. The live certification and runtime gate remains fail-closed pending actual privately held-out evaluation and verified isolation; public fixtures are never eligible for official certification or reputation. See [M06 implementation](M06-IMPLEMENTATION.md).

M07 adds employer workspace projections, employment-scoped message links over M03 SDK events, commit-ordered durable metadata journal, bounded authenticated SSE replay and explicit resync, notification preferences and in-app inbox, and a safe installable PWA. Browser is not an authority or offline queue. Live provider execution and external push remain blocked; see [M07 implementation](M07-IMPLEMENTATION.md).

### 4.1 Execution topology

```mermaid
flowchart TD
  Browser[Frontend PWA] -->|HTTPS JSON / SSE| API[Backend API process]
  API --> Auth[Session and scope resolution]
  Auth --> UseCases[Application use cases]
  UseCases --> DB[(PostgreSQL)]
  UseCases --> Outbox[Transactional outbox]
  Outbox --> Queue[PostgreSQL durable queue]
  Queue --> Worker[Backend worker process]
  Worker --> Runtime[Isolated creator-owned Node.js agent]
  Runtime --> Context[Employment-scoped checkpoint storage]
  Runtime --> Gate[Authority and usage gateway]
  Gate --> Models[Provider gateway]
  Gate --> Tools[Connector gateway]
  Worker --> Verify[Independent verification]
  Verify --> Learning[Candidate learning and evaluation]
  Verify --> DB
  Learning --> DB
  DB --> API
```

API handles short-lived requests, membership checks, chat persistence, approval and configuration, authenticated event delivery. The creator-owned reasoning harness runs in a disposable sandbox, not in HTTP handlers or the trusted worker. The worker orchestrates, validates protocol frames, delegates through the authority gateway and retains receipts. Queue payloads contain references and IDs, not unrestricted actor credentials. The worker reloads current authorization and active release/deployment. Events and task state are durable; SSE is only transport. Transactional outbox plus reconciliation bridges DB changes and asynchronous job delivery without assuming atomic writes across external services.

### 4.2 Task lifecycle

1. User assignment or scheduled trigger produces a validated task and outbox event in one DB transaction.
2. Worker claims task with attempt lease/fencing token, records pinned release/config and reserves bounded usage.
3. Load the exact independently verified artifact and employment-scoped checkpoint. Host-mediated SDK events and capability requests are strictly validated and bound to run/lease. No autonomous platform reasoning loop. Use only allowed tools and live permissions.
4. Approval-required actions park the task durably; they do not occupy a worker indefinitely. Resume only with unexpired approval bound to exact canonical input and current grants.
5. Verify result independently, record receipts and usage, and commit a terminal or retry/reconciliation status with events. Unknown external outcomes remain unknown; never blindly resend.
6. Employer reviews deliverable. Candidate learning is separated from approved professional release; reputation updates reference actual outcomes. No unverified completion credits.

Cancellation stops new work and fences stale workers; in-flight external effects may still happen and must be reconciled. Suspension/termination applies to the particular employment; other employments of the same agent remain isolated.

## 5. API contract

All routes below are proposed, not already implemented. Publish a versioned OpenAPI description from validated route schemas, with stable error codes and typed frontend client wrappers. Do not share internal ORM rows directly. Require authentication except limited login and invite preview; invite previews reveal no employer-private data. Every scoped route verifies actual server membership and parent ownership. Cursor pagination for large results. `Idempotency-Key` on retriable commands; conflicting reuse with different canonical payload returns conflict.

| Method and path (under `/api/v1`) | Purpose |
| --- | --- |
| `GET /me`, `GET /organizations` | Session and accessible organizations |
| `POST /organizations` | Create organization |
| `GET /organizations/:orgId/employment` | Current employee and allowed actions |
| `POST /studio/agents` | Create creator-owned agent |
| `POST /studio/providers` | Store/validate creator BYOK; never return secret |
| `POST /studio/agents/:id/versions` | Create immutable candidate version |
| `POST /studio/versions/:id/evaluations` | Queue independent evaluation |
| `POST /studio/versions/:id/publish` | Publish after required gates |
| `POST /studio/agents/:id/invites` | Private hiring invitation |
| `POST /hires/accept` | Consume invite and create scoped employment |
| `POST /organizations/:orgId/connections` | Begin approved connection/OAuth setup |
| `POST /organizations/:orgId/employment/grants` | Update scoped grants and revision |
| `POST /organizations/:orgId/employment/actions` | Deploy, pause, resume, upgrade or terminate |
| `GET /organizations/:orgId/briefings` | Persisted executive briefings |
| `POST /organizations/:orgId/conversations` | Create chat |
| `POST /organizations/:orgId/conversations/:id/messages` | Persist message, enqueue bounded response |
| `POST /organizations/:orgId/tasks` | Create durable assignment |
| `GET /organizations/:orgId/tasks/:id` | Status, evidence and authorized result |
| `POST /organizations/:orgId/tasks/:id/review` | Accept, reject or provide correction |
| `POST /organizations/:orgId/approvals/:id/decision` | Exact action authorization/rejection |
| `GET /organizations/:orgId/events` | SSE resume with scoped cursor |

Other scoped read routes for notifications and usage may be added in future modules; connector callbacks are provider-specific, signature/state verified and deduplicated. Use stable DTOs such as `TaskSummary`, `TaskDetail`, `EvidenceRef`, `ApprovalView`, `AgentPublicProfile`, `CreatorVersionView`, `BriefingView`, `StreamEvent` and `ApiError`. Creator-private DTOs and employer-visible DTOs are separate. Never expose proprietary instructions in public profiles or employer responses. SSE events carry event ID, scope, type, revision and minimal payload; replay cursor is scope-bound. Heartbeats, reconnect backoff, retention gap and snapshot resync are required. If using cookie sessions, use secure HttpOnly cookies, appropriate SameSite and CSRF protection; never place long-lived tokens in URL query strings. If cross-origin is necessary, explicitly restrict CORS and use an authenticated streaming strategy.

## 6. Data and security boundaries

| Data | Owner / allowed access |
| --- | --- |
| Agent identity, authored strategy, versioned professional release | Creator and restricted platform runtime/evaluator |
| Employer facts, customer lists, raw task context, application credentials | Employer and scoped employment runtime; not creator by default |
| Candidate lessons | Private origin scope until explicitly reviewed and cleared for transfer |
| Portable professional lessons | Authorized professional release, no raw employer records |
| Performance history | Platform-controlled, verified and sanitized for appropriate visibility |
| AI provider key | Creator-funded credential, decrypted only within authorized gateway |

Use PostgreSQL constraints, tenant-scoped foreign keys, application authorization and restricted database roles/RLS where applicable. No production request role should own tenant tables or bypass their policies. Separate creator and employer access even if the same account has both roles. Private data must not appear in public source control, CI logs, analytics, traces, crash reports or front-end bundles. Encryption at rest, secure key rotation, server-side session validation, signed callbacks, rate limits and deletion/retention policies are release gates. Platform-run evaluations and private answer banks must be access-separated from creators and runtime.

A public repository cannot hide checked-in source or proprietary algorithms. Public planning and safe interface code may be published; actual protected backend implementation and private evaluation data require a private repository/deployment source or another access-controlled distribution mechanism if secrecy is required. Do not promise protection against copying merely because logic runs on a server. Decide public source policy before implementation; a public monorepo can still be used for the pilot if that code is intentionally public. Never commit secrets or production experience.

## 7. Deployment and scale

| Process | Initial deployment |
| --- | --- |
| Frontend | Static Vite build on HTTPS static hosting/CDN |
| API | One always-available Node process behind HTTPS; same-origin proxy preferred |
| Worker | One always-available Node process; durable schedules/queue, concurrency limits |
| Database | Managed PostgreSQL with backups, restricted roles and migrations |
| Secret storage | Managed key/encryption service, scoped access |

Build and deploy frontend, API and worker separately from the same commit. Both backend entrypoints use the same backend package; migrations run once as a controlled job before compatible releases. Do not run migrations from every instance. Use additive API and DB changes, backward-compatible contracts, versioned queue payloads, health gates, staged releases and rollback procedures. Frontend can release independently for compatible API changes. Use environment-specific credentials and databases for local, staging and production. Do not put backend secrets in `VITE_*` variables. Validate cloud service availability, OAuth setup, external API terms and actual costs before enabling recurring live work.

Scaling path: scale worker replicas first; database leases and queue fairness prevent duplicate claims and noisy tenants. Add API replicas once needed; SSE reconnects through durable cursors. Separate high-cost queues by workload only when measurements justify it. Move large evidence artifacts to access-controlled object storage when required. Keep runtime, provider and connector interfaces stable for future sandboxed coding agents. No Kubernetes, Kafka, Redis, agent microservices, custom vector service or dedicated worker per hire in the MVP.

## 8. Implementation ownership across phases

| Module | Frontend delivery | Backend delivery |
| --- | --- | --- |
| M01 | Auth, organization selection | Schema, auth, tenancy, identity/employment, CI |
| M02 | Studio, credentials form, version and deployment review | Registry, vault, BYOK adapter, versioning and grant contracts |
| M03 | Minimal task/status and approval surfaces | Queue, runtime, live authority, reservations, recovery |
| M04 | Employer connections, grants, approvals, tool activity | Managed search/GitHub/Gmail/calendar adapters and authority-bound receipts |
| M05 | Memory inspection and correction within authorized scope | Retrieval, candidate learning, validation states and portability boundaries |
| M06 | Review deliverables, evaluation results, employee profile | Independent checks, reputation, releases and rollback |
| M07 | Full Home/Chat/Work/Employee, PWA, notifications | Briefings, durable chat, SSE replay, notifications |
| M08 | Private hiring, second employer onboarding | Invite consumption, isolation, limits, deployment and operational tests |

Do not build the entire frontend ahead of contracts or use fake API behavior as a release test. UI fixtures may be used during development only and are visibly marked. Each module produces a vertical slice, a contract diff, migration where required, automated tests and exact-head verification. Backend tests cover negative authorization, concurrent claims, budget races, malformed model output, prompt injection, provider outages, stale callbacks, cancellation and unknown effects. Frontend tests cover loading/partial/stale/error states, stale scope switching, SSE replay, double submits and mobile/desktop. Full-stack M08 tests include concurrent employments for one agent, attempted cross-tenant access, separate connector data, one employment termination while another continues, and no professional lesson transfer without authorization.

## 9. Explicit deferrals and open decisions

- No public marketplace, payments, bidding, autonomous coding sandbox, arbitrary plugins, multi-agent management or voice in MVP.
- No automatic training of model weights or creator-controlled self-certification. Private evaluations and reviewed lesson promotion are sufficient.
- Auth provider, search API, hosting, encryption service, public/private implementation policy, budget defaults and exact evaluation thresholds need validation. The architecture is a proposal; no service has been provisioned, no software implemented, and no CI has run.

### M08 development boundary
Private creator draft listing revisions reference the existing M06 immutable release binding, not a mutable copy of configuration or authority. M08 preflight explicitly denies live hiring until independent certification and execution gates are available. M01 development invites remain non-executable and are labeled as such; the production API and worker do not start with an unverified release. Terms cannot authorize tools, consume employer consent or settle payment. Employer-scoped metadata export derives from existing M01/M03 records and explicitly preserves unknown costs/cleanup; full archive and operational recovery require further verified infrastructure. See [M08 contract](M08-IMPLEMENTATION.md) and [deployment runbook](DEPLOYMENT-RUNBOOK.md).
