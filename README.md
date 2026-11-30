# Personal Context Layer (PCL)

**A personal memory and contextual intelligence layer for AI agents.**

Personal Context Layer is an ongoing research and engineering project that gives a person a durable, portable memory system independent of any particular AI assistant. It turns authorized traces of everyday life and work into evidence-backed memory, maintains a minimal representation of the person's current state, and supplies relevant working context to agents on demand.

The aim is not to remember everything indiscriminately or to build another chatbot. It is to help AI understand the individual over time while keeping the individual in control of what is known, what is uncertain, and what can be shared.

## Design principles

- **User-centered:** organize knowledge around a person, not around isolated chats or applications.
- **Evidence-backed:** retain provenance, versions, attribution and uncertainty; do not confuse a reported claim with a verified fact.
- **Minimal sufficient context:** retrieve the smallest amount of information sufficient for the task, without dropping constraints, contradictions or relevant unknowns.
- **Evolving memory:** support revisions, temporal validity and correction; derive current state from memory rather than maintaining competing copies of the truth.
- **User ownership and portability:** support account isolation, explicit access control, deletion, export and carefully verified restoration.
- **Agent-independent:** expose context through explicit interfaces; reading personal context does not authorize an agent to act.

## Architecture

```mermaid
flowchart TD
    I["Authorized inputs"] --> C["Capture & understanding"]
    C --> M["Versioned Memory Core"]
    C --> Q["Current Situation"]
    M --> G["Timeline & User-centered Graph"]
    G --> S["User State"]
    G --> A["Context Assembly"]
    Q --> A
    S --> A
    T["Task & context budget"] --> A
    A --> W["Working Context"]
    W --> X["Personal / external agent"]
    X -->|Feedback and outcomes| I
```

This is the target system architecture. Individual paths are implemented and evaluated incrementally; the diagram does not imply that every target capability is already operational.

### The memory model

PCL distinguishes four semantic types of memory, organized through two complementary views of the same underlying objects and their versions.

| Memory type | Purpose |
| --- | --- |
| **Episodic** | Experiences and observed or expressed events |
| **Semantic** | Facts, preferences, entities and relationships inferred from evidence |
| **Prospective** | Plans, intentions, commitments and unresolved future items |
| **Procedural** | Observed habits and methods supported by practice |

- **Timeline** represents the evolution of experience, knowledge, plans and methods over time.
- **User-centered Graph** represents how those memories relate to the person, other people, projects, activities and their evidence.

**User State** is a bounded, confidence-aware, intentionally lossy projection of what currently matters. **Current Situation** represents shorter-lived observations. **Working Context** is assembled for a specific task, with sources, relevant constraints and uncertainty.

## Project status

**Research prototype / active development · v0.1.0**

The repository contains an existing personal context application and an evolving, more explicitly versioned PCL core. Implemented work includes:

- Account management, owner-scoped data, text and Markdown capture, candidate extraction and user review.
- Versioned memory objects, evidence references, correction and lifecycle handling, State projection, and task-oriented context assembly.
- Audio and text understanding pipelines, with deterministic validation and optional model providers.
- A web workbench, Context Pack, remote MCP integration and OAuth-based access.
- Export, isolated restoration, migration and portability mechanisms with explicit admission controls and staged activation.

The implementation is not yet a finished production service. Continuous real-world capture, model-effectiveness evaluation, independent PostgreSQL / production deployment verification, external-client interoperability and remaining lifecycle workflows are ongoing work. Experimental activation and model-processing paths are intentionally disabled by default where applicable. See [implementation records](docs/IMPLEMENTATION.md) for the exact validation scope and [development history](DEVELOPMENT_HISTORY.md) for past milestones.

## Getting started

### Local development

Requires Node.js 22+ and npm.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and register a test account.

Without a `DATABASE_URL`, local development uses persistent PGlite in the ignored `.data/` directory. Missing model credentials allow the legacy rule-based extraction mode; new model-processing workers are opt-in. The local preview uses synthetic examples and does not automatically import personal data.

Never commit real credentials or private captured data. When model processing is enabled, selected authorized material may be sent to the configured provider.

### Validation

```bash
npm run typecheck
npm run lint
npm test
npm run build
# All four checks:
npm run check
```

The test suite uses synthetic fixtures and local database environments to verify system behavior. Passing these checks is not by itself a production or real-world model-quality certification.

### Deployment

The repository includes Docker and Compose configuration for PostgreSQL, the web application, workers and Caddy. Production requires a dedicated PostgreSQL database, a valid HTTPS application URL, appropriate email configuration, server-side secrets and explicit verification of the deployment.

Read the [deployment and environment notes](DEVELOPMENT_HISTORY.md#云端运行) before enabling workers or optional model processing. Do not run independent web and worker processes against the same local embedded PGlite database.

## Technology and repository layout

| Area | Implementation |
| --- | --- |
| Web application | Next.js, React, TypeScript |
| Data and persistence | PostgreSQL / PGlite |
| Validation | Zod, Vitest, TypeScript, ESLint |
| Agent interfaces | MCP, HTTP APIs, OAuth |
| Deployment | Docker Compose, Caddy |

```text
src/
  app/                     Web routes and UI entry points
  components/              Workbench and UI components
  server/
    context-layer/         Memory, State, Context and lifecycle core
  shared/                  Shared contracts and utilities
scripts/                   Workers and development demos
tests/                     Automated verification
docs/                      Architecture, specifications and acceptance records
资料/                      Original architecture reference
```

## Documentation

Most detailed design and evaluation documents are maintained in Chinese.

| Document | Scope |
| --- | --- |
| [Memory architecture](docs/Memory_架构定义.md) | Memory types, Timeline, Graph, evidence |
| [System architecture](docs/Personal_Context_Layer_系统架构与实现设计.md) | System responsibilities and data flows |
| [Core mechanism specification v0.2](docs/Personal_Context_Layer_核心机制规格_v0.2.md) | Capture, Memory Commit, State and Context contracts |
| [State and Context decision rules](docs/Personal_Context_Layer_State与Context_决策规则与用例.md) | Projection and task-context evaluation |
| [Continuous capture and maintenance](docs/Personal_Context_Layer_连续采集与维护运行合同.md) | Ingestion and maintenance contracts |
| [Migration and switching specification](docs/Personal_Context_Layer_完整迁移与入口切换规格.md) | Lifecycle and portability design |
| [MCP integration](docs/integrations.md) | Agent integration |
| [Implementation records](docs/IMPLEMENTATION.md) | Implemented slices, verification and limits |
| [Development history](DEVELOPMENT_HISTORY.md) | Previously accumulated README milestones |

## Direction

PCL is intended to be the memory and context foundation for a broader Personal Agent OS. Its long-term goal is to support personalized intelligence across digital and physical interfaces, while people focus on living and creating rather than continuously managing their own records.

Near-term priorities are to validate the usefulness of memory on real authorized inputs, complete core lifecycle workflows, evaluate contextual relevance and uncertainty, and verify deployment and agent integration end to end.

---

Maintained by CZ · Private research and development repository.
