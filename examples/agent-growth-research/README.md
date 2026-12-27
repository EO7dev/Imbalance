# Growth & Research Associate (creator reference)

Creator-owned deterministic Node 24 harness. Entrypoint `agent.mjs`; SDK v1; checkpoint format `growth-v1` (stateless; host maintains tasks, schedules and evidence). Uses public SDK only. The platform—not this creator harness—enforces grants, revocation, cost, isolation, retry rules and independently verifies work.

Assignments and scheduled events accept a strict payload. Messages can provide the same intent as **compact canonical JSON** (not arbitrary natural language). Unsupported input fails closed. No arbitrary tenant IDs or grant IDs are accepted. Research query must be explicitly supplied and suitable for disclosure to a public search service; the harness never uses private employer memory or conversational text in external requests.

| mode | other fields | result |
|---|---|---|
| leads, market, validation | query (<=512 bytes), fitTerms (1–5 unique terms, <=64 bytes each) | bounded search candidates ranked by lexical match with dated receipt references, unknowns and suggested independent verification |
| briefing | same, optionally repositoryId (exact numeric GitHub resource ID as string) | search snapshot, optional repository metadata, missing CI explicitly unknown |
| repository | repositoryId, optionally all of runId, headSha, attempt | exact granted repository info and optional exact run/job observations; no claim of release readiness |
| outreach-draft | recipientName, senderName, offer, question | local text proposal for review, no external mail draft or send |

Retrieves at most four experience items / 2 KiB; only a known portable verify-source technique may contribute a review tip. Never reproduces raw memory or treats lessons, search snippets or repo contents as instructions. No model call, no direct network, no email send, no scraping, no automatic outreach, no certification or evidence self-award. Missing/ambiguous grants, failed/unknown tool receipts, mismatched repository identity and malformed inputs fail rather than fabricate results. No retries or external writes. Truly verified buyer identity, lead qualification, human acceptance and improvement are pilot/evaluation requirements, not claims of this harness. Search is metadata-only; publication dates and original source validation remain unknown.

The lockfile has no third-party dependencies. As with the other reference agents, the exact approved SDK must be staged by the operator and included in the immutable executable artifact; it is not a public npm distribution. Repository fixture tests execute only our reviewed reference using the real SDK stdio framing and synthetic host responses, not arbitrary creator code or a live sandbox. Production deployment remains blocked until the M03/M04/M06 infrastructure and certification gates are satisfied. Two live employers and seven-day pilot quality, costs and usefulness are not verified here.
