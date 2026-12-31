<h1 align="center">Project Chronicle</h1>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

A local, single-user narrative creation workbench. Current functionality includes an eight-stage pre-production Workflow, versioned Game Blueprint, a React/Vite creation home page, a playable theater and React Flow route map, a local Hono API, local SQLite/Drizzle persistence, USearch HNSW probing, and model-service configuration and connectivity checks.

## Requirements

- Node.js 22.12 or later
- npm 10 or later

## Start

```powershell
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

The combined development command waits for the local API health check to pass before starting Vite. The backend uses the existing `tsx watch` configuration to monitor server and shared source files, excluding runtime changes within `.data` and dependency directories. Editing server or shared source code still restarts the API, so avoid editing these files during generation. Port conflicts cause errors immediately; stop existing development services first or change the port shared by the backend and proxy through `API_PORT` in `.env`. When using only `npm run dev:web`, ensure that the API is already running.

The combined command uses `concurrently --raw` to display terminal output directly, avoiding startup stalls on Windows caused by default output pipes interacting with `tsx watch` and the current dependency imports. The terminal displays port checks, API listening, and Vite ready in sequence, without `[api]` / `[web]` prefixes.

If an old process displayed “Local service restarted; unfinished generation was interrupted,” stop it by pressing `Ctrl+C` in its original terminal after updating the source, then run `npm run dev`, refresh the page, and start AI generation again. Existing form contents are preserved, and interrupted requests are not automatically resent. There is no need to clear `.data`, the database, or model configuration.

Open `http://127.0.0.1:5173` and click “Check technology stack and environment.” By default the API binds only to `127.0.0.1:4310`. The production build hosts the frontend and API through the same local service:

```powershell
npm run build
npm start
```

The default SQLite file is `.data/project-chronicle.sqlite`. Vector text and Float32 vectors are stored in SQLite. USearch currently performs a real in-memory index probe only; writing, persisting, and rebuilding the production retrieval index will be implemented in later vector functionality.

## Embedding and AI Services

With `EMBEDDING_LOCAL_ENABLED=true`, the local API loads the BGE model specified by `EMBEDDING_LOCAL_MODEL_PATH` at startup, reusing a single ONNX q8 CPU inference instance within the current Node process. The diagnostics dialog performs one actual local embedding; this mode does not call a remote embedding service. The default model path is `D:/AI_Models/bge-base-zh-v1.5-model`. Model weights are not copied into the repository, and `.env` is ignored.

Set `EMBEDDING_LOCAL_ENABLED` to `false` to configure an OpenAI-compatible embedding service. OpenAI-compatible chat services continue to use `/models` for connectivity checks; the remote embedding check sends a fixed short text that may incur a small amount of request usage with the selected provider. The server returns only status and vector dimensions, never sending credentials to the browser.

The Models and API page supports multiple compatible relay presets and separate ChatGPT SIWC authorization. After saving and activating a preset, the Workflow uses its mid-tier model. Compatible relays use Chat Completions; authorized ChatGPT plan requests use Responses (`store:false`, streaming, and waiting for the completion event). Keys and tokens are encrypted locally on the server. Actual account eligibility, limits, token refresh, and creative quality still require validation with the chosen service; model-list connectivity does not establish that generation is available.

When AI generation fails, the page distinguishes connection, timeout, sign-in, permission, quota, and response-format errors and offers relevant recovery actions. Temporary network and service failures preserve credentials and forms, and generation can be restarted after recovery. Only explicit sign-in expiration requires signing in again. Terminal `Workflow AI failed` logs include only provider, kind, and HTTP status to aid troubleshooting, without prompts, text, or credentials. A successful poll clears earlier read-related network errors; save failures and version conflicts still require the indicated action.

## Pre-production Workflow

Click “Pre-production” in the sidebar or open `http://127.0.0.1:5173/?view=workflow`. Proceed through Basic Settings → Characters → Items → Endings → Volumes and Chapters → Character Changes / Branches → SLG Systems and Initial World → Final Check.

- Basic settings consist of a “Basic Creation Form” and “Story Bible”. Start with a blank form, enter creative requirements on the right, and select fields to have AI populate or modify. Only selected fields are overwritten, and results still require human review. Later details and existing lists also support per-field completion without changing the number of list entries. The Story Bible is approved as a whole; the user specifies the volume and chapter counts, and the fixed outline expands directly.
- Each field includes instructions and examples. Names, types, and times use short inputs; backgrounds and summaries use paragraph fields of different heights. Add and remove list entries individually. Attributes, relationships, branch options, and initial mappings use structured editors, while batch JSON is available through the advanced entry.
- Characters, endings, chapter key branches, and systems are first generated or edited as an Outline Plan. Detail drafts are created only after the list is confirmed. Generate one approval object at a time and continue only after approval.
- Approved content can be modified. Downstream content is retained and marked NEEDS_REVIEW; keep and reapprove it, edit manually, revise based on feedback, or regenerate. AI-added items must first be approved as Addition Suggestions before confirming the list.
- Automatic and manual saves both write to local SQLite. Stages, selected objects, lists, approvals, re-reviews, and historical versions can be restored. The browser backs up only unsubmitted drafts and stops automatically overwriting data on conflicts.
- Formal references may point only to earlier stages or explicitly upstream entities within the same stage. Pre-production AI context does not read later entities or the volume and chapter structure. Preset characters, events, branches, and endings in the basic form may still serve as textual creative intent.
- JSON imports are validated and previewed before replacing the Working Blueprint upon explicit confirmation. Unknown fields and unsupported Schema Versions are rejected. Current Schema v6 can read v1: old volume numbers for appearances are retained as textual intent, reverse associations are removed, and re-review is requested. Historical snapshot JSON is not modified. Exports include all creative entities and Workflow state.
- Create Version saves an immutable snapshot. Finalize requires all stages to be confirmed, the latest check to pass, and no ERROR condition. Historical versions can only be viewed, compared, or copied as a new Working Blueprint.

The script center supports multiple local scripts, each with its own working copy and historical versions. Cancel generation before editing content. Service restarts preserve existing content and restore an interrupted state without automatically reissuing AI requests. Individual generation times out after 120 seconds, Blueprint save/import is limited to 5 MiB, and the total chapter limit is 500. Reducing volumes or chapters in existing work is rejected for safety; directly replanning lists that already have details is also rejected, while manual list editing and addition suggestions remain available.

## Playable Theater

Open `/?view=play` to play “Letters from Fog Harbor” offline, or switch to the current script's finalized version at the top of the page. After selection, use the three slots in the right panel to save and load. Expand the route map to see rule-check results; click an ending replay to reconstruct that ending's progress. The checker is limited to 10,000 states and reports if the limit is exceeded.

In “Edit Scene,” enter the time, location, communications, and text. After configuring a model, you can first plan and then write, inspect the candidate draft, and click “Save Text.” Changes are saved according to the version and path already traveled, without changing the original finalized work. Save files record choices; replay displays the currently saved text. Dialogue defaults to the first valid character in the chapter's character plan.

Native local dependencies must match the Node.js runtime ABI. If you encounter NODE_MODULE_VERSION 127, switch to Node.js 22 before starting.

## Development Verification

```powershell
npm run typecheck
npm test
npm run build
```

Tests use Node's built-in test runner, isolated SQLite, and local model-response fixtures without changing real provider configuration. Passing simulations does not prove real provider availability, account eligibility, or narrative quality. The database structure uses startup migrations in `src/server/db/migrations.ts`; new tables are created at service startup, so there is no need to run separate Drizzle Kit migrations for the Workflow.

## Project Structure

```text
src/
  client/       React pages and design system
  server/       Hono API, SQLite/Drizzle, and service checks
  shared/       Shared frontend/backend types
drizzle/        Migration directory generated by Drizzle Kit
doc/            Product, architecture, and UI design documentation
```

## License

The original source code and documentation in this project for which Yilena holds the relevant rights are licensed under the [MIT License](LICENSE). Third-party code, dependencies, models, and other non-original assets remain subject to their respective licenses. Materials with unverified provenance are outside the scope of this MIT grant. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the scope and exceptions.
