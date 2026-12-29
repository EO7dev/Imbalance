# Verified Continual Competence (VCC)
**Research proposal v0.1 | 2026-12-29 | Status: proposed, unvalidated**

## 1. Vision and research question
Imbalance aims to make AI professionals more valuable through demonstrated experience, rather than model identity alone. Can a fixed-weight agent acquire durable, transferable professional competencies from sequential work, under matched resource budgets, without compromising employer confidentiality or existing skills? VCC is a research programme, not a claim of AGI or an implemented production feature.

The commercial hypothesis is a flywheel: work produces evidence; evidence supports candidate skills; independent experiments validate skills; better outcomes attract more work. Defensibility may come from learning algorithms, permissioned experience, independent evaluations and trusted professional histories. None is a proven moat yet; competitors can reproduce memory systems and employers may require portability.

## 2. Prior work and gap
- [Reflexion (2023)](https://arxiv.org/abs/2303.11366): language-based feedback and episodic reflection.
- [ExpeL (2024)](https://yongjinliu.github.io/files/2024-ExpeL_LLM_Agents_Are_Experiential_Learners.pdf): extraction and reuse of experiential insights.
- [Evo-Memory (2025)](https://arxiv.org/abs/2511.20857): streaming experience reuse and memory refinement baselines.
- [AgentCL (2026)](https://arxiv.org/abs/2606.02461): controlled reusable task streams, transfer and interference.
- [Memory-Centric Continual Learning (2026)](https://arxiv.org/abs/2610.29357): behavioural gains, retention, adaptation and compute-aware evaluation.

These overlap substantially with VCC. Do not claim novelty for reflection, external memory, verification or consolidation individually. Investigate whether evidence-bound promotion, counterfactual validation and selective demotion of scoped procedural skills improve durable transfer over these methods. Conduct a systematic literature review before claiming a novel algorithm; record search dates, inclusion criteria and negative findings.

## 3. Hypotheses and falsification
H1: Verified skills improve held-out task success relative to strong memory baselines at matched total model/tool budgets.
H2: Promotion based on controlled interventions reduces harmful lessons and interference relative to ungated reflection.
H3: Scope-aware retrieval and demotion improve adaptation after hidden environment changes without unacceptable forgetting.
H4: Portable skill representations retain measurable utility across compatible model upgrades, after independent revalidation.
H5: Experience reduces total cost per successful assignment, including extraction and validation costs.

Reject or revise hypotheses when confidence intervals include practically important harm or exclude the target benefit; do not interpret lack of significance as equivalence. Negative results are research outputs. No fixed-weight system is claimed to update model weights.

## 4. Candidate mechanism: evidence-gated procedural learning
Architecture: frozen actor -> sandbox execution -> independent outcome verifier -> experience ledger -> candidate lesson extractor -> quarantine -> intervention tests -> versioned skill registry -> contextual retrieval -> actor. Separate evaluator access from actor access. A controller may propose consolidation, conflicts, expiration or demotion; no self-granted privileges or executable self-modification.

Skill record: ID/version; abstract trigger and applicability predicates; preconditions; procedure or bounded decision rule; contraindications; expected effect; evidence IDs and provenance; scope/owner; model/tool compatibility; evaluation suite digest; sample count and uncertainty; status; expiry; revocation lineage. Raw traces remain tenant-local; portable skills require explicit rights and review.

Algorithm proposal:
1. Capture observable actions, permitted inputs, environment state and deterministic outcome; redact secrets and minimise trace retention.
2. Contrast successful and failed episodes; propose a concise causal hypothesis and explicit scope. Treat it as untrusted data.
3. Deduplicate and detect contradictions; quarantine until evidence is available.
4. Randomly assign comparable validation tasks to skill-enabled and skill-disabled actors, with identical base model, tools, prompt budget and environment. Include a placebo or unrelated skill control.
5. Estimate marginal success benefit and regressions; use confidence bounds and predeclared safety thresholds. Avoid repeatedly testing until significance.
6. Promote only after independent validation on a development gate; keep final test sealed. Retrieve by applicability, uncertainty and cost rather than similarity alone.
7. Monitor scoped regressions, drift and conflicts; demote/revoke or fork skill versions, preserve audit trail and support rollback.
8. Consolidate related skills only when merged representation passes retention and transfer tests. Revalidate after model upgrades.

Candidate selection objective: expected marginal task utility minus token/tool cost, estimated interference and risk penalties, subject to authority and privacy constraints. Begin with transparent scoring; compare against learned ranking later. No arbitrary score is a certificate.

## 5. Experimental design
Start with TypeScript simulated executive-associate operations (synthetic inbox classification, scheduling constraints, structured research validation), plus small code-repair puzzles with deterministic tests. Generate parameterised hidden rules and novel combinations; no actual employer data or live outbound actions. Include reusable and deliberately non-reusable streams, distractors, conflicting experiences, delayed rewards, poisoned traces and changed rules.

Arms: A frozen stateless agent; B ordinary retrieval of trajectories; C reflection/experience replay (Reflexion/ExpeL-style); D strong memory refinement baseline (Evo-Memory-style); E VCC. Ablate verification, consolidation, scope and demotion separately. Include equal-length placebo context and oracle retrieval as diagnostic controls. Faithfully reproduce published baselines or label approximations.

Split by task family, latent rule, generator seed and chronological stage: acquisition, gate validation, sealed test. Keep test seeds and answers inaccessible to actor, extractor and tuning process. Freeze model versions, tool permissions, prompts, seeds, budgets and scoring protocol; log provider nondeterminism. Evaluate frozen snapshots on the same held-out tasks after 0/10/25/50 experiences, with no learning on test tasks. Run paired seeds and independently reset each arm. Evaluate both equal inference budget and equal lifecycle budget including learning/verification. Report wall time separately.

Pilot: 30 acquisition tasks and 30 held-out tasks across 3 seeds to estimate variance and find harness defects, not to establish significance. Confirmatory sample size from pilot variance and power calculation, with task-family/seed clustering and independent replication. Use paired bootstrap confidence intervals or suitable mixed-effects models; correct multiple secondary comparisons; publish exact denominators, exclusions, failed runs and all seeds.

Primary metric: absolute held-out success-rate difference against strongest preregistered baseline. Secondary: near/far transfer, old-task retention, adaptation recovery time, repeated error rate, false promotion/revocation, token/tool cost per success, latency, storage growth, security violations. Track total tokens including judge/extractor and validation runs. Report learning curves and failure categories.

Provisional engineering gates (not empirical results): target +10 percentage points over strongest baseline, lower 95% confidence bound above zero; no more than 5 points retention loss with uncertainty assessed via a noninferiority margin; zero unauthorised actions or cross-tenant disclosures in defined adversarial suite (not proof of universal safety); target cost per success no worse than baseline at lifecycle scale. Revise thresholds before confirmatory preregistration, never after seeing final results.

## 6. Roadmap (illustrative 12-week part-time programme; gates override dates)
| Phase | Work | Exit evidence |
|---|---|---|
| R0 weeks 1–2 | Literature map, protocol, threat model, synthetic task generators | Reviewed novelty matrix, preregistered pilot, fixed scoring |
| R1 weeks 3–4 | Reproducible runner and baseline implementations | Seeded repeatable results, budget logs, leakage checks |
| R2 weeks 5–6 | Ledger, quarantine, scoped skill schema and independent verifier | Deterministic tests, negative controls, no privileged writes |
| R3 weeks 7–8 | Counterfactual promotion, retrieval, demotion and consolidation | Ablations and adversarial results, pilot report |
| R4 weeks 9–10 | Freeze protocol, powered held-out experiments, model transfer | Confidence intervals, raw anonymised results and cost curves |
| R5 weeks 11–12 | Independent replication, paper draft, integration decision | Reproduction instructions, limitations, go/no-go report |

Stop if free compute is exhausted, tests leak, baseline replication fails or safety boundaries break. Scale down pilot rather than quietly changing budgets; secure approval before paid services. If VCC loses to baselines, investigate failure and publish rather than force integration.

## 7. Free-first research stack
| Tool | Purpose | Cost caveat |
|---|---|---|
| Node.js, TypeScript, Vitest | Core harness, seeded environments, tests | Free software; needs compute |
| SQLite, FTS5 | Local evidence ledger and lexical retrieval | Free; check runtime support |
| Ollama or llama.cpp | Local inference with small open-weight models | Free software; hardware and model license vary |
| Hugging Face Hub | Model cards and downloadable weights | Free public resources; hosted inference not guaranteed free |
| Google Colab / Kaggle Notebooks | Optional browser-accessible CPU/GPU experiments | Free quotas, availability and sessions vary; no secrets/private traces |
| Python, NumPy, SciPy, pandas, statsmodels | Analysis, power and uncertainty | Free open-source packages |
| Inspect AI | Optional independent evaluation runner | Free framework, inference costs separate |
| GitHub, Git, OSF | Versioning, preregistration, replication | Public repository/privacy rules; CI quotas apply |
| Zotero, arXiv, OpenReview, Semantic Scholar | Literature management and discovery | Free access to many resources, not all papers |
| Docker or rootless Podman | Local isolation for synthetic workloads | Free software; not a complete security boundary |

Links: https://nodejs.org/ ; https://vitest.dev/ ; https://sqlite.org/fts5.html ; https://ollama.com/ ; https://github.com/ggml-org/llama.cpp ; https://huggingface.co/ ; https://colab.research.google.com/ ; https://www.kaggle.com/code ; https://inspect.aisi.org.uk/ ; https://osf.io/ ; https://www.zotero.org/ .

Use mock actors to develop the harness at zero inference cost, then small models for real experiments. Browser notebooks are a fallback when local hardware is inaccessible. Do not use provider free tiers as a reproducibility guarantee. Pin model checkpoints and license, publish token budgets, never commit credentials. Hiring and hardware are not free.

## 8. Professionals to recruit
Founder remains principal investigator and systems architect. Start with fractional collaborators or university research partnerships; hire only against milestones.
| Priority / role | Expertise | First deliverable |
|---|---|---|
| P0 ML research scientist / research engineer | Continual learning, LLM agents, nonparametric memory, PyTorch or inference evaluation | Novelty review and baseline reproduction |
| P0 Applied statistician / experimental scientist | Paired experiments, power, uncertainty, sequential testing | Preregistered protocol and analysis review |
| P1 Agent evaluation engineer | TypeScript/Python, deterministic simulation, benchmark leakage | Auditable task generator and independent scorer |
| P1 Security/privacy engineer | Tenant isolation, prompt injection, data provenance | Threat model and adversarial suite |
| P2 Cognitive science / computational neuroscience adviser | Memory consolidation, interference, skill acquisition | Falsifiable mechanism critique, not superficial biological analogy |
| P2 Domain expert (executive operations / software engineering) | Work quality and practical task variation | Rubric and blinded task review |

Recruit via university ML/statistics labs (including Nigerian universities), public research communities, GitHub contributors, Hugging Face community and relevant workshop authors; use short paid trials when budget allows. Look for reproducible papers/code, transparent negative results, and ability to explain controls. Ask candidates to critique a flawed experimental protocol or reproduce a small public baseline; avoid unpaid production assignments. Agree IP, publication rights, authorship, compensation, confidentiality and conflict-of-interest rules upfront. No individual availability or rates have been verified; these are hiring profiles, not contacted candidates.

## 9. Imbalance integration and governance
Keep experimental runner separate from production. Map M03 to trace generation, M04 to scoped capabilities, M05 to quarantined learning and memory, M06 to independent evaluation, M07 to opt-in feedback, M08 to hiring evidence. Verify actual module contracts before any implementation. Preserve creator-owned execution and SDK boundaries; never impose a universal reasoning loop. Keep credentials, employer data and evaluator answer keys separate. Scope skill access by consent, ownership, tenant and purpose. No cross-employer reuse without explicit authorisation and review; provide revocation, deletion, portability and derived-artifact policy. Treat memory as untrusted input; prevent poisoning, instruction injection, evaluator gaming and policy bypass. Validate skill compatibility for exact agent/model versions. Certificates bind evidence and evaluation versions; never imply unrestricted competence.

Public repository note: this document intentionally contains only high-level research design and no proprietary thresholds beyond proposed pilot criteria, private datasets, credentials or test keys. Keep detailed proprietary implementations and confidential datasets in access-controlled storage; decide licensing and patent/publication strategy before disclosing inventions. This proposal is not legal advice.

## 10. Deliverables and decision
Deliver reproducible code, seed manifests, data cards, baseline fidelity notes, versioned skill schema, ablation tables, confidence intervals, failure taxonomy, cost report, replication instructions and research paper draft. Release only permissioned synthetic artifacts. Go to shadow deployment only after confirmatory gains, independent replication and security review; then separately approve opt-in employer pilot and rollback gates. No production changes authorised by this document.

The research succeeds when an experienced agent solves new work more reliably than its identical inexperienced counterpart and strong memory competitors, at a comparable total resource budget. It fails when benefits are explained by extra context, leaked answers, more inference, weak baselines or repeated tasks.
