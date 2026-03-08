#!/usr/bin/env node

/**
 * ⚡🦀 OverClawck — CLI
 * Command-line interface for autonomous AI agent job orchestration.
 */

import { Command } from 'commander';
import path from 'path';
import fs from 'fs';
import { startServer } from '../server/api';
import { startMCPServer } from '../server/mcp';
import { OverClawck } from '../core/overclawck';
import { DEFAULT_CONFIG, OverClawckConfig, DEFAULT_RUNTIME_CONFIGS } from '../core/types';

const program = new Command();

program
  .name('overclawck')
  .description('⚡🦀 OverClawck — Autonomous job queue for AI agents')
  .version('0.1.1');

// ─── Init ─────────────────────────────────────────────────

program
  .command('init')
  .description('Initialize an .overclawck/ directory')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const dir = path.resolve(opts.dir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const configPath = path.join(dir, 'config.json');
    if (!fs.existsSync(configPath)) {
      const config = {
        port: 3457,
        poll_interval: 15,
        max_concurrent: 1,
        default_runtime: 'openclaw',
        default_client: '',
        default_project: '',
        runtimes: DEFAULT_RUNTIME_CONFIGS,
        clawck: { enabled: false, url: 'http://localhost:3456', default_category: 'other' },
        spend_limits: { enabled: false, max_per_job: 5.0, max_per_day: 50.0 },
        notifications: { webhooks: [], notify_on: ['completed', 'failed'] },
        channel_notify_url: '',
        workspace: '',
        session_id: '',
        retry_base_delay: 5000,
      };
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    }

    console.log(`\n  ⚡🦀 OverClawck initialized!`);
    console.log(`  ├─ Data dir:  ${dir}`);
    console.log(`  ├─ Config:    ${configPath}`);
    console.log(`  │`);
    console.log(`  │  Next steps:`);
    console.log(`  │  1. Edit ${configPath}`);
    console.log(`  │  2. Run: overclawck serve`);
    console.log(`  │  3. Open: http://localhost:3457`);
    console.log(`  └─ Done!\n`);
  });

// ─── Serve ────────────────────────────────────────────────

program
  .command('serve')
  .description('Start the OverClawck server and dashboard')
  .option('-p, --port <number>', 'Port number', '3457')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .option('--start', 'Auto-start the engine on launch')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    config.port = parseInt(opts.port) || config.port;

    const { createServer } = await import('../server/api');
    const { app, engine } = await createServer(config);

    if (opts.start) {
      engine.start();
    }

    app.listen(config.port, () => {
      console.log(`\n  ⚡🦀 OverClawck is running!`);
      console.log(`  ├─ Dashboard:  http://localhost:${config.port}`);
      console.log(`  ├─ API:        http://localhost:${config.port}/api`);
      console.log(`  ├─ Engine:     ${opts.start ? '🟢 STARTED' : '🔴 Waiting (use dashboard or POST /api/engine/start)'}`);
      console.log(`  └─ Data dir:   ${config.data_dir}\n`);
    });
  });

// ─── MCP ──────────────────────────────────────────────────

program
  .command('mcp')
  .description('Start the OverClawck MCP server (stdio)')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    startMCPServer(config);
  });

// ─── Queue ────────────────────────────────────────────────

program
  .command('queue')
  .description('Queue a job from the command line')
  .argument('<name>', 'Job name')
  .argument('<prompt>', 'Job prompt')
  .option('-p, --priority <level>', 'Priority: critical, high, medium, low', 'medium')
  .option('-r, --runtime <type>', 'Runtime: openclaw, claude-code, gemini-cli, codex-cli, shell')
  .option('--at <datetime>', 'Schedule for later (ISO 8601)')
  .option('--depends <ids>', 'Comma-separated job IDs to depend on')
  .option('--client <name>', 'Client name')
  .option('--project <name>', 'Project name')
  .option('--cron <pattern>', 'Recurrence: every:30m, every:2h, daily:03:00')
  .option('--cwd <path>', 'Working directory for this job')
  .option('--session-id <id>', 'Session ID for OpenClaw continuity')
  .option('--no-continue', 'Stop queue if this job fails')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, prompt, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const runtimeConfig: Record<string, any> = {};
    if (opts.sessionId) runtimeConfig.session_id = opts.sessionId;

    const job = engine.queue({
      name,
      prompt,
      priority: opts.priority as any,
      runtime: opts.runtime as any,
      scheduled_at: opts.at,
      depends_on: opts.depends ? opts.depends.split(',') : undefined,
      continue_on_failure: opts.continue !== false,
      client: opts.client,
      project: opts.project,
      cron: opts.cron,
      cwd: opts.cwd,
      runtime_config: Object.keys(runtimeConfig).length > 0 ? runtimeConfig : undefined,
    });

    console.log(`\n  ⚡ Job queued!`);
    console.log(`  ├─ ID:       ${job.id}`);
    console.log(`  ├─ Name:     ${job.name}`);
    console.log(`  ├─ Priority: ${job.priority}`);
    console.log(`  ├─ Runtime:  ${job.runtime}`);
    console.log(`  ├─ Status:   ${job.status}`);
    if (job.scheduled_at) console.log(`  ├─ Scheduled: ${job.scheduled_at}`);
    if (job.cron) console.log(`  ├─ Recurring: ${job.cron}`);
    console.log(`  └─ Done!\n`);
    engine.close();
  });

// ─── Status ───────────────────────────────────────────────

program
  .command('status')
  .description('Show queue status')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const stats = engine.stats();
    const running = engine.running();

    console.log(`\n  ⚡🦀 OverClawck Status`);
    console.log(`  ├─ Total jobs:   ${stats.total_jobs}`);
    console.log(`  ├─ Queued:       ${stats.queued}`);
    console.log(`  ├─ Running:      ${stats.running}`);
    console.log(`  ├─ Completed:    ${stats.completed}`);
    console.log(`  ├─ Failed:       ${stats.failed}`);
    console.log(`  ├─ Cost today:   $${stats.cost_today.toFixed(2)}`);
    console.log(`  └─ Total cost:   $${stats.total_cost_usd.toFixed(2)}`);

    if (running.length > 0) {
      console.log(`\n  ⏱️ Running:`);
      for (const j of running) {
        console.log(`  ├─ ${j.name} [${j.id.substring(0, 8)}] via ${j.runtime}`);
      }
    }
    console.log('');
    engine.close();
  });

// ─── List ─────────────────────────────────────────────────

program
  .command('list')
  .description('List jobs')
  .option('-s, --status <status>', 'Filter by status')
  .option('--client <name>', 'Filter by client')
  .option('-n, --limit <number>', 'Max results', '20')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const jobs = engine.query({
      status: opts.status,
      client: opts.client,
      limit: parseInt(opts.limit),
    });

    if (jobs.length === 0) {
      console.log('\n  No jobs found.\n');
    } else {
      console.log(`\n  📋 Jobs (${jobs.length}):\n`);
      for (const j of jobs) {
        const icon = j.status === 'completed' ? '✅' : j.status === 'failed' ? '❌' : j.status === 'running' ? '⚡' : '📋';
        console.log(`  ${icon} ${j.name} [${j.id.substring(0, 8)}] — ${j.status} (${j.priority}, ${j.runtime})`);
      }
      console.log('');
    }
    engine.close();
  });

// ─── Export ───────────────────────────────────────────────

program
  .command('export')
  .description('Export jobs as JSON')
  .option('-o, --output <file>', 'Output file', 'overclawck-export.json')
  .option('-s, --status <status>', 'Filter by status')
  .option('--client <name>', 'Filter by client')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const json = engine.exportJSON({ status: opts.status, client: opts.client });
    fs.writeFileSync(opts.output, json);
    console.log(`\n  ⚡ Exported to ${opts.output}\n`);
    engine.close();
  });

// ─── Run (one-shot) ──────────────────────────────────────

program
  .command('run')
  .description('Start the engine, process all queued jobs, then exit')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const stats = engine.stats();

    if (stats.queued === 0 && stats.scheduled === 0) {
      console.log('\n  No jobs to process.\n');
      engine.close();
      return;
    }

    console.log(`\n  ⚡ Processing ${stats.queued} queued + ${stats.scheduled} scheduled jobs...\n`);
    engine.start();

    // Poll until queue is drained
    const check = setInterval(() => {
      const s = engine.stats();
      if (s.queued === 0 && s.running === 0 && s.scheduled === 0) {
        clearInterval(check);
        engine.stop();
        const final = engine.stats();
        console.log(`\n  ⚡ Done! ${final.completed} completed, ${final.failed} failed.\n`);
        engine.close();
      }
    }, 2000);
  });

// ─── Helpers ──────────────────────────────────────────────

function loadConfig(dir: string): OverClawckConfig {
  const dataDir = path.resolve(dir);
  const configPath = path.join(dataDir, 'config.json');

  let fileConfig: Partial<OverClawckConfig> = {};
  if (fs.existsSync(configPath)) {
    try { fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch {}
  }

  return { ...DEFAULT_CONFIG, ...fileConfig, data_dir: dataDir };
}

program.parse();
