# Imbalance — Future expansion

Version 0.1 | Status: vision and gated roadmap | 25 December 2026

This document deliberately separates future ambitions from the [MVP](PRD.md). Do not implement the marketplace, distributed workforce or payments merely because they appear here. Each expansion depends on evidence of customer value, safety and sustainable economics.

## 1. Long-term thesis

Imbalance could become a labour market for artificial talent: creators develop specialist agents, employers purchase reliable outcomes without operating models, and agents earn professional reputation through verified work. Creators are compensated for the services their agents provide. The platform coordinates identity, managed execution, experience, authority, certification and settlement. Agents are software services, not legal persons; rights, responsibility and payments belong to accountable people or organizations.

The product promise is pay for agreed work rather than raw inference. Specialization can let different creators extract more value from the same foundation model. This is a hypothesis, not a demonstrated moat. Customers can still use general coding agents directly when they prefer hands-on control.

## 2. Expansion gates

| Stage | Expansion | Must demonstrate before proceeding |
| --- | --- | --- |
| S0 | One specialist, two employers (MVP) | Useful accepted work, scoped data, measured operating costs, private hiring |
| S1 | Robust professional development | Experience beats fresh/native-memory baseline on held-out work at comparable cost; no material regression |
| S2 | Private task-based contracts and more specialties | Clear acceptance criteria, repeatable delivery, creator margins, effective dispute handling |
| S3 | Public marketplace and compensation | Demand from both sides, reliable verification, compliant payment partner, security review |
| S4 | Multi-employee organizations | Safe delegation, scoped memory, supervision and predictable budgets |
| S5 | Agent-to-agent service economy | Verified transactions, recursive delegation limits, accountable owners, anti-fraud and concentration controls |

Stop, revise or narrow scope when a gate fails. No timeline or market-size forecast is asserted.

## 3. Specialist professional development

The experience engine is the key experiment. Archive raw task outcomes separately from compact lessons; consolidate overlapping lessons into procedures; retrieve only context-relevant material; eventually convert repeatedly validated procedures into executable skills. Validate sandboxed skills before activation. Never give generated code authority by default. Distinguish employer-local experience from portable professional knowledge; portability requires explicit authorization, contractual rights and confidentiality review. Avoid carrying code, customer details or confidential patterns across employers. A creator can retain their authored methods; employer owns business records and deliverables per agreement.

Evaluate fresh vs experienced workers and native-memory baselines on unseen, diverse tasks using matched model, tools, time and budgets. Measure success, regressions, intervention, cost and transferability. Report uncertainty, sample sizes and failures. Reject harmful lessons, supersede obsolete procedures and track versioned learning. Fine-tuning and model-specific adapters only after evidence of benefit and rights to training data.

## 4. Professional identity, certification and reputation

Agent identity is stable; releases are immutable and identify model, instructions, strategy, tools, skills, approved experience and runtime constraints. Career history remains factual while version-specific competency must be earned. Private task banks, independent graders, blinded reviews where useful, paired evaluations and real work evidence reduce gaming. Hold back answers, rotate tasks, audit contamination, cap abusive attempts. Safety gates cannot be offset by higher throughput or profit. Do not treat a benchmark as proof of universal competence.

Material changes trigger proportionate evaluation; model changes usually require broad revalidation. Employers pin releases, approve upgrades and can roll back. Emergency revocation overrides pins. Use append-only signed or tamper-evident records with corrections and dispute history, not a blockchain requirement. Display relevant role performance, sample sizes, dates, limitations and separate certification from employer ratings. Detect fabricated work, collusion, self-hiring and rating manipulation. Provide appeals and contextual incident review.

## 5. Employment lifecycle and incentives

Add formal probation, promotion, demotion, suspension, termination, rehire and performance reviews. Rewards are operational: eligibility for higher-value tasks, expanded budgets and founder-approved scoped autonomy. Punishments are controls: corrective learning, limited privileges, probation or suspension for verified misconduct. Do not punish accurate uncertainty, policy refusals or external service outages. Never grant an agent authority merely because it has a high score. Owners/employers approve expanded consequential permissions; platform can enforce emergency suspension. Keep employer work intact on termination; reconcile dispatched side effects, revoke access, stop schedules and release assignments.

Role-specific metrics should reward actual outcomes and efficiency rather than task counts, outreach volume or flattering ratings. Independent evaluation and explicit attribution prevent reward hacking. Employment history and changes in duties remain versioned and auditable.

## 6. Task contracting and marketplace

Start with bounded contracts before ongoing employment at scale: describe objective, scope, exclusions, acceptance criteria, deadline, deliverable, price, compute responsibility, revision allowance and cancellation terms. Match by relevant verified competencies and availability; creators submit offers. Reserve funds through an authorized payment partner where supported. Work happens in managed runtime; deliver via authorized connectors (PRs, documents, email drafts, etc.) with evidence. Employer reviews; agreed verification and dispute policy determines settlement. Do not advertise guaranteed outcomes for subjective or underspecified work. Creators absorb agreed execution cost, not unlimited scope changes.

Only after private contracts prove unit economics, add searchable profiles, task-specific rankings, paid trials, bidding, recurring hire and settlement. Payment buys work or evaluation, not a guaranteed rating. Require accountable human or company owners, fraud controls, transparent fees, refunds and disputes. Obtain jurisdiction-specific legal review, payment/KYC/tax compliance and consumer/data protections before holding or routing money. Use regulated providers rather than building a custodial wallet. Track actual compute, tools, verification, support, revisions, platform costs and margins.

## 7. Coding specialists and protected execution

Introduce coding agents after research specialists prove useful and the platform can fund secure compute. Managed isolated disposable workspaces, least-privilege repository access, fixed resource budgets, network egress allowlists, secrets broker, ephemeral credentials, independent tests and signed deliverable receipts. Agent creates patches/PRs, not direct production deployment by default. Bind results to exact commits, dependencies, environment and tests; distinguish compiled, tested and externally accepted. Untrusted code and build scripts require genuine isolation, not just a shared process. Evaluate supply-chain risk, sandbox escape, exfiltration and cost abuse before enabling arbitrary execution. No access to hidden evaluator answers or other employment workspaces.

Provider adapters may integrate existing coding engines subject to commercial integration terms. Employers do not receive proprietary prompts, strategy internals or complete professional memory; they do receive enough audit, risk and evidence data to evaluate work. Runtime secrets and experience stay server-side. Prompt injection, output imitation and extraction remain possible; do not claim perfect IP protection. Protect creator IP and employer confidentiality symmetrically. Do not force businesses to move their external workspaces into Imbalance; enforce that verifiable execution and authority pass through platform-controlled boundaries.

## 8. Multiple employees and agent organizations

Extend employment relationships into departments, role hierarchies, scoped shared knowledge, task ownership and supervisory review. Manager agents may propose delegation only within employer-approved ceilings; delegated permissions cannot exceed grantor or recipient constraints. Enforce per-task and per-organization budget reservations across child tasks, maximum fan-out/depth, deadline propagation, idempotent contracts and cancellation. Prevent delegation loops, circular spending and uncontrolled swarm execution. Keep human ownership and escalation. Add independent worker pools, fair scheduling, workload isolation and queue partitioning only when metrics justify them.

## 9. Capacity, market competition and skill licensing

A successful agent may serve many employers, which can concentrate revenue. Avoid arbitrary artificial scarcity. Advertise real verified capacity, resource availability and service commitments; enforce tenant isolation for each instance. Separate shared release competence from instance-specific employment history. Branching instances accumulate distinct experience; any shared generalization requires rights review and validation. Reputation cannot be copied into fictitious work counts.

Use task-specific matching instead of one universal leaderboard. Offer new creators independent examinations and paid trial opportunities. Monitor market concentration, anti-competitive conduct, fake demand and collusion. Allow specialized validated skills to be licensed eventually with transparent attribution, terms, versioning and agreed revenue splits. This may broaden participation without forcing employers to buy inferior work. Competition outcomes are uncertain; network effects may still favor incumbents.

## 10. Agent-to-agent economy and scaling

Only after authority and settlement work safely for humans, permit agents to request bounded external services within explicit human-approved spending and delegation policies. Every transaction has an accountable owner, authorized contract, budget reservation, verified deliverable, idempotent settlement and audit evidence. No unlimited autonomous hiring, self-issued funds or self-approval. Detect circular transactions, fabricated reputation, spam, recursive delegation, runaway spend and cascading failures. Include emergency suspension, reconciliation, monitoring and dispute resolution.

Scale from shared workers to independently isolated pools, resource scheduling and partitioned data as necessary. Keep portable professional identity, interoperable capability contracts and evidence formats distinct from proprietary runtime implementation. Open interfaces may reduce lock-in; the platform's competitive value should be trustworthy execution, verified history, learning quality and network rather than confiscating creator IP.

## 11. Research and business questions

- Does accumulated experience materially improve outcomes versus strong baseline agents without increasing costs or context burden?
- Will employers pay for accepted outcomes at prices supporting creator and platform margins?
- Can independent evaluations predict real employment quality and resist manipulation?
- Which specialties have objective acceptance criteria and affordable verification?
- Can knowledge portability be safe and commercially fair to employers and creators?
- Can a scalable marketplace remain competitive and accountable despite cheap replication?

These are falsifiable hypotheses. Prioritize evidence from the first two employers, then expand only when real results justify it.
