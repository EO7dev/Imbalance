# UI01 — workstation foundation

Owner direction, 27 December 2026: progressively implement Imbalance UI; Atkinson Hyperlegible Next; amplify the type hierarchy; creative visuals and validating microinteractions are core. Keep all visual elements aligned to an actual or implied line. Audit every piece of copy for orientation, decision, action or recovery.

## Scope and contract

- Redesign the shared authenticated shell, organization selector and sign-in states; establish tokens for existing module screens. No change to routes, server contracts, authentication, authority, persistence, execution or release gates. UI02–UI10 remain separate. The organization selector is the explicit organization-switch mechanism, not an implicit global tenant swap. Account ID/consent remains accessible. No new dependencies, external font requests, data collection or persistent storage.
- Preserve M01–M08 frontend surfaces and request paths. Display authoritative create acknowledgement only after the existing typed API request returns and its action resolves; pending and unknown states stay explicit, errors never indicate success. Offline fallback stays static and non-sensitive. Keyboard, pointer and touch share meaningful controls, and focus must remain visible.
- Type hierarchy uses a strong approximately 1.4x scale: 12 / 16 / 22 / 30 / 42 / 56 px at default 16px root; use rem for user scaling. 12 only for noncritical metadata; all actions and body 16px. A login display size may use smaller responsive values but must retain contrast. Spacing uses 4/8 increments, shared logical alignment, 44px minimum control target, light workspace background, quiet surfaces with soft shadows; borders are for inputs or meaningful divisions. Named Lucide icons, visible text where necessary, decorative icons hidden semantically. 120–200ms response, no infinite animations except actual pending work, reduced-motion overrides without hiding feedback. No false activity visualization.
- Fonts: pinned official Atkinson Hyperlegible Next variable TTF (200–800), from https://github.com/google/fonts/tree/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/atkinsonhyperlegiblenext. Unmodified 112KB original; SHA256 5a455d1cfa099b601ab70751bb9673e8fe1854dc4500c80e1a220d0d75e31745. Preserve supplied OFL notice. Same-origin Vite asset, no third-party runtime network. No new package or lock change.

## Acceptance

- Loading and unconfigured login never show a fake sign-in; actual provider redirect, invalid state, authenticated and sign-out paths unchanged. Verify loaded local font, fallback on blocked font, mobile and desktop, 200% text zoom without horizontal overflow, no page-wide decorative motion and reduced motion preference.
- Active navigation uses route semantics, 44px controls, visible keyboard focus, no duplicate organization links. Enter opens Studio and selected authorized organization. No invented organizations or status counts. New organization acknowledgement reflects completed request, not optimistic state. Unknown result preserves exact previous input and key and never emits success; existing lost-response tests remain.
- All existing app/API/PG/browser suites preserved. Run applicable typecheck, lint, builds, contracts, test suites, security checks and exact-head CI when authorized. Record actual counts and limitations separately. No paid provider setup or deployment.

## Copy and visual audit (first screens)

| Item | Purpose / disposition |
| --- | --- |
| Imbalance mark | Orientation; wordmark + simple glyph, no tagline in app rail. |
| Organizations / Studio | Navigation decision; shared anchored rail, Lucide glyph and active bar; maintain labels for recognition. |
| Sign out | Session action; icon plus verb; never imply remote SSO logout. |
| My user ID | Account action / consent recovery; right-aligned disclosure, not a dashboard card. Keep exact consent warnings inside. |
| Organizations | Current page orientation; remove duplicate Workspaces heading and explanatory eyebrow. |
| Organization name and role | Choosing the correct private scope; real API records, grouped rows, affordance via chevron, not a fabricated role or availability indicator. |
| Create organization and Organization name | Action + field identification; retain necessary accessible label; remove introductory filler. |
| Saving / Created / Outcome unknown | Validation or recovery; distinct progress, confirmed check, uncertain warning, persistent readable meaning and exact-command reconciliation. |
| Hire intelligence. | Product orientation; existing tested headline, stronger display scale. Abstract employer/creator motif communicates relationship without fake work state. |
| Sign in securely and redirect note | Initiate managed OIDC; lock + arrow, short explanation of external redirect. |
| Identity provider missing or callback failed | Recovery; explicit readable warning, no simulated login or fallback. |

Existing implementation-specific text inside M02–M08 panels is preserved pending their dedicated copy audits, not silently deleted or converted into misleading icons.

Palette checks (WCAG relative luminance formula, selected foreground/background pairs): text/workspace 13.92:1; secondary/workspace 6.57:1; primary button label 8.53:1; active nav text 7.15:1; error 7.03:1; warning 6.35:1; success 6.24:1; input outline vs white 3.90:1. This is a token check, not whole-app accessibility certification.
