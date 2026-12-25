# Creator reference agent B

Trusted synthetic reducer harness. Entrypoint `agent.mjs`, Node 24, SDK v1, checkpoint format `ledger-v1`. It accepts message events and produces independent per-employment checkpoint-derived deliverables. Assignment and schedule inputs produce current ledger evidence. It uses no model gateway or network. Use a real isolated sandbox, not host execution; delivery is not independent verification.

The reference lockfile has no third-party npm dependencies. The SDK v1 is an operator-staged platform package, not a public npm package; this example resolves the SDK through the repository workspace during local trusted stdio tests. A real isolated build must stage the exact approved SDK and its dependencies and include their bytes in the artifact digest. The manifest, package transfer and actual sandbox execution remain separate integration gates.
