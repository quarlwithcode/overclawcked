# ⚡🦀 OverClawck

**Autonomous job queue for AI agents. OverClock your digital employees.**

OverClawck is an open-source job scheduler that lets AI agents work autonomously — queue tasks before bed, wake up to results. It dispatches jobs to any runtime (OpenClaw, Claude Code, Gemini CLI, Codex CLI) with two-phase retry, dependency chains, and spend limits.

Your AI employee doesn't clock out. OverClawck makes sure it always has something to do.

---

## Why OverClawck?

AI agents are powerful, but they sit idle the moment you stop prompting them. OverClawck turns your agent from an interactive assistant into an autonomous worker that drains a job queue 24/7.

- **"Queue 10 tasks before bed, wake up to results"** → Overnight autonomous execution
- **"If it fails, try again. If it keeps failing, try differently."** → Two-phase retry with diagnosis
- **"Don't spend more than $50 today"** → Configurable spend limits
- **"Run this every morning at 6 AM"** → Scheduled and recurring jobs
- **"Task B can't start until Task A finishes"** → Dependency chains

## Quick Start

```bash
# Install
npm install -g overclawck

# Initialize
overclawck init

# Queue a job
overclawck queue "Research grants" "Find NEA grants for sustainability nonprofits in Philadelphia" --runtime openclaw --priority high

# Start the server + dashboard
overclawck serve --start
# → Dashboard at http://localhost:3457
```

## How It Works

### 1. Queue jobs via MCP, CLI, or config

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

Now your agent has:
- `overclawck_queue_job` — Add a job to the queue
- `overclawck_queue_batch` — Queue multiple jobs with dependencies
- `overclawck_status` — Check queue status
- `overclawck_get_job` — Get job details and log
- `overclawck_list_jobs` — List jobs with filters
- `overclawck_pause_job` / `overclawck_resume_job` / `overclawck_cancel_job`
- `overclawck_engine_control` — Start/stop the engine

**Via CLI:**

```bash
# Simple job
overclawck queue "Write blog post" "Write a 1500-word blog post about AI agents in small business"

# Scheduled job
overclawck queue "Morning report" "Generate daily client activity report" --at "2026-03-09T06:00:00Z"

# Recurring job
overclawck queue "Nightly backup" "Run backup script for all client workspaces" --cron "daily:03:00"

# High priority with specific runtime
overclawck queue "Urgent fix" "Debug and fix the payment webhook" --priority critical --runtime claude-code

# Job with dependency
overclawck queue "Deploy" "Deploy to production" --depends abc123,def456
```

**Via REST API:**

```bash
curl -X POST http://localhost:3457/api/queue \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Research grants",
    "prompt": "Find NEA grants for sustainability nonprofits",
    "priority": "high",
    "runtime": "openclaw",
    "client": "acme-corp"
  }'
```

### 2. The engine executes jobs autonomously

OverClawck polls the queue, picks the highest-priority ready job, dispatches it to the configured runtime, and handles the result.

**Supported Runtimes:**

| Runtime | Command | Use Case |
|---------|---------|----------|
| `openclaw` | `openclaw run --prompt "..."` | OpenClaw AI gateway |
| `claude-code` | `claude -p "..."` | Claude Code CLI |
| `gemini-cli` | `gemini -p "..."` | Gemini CLI |
| `codex-cli` | `codex -q "..."` | OpenAI Codex CLI |
| `shell` | `/bin/bash -c "..."` | Raw shell commands |
| `http` | `POST` to URL | HTTP API calls |

### 3. Two-phase retry on failure

When a job fails, OverClawck doesn't just retry the same thing:

**Phase 1 — Standard Retry (3x default):**
Same prompt, exponential backoff (5s → 10s → 20s). Handles transient failures like network errors or rate limits.

**Phase 2 — Diagnosis Retry (3x default):**
OverClawck wraps the original prompt with the error context and asks the agent to "analyze why it failed and try a completely different approach." This handles structural failures where the same approach will never work.

**After all retries:** Mark as failed. If `continue_on_failure` is true (default), keep processing the queue. If false, stop the engine.

### 4. View the dashboard

Open `http://localhost:3457` to see:

- 🟢/🔴 Engine status with start/stop control
- 📊 Queue stats — queued, running, completed, failed
- ⏱️ Currently running jobs with retry counts
- 📋 Full job list with pause/resume/cancel actions
- 💰 Cost tracking (today and total)

## Configuration

Edit `.overclawck/config.json`:

```json
{
  "port": 3457,
  "poll_interval": 15,
  "max_concurrent": 1,
  "default_runtime": "openclaw",
  "runtimes": {
    "openclaw": {
      "command": "openclaw",
      "args": ["run"],
      "timeout": 600
    },
    "claude-code": {
      "command": "claude",
      "args": ["-p"],
      "timeout": 600
    }
  },
  "clawck": {
    "enabled": false,
    "url": "http://localhost:3456",
    "default_category": "other"
  },
  "spend_limits": {
    "enabled": false,
    "max_per_job": 5.0,
    "max_per_day": 50.0
  },
  "notifications": {
    "webhooks": ["https://your-webhook.com/overclawck"],
    "notify_on": ["completed", "failed"]
  },
  "channel_notify_url": ""
}
```

## Clawck Integration

Enable automatic time tracking for every job:

```json
{
  "clawck": {
    "enabled": true,
    "url": "http://localhost:3456"
  }
}
```

Every job automatically gets a Clawck time entry: timer starts when the job begins, stops when it completes or fails. Your Clawck dashboard shows the full picture — what work was done and how long it took.

## CLI Commands

```bash
overclawck init                    # Create .overclawck/ directory
overclawck serve                   # Start server + dashboard
overclawck serve --start           # Start server with engine auto-running
overclawck mcp                     # Start MCP server (stdio)
overclawck queue <name> <prompt>   # Queue a job
overclawck status                  # Show queue stats
overclawck list                    # List all jobs
overclawck list --status failed    # List failed jobs
overclawck run                     # Process queue then exit
overclawck export                  # Export jobs to JSON
```

## REST API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/queue` | Queue a new job |
| `POST` | `/api/complete` | Complete a job (external) |
| `GET` | `/api/jobs` | List jobs (with filters) |
| `GET` | `/api/jobs/:id` | Get job details |
| `GET` | `/api/jobs/:id/log` | Get job execution log |
| `GET` | `/api/running` | Get running jobs |
| `GET` | `/api/stats` | Queue statistics |
| `POST` | `/api/jobs/:id/pause` | Pause a job |
| `POST` | `/api/jobs/:id/resume` | Resume a job |
| `POST` | `/api/jobs/:id/cancel` | Cancel a job |
| `POST` | `/api/engine/start` | Start the engine |
| `POST` | `/api/engine/stop` | Stop the engine |
| `GET` | `/api/export` | Export jobs as JSON |
| `GET` | `/api/health` | Health check |

## Architecture

```
overclawck/
  src/
    core/          → Types, database, engine, executor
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
- **Composable** — Pairs with Clawck (time tracking) and Pruuf (outcome tracking)

## The CubiCrew Toolbelt

OverClawck is part of the CubiCrew open-source toolbelt for AI agent operations:

| Tool | Purpose | Status |
|------|---------|--------|
| **[Clawck](https://github.com/quarlwithcode/clawck)** | Time tracking for AI agents | ✅ v0.1 |
| **OverClawck** | Autonomous job queue | ✅ v0.1 |
| **Pruuf** | Outcome tracking | 🔜 Coming soon |

Together: OverClawck assigns work → Clawck tracks time → Pruuf measures results.

## License

MIT — use it, fork it, build on it.

---

Built by [CubiCrew](https://cubicrew.com) · Created by [Vince Quarles](https://github.com/vincequarles)
