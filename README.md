# ⚡🦀 OverClawck

**Automation-as-time-elimination engine for AI agents.**

OverClawck doesn't save time — it removes time from the equation. The human plans. The AI executes for hours or days. The human reviews. The execution phase — the part that historically consumed 80% of a project's calendar time — becomes a background process.

**Human touches it twice.** Approve the plan. Review the output. Everything between is autonomous but narrated.

---

## The Time Acceleration Model

OverClawck applies seven levers to compress project timelines:

1. **Parallelism** — Independent tasks run simultaneously within each phase
2. **Compression** — Batch related work into phases, review once per phase
3. **Dependency Chaining** — Zero human wait time between handoffs
4. **Fractal Plan-Execute-Review** — AI self-corrects at each level before escalating
5. **Precomputation** — Research and cache before execution *(v0.3.0)*
6. **Delegation with Trust Scaffolding** — The plan IS the permission. Approve once, walk away
7. **Speculative Execution** — Pursue competing approaches in parallel *(v0.3.0)*

## What v0.1 Proved

v0.1 ran 5 chained jobs across 16 minutes with zero human intervention: 180KB output, 100% success rate. It proved dependency chaining works and autonomous execution is viable. But it exposed gaps: 16 minutes of silence (no progress visibility), flat job lists (no project structure), `max_concurrent: 1` ignoring independent paths, and diagnosis prompts compounding recursively.

## What v0.2.0 Adds

- **Project Plans** — Plans with phases and tasks. Phases run sequentially; tasks within a phase run in parallel
- **Live Progress Streaming** — One-way status updates to `channel_notify_url` throughout execution
- **Fractal Plan-Execute-Review** — Each phase optionally self-reviews; failures trigger re-plan within the phase
- **Dependency-aware Parallelism** — Independent jobs run simultaneously up to `max_concurrent`
- **Diagnosis Fix** — Diagnosis uses original prompt + latest error only (no snowballing)
- **Job Output** — `overclawck log <job-id>` shows full captured output
- **Graceful Degradation** — Non-critical task/phase failures don't kill the entire project
- **Stale Job Cleanup** — `overclawck purge` command

### v0.2.0 Success Metrics

| Metric | v0.1 | v0.2.0 Target |
|--------|------|---------------|
| Autonomous runtime | 16m | 60m+ |
| Jobs per project | 5 | 20+ |
| Max concurrent | 1 | 4 |
| Orchestration | Flat queue | Phase-level |
| Progress visibility | None | Live streaming |
| Human interruptions | 0 | 0 |

---

## Quick Start

```bash
# Install
npm install -g overclawck

# Initialize
overclawck init

# Queue a job
overclawck queue "Research grants" "Find NEA grants for sustainability nonprofits" --runtime openclaw --priority high

# Create a project plan
overclawck plan "Brand Launch" --phases "Research,Design,Implementation" --runtime openclaw

# Approve and execute
overclawck approve <plan-id>

# Start the server + dashboard
overclawck serve --start
# → Dashboard at http://localhost:3457
```

## How It Works

### 1. Plan → Approve → Execute → Review

```
Human creates plan          →  overclawck plan "Project" --from-file plan.json
Human approves plan         →  overclawck approve <plan-id>
AI executes autonomously    →  Phases run sequentially, tasks run in parallel
  └─ Live progress streams  →  channel_notify_url receives updates
  └─ Phase self-review      →  AI reviews output, replans if needed
Human reviews output        →  overclawck plan-status <plan-id>
```

### 2. Queue jobs via MCP, CLI, or API

**Via MCP (Claude Code, Cline, Cursor, OpenClaw):**

Add to your MCP config:

```json
{
  "overclawck": {
    "command": "npx",
    "args": ["-y", "overclawck", "mcp"]
  }
}
```

Available MCP tools:
- `overclawck_queue_job` / `overclawck_queue_batch` — Queue jobs
- `overclawck_create_plan` — Create a project plan with phases and tasks
- `overclawck_approve_plan` — Approve and start plan execution
- `overclawck_plan_status` — Get detailed plan progress
- `overclawck_list_plans` — List plans with filters
- `overclawck_cancel_plan` — Cancel a running plan
- `overclawck_status` / `overclawck_get_job` / `overclawck_list_jobs`
- `overclawck_pause_job` / `overclawck_resume_job` / `overclawck_cancel_job`
- `overclawck_engine_control` — Start/stop the engine

**Via CLI:**

```bash
# Simple job
overclawck queue "Write blog post" "Write a 1500-word blog post about AI agents"

# Scheduled job
overclawck queue "Morning report" "Generate daily report" --at "2026-03-09T06:00:00Z"

# Recurring job
overclawck queue "Nightly backup" "Run backup script" --cron "daily:03:00"

# High priority with specific runtime
overclawck queue "Urgent fix" "Debug the payment webhook" --priority critical --runtime claude-code

# Job with dependency
overclawck queue "Deploy" "Deploy to production" --depends abc123,def456
```

### 3. Two-phase retry on failure

**Phase 1 — Standard Retry (3x default):**
Same prompt, exponential backoff. Handles transient failures.

**Phase 2 — Diagnosis Retry (3x default):**
Wraps the original prompt with error context and asks the agent to try a different approach. Error is truncated to 2000 chars to prevent prompt snowballing.

### 4. Supported Runtimes

| Runtime | Command | Use Case |
|---------|---------|----------|
| `openclaw` | `openclaw run --prompt "..."` | OpenClaw AI gateway |
| `claude-code` | `claude -p "..."` | Claude Code CLI |
| `gemini-cli` | `gemini -p "..."` | Gemini CLI |
| `codex-cli` | `codex -q "..."` | OpenAI Codex CLI |
| `shell` | `/bin/bash -c "..."` | Raw shell commands |
| `http` | `POST` to URL | HTTP API calls |

## CLI Commands

```bash
# Setup
overclawck init                          # Create .overclawck/ directory
overclawck serve                         # Start server + dashboard
overclawck serve --start                 # Start server with engine auto-running
overclawck mcp                           # Start MCP server (stdio)

# Jobs
overclawck queue <name> <prompt>         # Queue a job
overclawck status                        # Show queue stats + active plans
overclawck list                          # List all jobs
overclawck list --status failed          # List failed jobs
overclawck log <job-id>                  # Show full job output
overclawck log <job-id> --tail 50        # Show last 50 lines
overclawck run                           # Process queue then exit
overclawck export                        # Export jobs to JSON
overclawck purge --status completed      # Delete completed jobs
overclawck purge --older-than 30         # Delete jobs older than 30 days

# Plans
overclawck plan <name> --phases "A,B,C"  # Create plan with stub phases
overclawck plan <name> --from-file p.json # Create plan from JSON
overclawck approve <plan-id>             # Approve and start execution
overclawck plans                         # List all plans
overclawck plans --status running        # List running plans
overclawck plan-status <plan-id>         # Detailed plan progress
```

## REST API

| Method | Endpoint | Description |
|--------|----------|-------------|
| **Jobs** | | |
| `POST` | `/api/queue` | Queue a new job |
| `POST` | `/api/complete` | Complete a job (external) |
| `GET` | `/api/jobs` | List jobs (with filters) |
| `GET` | `/api/jobs/:id` | Get job details |
| `GET` | `/api/jobs/:id/log` | Get job execution log |
| `GET` | `/api/jobs/:id/output` | Get full job output |
| `GET` | `/api/running` | Get running jobs |
| `DELETE` | `/api/jobs/purge` | Purge jobs (query: status, before, older_than) |
| **Plans** | | |
| `POST` | `/api/plans` | Create plan (PlanInput body) |
| `GET` | `/api/plans` | List plans (query: status, project, client) |
| `GET` | `/api/plans/:id` | Get plan + phases + tasks |
| `POST` | `/api/plans/:id/approve` | Approve and start execution |
| `POST` | `/api/plans/:id/cancel` | Cancel running plan |
| `GET` | `/api/plans/:id/log` | Get progress event log |
| **Engine** | | |
| `POST` | `/api/engine/start` | Start the engine |
| `POST` | `/api/engine/stop` | Stop the engine |
| `GET` | `/api/stats` | Queue statistics |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/export` | Export jobs as JSON |

## Architecture

```
                    ┌─────────────────────────────────────────────┐
                    │              Human                          │
                    │   1. Create Plan    2. Review Output        │
                    └──────┬──────────────────────▲───────────────┘
                           │                      │
                    ┌──────▼──────────────────────-┤───────────────┐
                    │           PlanEngine                         │
                    │                                              │
                    │  Phase 1 (sequential)                        │
                    │    ├─ Task A ──┐                             │
                    │    ├─ Task B ──┤── parallel ──► Runtime      │
                    │    └─ Task C ──┘              Dispatch       │
                    │    └─ Review (optional)                      │
                    │                                              │
                    │  Phase 2 (sequential)              ┌────────┤
                    │    ├─ Task D ──► Runtime            │Progress│
                    │    └─ Task E ──► Runtime            │Streamer│
                    │                                    └───┬────┤
                    └────────────────────────────────────────-┼────┘
                                                              │
                                                              ▼
                                                    channel_notify_url
```

```
overclawck/
  src/
    core/          → Types, database, engine, executor, planner, progress
    server/        → REST API (Express) + MCP server (stdio)
    dashboard/     → Single-file HTML dashboard
    cli/           → Command-line interface
  .overclawck/
    config.json    → Your configuration
    overclawck.db  → SQLite database
```

**Design principles:**
- **Zero external deps** — SQLite embedded, no Redis/Docker needed
- **One process** — API, dashboard, engine, and MCP from one `overclawck serve`
- **Multi-runtime** — Pluggable dispatch to any CLI tool or HTTP endpoint
- **Two-phase retry** — Standard retry + diagnosis retry before giving up
- **Plan-Execute-Review** — Fractal orchestration at every level
- **Composable** — Pairs with Clawck (time tracking) and Pruuf (outcome tracking)

## Configuration

Edit `.overclawck/config.json`:

```json
{
  "port": 3457,
  "poll_interval": 15,
  "max_concurrent": 4,
  "default_runtime": "openclaw",
  "runtimes": {
    "openclaw": { "command": "openclaw", "args": ["run"], "timeout": 600 },
    "claude-code": { "command": "claude", "args": ["-p"], "timeout": 600 }
  },
  "clawck": { "enabled": false, "url": "http://localhost:3456", "default_category": "other" },
  "spend_limits": { "enabled": false, "max_per_job": 5.0, "max_per_day": 50.0 },
  "notifications": { "webhooks": [], "notify_on": ["completed", "failed"] },
  "channel_notify_url": "",
  "workspace": "",
  "session_id": "",
  "retry_base_delay": 5000
}
```

## Clawck Integration

Enable automatic time tracking for every job:

```json
{ "clawck": { "enabled": true, "url": "http://localhost:3456" } }
```

Every job automatically gets a Clawck time entry: timer starts when the job begins, stops when it completes or fails.

## Roadmap

### v0.3.0

- Postcomputation reports
- Speculative execution (competing approaches in parallel)
- Sub-agent spawning
- Review-feedback loop
- Auto-serve preview
- Runtime capability matrix
- Retry budget per phase
- Hierarchical orchestration (partner agents)

## The CubiCrew Toolbelt

| Tool | Purpose | Status |
|------|---------|--------|
| **[Clawck](https://github.com/quarlwithcode/clawck)** | Time tracking for AI agents | ✅ v0.1 |
| **OverClawck** | Autonomous job queue & project orchestration | ✅ v0.2 |
| **Pruuf** | Outcome tracking | 🔜 Coming soon |

Together: OverClawck assigns work → Clawck tracks time → Pruuf measures results.

## License

MIT — use it, fork it, build on it.

---

Built by [CubiCrew](https://cubicrew.com) · Created by [Vince Quarles](https://github.com/vincequarles)
