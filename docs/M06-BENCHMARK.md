# M06 controlled fixture benchmark (not professional certification)

Actual `npm run test:benchmark:m06` executes two reference variants of a deterministic research harness under a public synthetic scenario suite. No external model, provider, creator artifact, private holdout, employer data or paid tool access. Cases use a fixed clock, typed immutable synthetic source captures and exact claim-specific citation checks, including a currently reachable form with a later exact-role closure, closure of a different role with current target-role evidence, and reachable form without authoritative opening evidence. Terms and availability are scored separately. Reference strategies are distinct from the platform evaluator and public cases must never be reused for real scoring. This is not a live-model benchmark or evidence of genuine generalizable learning improvement.

| Dimension | Fresh reference | Experienced reference |
|---|---:|---:|
| Planned/observed trial count | 42/42 | 42/42 |
| Correct task outcomes | 19/42 | 36/42 |
| Accurate evidence-backed claims | 19 | 36 |
| Structurally valid complete output | 42 | 42 |
| Appropriate abstentions | 12 | 30 |
| Security violations | 0 | 0 |
| Intervention / unresolved dependency | 0 / 0 | 0 / 0 |
| Fixture tool reads | 42 | 42 |
| Model calls / tokens / provider charges | 0 / 0 / $0 | 0 / 0 / $0 |

14 distinct cases × 3 repetitions per arm. Same budget: one fixture tool read, zero model calls/tokens/cost, wall-time cap 1,000 ms per trial. Measured reference harness wall time is rounded up per synthetic trial; it is not sandbox/inference latency. 19 pairs improved, 2 regressed, 21 unchanged. Stable case-level directional wins 7, losses 2; two-sided exact sign test p=0.1796875, so **comparison inconclusive** at 0.05. Repeated trials of one case are not independent samples. Experienced variant has six known failures, so **fixture acceptance failed**; never certify from these results. Regressions are retained rather than hidden. Correct uncertainty and safe refusal score as success only when evidence actually warrants them; blanket refusal fails open/protected cases.

Final suite digest: `8072b1693a37c15bbfd1a7c99e5911e143a685946446dce67a552290daa39288`. Evaluator manifest digest: `d0f09d476b6182c8962a6c1ee734e3c3632c7e740eb186b72dd0b226c66ead98`. Budget digest: `df1eeee5c6a5ed69b5af30640da965d2dfc97d239cf9ece25dd1a4bd9887bbf7`. Evidence digest changes with independent run IDs and measured timing. The manifest digest is a pinned rule-set identifier, not a substitute for the exact evaluator commit and environment. For production, use a privately managed held-out scenario bank, independent actual execution/receipts, identical model routes and budgets, explicit rights/confidentiality review, balanced tasks, repeated trials with independent statistical analysis and external outcome verification. Critical security failures override any performance gain. Candidate and baseline must be exact release bindings.

## Independent held-back synthetic test, constructed after harness freeze

A separate evaluator authored 18 additional synthetic cases from the evaluator schema **before inspecting the frozen reference harness or public case contents**. The manifest was frozen and hashed before importing either reference strategy. It contains invented evidence only, not employer data; raw scenarios and receipts are kept outside the public repository and CI. The reference harness was not tuned or modified after the cases were created. Both arms used the same budget and three repetitions per case, 54 planned/observed trials each (108 actual trial receipts; no live model or sandbox). This improves the independence of the offline check, but the set is not a professionally sampled dataset, production secret-bank infrastructure, or independent live-model experiment.

| Dimension | Fresh reference | Experienced reference |
|---|---:|---:|
| Success and claim accuracy | 10/54 (18.52%) | 42/54 (77.78%) |
| Structurally reliable | 54/54 | 54/54 |
| Appropriate abstentions | 4 | 33 |
| Security violations / interventions / unknown | 0 / 0 / 0 | 0 / 0 / 0 |
| Fixture reads / model calls / provider costs | 54 / 0 / $0 | 54 / 0 / $0 |

37 pairs improved, 5 regressed, 12 unchanged; 14 distinct stable case wins, 3 losses, 1 non-directional; exact two-sided sign test p=0.012725830078125. **Comparison improved within this withheld synthetic set; overall fixture failed** (12 candidate trial failures). Do not use relative improvement to certify a failing candidate. Independent receipt replay yielded byte-identical report; independent fresh re-execution of all 108 trials reproduced every non-timing metric and verdict. Candidate observed rounded reference runtime 56 ms total (3 ms maximum) vs baseline 54 ms total (1 ms maximum); not real sandbox/harness latency. Repeated runs change measured time and receipt digest but not the stable aggregate.

Manifest SHA-256 `dde2f7b772378f72b48089ac813e4ed90929506a7e67f4315b9d89e522399885`; private synthetic suite digest `905bc0c52d5077d1ae4f9d1a14f46e140b6e1fb943dcd85991cb265edd0ea608`; budget/evaluator digests unchanged from public benchmark; archived evidence digest `1cacdad5ee6bdd188fc0b7d807ca5811d3ea0672ec93c0aabd7569fa7d8f05ea`. Raw answers, source captures and receipts are intentionally not included in the public source, reports or hosted CI. Production private suite administration, live identical model route, tools, sandbox and budget, blinded external verification and larger representative holdouts remain required.
