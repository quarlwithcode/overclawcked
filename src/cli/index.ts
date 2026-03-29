#!/usr/bin/env node

/**
 * ⚡🦀 OverClawck — CLI
 * Command-line interface for the OverClawck operating methodology.
 */

import { Command } from 'commander';
import path from 'path';
import fs from 'fs';
import { startServer } from '../server/api';
import { startMCPServer } from '../server/mcp';
import { OverClawck } from '../core/overclawck';
import { DEFAULT_CONFIG, OverClawckConfig, DEFAULT_RUNTIME_CONFIGS, PlanInput } from '../core/types';

const program = new Command();

program
  .name('overclawck')
  .description('⚡🦀 OverClawck — Structured operating methodology for AI agents')
  .version('0.2.2');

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
        clawck: { enabled: false, url: 'http://localhost:3456', default_category: 'other', auto_log: false },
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

// ─── Plan ────────────────────────────────────────────────

program
  .command('plan')
  .description('Create a project plan with phases and tasks')
  .argument('<name>', 'Plan name')
  .option('--phases <names>', 'Comma-separated phase names')
  .option('--from-file <path>', 'Load full PlanInput from JSON file')
  .option('-r, --runtime <type>', 'Default runtime for tasks')
  .option('--client <name>', 'Client name')
  .option('--project <name>', 'Project name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    let input: PlanInput;

    if (opts.fromFile) {
      const filePath = path.resolve(opts.fromFile);
      if (!fs.existsSync(filePath)) {
        console.error(`  File not found: ${filePath}`);
        engine.close();
        return;
      }
      input = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (!input.name) input.name = name;
    } else if (opts.phases) {
      const phaseNames = opts.phases.split(',').map((s: string) => s.trim());
      input = {
        name,
        phases: phaseNames.map((pn: string) => ({
          name: pn,
          tasks: [{ name: `${pn} task`, prompt: `Execute ${pn}` }],
        })),
        runtime: opts.runtime,
        client: opts.client,
        project: opts.project,
      };
    } else {
      console.error('  Provide --phases or --from-file');
      engine.close();
      return;
    }

    const plan = engine.createPlan(input);
    const result = engine.getPlan(plan.id)!;

    console.log(`\n  ⚡ Plan created!`);
    console.log(`  ├─ ID:       ${plan.id}`);
    console.log(`  ├─ Name:     ${plan.name}`);
    console.log(`  ├─ Status:   ${plan.status}`);
    console.log(`  ├─ Phases:   ${result.phases.length}`);
    console.log(`  ├─ Tasks:    ${result.tasks.length}`);
    console.log(`  │`);
    for (const phase of result.phases) {
      const phaseTasks = result.tasks.filter(t => t.phase_id === phase.id);
      console.log(`  ├─ Phase ${phase.order_index + 1}: ${phase.name} (${phaseTasks.length} tasks)`);
    }
    console.log(`  │`);
    console.log(`  └─ Run: overclawck approve ${plan.id}\n`);
    engine.close();
  });

// ─── Approve ─────────────────────────────────────────────

program
  .command('approve')
  .description('Approve a draft plan')
  .argument('<plan-id>', 'Plan ID')
  .option('--auto-execute', 'Approve and begin autonomous execution (legacy behavior)')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      if (opts.autoExecute) {
        const plan = await engine.executePlanAuto(planId);
        const result = engine.getPlan(plan.id)!;

        console.log(`\n  ⚡ Plan approved and running!`);
        console.log(`  ├─ ID:       ${plan.id}`);
        console.log(`  ├─ Name:     ${plan.name}`);
        console.log(`  ├─ Status:   ${plan.status}`);
        console.log(`  ├─ Phases:   ${result.phases.length}`);
        console.log(`  ├─ Tasks:    ${result.tasks.length}`);
        console.log(`  │`);
        console.log(`  └─ Track: overclawck plan-status ${plan.id}\n`);

        // Start engine to process jobs
        engine.start();

        // Poll until plan completes
        const check = setInterval(() => {
          const p = engine.getPlan(planId);
          if (p && (p.plan.status === 'completed' || p.plan.status === 'failed' || p.plan.status === 'cancelled')) {
            clearInterval(check);
            console.log(`\n  ⚡ Plan ${p.plan.status}: ${p.plan.name}`);
            engine.stop();
            engine.close();
          }
        }, 5000);
      } else {
        const plan = await engine.approvePlan(planId);

        console.log(`\n  ⚡ Plan approved!`);
        console.log(`  ├─ ID:       ${plan.id}`);
        console.log(`  ├─ Name:     ${plan.name}`);
        console.log(`  ├─ Status:   ${plan.status}`);
        console.log(`  │`);
        console.log(`  └─ Use task lifecycle commands to drive execution.\n`);
        engine.close();
      }
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
      engine.close();
    }
  });

// ─── Task Lifecycle ──────────────────────────────────────

program
  .command('task-start')
  .description('Start a pending task')
  .argument('<task-id>', 'Task ID')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const task = await engine.taskStart(taskId);
      console.log(`\n  ⚡ Task started: ${task.name} [${task.id.substring(0, 8)}]\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('task-complete')
  .description('Complete a running task')
  .argument('<task-id>', 'Task ID')
  .option('-s, --summary <text>', 'Completion summary')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const task = await engine.taskComplete(taskId, opts.summary);
      console.log(`\n  ✅ Task completed: ${task.name} [${task.id.substring(0, 8)}]\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('task-fail')
  .description('Fail a running task')
  .argument('<task-id>', 'Task ID')
  .option('-r, --reason <text>', 'Failure reason')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const task = await engine.taskFail(taskId, opts.reason);
      console.log(`\n  ❌ Task failed: ${task.name} [${task.id.substring(0, 8)}]\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('task-skip')
  .description('Skip a pending task')
  .argument('<task-id>', 'Task ID')
  .option('-r, --reason <text>', 'Skip reason')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const task = await engine.taskSkip(taskId, opts.reason);
      console.log(`\n  ⏭ Task skipped: ${task.name} [${task.id.substring(0, 8)}]\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('task-note')
  .description('Add a note to a task')
  .argument('<task-id>', 'Task ID')
  .argument('<note>', 'Note text')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskId, note, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      await engine.taskNote(taskId, note);
      console.log(`\n  📝 Note added to task ${taskId.substring(0, 8)}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

// ─── Plan Lifecycle ──────────────────────────────────────

program
  .command('plan-review')
  .description('Review plan progress')
  .argument('<plan-id>', 'Plan ID')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const review = engine.reviewPlan(planId);

    if (!review) {
      console.error(`  Plan not found: ${planId}`);
      engine.close();
      return;
    }

    console.log(`\n  ⚡🦀 Plan Review: ${review.plan.name}`);
    console.log(`  ├─ Status:     ${review.plan.status}`);
    console.log(`  ├─ Progress:   ${review.completion_pct}%`);
    console.log(`  │`);

    for (const { phase, tasks } of review.phases) {
      const icon = phase.status === 'completed' ? '✅' : phase.status === 'failed' ? '❌' : phase.status === 'running' ? '⚡' : '⏳';
      console.log(`  ├─ ${icon} ${phase.name} [${phase.status}]`);
      for (const task of tasks) {
        const tIcon = task.status === 'completed' ? '✅' : task.status === 'failed' ? '❌' : task.status === 'running' ? '⚡' : task.status === 'skipped' ? '⏭' : '⏳';
        const summ = task.summary ? ` — ${task.summary.substring(0, 80)}` : '';
        console.log(`  │  ${tIcon} ${task.name} [${task.status}]${summ}`);
      }
    }
    console.log('');
    engine.close();
  });

program
  .command('plan-complete')
  .description('Complete a plan and generate postcomp report')
  .argument('<plan-id>', 'Plan ID')
  .option('-s, --summary <text>', 'Completion summary')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const plan = await engine.completePlan(planId, opts.summary);
      const report = plan.postcomp_report ? JSON.parse(plan.postcomp_report) : null;

      console.log(`\n  ⚡ Plan completed: ${plan.name}`);
      if (report) {
        console.log(`  ├─ Tasks:    ${report.tasks_completed}/${report.total_tasks} completed, ${report.tasks_failed} failed, ${report.tasks_skipped} skipped`);
        console.log(`  ├─ Duration: ${report.total_duration_minutes}m`);
        console.log(`  ├─ Cost:     $${report.total_cost_usd.toFixed(2)}`);
      }
      console.log(`  └─ Done!\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('snapshot')
  .description('Get a point-in-time snapshot of plan progress')
  .argument('<plan-id>', 'Plan ID')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const snap = engine.snapshot(planId);
      console.log(`\n${snap.formatted}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

// ─── Templates ───────────────────────────────────────────

program
  .command('template-save')
  .description('Save a plan as a reusable template')
  .argument('<plan-id>', 'Plan ID')
  .argument('<name>', 'Template name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const template = engine.templateSave(planId, name);
      console.log(`\n  ⚡ Template saved: ${template.name}`);
      console.log(`  ├─ Phases: ${template.phases.length}`);
      console.log(`  └─ From plan: ${planId.substring(0, 8)}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

program
  .command('template-list')
  .description('List saved plan templates')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const templates = engine.templateList();

    if (templates.length === 0) {
      console.log('\n  No templates found.\n');
    } else {
      console.log(`\n  📋 Templates (${templates.length}):\n`);
      for (const t of templates) {
        console.log(`  📄 ${t.name} — ${t.phases.length} phases (from: ${t.created_from_plan.substring(0, 8)})`);
      }
      console.log('');
    }
    engine.close();
  });

program
  .command('plan-from-template')
  .description('Create a new plan from a template')
  .argument('<template>', 'Template name')
  .argument('<name>', 'New plan name')
  .option('--client <name>', 'Override client')
  .option('--project <name>', 'Override project')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (template, name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    try {
      const plan = engine.planFromTemplate(template, name, {
        client: opts.client,
        project: opts.project,
      });
      const result = engine.getPlan(plan.id)!;

      console.log(`\n  ⚡ Plan created from template!`);
      console.log(`  ├─ ID:       ${plan.id}`);
      console.log(`  ├─ Name:     ${plan.name}`);
      console.log(`  ├─ Template: ${template}`);
      console.log(`  ├─ Phases:   ${result.phases.length}`);
      console.log(`  ├─ Tasks:    ${result.tasks.length}`);
      console.log(`  │`);
      console.log(`  └─ Run: overclawck approve ${plan.id}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

// ─── Plans ───────────────────────────────────────────────

program
  .command('plans')
  .description('List plans')
  .option('-s, --status <status>', 'Filter by status')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const plans = engine.listPlans({ status: opts.status });

    if (plans.length === 0) {
      console.log('\n  No plans found.\n');
    } else {
      console.log(`\n  📋 Plans (${plans.length}):\n`);
      for (const p of plans) {
        const icon = p.status === 'completed' ? '✅' : p.status === 'failed' ? '❌' : p.status === 'running' ? '⚡' : p.status === 'draft' ? '📝' : p.status === 'approved' ? '✔' : '📋';
        console.log(`  ${icon} ${p.name} [${p.id.substring(0, 8)}] — ${p.status}`);
      }
      console.log('');
    }
    engine.close();
  });

// ─── Plan Status ────────────────────────────────────────

program
  .command('plan-status')
  .description('Show detailed plan progress')
  .argument('<plan-id>', 'Plan ID')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (planId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const result = engine.getPlan(planId);

    if (!result) {
      console.error(`  Plan not found: ${planId}`);
      engine.close();
      return;
    }

    const { plan, phases, tasks } = result;
    const completedTasks = tasks.filter(t => t.status === 'completed').length;
    const totalTasks = tasks.length;
    const pct = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

    const duration = plan.started_at
      ? ((plan.completed_at ? new Date(plan.completed_at).getTime() : Date.now()) - new Date(plan.started_at).getTime()) / 1000
      : 0;

    console.log(`\n  ⚡🦀 Plan: ${plan.name}`);
    console.log(`  ├─ ID:         ${plan.id}`);
    console.log(`  ├─ Status:     ${plan.status}`);
    console.log(`  ├─ Progress:   ${completedTasks}/${totalTasks} tasks (${pct}%)`);
    console.log(`  ├─ Duration:   ${duration > 0 ? `${(duration / 60).toFixed(1)}m` : 'N/A'}`);
    console.log(`  ├─ Cost:       $${plan.total_cost_usd.toFixed(2)}`);
    console.log(`  │`);

    for (const phase of phases) {
      const phaseTasks = tasks.filter(t => t.phase_id === phase.id);
      const phaseIcon = phase.status === 'completed' ? '✅' : phase.status === 'failed' ? '❌' : phase.status === 'running' ? '⚡' : '⏳';
      console.log(`  ├─ ${phaseIcon} Phase ${phase.order_index + 1}: ${phase.name} [${phase.status}]`);
      for (const task of phaseTasks) {
        const taskIcon = task.status === 'completed' ? '✅' : task.status === 'failed' ? '❌' : task.status === 'running' ? '⚡' : task.status === 'queued' ? '📋' : task.status === 'skipped' ? '⏭' : '⏳';
        console.log(`  │  ${taskIcon} ${task.name} [${task.status}]${task.job_id ? ` job:${task.job_id.substring(0, 8)}` : ''}`);
      }
    }
    console.log('');
    engine.close();
  });

// ─── Log ─────────────────────────────────────────────────

program
  .command('log')
  .description('Show full job output')
  .argument('<job-id>', 'Job ID')
  .option('--tail <lines>', 'Show last N lines')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (jobId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const job = engine.get(jobId);

    if (!job) {
      console.error(`  Job not found: ${jobId}`);
      engine.close();
      return;
    }

    const output = job.output || job.result || '(no output)';
    if (opts.tail) {
      const lines = output.split('\n');
      const n = parseInt(opts.tail);
      console.log(lines.slice(-n).join('\n'));
    } else {
      console.log(output);
    }
    engine.close();
  });

// ─── Purge ───────────────────────────────────────────────

program
  .command('purge')
  .description('Clean up old jobs')
  .option('-s, --status <status>', 'Filter by status (e.g., completed)')
  .option('--older-than <days>', 'Delete jobs older than N days')
  .option('--before <date>', 'Delete jobs created before this date (ISO 8601)')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const count = engine.purge({
      status: opts.status,
      olderThanDays: opts.olderThan ? parseInt(opts.olderThan) : undefined,
      before: opts.before,
    });

    console.log(`\n  ⚡ Purged ${count} jobs.\n`);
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
    const plans = engine.listPlans({ status: 'running' });

    console.log(`\n  ⚡🦀 OverClawck Status`);
    console.log(`  ├─ Total jobs:   ${stats.total_jobs}`);
    console.log(`  ├─ Queued:       ${stats.queued}`);
    console.log(`  ├─ Running:      ${stats.running}`);
    console.log(`  ├─ Completed:    ${stats.completed}`);
    console.log(`  ├─ Failed:       ${stats.failed}`);
    console.log(`  ├─ Cost today:   $${stats.cost_today.toFixed(2)}`);
    console.log(`  ├─ Total cost:   $${stats.total_cost_usd.toFixed(2)}`);
    if (plans.length > 0) {
      console.log(`  ├─ Active plans: ${plans.length}`);
    }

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
  .option('--plan <plan-id>', 'Approve and auto-execute a plan')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    if (opts.plan) {
      try {
        await engine.executePlanAuto(opts.plan);
        console.log(`\n  ⚡ Plan approved and executing...\n`);
      } catch (err: any) {
        console.error(`  Error: ${err.message}`);
        engine.close();
        return;
      }
    }

    const stats = engine.stats();

    if (stats.queued === 0 && stats.scheduled === 0 && !opts.plan) {
      console.log('\n  No jobs to process.\n');
      engine.close();
      return;
    }

    if (!opts.plan) {
      console.log(`\n  ⚡ Processing ${stats.queued} queued + ${stats.scheduled} scheduled jobs...\n`);
    }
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

// ─── Shift Commands ─────────────────────────────────────

const shiftCmd = program
  .command('shift')
  .description('Manage shift time blocks for autonomous work');

shiftCmd
  .command('create')
  .description('Create a named shift')
  .argument('<name>', 'Shift name (e.g., overnight, morning-sprint)')
  .requiredOption('--start <HH:MM>', 'Start time in HH:MM format (24h)')
  .requiredOption('--end <HH:MM>', 'End time in HH:MM format (24h)')
  .option('--tz <timezone>', 'IANA timezone', 'America/New_York')
  .option('--channel <ch>', 'Delivery channel (e.g., discord)')
  .option('--to <target>', 'Delivery target (e.g., channel:123)')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      const shift = engine.createShift({
        name,
        start_time: opts.start,
        end_time: opts.end,
        timezone: opts.tz,
        delivery_channel: opts.channel,
        delivery_target: opts.to,
      });

      console.log(`\n  ⚡ Shift created!`);
      console.log(`  ├─ Name:     ${shift.name}`);
      console.log(`  ├─ Window:   ${shift.start_time} — ${shift.end_time} (${shift.timezone})`);
      console.log(`  ├─ Status:   ${shift.status}`);
      console.log(`  ├─ Enabled:  ${shift.enabled ? 'yes' : 'no'}`);
      if (shift.delivery_channel) {
        console.log(`  ├─ Delivery: ${shift.delivery_channel} → ${shift.delivery_target}`);
      }
      console.log(`  │`);
      console.log(`  └─ Queue tasks: overclawck shift queue ${shift.name} <task> <prompt>\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

shiftCmd
  .command('list')
  .description('List all shifts')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();
    const shifts = engine.listShifts();

    if (shifts.length === 0) {
      console.log('\n  No shifts found.\n');
    } else {
      console.log(`\n  📋 Shifts (${shifts.length}):\n`);
      for (const s of shifts) {
        const icon = s.status === 'active' ? '🟢' : s.enabled ? '⚪' : '🔴';
        const en = s.enabled ? '' : ' [disabled]';
        console.log(`  ${icon} ${s.name} — ${s.start_time}–${s.end_time} (${s.timezone})${en}`);
      }
      console.log('');
    }
    engine.close();
  });

shiftCmd
  .command('status')
  .description('Show shift status')
  .argument('[name]', 'Shift name (optional, shows all if omitted)')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    if (name) {
      const shift = engine.getShift(name);
      if (!shift) {
        console.error(`  Shift not found: ${name}`);
        engine.close();
        return;
      }

      const items = engine.shiftItems(shift.id);
      const queued = items.filter(i => i.status === 'queued').length;
      const inWindow = engine.shiftIsInWindow(shift.id);
      const nextStart = engine.shiftNextStart(shift.id);

      console.log(`\n  ⚡ Shift: ${shift.name}`);
      console.log(`  ├─ Window:     ${shift.start_time} — ${shift.end_time} (${shift.timezone})`);
      console.log(`  ├─ Status:     ${shift.status}`);
      console.log(`  ├─ Enabled:    ${shift.enabled ? 'yes' : 'no'}`);
      console.log(`  ├─ In window:  ${inWindow ? 'yes' : 'no'}`);
      if (nextStart) {
        console.log(`  ├─ Next start: ${nextStart.toISOString()}`);
      }
      console.log(`  ├─ Queued:     ${queued} items`);
      if (shift.last_run_at) {
        console.log(`  ├─ Last run:   ${shift.last_run_at}`);
      }
      console.log('');
    } else {
      const shifts = engine.listShifts();
      if (shifts.length === 0) {
        console.log('\n  No shifts found.\n');
      } else {
        console.log(`\n  📋 Shift Status:\n`);
        for (const s of shifts) {
          const items = engine.shiftItems(s.id);
          const queued = items.filter(i => i.status === 'queued').length;
          const icon = s.status === 'active' ? '🟢' : s.enabled ? '⚪' : '🔴';
          console.log(`  ${icon} ${s.name} [${s.status}] — ${queued} queued`);
        }
        console.log('');
      }
    }
    engine.close();
  });

shiftCmd
  .command('delete')
  .description('Delete a shift')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    if (engine.deleteShift(name)) {
      console.log(`\n  ⚡ Shift deleted: ${name}\n`);
    } else {
      console.error(`  Shift not found: ${name}`);
    }
    engine.close();
  });

shiftCmd
  .command('enable')
  .description('Enable a shift')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const shift = engine.enableShift(name);
    if (shift) {
      console.log(`\n  ⚡ Shift enabled: ${shift.name}\n`);
    } else {
      console.error(`  Shift not found: ${name}`);
    }
    engine.close();
  });

shiftCmd
  .command('disable')
  .description('Disable a shift')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const shift = engine.disableShift(name);
    if (shift) {
      console.log(`\n  ⚡ Shift disabled: ${shift.name}\n`);
    } else {
      console.error(`  Shift not found: ${name}`);
    }
    engine.close();
  });

shiftCmd
  .command('queue')
  .description('Queue a task to a shift')
  .argument('<shift-name>', 'Shift name')
  .argument('<task-name>', 'Task name')
  .argument('<prompt>', 'Task prompt')
  .option('-p, --priority <level>', 'Priority: critical, high, medium, low', 'medium')
  .option('-r, --runtime <type>', 'Runtime: openclaw, claude-code, etc.')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (shiftName, taskName, prompt, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      const item = engine.shiftQueue(shiftName, {
        name: taskName,
        prompt,
        priority: opts.priority as any,
        runtime: opts.runtime,
      });

      console.log(`\n  ⚡ Task queued to shift "${shiftName}"!`);
      console.log(`  ├─ Task:     ${item.name}`);
      console.log(`  ├─ Priority: ${item.priority}`);
      console.log(`  ├─ Status:   ${item.status}`);
      console.log(`  └─ ID:       ${item.id.substring(0, 8)}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

shiftCmd
  .command('items')
  .description('List items in a shift')
  .argument('<shift-name>', 'Shift name')
  .option('-s, --status <status>', 'Filter by status')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (shiftName, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const items = engine.shiftItems(shiftName, opts.status);

    if (items.length === 0) {
      console.log(`\n  No items in shift "${shiftName}"${opts.status ? ` with status "${opts.status}"` : ''}.\n`);
    } else {
      console.log(`\n  📋 Shift "${shiftName}" items (${items.length}):\n`);
      for (const i of items) {
        const icon = i.status === 'completed' ? '✅' : i.status === 'failed' ? '❌' : i.status === 'running' ? '⚡' : i.status === 'skipped' ? '⏭' : '📋';
        console.log(`  ${icon} ${i.name} [${i.priority}] — ${i.status}`);
        if (i.summary) {
          console.log(`     ${i.summary.substring(0, 80)}`);
        }
      }
      console.log('');
    }
    engine.close();
  });

shiftCmd
  .command('remove-item')
  .description('Remove a queued item')
  .argument('<item-id>', 'Item ID')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (itemId, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    if (engine.shiftRemoveItem(itemId)) {
      console.log(`\n  ⚡ Item removed: ${itemId.substring(0, 8)}\n`);
    } else {
      console.error(`  Item not found: ${itemId}`);
    }
    engine.close();
  });

shiftCmd
  .command('start')
  .description('Manually start a shift')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      const shift = await engine.shiftStart(name);
      console.log(`\n  ⚡ Shift started: ${shift.name}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

shiftCmd
  .command('end')
  .description('Manually end a shift and generate report')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      const report = await engine.shiftEnd(name);
      console.log(`\n${report.formatted}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
  });

shiftCmd
  .command('report')
  .description('Show last shift report')
  .argument('[name]', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    if (name) {
      const report = engine.shiftReport(name);
      if (report) {
        console.log(`\n${report.formatted}\n`);
      } else {
        console.log(`\n  No report available for shift "${name}".\n`);
      }
    } else {
      const shifts = engine.listShifts();
      if (shifts.length === 0) {
        console.log('\n  No shifts found.\n');
      } else {
        for (const s of shifts) {
          const report = engine.shiftReport(s.name);
          if (report) {
            console.log(`\n${report.formatted}`);
          }
        }
        console.log('');
      }
    }
    engine.close();
  });

shiftCmd
  .command('install')
  .description('Output OpenClaw cron commands to install')
  .argument('<name>', 'Shift name')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (name, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    const shift = engine.getShift(name);
    if (!shift) {
      console.error(`  Shift not found: ${name}`);
      engine.close();
      return;
    }

    const commands = engine.shiftInstallCommands(name, path.resolve(opts.dir));

    console.log(`\n  # Install shift "${shift.name}" cron jobs:`);
    console.log(`  # Window: ${shift.start_time} — ${shift.end_time} (${shift.timezone})\n`);
    for (const cmd of commands) {
      console.log(`  ${cmd}`);
    }
    console.log('');
    engine.close();
  });

// ─── Tonight Command (shorthand) ─────────────────────────

program
  .command('tonight')
  .description('Shorthand for: shift queue overnight <task> <prompt>')
  .argument('<task-name>', 'Task name')
  .argument('<prompt>', 'Task prompt')
  .option('-p, --priority <level>', 'Priority: critical, high, medium, low', 'medium')
  .option('-r, --runtime <type>', 'Runtime: openclaw, claude-code, etc.')
  .option('-d, --dir <path>', 'Data directory', '.overclawck')
  .action(async (taskName, prompt, opts) => {
    const config = loadConfig(opts.dir);
    const engine = await new OverClawck(config).ready();

    try {
      // Ensure overnight shift exists
      const shift = engine.ensureOvernightShift();

      const item = engine.shiftQueue(shift.name, {
        name: taskName,
        prompt,
        priority: opts.priority as any,
        runtime: opts.runtime,
      });

      console.log(`\n  ⚡ Task queued to "overnight" shift!`);
      console.log(`  ├─ Window:   ${shift.start_time} — ${shift.end_time} (${shift.timezone})`);
      console.log(`  ├─ Task:     ${item.name}`);
      console.log(`  ├─ Priority: ${item.priority}`);
      console.log(`  └─ ID:       ${item.id.substring(0, 8)}\n`);
    } catch (err: any) {
      console.error(`  Error: ${err.message}`);
    }
    engine.close();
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
