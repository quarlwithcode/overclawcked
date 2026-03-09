/**
 * ⚡🦀 OverClawck — MCP Server (stdio)
 * Structured operating methodology for AI agents. Plan → Execute → Review → Report → Template.
 */

import { OverClawck } from '../core/overclawck';
import { OverClawckConfig, DEFAULT_CONFIG, JOB_PRIORITIES, RUNTIME_TYPES } from '../core/types';
import * as readline from 'readline';

const TOOLS = [
  {
    name: 'overclawck_queue_job',
    description: 'Queue a new job for autonomous execution. The job will be picked up by the OverClawck engine and dispatched to the specified runtime (OpenClaw, Claude Code, Gemini CLI, etc).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short name for the job (e.g., "Research grants for Ann")' },
        prompt: { type: 'string', description: 'The full prompt or command to execute' },
        priority: { type: 'string', enum: JOB_PRIORITIES, description: 'Job priority (default: medium)' },
        runtime: { type: 'string', enum: RUNTIME_TYPES, description: 'Which runtime to use (default: openclaw)' },
        scheduled_at: { type: 'string', description: 'ISO 8601 datetime to schedule the job (null = run immediately)' },
        depends_on: { type: 'array', items: { type: 'string' }, description: 'Job IDs this job depends on (waits for them to complete)' },
        continue_on_failure: { type: 'boolean', description: 'Continue queue processing if this job fails (default: true)' },
        client: { type: 'string', description: 'Client name' },
        project: { type: 'string', description: 'Project name' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags for filtering' },
        cron: { type: 'string', description: 'Recurrence pattern: "every:30m", "every:2h", "daily:03:00"' },
      },
      required: ['name', 'prompt'],
    },
  },
  {
    name: 'overclawck_queue_batch',
    description: 'Queue multiple jobs at once, optionally with dependencies between them. Great for multi-step workflows.',
    inputSchema: {
      type: 'object',
      properties: {
        jobs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              prompt: { type: 'string' },
              priority: { type: 'string', enum: JOB_PRIORITIES },
              runtime: { type: 'string', enum: RUNTIME_TYPES },
              depends_on_index: { type: 'array', items: { type: 'number' }, description: 'Indices of jobs in this batch that must complete first (0-based)' },
              continue_on_failure: { type: 'boolean' },
              client: { type: 'string' },
              project: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'prompt'],
          },
          description: 'Array of jobs to queue',
        },
      },
      required: ['jobs'],
    },
  },
  {
    name: 'overclawck_status',
    description: 'Get the current queue status — running jobs, queue depth, stats.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'overclawck_get_job',
    description: 'Get details and execution log for a specific job.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Job ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_list_jobs',
    description: 'List jobs with optional filters.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Filter by status (queued, running, completed, failed, etc)' },
        client: { type: 'string', description: 'Filter by client' },
        project: { type: 'string', description: 'Filter by project' },
        limit: { type: 'number', description: 'Max results (default: 20)' },
      },
    },
  },
  {
    name: 'overclawck_pause_job',
    description: 'Pause a queued or running job.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Job ID' } },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_resume_job',
    description: 'Resume a paused job.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Job ID' } },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_cancel_job',
    description: 'Cancel a job permanently.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Job ID' } },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_engine_control',
    description: 'Start or stop the OverClawck execution engine.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop'], description: 'Start or stop the engine' },
      },
      required: ['action'],
    },
  },
  {
    name: 'overclawck_create_plan',
    description: 'Create a project plan with phases and tasks. Phases run sequentially; tasks within a phase run in parallel. Returns a draft plan that must be approved to start execution.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Plan name' },
        description: { type: 'string', description: 'Plan description' },
        phases: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
              tasks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    depends_on_index: { type: 'array', items: { type: 'number' }, description: 'Indices of tasks in this phase that must complete first' },
                    task_type: { type: 'string', enum: ['research', 'execute', 'review', 'custom'] },
                    runtime: { type: 'string', enum: RUNTIME_TYPES },
                  },
                  required: ['name', 'prompt'],
                },
              },
              review_prompt: { type: 'string', description: 'If set, enables fractal review after phase completion' },
              continue_on_task_failure: { type: 'boolean' },
            },
            required: ['name', 'tasks'],
          },
        },
        client: { type: 'string' },
        project: { type: 'string' },
        runtime: { type: 'string', enum: RUNTIME_TYPES },
        max_phase_retries: { type: 'number' },
        continue_on_phase_failure: { type: 'boolean' },
      },
      required: ['name', 'phases'],
    },
  },
  {
    name: 'overclawck_approve_plan',
    description: 'Approve a draft plan. The plan moves to "approved" status. Use task lifecycle tools (task_start, task_complete, task_fail, task_skip) to drive execution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_plan_status',
    description: 'Get detailed plan status with phase/task breakdown, progress percentage, cost, and duration.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_list_plans',
    description: 'List all plans with optional filters.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Filter by status (draft, approved, running, completed, failed, cancelled)' },
        project: { type: 'string' },
        client: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'overclawck_cancel_plan',
    description: 'Cancel a running or draft plan. Skips all pending tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
      },
      required: ['id'],
    },
  },
  // v0.2.2: Task lifecycle tools
  {
    name: 'overclawck_task_start',
    description: 'Start a pending task. Auto-transitions phase and plan to running if needed.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_task_complete',
    description: 'Complete a running task with an optional summary.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID' },
        summary: { type: 'string', description: 'Completion summary' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_task_fail',
    description: 'Fail a running task with an optional reason.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID' },
        reason: { type: 'string', description: 'Failure reason' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_task_skip',
    description: 'Skip a pending task with an optional reason.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID' },
        reason: { type: 'string', description: 'Skip reason' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_task_note',
    description: 'Add a note to a task (logged in plan_log).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID' },
        note: { type: 'string', description: 'Note text' },
      },
      required: ['id', 'note'],
    },
  },
  {
    name: 'overclawck_review_plan',
    description: 'Review plan progress — returns structured checklist with completion percentage.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_complete_plan',
    description: 'Complete a plan, generate postcomp report, and notify.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
        summary: { type: 'string', description: 'Completion summary' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_snapshot',
    description: 'Get a point-in-time snapshot of plan progress with formatted text output.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Plan ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'overclawck_template_save',
    description: 'Save a plan as a reusable template.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Plan ID to save as template' },
        name: { type: 'string', description: 'Template name' },
      },
      required: ['plan_id', 'name'],
    },
  },
  {
    name: 'overclawck_template_list',
    description: 'List all saved plan templates.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'overclawck_plan_from_template',
    description: 'Create a new plan from a saved template.',
    inputSchema: {
      type: 'object',
      properties: {
        template_name: { type: 'string', description: 'Template name' },
        plan_name: { type: 'string', description: 'Name for the new plan' },
        client: { type: 'string', description: 'Override client' },
        project: { type: 'string', description: 'Override project' },
      },
      required: ['template_name', 'plan_name'],
    },
  },
];

export async function startMCPServer(config: Partial<OverClawckConfig> = {}): Promise<void> {
  const fullConfig: OverClawckConfig = { ...DEFAULT_CONFIG, ...config };
  const engine = await new OverClawck(fullConfig).ready();

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  let buffer = '';

  function send(msg: any): void {
    const json = JSON.stringify(msg);
    process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
  }

  async function handleMessage(msg: any): Promise<void> {
    const { id, method, params } = msg;

    switch (method) {
      case 'initialize':
        send({
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'overclawck', version: '0.2.2' },
          },
        });
        break;

      case 'notifications/initialized':
        break;

      case 'tools/list':
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        break;

      case 'tools/call': {
        const { name, arguments: args } = params;
        let result: string;

        try {
          switch (name) {
            case 'overclawck_queue_job': {
              const job = engine.queue(args);
              result = `⚡ Job queued!\n\nID: ${job.id}\nName: ${job.name}\nPriority: ${job.priority}\nRuntime: ${job.runtime}\nStatus: ${job.status}${job.scheduled_at ? `\nScheduled: ${job.scheduled_at}` : ''}\n${job.cron ? `\nRecurring: ${job.cron}` : ''}`;
              break;
            }

            case 'overclawck_queue_batch': {
              const jobs = args.jobs || [];
              const created: Array<{ id: string; name: string; index: number }> = [];

              for (let i = 0; i < jobs.length; i++) {
                const j = jobs[i];
                const deps: string[] = [];
                if (j.depends_on_index) {
                  for (const idx of j.depends_on_index) {
                    if (created[idx]) deps.push(created[idx].id);
                  }
                }
                const job = engine.queue({ ...j, depends_on: deps });
                created.push({ id: job.id, name: job.name, index: i });
              }

              result = `⚡ Batch queued: ${created.length} jobs\n\n${created.map((c, i) => `${i}. ${c.name} [${c.id.substring(0, 8)}]`).join('\n')}`;
              break;
            }

            case 'overclawck_status': {
              const stats = engine.stats();
              const running = engine.running();
              const runList = running.length > 0
                ? running.map(j => `  • ${j.name} [${j.id.substring(0, 8)}] via ${j.runtime}`).join('\n')
                : '  No jobs running';

              result = `⚡🦀 OverClawck Status\n\n` +
                `Engine: ${engine.isRunning ? '🟢 RUNNING' : '🔴 STOPPED'}\n` +
                `📊 Total: ${stats.total_jobs} | Queued: ${stats.queued} | Running: ${stats.running}\n` +
                `✅ Completed: ${stats.completed} | ❌ Failed: ${stats.failed} | ⏸ Paused: ${stats.paused}\n` +
                `💰 Cost today: $${stats.cost_today.toFixed(2)} | Total: $${stats.total_cost_usd.toFixed(2)}\n\n` +
                `⏱️ Active:\n${runList}`;
              break;
            }

            case 'overclawck_get_job': {
              const job = engine.get(args.id);
              if (!job) { result = `❌ Job not found: ${args.id}`; break; }
              const log = engine.jobLog(args.id);
              const logStr = log.map(l => `  [${l.timestamp}] ${l.event}: ${l.detail}`).join('\n');
              result = `Job: ${job.name}\nID: ${job.id}\nStatus: ${job.status}\nPriority: ${job.priority}\nRuntime: ${job.runtime}\nCreated: ${job.created_at}\n${job.started_at ? `Started: ${job.started_at}\n` : ''}${job.completed_at ? `Completed: ${job.completed_at}\n` : ''}Retries: ${job.retry_count}/${job.max_retries} | Diagnoses: ${job.diagnose_count}/${job.max_diagnose_retries}\n${job.result ? `\nResult:\n${job.result.substring(0, 500)}` : ''}${job.error ? `\nError:\n${job.error.substring(0, 500)}` : ''}\n\n📋 Log:\n${logStr || '  No log entries'}`;
              break;
            }

            case 'overclawck_list_jobs': {
              const jobs = engine.query({ ...args, limit: args.limit || 20 });
              if (jobs.length === 0) { result = 'No jobs found matching filters.'; break; }
              result = `📋 Jobs (${jobs.length}):\n\n${jobs.map(j => {
                const status = j.status === 'completed' ? '✅' : j.status === 'failed' ? '❌' : j.status === 'running' ? '⏱️' : j.status === 'queued' ? '📋' : '⏸';
                return `${status} ${j.name} [${j.id.substring(0, 8)}] — ${j.status} (${j.priority}, ${j.runtime})`;
              }).join('\n')}`;
              break;
            }

            case 'overclawck_pause_job': {
              const job = engine.pause(args.id);
              result = job ? `⏸ Paused: ${job.name}` : `❌ Job not found: ${args.id}`;
              break;
            }

            case 'overclawck_resume_job': {
              const job = engine.resume(args.id);
              result = job ? `▶ Resumed: ${job.name}` : `❌ Job not found: ${args.id}`;
              break;
            }

            case 'overclawck_cancel_job': {
              const job = engine.cancel(args.id);
              result = job ? `🚫 Cancelled: ${job.name}` : `❌ Job not found: ${args.id}`;
              break;
            }

            case 'overclawck_engine_control': {
              if (args.action === 'start') {
                engine.start();
                result = '⚡ OverClawck engine started! Queue processing is active.';
              } else {
                engine.stop();
                result = '⏹ OverClawck engine stopped. No new jobs will be processed.';
              }
              break;
            }

            case 'overclawck_create_plan': {
              const plan = engine.createPlan(args);
              const detail = engine.getPlan(plan.id)!;
              result = `⚡ Plan created!\n\nID: ${plan.id}\nName: ${plan.name}\nStatus: ${plan.status}\nPhases: ${detail.phases.length}\nTasks: ${detail.tasks.length}\n\n${detail.phases.map((p, i) => {
                const tasks = detail.tasks.filter(t => t.phase_id === p.id);
                return `Phase ${i + 1}: ${p.name} (${tasks.length} tasks)`;
              }).join('\n')}\n\nNext: approve plan with overclawck_approve_plan`;
              break;
            }

            case 'overclawck_approve_plan': {
              const plan = await engine.approvePlan(args.id);
              result = `⚡ Plan approved!\n\nID: ${plan.id}\nName: ${plan.name}\nStatus: ${plan.status}\n\nUse task lifecycle tools to drive execution.`;
              break;
            }

            case 'overclawck_plan_status': {
              const detail = engine.getPlan(args.id);
              if (!detail) { result = `❌ Plan not found: ${args.id}`; break; }
              const { plan, phases, tasks } = detail;
              const completed = tasks.filter(t => t.status === 'completed').length;
              const pct = tasks.length > 0 ? Math.round((completed / tasks.length) * 100) : 0;
              const duration = plan.started_at
                ? ((plan.completed_at ? new Date(plan.completed_at).getTime() : Date.now()) - new Date(plan.started_at).getTime()) / 1000
                : 0;

              result = `⚡🦀 Plan: ${plan.name}\n` +
                `Status: ${plan.status}\n` +
                `Progress: ${completed}/${tasks.length} tasks (${pct}%)\n` +
                `Duration: ${duration > 0 ? `${(duration / 60).toFixed(1)}m` : 'N/A'}\n` +
                `Cost: $${plan.total_cost_usd.toFixed(2)}\n\n` +
                phases.map(p => {
                  const pTasks = tasks.filter(t => t.phase_id === p.id);
                  const icon = p.status === 'completed' ? '✅' : p.status === 'failed' ? '❌' : p.status === 'running' ? '⏱️' : '⏳';
                  return `${icon} Phase ${p.order_index + 1}: ${p.name} [${p.status}]\n` +
                    pTasks.map(t => {
                      const tIcon = t.status === 'completed' ? '✅' : t.status === 'failed' ? '❌' : t.status === 'running' ? '⏱️' : '⏳';
                      return `  ${tIcon} ${t.name} [${t.status}]`;
                    }).join('\n');
                }).join('\n\n');
              break;
            }

            case 'overclawck_list_plans': {
              const plans = engine.listPlans(args);
              if (plans.length === 0) { result = 'No plans found matching filters.'; break; }
              result = `📋 Plans (${plans.length}):\n\n${plans.map(p => {
                const icon = p.status === 'completed' ? '✅' : p.status === 'failed' ? '❌' : p.status === 'running' ? '⏱️' : p.status === 'draft' ? '📝' : '📋';
                return `${icon} ${p.name} [${p.id.substring(0, 8)}] — ${p.status}`;
              }).join('\n')}`;
              break;
            }

            case 'overclawck_cancel_plan': {
              const plan = engine.cancelPlan(args.id);
              result = plan ? `🚫 Cancelled: ${plan.name}` : `❌ Plan not found: ${args.id}`;
              break;
            }

            // v0.2.2: Task lifecycle
            case 'overclawck_task_start': {
              const task = await engine.taskStart(args.id);
              result = `⚡ Task started: ${task.name} [${task.id.substring(0, 8)}]\nStatus: ${task.status}`;
              break;
            }

            case 'overclawck_task_complete': {
              const task = await engine.taskComplete(args.id, args.summary);
              result = `✅ Task completed: ${task.name} [${task.id.substring(0, 8)}]${args.summary ? '\nSummary: ' + args.summary : ''}`;
              break;
            }

            case 'overclawck_task_fail': {
              const task = await engine.taskFail(args.id, args.reason);
              result = `❌ Task failed: ${task.name} [${task.id.substring(0, 8)}]${args.reason ? '\nReason: ' + args.reason : ''}`;
              break;
            }

            case 'overclawck_task_skip': {
              const task = await engine.taskSkip(args.id, args.reason);
              result = `⏭ Task skipped: ${task.name} [${task.id.substring(0, 8)}]${args.reason ? '\nReason: ' + args.reason : ''}`;
              break;
            }

            case 'overclawck_task_note': {
              await engine.taskNote(args.id, args.note);
              result = `📝 Note added to task ${args.id.substring(0, 8)}`;
              break;
            }

            case 'overclawck_review_plan': {
              const review = engine.reviewPlan(args.id);
              if (!review) { result = `❌ Plan not found: ${args.id}`; break; }
              result = `⚡🦀 Plan Review: ${review.plan.name}\nStatus: ${review.plan.status}\nProgress: ${review.completion_pct}%\n\n` +
                review.phases.map(({ phase, tasks }) => {
                  const icon = phase.status === 'completed' ? '✅' : phase.status === 'failed' ? '❌' : phase.status === 'running' ? '⏱️' : '⏳';
                  return `${icon} ${phase.name} [${phase.status}]\n` +
                    tasks.map(t => {
                      const tIcon = t.status === 'completed' ? '✅' : t.status === 'failed' ? '❌' : t.status === 'running' ? '⏱️' : t.status === 'skipped' ? '⏭' : '⏳';
                      const summ = t.summary ? ` — ${t.summary.substring(0, 80)}` : '';
                      return `  ${tIcon} ${t.name} [${t.status}]${summ}`;
                    }).join('\n');
                }).join('\n\n');
              break;
            }

            case 'overclawck_complete_plan': {
              const plan = await engine.completePlan(args.id, args.summary);
              const report = plan.postcomp_report ? JSON.parse(plan.postcomp_report) : null;
              result = `⚡ Plan completed: ${plan.name}`;
              if (report) {
                result += `\n\nTasks: ${report.tasks_completed}/${report.total_tasks} completed, ${report.tasks_failed} failed, ${report.tasks_skipped} skipped`;
                result += `\nDuration: ${report.total_duration_minutes}m`;
                result += `\nCost: $${report.total_cost_usd.toFixed(2)}`;
              }
              break;
            }

            case 'overclawck_snapshot': {
              const snap = engine.snapshot(args.id);
              result = snap.formatted;
              break;
            }

            case 'overclawck_template_save': {
              const template = engine.templateSave(args.plan_id, args.name);
              result = `⚡ Template saved: ${template.name}\nPhases: ${template.phases.length}\nFrom plan: ${args.plan_id.substring(0, 8)}`;
              break;
            }

            case 'overclawck_template_list': {
              const templates = engine.templateList();
              if (templates.length === 0) { result = 'No templates found.'; break; }
              result = `📋 Templates (${templates.length}):\n\n${templates.map(t => `📄 ${t.name} — ${t.phases.length} phases`).join('\n')}`;
              break;
            }

            case 'overclawck_plan_from_template': {
              const plan = engine.planFromTemplate(args.template_name, args.plan_name, {
                client: args.client,
                project: args.project,
              });
              const detail = engine.getPlan(plan.id)!;
              result = `⚡ Plan created from template!\n\nID: ${plan.id}\nName: ${plan.name}\nTemplate: ${args.template_name}\nPhases: ${detail.phases.length}\nTasks: ${detail.tasks.length}\n\nNext: approve plan with overclawck_approve_plan`;
              break;
            }

            default:
              result = `Unknown tool: ${name}`;
          }

          send({
            jsonrpc: '2.0', id,
            result: { content: [{ type: 'text', text: result }] },
          });
        } catch (err: any) {
          send({
            jsonrpc: '2.0', id,
            result: { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true },
          });
        }
        break;
      }

      default:
        if (id) {
          send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } });
        }
    }
  }

  rl.on('line', (line) => {
    buffer += line + '\n';
    while (buffer.includes('\r\n\r\n') || buffer.includes('\n\n')) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      const altEnd = buffer.indexOf('\n\n');
      const end = headerEnd !== -1 ? headerEnd : altEnd;
      const sep = headerEnd !== -1 ? '\r\n\r\n' : '\n\n';
      if (end === -1) break;
      const header = buffer.substring(0, end);
      const clMatch = header.match(/Content-Length:\s*(\d+)/i);
      if (clMatch) {
        const length = parseInt(clMatch[1]);
        const bodyStart = end + sep.length;
        const remaining = buffer.substring(bodyStart);
        if (remaining.length >= length) {
          const body = remaining.substring(0, length);
          buffer = remaining.substring(length);
          try { handleMessage(JSON.parse(body)); } catch {}
        } else break;
      } else {
        const lines = buffer.split('\n').filter(l => l.trim());
        buffer = '';
        for (const l of lines) {
          try { handleMessage(JSON.parse(l.trim())); } catch {}
        }
      }
    }
  });

  process.stderr.write('⚡🦀 OverClawck MCP server running on stdio\n');
}
