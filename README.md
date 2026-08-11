# agent-orchestrator

A multi-agent orchestration pipeline that takes a task prompt and runs it through a **planning → review → implement → review** workflow, where reviewers are deliberately **isolated from the agents that produced the work** so their judgment is unbiased.

Built on top of the [opencode SDK](https://opencode.ai/docs/sdk/) — agents run as real opencode sessions with access to files, bash, and your configured models (including free models like `opencode/deepseek-v4-flash-free` or `opencode/big-pickle`).

---

## How it works

```
┌──────────────────────────────────────────────────────────────┐
│ PHASE A — Plan & Review (loops up to maxPlanIterations)      │
│                                                              │
│            ┌──────────────┐    plan JSON    ┌──────────────┐  │
│            │  AGENT 1     │ ──────────────▶ │  AGENT 2     │  │
│            │  Planner     │                 │ Plan Reviewer│  │
│            │ (drafts plan)│                 │ (fresh ctx)  │  │
│            └──────────────┘                 └──────────────┘  │
│                 ▲                                   │         │
│                 │        feedback (issues[])         │         │
│                 └────────────────────────────────────┘         │
│                            │ approved?                       │
│                            ▼                                 │
│                        APPROVED ───────────────────────────▶ │
├──────────────────────────────────────────────────────────────┤
│ PHASE B — Implement & Review (loops up to maxImplementIter.)  │
│                                                              │
│            ┌──────────────┐   diff/changes   ┌──────────────┐  │
│            │  AGENT 3     │ ──────────────▶  │  AGENT 4     │  │
│            │ Implementer  │                  │ Code Reviewer│  │
│            │ (writes code)│                  │ (fresh ctx)  │  │
│            └──────────────┘                  └──────────────┘  │
│                 ▲                                   │         │
│                 │        feedback (issues[])         │         │
│                 └────────────────────────────────────┘         │
│                            │ approved?                       │
│                            ▼                                 │
│                        APPROVED ───▶ Final report + artifacts │
└──────────────────────────────────────────────────────────────┘
```

### The agents

| # | Agent | Role | Output |
|---|-------|------|--------|
| 1 | **Planner** | Produces a detailed, step-by-step implementation plan (architecture, files, steps, acceptance criteria, risks) | `Plan` (structured JSON) |
| 2 | **Plan Reviewer** | Independently critiques the plan against the original task **before any code is written** | `ReviewVerdict` (approved + issues[]) |
| 3 | **Implementer** | Executes the approved plan in the working directory — writes files, installs deps, runs tests | Code |
| 4 | **Code Reviewer** | Independently reviews the actual changes against the plan and task | `ReviewVerdict` (approved + issues[]) |

### Why reviewers are unbiased

- **Fresh session every round.** Each reviewer gets a brand-new opencode session — zero context from the planner/implementer's scratch work.
- **Artifacts only, never conversations.** The reviewer receives only the plan JSON (Phase A) or the plan + diff (Phase B).
- **Strict prompts.** Reviewers are told: *"You did not write this plan/code and have no stake in it."* and to judge solely against the stated requirements and engineering best practices.

### Loops and termination

- If a review is **not approved**, its `issues[]` are fed back to the producer agent, which revises and resubmits — then a **new, fresh reviewer** evaluates again.
- Each phase caps at `maxPlanIterations` / `maxImplementIterations` (default **5**) to guarantee termination.
- Every round's plan, verdict, and diff are written to `artifacts/` for full auditability.

---

## Prerequisites

1. **Node.js 18+** and `npm`.
   ```bash
   node --version
   ```
2. **opencode CLI** installed (the SDK spawns an opencode server).
   ```bash
   npm install -g opencode-ai
   # or: curl -fsSL https://opencode.ai/install | bash
   ```
3. **A connected provider** with a model that supports tool-calling. The default is whatever model opencode picks up (e.g. your last-used model). Free options include OpenCode Zen's free models (`opencode/deepseek-v4-flash-free`, `opencode/big-pickle`) — connect Zen once with `/connect`.

> The free Zen models are rate-limited (~200 requests/day). A typical run costs a handful of requests per review round. See [Troubleshooting](#troubleshooting).

---

## Quick start

From the **directory where you want the project to be built** (the orchestrator implements there):

```bash
cd ~/projects/my-cool-app
npx tsx /path/to/agent-orchestrator/src/index.ts "Build a REST API for a todo app in Node.js with an in-memory store"
```

Replace `/path/to/agent-orchestrator` with the absolute path to this repo, or install it:

```bash
cd agent-orchestrator
npm install
npm run build
npm link          # now `agent-orchestrator` is available everywhere
```

Then:

```bash
cd ~/projects/my-cool-app
agent-orchestrator "Build a REST API for a todo app in Node.js"
```

### Example output

```
================================================================
  agent-orchestrator
================================================================
  Target working directory: /Users/me/projects/my-cool-app
  Task: Build a REST API ...
  Phase A: planning + independent plan review
  [plan] Planner agent produces the initial plan...
  [plan] Round 1: independent reviewer evaluates the plan...
  [plan] Round 1: plan REJECTED — 3 issue(s). Feeding feedback to planner.
  [plan] Planner revises the plan...
  [plan] Round 2: independent reviewer evaluates the plan...
  [plan] Round 2: plan APPROVED (1 issue(s) noted, none blocking).
  Phase A complete: plan approved.
  Phase B: implementation + independent code review
  [impl] Implementer agent builds the approved plan...
  ...
  ----------------------------------------------------------------
  Summary
  ----------------------------------------------------------------
  Plan approved:            yes
  Implementation approved:  yes
  Plan review rounds:       2
  Code review rounds:       1
  Artifacts:                /Users/me/projects/my-cool-app/artifacts
```

---

## CLI options

| Option | Description | Default |
|---|---|---|
| `-c, --config <path>` | Path to an agent config JSON file | `./config/agents.json` |
| `-a, --artifacts <dir>` | Output directory for artifacts | `./artifacts` |
| `--max-plan-iterations <n>` | Max plan review iterations | from config (5) |
| `--max-impl-iterations <n>` | Max code review iterations | from config (5) |
| `-m, --model <provider/model>` | Override the model for **all** agents | unset (opencode default) |
| `--server-url <url>` | Connect to a running opencode server instead of spawning one | unset (spawns on port 4096) |
| `-h, --help` | Show help | |

---

## Configuration

Edit `config/agents.json` (or pass `--config path/to/agents.json`) to control iterations, per-agent models, and per-agent prompts.

```json
{
  "maxPlanIterations": 5,
  "maxImplementIterations": 5,
  "planner": {
    "model": null,
    "promptFile": null
  },
  "planReviewer": {
    "model": null,
    "promptFile": null
  },
  "implementer": {
    "model": null,
    "promptFile": null
  },
  "codeReviewer": {
    "model": null,
    "promptFile": null
  }
}
```

| Field | Meaning |
|---|---|
| `maxPlanIterations` | Max number of plan review rounds. 1 = review once, never revise. |
| `maxImplementIterations` | Max number of code review rounds. |
| `<agent>.model` | `null` = use opencode's default model. Otherwise a `provider/model` id, e.g. `"opencode/deepseek-v4-flash-free"`, `"anthropic/claude-sonnet-4-5"`, `"openrouter/google/gemini-3-flash:free"`. |
| `<agent>.promptFile` | `null` = use the built-in system prompt. Otherwise a path to a text file containing a custom system prompt for that agent. |

### Configuring agents to do different jobs

Give each agent a distinct role by setting a `promptFile`. For example, add a dedicated security-focused plan reviewer:

1. Write `config/security-reviewer.txt`:
   ```
   You are a security specialist plan reviewer.
   Reject plans that miss authentication, input validation, dependency pinning, or secret handling.
   ...
   ```
2. Point the reviewer at it:
   ```json
   {
     "planReviewer": { "promptFile": "config/security-reviewer.txt" }
   }
   ```
3. Give each agent its own model — e.g. a cheap model for reviewers and a stronger one for the planner:
   ```json
   {
     "planner":        { "model": "opencode/gpt-5.1-codex" },
     "planReviewer":   { "model": "opencode/deepseek-v4-flash-free" },
     "implementer":    { "model": "opencode/gpt-5.1-codex" },
     "codeReviewer":   { "model": "opencode/deepseek-v4-flash-free" }
   }
   ```

To pass the model per-agent on the CLI, use `-m provider/model` (applies to all agents).

---

## Artifacts

Every run writes structured JSON to the artifacts directory (default `./artifacts`):

| File | Contents |
|---|---|
| `plan-round-N.json` | Plan as produced by the planner after each revision |
| `plan-review-round-N.json` | Reviewer verdict + the exact plan it reviewed |
| `final-plan.json` | The plan that moved into implementation |
| `impl-review-round-N.json` | Code reviewer verdict + captured changes/diff |
| `final-report.json` | Full report: all rounds, verdicts, final state |

---

## Troubleshooting

- **`Free usage exceeded` / HTTP 429** — you hit a free model's daily cap (~200 req/day). Wait for the reset, switch to a paid model, or lower iteration caps. See [Zen docs](https://opencode.ai/docs/zen/).
- **Port 4096 already in use** — another opencode server is running. Either stop it, or start your own with `opencode serve` and point at it via `--server-url http://127.0.0.1:4096`.
- **Run hangs on the first prompt** — the spawned server picked a default model that doesn't respond headlessly (e.g. a provider whose OAuth requires the TUI). Pass an explicit model with `-m opencode/big-pickle` (or any model you know works non-interactively).
- **`failed to produce valid structured JSON`** — the model didn't return parseable JSON. The orchestrator retries once automatically. Free/weak models fail more often; a stronger model for planner/reviewers reduces this.
- **Implementation not approved after N rounds** — the model hit the iteration cap. Inspect `artifacts/impl-review-round-N.json` for the outstanding issues and raise `maxImplementIterations`.
- **Code review shows "(no diff)"** — nothing was committed yet and the working tree matches HEAD, or the target isn't a git repo (falls back to listing project files).

---

## Limitations

- Reviewers can still miss issues if the underlying model is weak — independence reduces bias, it doesn't guarantee correctness.
- The planner/implementer and reviewer agents all use the same tool-enabled opencode environment; prompts are what separate their duties.
- Free Zen models may be temporarily unavailable under load (reported intermittently). Retry or switch models.

## License

[MIT](LICENSE)
