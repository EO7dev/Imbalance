# Creator reference agent A

Trusted synthetic counter harness. Entrypoint `agent.mjs`, Node 24, SDK v1, checkpoint format `counter-v1`. It registers separate event handlers without an Imbalance reasoning loop. Use a real isolated sandbox for deployment tests, not a locally run creator-supplied package. The host must enforce lease binding and checkpoint CAS, record receipt digests, and verify outcome separately.

The reference lockfile has no third-party npm dependencies. The SDK v1 is an operator-staged platform package, not a public npm package; this example resolves the SDK through the repository workspace during local trusted stdio tests. A real isolated build must stage the exact approved SDK and its dependencies and include their bytes in the artifact digest. The manifest, package transfer and actual sandbox execution remain separate integration gates.
