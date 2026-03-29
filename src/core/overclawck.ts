/**
 * ⚡🦀 OverClawck — Engine
 * Autonomous job queue manager with two-phase retry and multi-runtime dispatch.
 */

import { v4 as uuid } from 'uuid';
import {
  Job, OverClawckConfig, QueueJobInput, CompleteJobInput,
  JobStatus, DEFAULT_CONFIG, SPEC_VERSION,
  PlanInput, Plan, Phase, PlanTask, ProgressEvent,
  Shift, ShiftItem, ShiftReport, ShiftInput, QueueShiftItemInput,
} from './types';
import { OverClawckDB } from './database';
import { RuntimeExecutor, ExecutionResult } from './executor';
import { PlanEngine } from './planner';
import { ShiftEngine } from './shifts';
import { ProgressStreamer } from './progress';

export class OverClawck {
  private _db: OverClawckDB;
  private config: OverClawckConfig;
  private executor: RuntimeExecutor;
  private _progress: ProgressStreamer;
  private _planner: PlanEngine | null = null;
  private _shifter: ShiftEngine | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeJobs: Set<string> = new Set();
  private _running = false;

  constructor(config: Partial<OverClawckConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this._db = new OverClawckDB(this.config);
    this.executor = new RuntimeExecutor(this.config);
    this._progress = new ProgressStreamer(this.config.channel_notify_url, this._db);
  }

  async ready(): Promise<this> {
    await this._db.ensureReady();
    return this;
  }

  get database(): OverClawckDB { return this._db; }
  get isRunning(): boolean { return this._running; }

  get planner(): PlanEngine {
    if (!this._planner) {
      this._planner = new PlanEngine(this, this._db, this._progress, this.config);
    }
    return this._planner;
  }

  get shifter(): ShiftEngine {
    if (!this._shifter) {
      this._shifter = new ShiftEngine(this, this._db, this._progress, this.config);
    }
    return this._shifter;
  }

  // ─── Plan Delegation ──────────────────────────────────

  createPlan(input: PlanInput): Plan { return this.planner.createPlan(input); }
  approvePlan(id: string): Promise<Plan> { return this.planner.approvePlan(id); }
  getPlan(id: string): { plan: Plan; phases: Phase[]; tasks: PlanTask[] } | null { return this.planner.getPlan(id); }
  listPlans(filters?: { status?: string; project?: string; client?: string; limit?: number }): Plan[] { return this.planner.listPlans(filters); }
  cancelPlan(id: string): Plan | null { return this.planner.cancelPlan(id); }
  getPlanLog(id: string): ProgressEvent[] { return this.planner.getPlanLog(id); }
  purge(filters: { before?: string; status?: string; olderThanDays?: number } = {}): number { return this._db.purgeJobs(filters); }

  // Task lifecycle
  taskStart(taskId: string) { return this.planner.taskStart(taskId); }
  taskComplete(taskId: string, summary?: string) { return this.planner.taskComplete(taskId, summary); }
  taskFail(taskId: string, reason?: string) { return this.planner.taskFail(taskId, reason); }
  taskSkip(taskId: string, reason?: string) { return this.planner.taskSkip(taskId, reason); }
  taskNote(taskId: string, note: string) { return this.planner.taskNote(taskId, note); }

  // Plan lifecycle
  reviewPlan(id: string) { return this.planner.reviewPlan(id); }
  completePlan(id: string, summary?: string) { return this.planner.completePlan(id, summary); }
  snapshot(id: string) { return this.planner.snapshot(id); }
  executePlanAuto(id: string) { return this.planner.executePlanAuto(id); }

  // Templates
  templateSave(planId: string, name: string) { return this.planner.templateSave(planId, name); }
  templateList() { return this.planner.templateList(); }
  planFromTemplate(name: string, planName: string, overrides?: any) { return this.planner.planFromTemplate(name, planName, overrides); }

  // ─── Shift Delegation ──────────────────────────────────

  createShift(input: ShiftInput): Shift { return this.shifter.createShift(input); }
  listShifts(filters?: { status?: string; enabled?: boolean }): Shift[] { return this.shifter.listShifts(filters); }
  getShift(idOrName: string): Shift | null { return this.shifter.getShift(idOrName); }
  deleteShift(idOrName: string): boolean { return this.shifter.deleteShift(idOrName); }
  enableShift(idOrName: string): Shift | null { return this.shifter.enableShift(idOrName); }
  disableShift(idOrName: string): Shift | null { return this.shifter.disableShift(idOrName); }
  shiftQueue(shiftIdOrName: string, input: QueueShiftItemInput): ShiftItem { return this.shifter.queueItem(shiftIdOrName, input); }
  shiftItems(shiftIdOrName: string, status?: string): ShiftItem[] { return this.shifter.listItems(shiftIdOrName, status); }
  shiftRemoveItem(itemId: string): boolean { return this.shifter.removeItem(itemId); }
  shiftStart(idOrName: string): Promise<Shift> { return this.shifter.startShift(idOrName); }
  shiftEnd(idOrName: string): Promise<ShiftReport> { return this.shifter.endShift(idOrName); }
  shiftReport(idOrName: string): ShiftReport | null { return this.shifter.getReport(idOrName); }
  shiftIsInWindow(idOrName: string): boolean { return this.shifter.isInWindow(idOrName); }
  shiftNextStart(idOrName: string): Date | null { return this.shifter.getNextStart(idOrName); }
  shiftInstallCommands(idOrName: string, dataDir: string): string[] { return this.shifter.getInstallCommands(idOrName, dataDir); }
  ensureOvernightShift(): Shift { return this.shifter.ensureOvernightShift(); }

  // ─── Queue a Job ───────────────────────────────────────

  queue(input: QueueJobInput): Job {
    // Merge cwd into runtime_config if provided
    const runtimeConfig = { ...(input.runtime_config || {}) };
    if (input.cwd) runtimeConfig.cwd = input.cwd;

    const job: Job = {
      id: uuid(),
      name: input.name,
      prompt: input.prompt,
      priority: input.priority || 'medium',
      runtime: input.runtime || this.config.default_runtime,
      runtime_config: runtimeConfig,
      created_at: new Date().toISOString(),
      scheduled_at: input.scheduled_at || null,
      started_at: null,
      completed_at: null,
      status: input.scheduled_at ? 'scheduled' : 'queued',
      result: '',
      error: '',
      retry_count: 0,
      max_retries: input.max_retries ?? 3,
      diagnose_count: 0,
      max_diagnose_retries: input.max_diagnose_retries ?? 3,
      continue_on_failure: input.continue_on_failure ?? true,
      depends_on: (input.depends_on || []).join(','),
      tags: input.tags || [],
      client: input.client || this.config.default_client || '',
      project: input.project || this.config.default_project || '',
      source: 'queue',
      clawck_entry_id: '',
      cost_usd: 0,
      tokens_in: 0,
      tokens_out: 0,
      cron: input.cron || null,
      spec_version: SPEC_VERSION,
      output: '',
    };

    // Validate dependencies
    if (input.depends_on && input.depends_on.length > 0) {
      for (const depId of input.depends_on) {
        const dep = this._db.getById(depId);
        if (!dep) {
          this.log(`⚠ Warning: dependency ${depId} does not exist for job "${input.name}"`);
        } else if (dep.status === 'failed' || dep.status === 'cancelled') {
          this.log(`⚠ Warning: dependency ${depId} is already ${dep.status} for job "${input.name}"`);
        }
      }
    }

    return this._db.insert(job);
  }

  // ─── Complete a Job (external) ─────────────────────────

  complete(input: CompleteJobInput): Job | null {
    const updates: Partial<Job> = {
      completed_at: new Date().toISOString(),
      status: input.status || 'completed',
      result: input.result || '',
      error: input.error || '',
      cost_usd: input.cost_usd,
      tokens_in: input.tokens_in,
      tokens_out: input.tokens_out,
    };

    const job = this._db.update(input.id, updates);
    if (job) {
      this._db.logEvent(job.id, input.status || 'completed', input.result?.substring(0, 200) || '');
      this.activeJobs.delete(job.id);
      this.notify(job);
    }
    return job;
  }

  // ─── Job Management ────────────────────────────────────

  get(id: string): Job | null { return this._db.getById(id); }
  running(): Job[] { return this._db.getRunning(); }
  stats() { return this._db.getStats(); }
  clients(): string[] { return this._db.getDistinct('client'); }
  projects(): string[] { return this._db.getDistinct('project'); }
  jobLog(id: string) { return this._db.getJobLog(id); }

  query(filters: Parameters<OverClawckDB['query']>[0] = {}) {
    return this._db.query(filters);
  }

  pause(id: string): Job | null {
    const job = this._db.update(id, { status: 'paused' });
    if (job) this._db.logEvent(id, 'paused', 'Job paused by user');
    return job;
  }

  resume(id: string): Job | null {
    const job = this._db.update(id, { status: 'queued' });
    if (job) this._db.logEvent(id, 'resumed', 'Job resumed by user');
    return job;
  }

  cancel(id: string): Job | null {
    const job = this._db.update(id, { status: 'cancelled', completed_at: new Date().toISOString() });
    if (job) {
      this._db.logEvent(id, 'cancelled', 'Job cancelled by user');
      this.activeJobs.delete(id);
    }
    return job;
  }

  // ─── Execution Loop ────────────────────────────────────

  start(): void {
    if (this._running) return;
    this._running = true;
    this.log('⚡🦀 OverClawck engine started');
    this.log(`   Poll interval: ${this.config.poll_interval}s`);
    this.log(`   Max concurrent: ${this.config.max_concurrent}`);
    this.log(`   Default runtime: ${this.config.default_runtime}`);

    // Run immediately, then on interval
    this.tick();
    this.pollTimer = setInterval(() => this.tick(), this.config.poll_interval * 1000);
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this._running = false;
    this.log('⚡🦀 OverClawck engine stopped');
  }

  private async tick(): Promise<void> {
    // Check spend limits
    if (this.config.spend_limits.enabled) {
      const dailySpend = this._db.getDailySpend();
      if (dailySpend >= this.config.spend_limits.max_per_day) {
        this.log(`💰 Daily spend limit reached ($${dailySpend.toFixed(2)} / $${this.config.spend_limits.max_per_day}). Pausing queue.`);
        return;
      }
    }

    // Auto-fail jobs with unresolvable dependencies
    const stuckJobs = this._db.failStuckJobs();
    for (const sj of stuckJobs) {
      this.log(`✗ Auto-failed: ${sj.name} [${sj.id.substring(0, 8)}] — ${sj.error}`);
    }

    // Calculate available slots
    const slots = this.config.max_concurrent - this.activeJobs.size;
    if (slots <= 0) return;

    // Get next ready jobs
    const jobs = this._db.getNextReady(slots);
    if (jobs.length === 0) return;

    // Dispatch each job
    for (const job of jobs) {
      if (this.activeJobs.has(job.id)) continue;
      this.activeJobs.add(job.id);
      this.dispatch(job).catch(err => {
        this.log(`Error dispatching ${job.id}: ${err.message}`);
        this.activeJobs.delete(job.id);
      });
    }
  }

  // ─── Job Dispatch ──────────────────────────────────────

  private async dispatch(job: Job): Promise<void> {
    // Merge workspace as cwd if job doesn't have its own
    if (this.config.workspace && !job.runtime_config.cwd) {
      job = { ...job, runtime_config: { ...job.runtime_config, cwd: this.config.workspace } };
      this._db.update(job.id, { runtime_config: job.runtime_config });
    }

    // Pass session_id into runtime config for OpenClaw
    if (this.config.session_id && !job.runtime_config.session_id) {
      job = { ...job, runtime_config: { ...job.runtime_config, session_id: this.config.session_id } };
      this._db.update(job.id, { runtime_config: job.runtime_config });
    }

    // Pass channel_notify_url into runtime config so OpenClaw receives it
    if (this.config.channel_notify_url && !job.runtime_config.channel_notify_url) {
      job = { ...job, runtime_config: { ...job.runtime_config, channel_notify_url: this.config.channel_notify_url } };
      this._db.update(job.id, { runtime_config: job.runtime_config });
    }

    // Mark as running
    this._db.update(job.id, { status: 'running', started_at: new Date().toISOString() });
    this._db.logEvent(job.id, 'started', `Runtime: ${job.runtime}`);
    this.log(`▶ Starting: ${job.name} [${job.id.substring(0, 8)}] via ${job.runtime}`);
    this._progress.jobStarted(job.id, job.name, job.runtime).catch(() => {});

    // Start Clawck timer if enabled
    let clawckEntryId = '';
    if (this.config.clawck.enabled) {
      clawckEntryId = await this.clawckStart(job);
      if (clawckEntryId) {
        this._db.update(job.id, { clawck_entry_id: clawckEntryId });
      }
    }

    // Execute with live stdout streaming to channel_notify_url
    const result = await this.executor.execute(job, (chunk: string) => {
      this._progress.jobStdoutChunk(job.id, job.name, chunk).catch(() => {});
    });
    const updatedJob = this._db.getById(job.id)!;

    if (result.success) {
      // Success!
      this._db.update(job.id, {
        status: 'completed',
        completed_at: new Date().toISOString(),
        result: result.output.substring(0, 10000),
        output: result.output,
      });
      this._db.logEvent(job.id, 'completed', `Duration: ${result.duration_ms}ms`);
      this.log(`✓ Completed: ${job.name} [${job.id.substring(0, 8)}] (${(result.duration_ms / 1000).toFixed(1)}s)`);
      this._progress.jobCompleted(job.id, job.name).catch(() => {});

      // Stop Clawck timer
      if (this.config.clawck.enabled && clawckEntryId) {
        await this.clawckStop(clawckEntryId, 'completed', result.output);
      }

      // Handle recurring jobs (cron)
      if (job.cron) {
        this.scheduleNextCron(job);
      }

      this.notify(this._db.getById(job.id)!);
    } else {
      // Failed — enter retry logic
      await this.handleFailure(updatedJob, result, clawckEntryId);
    }

    this.activeJobs.delete(job.id);
  }

  // ─── Two-Phase Retry ───────────────────────────────────

  private async handleFailure(job: Job, result: ExecutionResult, clawckEntryId: string): Promise<void> {
    const currentRetries = job.retry_count;
    const currentDiagnoses = job.diagnose_count;

    // Phase 1: Standard retry (same prompt)
    if (currentRetries < job.max_retries) {
      const newCount = currentRetries + 1;
      this._db.update(job.id, {
        status: 'retrying',
        retry_count: newCount,
        error: result.error,
      });
      this._db.logEvent(job.id, 'retry', `Attempt ${newCount}/${job.max_retries}: ${result.error.substring(0, 200)}`);
      this.log(`↻ Retry ${newCount}/${job.max_retries}: ${job.name} [${job.id.substring(0, 8)}]`);

      // Wait a bit before retrying (exponential backoff)
      await this.sleep(this.getRetryBaseDelay(job) * Math.pow(2, newCount - 1));

      // Re-execute same prompt
      const retryResult = await this.executor.execute(job);
      if (retryResult.success) {
        this._db.update(job.id, {
          status: 'completed',
          completed_at: new Date().toISOString(),
          result: retryResult.output,
          retry_count: newCount,
        });
        this._db.logEvent(job.id, 'completed', `Succeeded on retry ${newCount}`);
        this.log(`✓ Completed on retry ${newCount}: ${job.name}`);
        if (this.config.clawck.enabled && clawckEntryId) {
          await this.clawckStop(clawckEntryId, 'completed', retryResult.output);
        }
        this.notify(this._db.getById(job.id)!);
        return;
      }

      // Recurse for remaining retries
      const updated = this._db.getById(job.id)!;
      await this.handleFailure(updated, retryResult, clawckEntryId);
      return;
    }

    // Phase 2: Diagnosis retry (different approach)
    if (currentDiagnoses < job.max_diagnose_retries) {
      const newCount = currentDiagnoses + 1;
      this._db.update(job.id, {
        status: 'diagnosing',
        diagnose_count: newCount,
        error: result.error,
      });
      this._db.logEvent(job.id, 'diagnosing', `Diagnosis ${newCount}/${job.max_diagnose_retries}: ${result.error.substring(0, 200)}`);
      this.log(`🔍 Diagnosing ${newCount}/${job.max_diagnose_retries}: ${job.name} [${job.id.substring(0, 8)}]`);

      // Build a diagnosis prompt — always use original prompt from DB to prevent snowball
      const originalJob = this._db.getById(job.id)!;
      const diagPrompt = this.executor.buildDiagnosisPrompt(originalJob, result.error || result.output);
      const diagJob: Job = { ...job, prompt: diagPrompt };

      await this.sleep(this.getRetryBaseDelay(job) * Math.pow(2, newCount - 1));

      const diagResult = await this.executor.execute(diagJob);
      if (diagResult.success) {
        this._db.update(job.id, {
          status: 'completed',
          completed_at: new Date().toISOString(),
          result: diagResult.output,
          diagnose_count: newCount,
        });
        this._db.logEvent(job.id, 'completed', `Succeeded via diagnosis ${newCount}`);
        this.log(`✓ Completed via diagnosis ${newCount}: ${job.name}`);
        if (this.config.clawck.enabled && clawckEntryId) {
          await this.clawckStop(clawckEntryId, 'completed', diagResult.output);
        }
        this.notify(this._db.getById(job.id)!);
        return;
      }

      // Recurse for remaining diagnoses
      const updated = this._db.getById(job.id)!;
      // Reset retry_count to max so we skip phase 1
      this._db.update(job.id, { retry_count: job.max_retries });
      await this.handleFailure(updated, diagResult, clawckEntryId);
      return;
    }

    // All retries exhausted — mark as failed
    this._db.update(job.id, {
      status: 'failed',
      completed_at: new Date().toISOString(),
      error: result.error || 'All retry attempts exhausted',
    });
    this._db.logEvent(job.id, 'failed', `Exhausted ${job.max_retries} retries + ${job.max_diagnose_retries} diagnoses`);
    this.log(`✗ Failed: ${job.name} [${job.id.substring(0, 8)}] — all retries exhausted`);
    this._progress.jobFailed(job.id, job.name, result.error || 'All retries exhausted').catch(() => {});

    if (this.config.clawck.enabled && clawckEntryId) {
      await this.clawckStop(clawckEntryId, 'failed', result.error);
    }

    this.notify(this._db.getById(job.id)!);

    // Check continue_on_failure
    if (!job.continue_on_failure) {
      this.log(`⏸ Queue paused — ${job.name} failed with continue_on_failure=false`);
      this.stop();
    }
  }

  // ─── Cron Scheduling ───────────────────────────────────

  private scheduleNextCron(job: Job): void {
    // Simple cron: for v0.1 we support interval-based recurrence
    // Format: "every:Xm" (minutes), "every:Xh" (hours), "daily:HH:MM"
    const cron = job.cron;
    if (!cron) return;

    let nextRun: Date | null = null;
    const now = new Date();

    if (cron.startsWith('every:')) {
      const spec = cron.substring(6);
      const match = spec.match(/^(\d+)(m|h|d)$/);
      if (match) {
        const val = parseInt(match[1]);
        const unit = match[2];
        const ms = unit === 'm' ? val * 60000 : unit === 'h' ? val * 3600000 : val * 86400000;
        nextRun = new Date(now.getTime() + ms);
      }
    } else if (cron.startsWith('daily:')) {
      const timeStr = cron.substring(6);
      const [hh, mm] = timeStr.split(':').map(Number);
      nextRun = new Date(now);
      nextRun.setHours(hh, mm, 0, 0);
      if (nextRun <= now) nextRun.setDate(nextRun.getDate() + 1);
    }

    if (nextRun) {
      this.queue({
        name: job.name,
        prompt: job.prompt,
        priority: job.priority,
        runtime: job.runtime,
        runtime_config: job.runtime_config,
        scheduled_at: nextRun.toISOString(),
        max_retries: job.max_retries,
        max_diagnose_retries: job.max_diagnose_retries,
        continue_on_failure: job.continue_on_failure,
        tags: job.tags,
        client: job.client,
        project: job.project,
        cron: job.cron!,
      });
      this.log(`📅 Next run for "${job.name}": ${nextRun.toISOString()}`);
    }
  }

  // ─── Clawck Integration ────────────────────────────────

  private async clawckStart(job: Job): Promise<string> {
    try {
      const url = `${this.config.clawck.url}/api/start`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: job.name,
          project: job.project || 'overclawck',
          client: job.client || 'default',
          category: this.config.clawck.default_category,
          agent: `overclawck-${job.runtime}`,
          tags: ['overclawck', ...job.tags],
        }),
      });
      if (res.ok) {
        const data = await res.json() as any;
        return data.id || '';
      }
    } catch {
      // Clawck not available — continue without it
    }
    return '';
  }

  private async clawckStop(entryId: string, status: string, summary: string): Promise<void> {
    try {
      await fetch(`${this.config.clawck.url}/api/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: entryId,
          status: status === 'completed' ? 'completed' : 'failed',
          summary: (summary || '').substring(0, 500),
        }),
      });
    } catch {
      // Clawck not available
    }
  }

  // ─── Notifications ─────────────────────────────────────

  private async notify(job: Job): Promise<void> {
    const { notifications, channel_notify_url } = this.config;

    if (!notifications.notify_on.includes(job.status)) return;

    const payload = {
      event: 'job_' + job.status,
      job_id: job.id,
      job_name: job.name,
      status: job.status,
      result: job.result.substring(0, 500),
      error: job.error.substring(0, 500),
      runtime: job.runtime,
      client: job.client,
      project: job.project,
      completed_at: job.completed_at,
      cost_usd: job.cost_usd,
    };

    // Webhooks
    for (const url of notifications.webhooks) {
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch {
        // Webhook failed silently
      }
    }

    // Channel notification (OpenClaw etc)
    if (channel_notify_url) {
      try {
        const emoji = job.status === 'completed' ? '✅' : '❌';
        const message = `${emoji} Job "${job.name}" ${job.status}${job.result ? ': ' + job.result.substring(0, 200) : ''}`;
        await fetch(channel_notify_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message, ...payload }),
        });
      } catch {
        // Channel notify failed silently
      }
    }
  }

  // ─── Retry Delay ───────────────────────────────────────

  private getRetryBaseDelay(job: Job): number {
    // Priority: job runtime_config > runtime default > global config > fallback
    if (job.runtime_config.retry_base_delay) return job.runtime_config.retry_base_delay;
    const runtimeConfig = this.config.runtimes?.[job.runtime];
    if (runtimeConfig?.retry_base_delay) return runtimeConfig.retry_base_delay;
    return this.config.retry_base_delay || 5000;
  }

  // ─── Utilities ─────────────────────────────────────────

  private log(msg: string): void {
    const ts = new Date().toISOString().split('T')[1].split('.')[0];
    console.log(`[${ts}] ${msg}`);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  exportJSON(filters?: Parameters<OverClawckDB['exportJSON']>[0]): string {
    return this._db.exportJSON(filters);
  }

  close(): void {
    this.stop();
    this._db.close();
  }
}
