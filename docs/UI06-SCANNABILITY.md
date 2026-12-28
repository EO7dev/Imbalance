# UI06 — scannability refinement (28 December 2026)

## Goal and boundaries

Apply the owner-requested lessons from [Kole Jain's design video](https://www.youtube.com/watch?v=neE6wOuBIP8) to UI01–UI05's actual React interface, not a replacement UI or a separate demo. Preserve the Atkinson Hyperlegible Next type scale, explicit navigation and authority. This is a presentation-only slice; no contract, data, backend, permission, provider or execution changes. The local and hosted development acceptance gates remain unchanged.

## Design decisions

- Common edges: align section titles, list text, metadata and controls to repeatable lines. Use a restrained shared surface and a divider between dashboard sections instead of multiple nested borders and shadows; preserve the two dashboard sections.
- Compact, differentiated rows: retain the user-approved right-aligned category counts, red/yellow/green icons, one-line title/status/action with date below; allow honest reflow at very narrow widths or enlarged text. Keep blue View details links and all authorized recent rows scrollable.
- Quiet by default: neutral navigation, identity symbols, normal employment metadata, inactive filters and unchanged access; reserve accent for selection or action, meaningful red/amber/green states with explicit words/icons. Feedback and error text remain visible.
- Single mobile tab strip, with visible overflow scrollbar, no hidden tab controls or loss of keyboard access. Compact the shared header and align primary navigation on a consistent baseline. Preserve 44px control targets, focus indicators, reduced motion and 200% text reflow.
- Organisation roster: a recognizable branch line, neutral default entries, clear selected state; secretary remains the sole new chat surface.
- Secretary: compact question timeline, recognizable status icons paired with authoritative labels, inline evidence links, succinct memory-permission heading and explanation; no fabricated answers, no privilege change, no hiding of deployment blockers.
- Task evidence: lead with request and explicit outcome, then submitted materials, then supporting updates and technical disclosure. Preserve the distinction between submitted and independently verified, technical trace availability and safety-critical cost/cleanup information. Task delegation remains immediately available in Tasks; no hidden action or optimistic success.
- Creator/organisation management: consistent section lines, quieter disclosure rows, shared typography and controls. No removal of advanced settings or protected authorizations.

## Acceptance

Use the existing real API/PostgreSQL/HTTPS fixture authentication browser suite across desktop/mobile. Confirm old links, task/evidence navigation, keyboard and touch targets, city/tenant authority, message reconciliation, permission grant/revoke, no ordinary employee chat, blocked runtime, offline, 200% reflow and existing M01–M08 regressions. Add presentation checks for right-aligned count anchors, scrollable tab navigation and selected/neutral states. Visually inspect actual authenticated screenshots using labelled synthetic records; screenshot capture is not a production execution test. Build, typecheck, lint and exact-head full CI required. Do not classify production as ready.

## Local verification evidence

- Final npm run typecheck, npm run lint (including AST/runtime boundary check), npm run build, npm run test:secrets: passed. Existing Vite large-bundle advisory remains; no dependency changes.
- Disposable PostgreSQL 16 migrations 001–016 and checksum replay passed. Final serial Chromium runs: UI02 2/2, M07 desktop 3/3 and mobile 3/3, UI03 desktop/mobile 4/4 = 12/12 cases (10 browser, 2 pure projections). Existing acceptance checks preserved; added precise right-edge alignment, flat surfaces, mobile single-row tab strip and touch targets, scoped memory status and identifiable evidence action assertions.
- Earlier iteration revealed a CSS cascade mismatch in the surface check; corrected the CSS rather than relaxing tests. Final actual desktop/mobile screenshots inspected. Synthetic instance names and evidence are labelled test data. No live agent executed or credentials exposed.
- Exact-head full hosted CI remains pending when this report is committed. UI presentation verified locally; not a production release.
