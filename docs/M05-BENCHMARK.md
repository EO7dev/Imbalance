# M05e / M05j offline retrieval evidence

## Scope

Verified the deterministic local ranking function, not end-to-end sandbox execution or a production embedding/model. The existing fenced SQL worker must establish tenant scope, current revocations, validated state, and a budget reservation before calling it, and recheck authority before allowing the result to leave the host. The ranker does not infer authority from memory. It rejects malformed candidate shapes, conflicting repeated IDs or digests, and any professional record outside the closed technique/context vocabulary. It filters expired records and exact procedure applicability, deduplicates, combines normalized term overlap, a small fixed generic concept vocabulary, and exact requested tags, and deterministically breaks ties. Relevant commitments precede less authoritative professional experience. Record text remains untrusted: matching text can be malicious, and local ranking neither executes nor injects it into a model prompt. No general-purpose injection classifier or semantic contradiction detector is claimed.

The byte count is the exact UTF-8 serialization of the full retrieval result, including the byte count itself, escapes and metadata. It is enforced under the requested byte and item cap; omitted eligible records and source truncation are explicit. Byte accounting is **not** model-token accounting for arbitrary tokenizers. Independent per-run reservations and output headroom are the worker/SQL responsibility.

## Executed commands

Node v24.24.0, local checkout, no provider credentials or network needed:

- `npm run build -w @imbalance/contracts` — passed.
- `node --import tsx --test backend/tests/m05-retrieval.test.ts` — **8/8 passed**, none skipped.
- `npx eslint backend/src/modules/learning/index.ts backend/tests/m05-retrieval.test.ts scripts/m05-benchmark.mjs` — passed.
- `node --import tsx scripts/m05-benchmark.mjs` — passed; measured below (25 repetitions per history size).

Tests cover malformed bounded requests/sources, portable text and metadata leakage/corrupt snapshot rejection, obsolete and wrong-domain/applicability exclusion, poisoned text remaining inert, high-confidence irrelevant entries, normalized synonym and tag retrieval, determinism, duplicate/conflicting IDs and digests, escaped multibyte byte accounting, truncation and increasing valid candidate batch sizes.

## Synthetic scaling

A benchmark-only scoped preselection scans a synthetic history and returns exact-tag matches first, then decoys, at most 256 candidates. Relevant records are placed at beginning, middle and end; tests assert no unrelated records enter the active result. This preselection is **not** the production SQL implementation. Histories above actual per-scope storage quotas are stress fixtures for the ranking boundary. p95 values are wall-clock measurements in milliseconds on one local process, not service SLAs or database performance.

| Synthetic history | Ranked candidates | Active records | Serialized bytes / 4,096 limit | Tagged relevant recall | Candidate history truncated | Preselection p95 ms | Rank p95 ms |
|---:|---:|---:|---:|---:|:---:|---:|---:|
| 32 | 26 | 3 | 824 | 3/3 | No | 0.023 | 2.078 |
| 256 | 206 | 3 | 826 | 3/3 | No | 0.033 | 1.525 |
| 1,024 | 256 | 3 | 826 | 3/3 | Yes | 0.050 | 3.322 |
| 4,096 | 256 | 3 | 827 | 3/3 | Yes | 0.057 | 3.425 |
| 32,768 | 256 | 3 | 829 | 3/3 | Yes | 0.770 | 6.932 |
| 65,536 | 256 | 3 | 829 | 3/3 | Yes | 0.939 | 1.775 |

In this constructed data set, three tagged matches stayed in a bounded active envelope as history grew. The candidate cap is deliberately visible; a history with more than 256 equally eligible records may lose relevant records before ranking. The local matcher is a small source-versioned, generic concept heuristic, not a trained embedding system or proof of general recall quality. Production SQL scalability and recall distribution need separate measurement.

## Fresh vs experienced deterministic reference fixture

A single model-free reference harness sees held-out synthetic assignment observations via the same bounded evidence-read fixture. One condition has an empty experience snapshot; the other has generic prewritten portable text `verify-source` and `report-uncertainty` applicable to software, plus an unrelated communication technique. No employer identifiers, raw data or expected labels are present in the lesson content. The test oracle is the declared expected result for each scenario. The fixture cases are purpose-built to exercise the reference technique implementation, not an independently administered blind model evaluation.

Both conditions have exactly one retrieval, one fixture evidence read, zero model calls, a 4,096-byte result cap and eight-item limit per assignment. Actual results:

| Metric | Fresh | Experienced |
|---|---:|---:|
| Correct / 14 assignments | 6/14 | 12/14 |
| Total serialized retrieval bytes | 882 | 7,715 |
| Live provider calls | 0 | 0 |

Seven assignments improved, one regressed, and six were unchanged (including one shared failure in a context with no applicable evidence-checking lesson). The regression is deliberate but observed: a generic uncertainty procedure over-refuses when explicitly newest-first evidence resolves an apparent conflict. This demonstrates the necessity of precise applicability and independent activation/evaluation rather than assuming more memory yields better outcomes.

**Limitations and release gate:** this is a deterministic model-free reference fixture, not an actual model comparison or an authenticated sandbox/real connector exercise. No real provider or model tokenization was measured, no automatic learning or certification occurred, and no competency/performance claim follows. A live equal-model/tool/budget held-out evaluation, independent reviewed evidence, and the deferred M03/M04 isolation/provider acceptance remain required before production learning readiness. Aggregate M05 integration/CI and exact-head evidence are tracked separately.

## Real PostgreSQL shortlist saturation regression (migration 012)

The in-memory history benchmark does not establish recall in the actual PostgreSQL shortlist. A follow-up adversarial probe against PR candidate a959b70608707ff9fd14bb0f327a1447bb6fea8e used the actual fenced retrieval operation and two independent employers, one approved and pinned portable `verify-source` lesson, a validated local lesson, and the paraphrased query `confirm evidence` with the same research tag. The second employer had one memory per scope initially; then filled both normal memory scopes to 128 active entries apiece through the scoped application SQL functions. All 256 memories shared the matching tag. One strongly relevant organization commitment was a control. No external calls, sandbox, or model credentials were involved.

| Candidate | History | SQL candidates | Portable in SQL window | Portable in final rank | Serialized bytes (2,048 cap) | Truncated |
|---|---|---:|---|---|---:|---|
| Original 011 | sparse | 4 | yes | yes | 1,159 | no |
| Original 011 | dense | 256 | **no** | **no** | 1,881 | yes |
| Corrected 012 | sparse | 4 | yes | yes | 1,159 | no |
| Corrected 012 | dense | 256 | yes | yes | 1,883 | yes |

This is an executed relevance defect, not a tenant leakage finding. At equal tag and whole-query substring scores, the original SQL ordered memories before lessons/transfers, so the 256-memory union could discard relevant professional knowledge before the host ranked it. The regression asserts candidate membership separately from ranked membership, presence of validated local experience, stronger commitment first, exact byte accounting, explicit truncation and final delivery authority. Corrected dense retrieval kept both the approved portable record and validated local lesson; local commitment still ranked first. The corrected test used the real worker store rather than only pure ranking. The measured single-case sparse/dense elapsed times include SQL and host calls and are not production throughput claims.

Migration 012 is additive and preserves migration 011 and all old receipts. Reserve candidate lanes for applicable portable records (snapshot limit 64) and up to 64 applicable local lessons, leaving at least 128 slots for memory and other scored candidates. Scope, live fence, revocation, per-run count, candidate cap 256 and serialized budgets are unchanged. More than 64 applicable local lessons or other equally ranked records can still be truncated; general semantic recall, broad contradiction detection, production performance and real-model outcomes are not established.
