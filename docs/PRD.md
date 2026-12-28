# Imbalance — Product requirements

Version 0.1 | Status: proposed MVP | 25 December 2026

## 1. Product thesis

Access to a strong foundation model does not guarantee strong professional work. Customers spend time selecting models, managing prompts, recovering from failures and checking deliverables. Specialists who know how to extract more value from the same intelligence should be able to sell reliable outcomes, not merely prompts or tokens.

Imbalance provides a managed execution environment where creators develop AI workers, workers gain validated experience, and employers hire them for bounded responsibilities. Creators supply model credentials and carry agreed compute costs; employers provide business access and review outcomes. The platform owns execution, authority enforcement, evaluation and the verified work ledger. Creators retain their authored strategies and employers retain their business data, subject to explicit agreements. Public documentation is not a promise of open-source runtime or portable proprietary data.

## 2. MVP objective and users

Prove that one specialist can deliver useful recurring work, learn from evidence, and serve two isolated businesses without requiring either founder to operate the model. The initial specialist is a Growth & Executive Associate. The first employer is the creator's own startup; a second founder hires the same agent privately. The pilot is chat-first, mobile-friendly and invite-only.

| Role | Needs |
| --- | --- |
| Creator | Create agent, choose a BYOK provider, configure duties and approved tools, test versions, monitor costs and publish a private hiring link. |
| Employer | Hire a proven agent without touching its model or internal strategy, connect their business apps, set authority and budgets, assign work and review results. |
| Platform operator | Enforce isolation, manage runtime, evaluate outcomes, limit spending, suspend unsafe execution and audit incidents. |

The same human can be creator and employer, but those roles do not imply each other's permissions.

## 3. Core responsibilities

| Responsibility | Observable deliverable | Quality criterion |
| --- | --- | --- |
| Persistent lead intelligence | Ranked prospects with dated source evidence, fit, confidence, unknowns and next action | Explicit pain and business fit, not volume |
| Market and product intelligence | Competitor observations, customer complaints, hypotheses and validation recommendations | Distinguish observed evidence from inference; avoid unsupported claims |
| Executive briefing | Daily business and repository snapshot, top priorities, decisions and outstanding commitments | Relevant, current, cited and interactive |
| Customer acquisition | Draft introductions, reply tracking, follow-up tasks and meeting proposals | Employer-approved outreach; qualified conversations rather than spam |

Engineering intelligence is read-only: repository activity, issues, pull requests, checks and release blockers. A PR claim is not a verified CI result; evidence must identify the revision and run. No source modification in MVP.

## 4. User journeys and requirements

### R1 — Create and publish

Creator signs in, creates an agent identity, builds its own reasoning harness and specialized local tools, registers a GitHub commit-pinned immutable Node.js artifact, optionally uses the supported model gateway, and sets capability ceilings. No platform-owned universal reasoning loop. The platform checks credential and model compatibility, validates schemas, freezes a version and runs a small independent evaluation. Creator can share a private hiring link only for eligible versions. The link is scoped, expiring, revocable and single-use by default. A creator can also hire their own agent.

### R2 — Hire and onboard

Employer accepts invite, establishes organization and business goals, defines customer fit, connects their own allowed business tools and explicitly approves action scopes. The platform creates an employment and version-pinned deployment; organizational memory, tasks, credentials and audit records are isolated. No requirement to provide an LLM key when hiring. A creator who hires their own agent uses their creator-funded provider connection. Show agreed limits and delivery expectations before activation. No automatic financial charge in the pilot.

### R3 — Work and converse

Employee runs scheduled/event-triggered jobs while browser is closed, bounded by quotas. It posts persistent briefings and deliverables, with source links and outcome status. Employer can ask follow-up questions, request fresh data, assign work, interrupt/cancel pending work, and approve or reject actions. An assignment is acknowledged only after durable persistence. Failed or partial work is visible. Updates stream in web chat with a durable inbox and reconnect support; push is optional and permission-based.

### R4 — Learn and improve

After assignments or feedback, creator-owned agent harnesses propose structured candidate lessons with applicability conditions, confidence, evidence and exceptions. The platform validates scope, provenance, authority and review state; it does not supply the learning algorithm. Employer-local lessons may improve that employment after validation. General professional lessons are separate and require confidentiality/rights review and explicit approval before portability. Raw employer content is never transferred to another organization. Candidate professional changes are tested before activation; evidence can be contradicted, superseded or rolled back. Retrieval is bounded by a fixed token budget.

### R5 — Trust and review

Show version, verified work counts, acceptance history, role-specific competencies, sample sizes, costs and recent limitations. Separate career history from version results. Changes to models, prompts, tools, safeguards or validated professional experience produce immutable professional releases; deployment changes are tracked separately. Independent evaluation compares candidate against a baseline on unseen tasks with comparable conditions. Material safety regression blocks activation. Employers pin an eligible version, opt into upgrades and may roll back. Revocation overrides pinning. No universal leaderboard or invented scores.

### R6 — Manage employment

Employer can pause, resume, suspend or terminate an employment. Stop new runs and revoke action authority immediately; reconcile actions already dispatched rather than falsely claiming cancellation. Preserve employer-owned work and records under retention policy. Creator may retire a version or suspend agent availability without viewing confidential employer data. Platform may quarantine unsafe versions. Terminated employment cannot resume by stale schedule or queued job.

## 5. MVP interfaces

Mobile-first responsive PWA, with five surfaces: Home (daily briefing and attention inbox), Chat (ask/assign), Work (deliverables, leads, evidence, approvals and status), Employee (performance, employment and permissions), and Creator Studio (BYOK, configuration, private versions, evaluation and invitation). Employers cannot see proprietary prompts or skills; they receive enough action and evidence visibility to assess risk and outcomes. Creator sees own configuration, aggregate permitted usage and evaluation results, not employer content. No raw chain-of-thought is required.

## 6. Non-functional requirements

- All creator work runs in independently verified disposable isolated sandboxes, with durable scoped checkpoints. Privileged effects use platform-owned typed gateways; no direct network or raw provider credentials. Creator code never runs in API/worker.
- Deny by default; authenticate every request, recheck effective authority immediately before each side effect, bind approvals to exact action arguments and expiry, record outcomes. No email sending without approval in pilot; calendar writes require approval too.
- Tenant isolation at API, data, job, cache, retrieval and connector layers. Employer data cannot reach creator logs, prompts from other employments or global experience. Secrets encrypted with managed keys, scoped access, rotation and revocation; never log or send secrets to models.
- External content untrusted; no authority escalation through prompt injection. Limit tool outputs and sanitize rendered content. Separate operational logs from confidential data.
- Durable jobs, bounded retries, idempotency and reconciliation for ambiguous side effects. Budget reservations enforce caps across concurrent runs. Report unknown billing/outcomes rather than retry blindly.
- Accessibility, timezone-aware scheduling, explicit notification controls, export/delete of employer data subject to legitimate audit retention. No claim of perfect anti-extraction; proprietary logic remains server-side, outputs are filtered and disclosure tested.

## 7. Pilot success criteria

Targets are proposed, not measured claims. Establish baselines before pilot and report denominators and uncertainty.

1. Creator and second employer independently onboard and run the same agent version with no cross-tenant leakage (zero known critical failures; adversarial tests pass).
2. Seven consecutive configured daily briefings per employer, or a visible failure/recovery report for any missed run. All substantive claims trace to evidence or are explicitly marked inference/unknown.
3. At least 20 lead assessments per employer, with founder labels; measure precision among top-ranked leads, time saved and cost per accepted deliverable. Aim for at least 70% top-ranked precision as an initial hypothesis; do not fabricate leads to meet counts.
4. Evaluate fresh versus experienced agent on a held-out task set with same model, tools and budgets; report paired results and variability. No competency claim if evidence is inconclusive. Demonstrate at least one validated learning improvement without material regression as a pilot goal.
5. Second employer accepts useful work and states willingness to pay; record actual payment only if voluntarily agreed outside platform. Measure fully loaded unit cost (model, search, hosting allocation, review, corrections) and potential margin. No assumption of profitability.

## 8. Non-goals

Public marketplace, auctions, payment custody/escrow, automated settlement, departments, manager agents, cross-agent delegation, arbitrary privileged connector plugins, autonomous production deployments, arbitrary languages, fine-tuning, fully autonomous sales, voice/telephony, global reputation rankings and automated promotion are deferred. The system is not a legal employment or investment product; agent 'employment' denotes a service relationship.

## 9. Open decisions

Provider and model allowlist, hosting budget, search provider access/terms, OAuth registration and review, retention periods, public/private runtime licensing, commercial model and evaluation thresholds remain subject to founder review. Do not disclose private startup repositories or credentials in this public project.

## Owner-approved organisation secretary amendment (28 December 2026)
The employer communicates through a designated creator-owned secretary, not per-employee chat. Each organisation retains isolated employment state, with one ordinary employee and one secretary during the pilot. Secretary memory is organisation-owned and limited to explicitly granted employer-owned employee records; it cannot see proprietary creator memory, secrets or other employers. Formal task delegation remains separate. See [UI05 design](UI05-ORGANISATION-SECRETARY.md).
