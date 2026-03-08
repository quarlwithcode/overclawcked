/**
 * ⚡🦀 OverClawck — MCP Server (stdio)
 * Lets AI agents queue, manage, and monitor jobs.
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

  function handleMessage(msg: any): void {
    const { id, method, params } = msg;

    switch (method) {
      case 'initialize':
        send({
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'overclawck', version: '0.1.0' },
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
