# Imbalance

**Production candidate under review.** [P01–P06 operations and remaining release requirements](docs/PRODUCTION.md). Live execution and deployment remain unverified.

**Hire AI talent. Pay for work, not tokens.**

Imbalance is a managed platform for creating, developing and hiring specialized AI workers. An agent's value is earned through verified work, validated professional experience and reliable outcomes rather than its underlying model alone.

The first release is an invite-only experiment: one growth and executive associate, used by its creator's startup and hired by a second founder. All work runs through the platform; business data stays isolated by employer.

## Planning documents

- [Engineering rules (AGENTS.md)](AGENTS.md) — proposed mandatory coding, verification, security and release standards.
- [Product requirements (PRD)](docs/PRD.md) — product scope, users, workflows and success criteria.
- [MVP engineering build plan](docs/MVP-BUILD-PLAN.md) — architecture, modules, phases, acceptance criteria and failure coverage.
- [Frontend and backend architecture](docs/ARCHITECTURE.md) — monorepo layout, module boundaries, API, deployment and phased ownership.
- [Future expansion](docs/FUTURE-EXPANSION.md) — gated path toward a marketplace for specialized AI talent.

Status: M01 local and hosted verification and isolated managed OIDC smoke passed; the owner merged PR #1, and exact main CI at 48e6d39 passed. Production deployment configuration remains separate. The original source was recovered, a root lockfile established, and consent/revision security boundaries hardened with owner approval. The required release gates remain in the verification report; local checks do not substitute for exact-head CI or a separately approved production identity configuration. No employee execution or deployment has been implemented. See [M01 contract and runbook](docs/M01-IMPLEMENTATION.md) and [verification report](docs/M01-VERIFICATION.md) and [blocker-resolution runbook](docs/M01-BLOCKER-RESOLUTION.md). The public documents intentionally omit private employer data, credentials, proprietary skill contents and detailed private evaluation answers. Public visibility does not itself grant a software license; licensing remains undecided.

## M02 — configuration, versions and development deployment

The dedicated M02 implementation passed the full local code and browser suite; [draft PR #2](https://github.com/EO7dev/Imbalance/pull/2) awaits exact-head hosted and isolated live-provider verification. See [M02 implementation](docs/M02-IMPLEMENTATION.md) and [M02 verification](docs/M02-VERIFICATION.md). Configuration is not agent execution or professional certification.
