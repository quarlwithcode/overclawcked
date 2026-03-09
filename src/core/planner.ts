/**
 * ⚡🦀 OverClawck — Plan Engine
 * v0.2.2: Operating methodology — agent drives execution via task lifecycle methods.
 * Phases run sequentially, tasks within a phase run in parallel.
 */

import { v4 as uuid } from 'uuid';
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  Plan, Phase, PlanTask, PlanInput, PhaseInput, TaskInput,
  ProgressEvent, OverClawckConfig, SPEC_VERSION,
  PlanTemplate, PostcompReport, PlanSnapshot,
} from './types';
import { OverClawckDB } from './database';
import { ProgressStreamer } from './progress';
import { OverClawck } from './overclawck';

export class PlanEngine {
  constructor(
    private engine: OverClawck,
    private db: OverClawckDB,
    private progress: ProgressStreamer,
    private config: OverClawckConfig,
  ) {}

  // ─── Create Plan ──────────────────────────────────────

  createPlan(input: PlanInput): Plan {
    const planId = uuid();
    const now = new Date().toISOString();

    const plan: Plan = {
      id: planId,
      name: input.name,
      description: input.description || '',
      status: 'draft',
      created_at: now,
      approved_at: null,
      started_at: null,
      completed_at: null,
      client: input.client || this.config.default_client || '',
      project: input.project || this.config.default_project || '',
      runtime: input.runtime || this.config.default_runtime,
      runtime_config: input.runtime_config || {},
      max_phase_retries: input.max_phase_retries ?? 2,
      continue_on_phase_failure: input.continue_on_phase_failure ?? false,
      total_cost_usd: 0,
      total_tokens_in: 0,
      total_tokens_out: 0,
      spec_version: SPEC_VERSION,
      postcomp_report: '',
    };

    this.db.insertPlan(plan);

    // Create phases and tasks
    for (let pi = 0; pi < input.phases.length; pi++) {
      const phaseInput = input.phases[pi];
      const phaseId = uuid();

      const phase: Phase = {
        id: phaseId,
        plan_id: planId,
        name: phaseInput.name,
        description: phaseInput.description || '',
        order_index: pi,
        status: 'pending',
        created_at: now,
        started_at: null,
        completed_at: null,
        retry_count: 0,
        max_retries: plan.max_phase_retries,
        review_prompt: phaseInput.review_prompt || '',
        review_result: '',
        continue_on_task_failure: phaseInput.continue_on_task_failure ?? false,
      };
      this.db.insertPhase(phase);

      // Create tasks — first pass to generate IDs
      const taskIds: string[] = [];
      for (let ti = 0; ti < phaseInput.tasks.length; ti++) {
        taskIds.push(uuid());
      }

      // Second pass to create tasks with resolved dependencies
      for (let ti = 0; ti < phaseInput.tasks.length; ti++) {
        const taskInput = phaseInput.tasks[ti];
        const depIds = (taskInput.depends_on_index || [])
          .filter(idx => idx >= 0 && idx < taskIds.length)
          .map(idx => taskIds[idx]);

        const task: PlanTask = {
          id: taskIds[ti],
          phase_id: phaseId,
          plan_id: planId,
          job_id: '',
          name: taskInput.name,
          prompt: taskInput.prompt,
          order_index: ti,
          depends_on_tasks: depIds.join(','),
          status: 'pending',
          task_type: taskInput.task_type || 'execute',
          runtime: taskInput.runtime || '',
          runtime_config: taskInput.runtime_config || {},
          created_at: now,
          started_at: null,
          completed_at: null,
          summary: '',
        };
        this.db.insertTask(task);
      }
    }

    return plan;
  }

  // ─── Approve Plan (v0.2.2: approve only, no execution) ─

  async approvePlan(planId: string): Promise<Plan> {
    const plan = this.db.getPlanById(planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);
    if (plan.status !== 'draft') throw new Error(`Plan is not in draft status: ${plan.status}`);

    this.db.updatePlan(planId, {
      status: 'approved',
      approved_at: new Date().toISOString(),
    });

    return this.db.getPlanById(planId)!;
  }

  // ─── Execute Plan Auto (escape hatch: old approve+execute) ─

  async executePlanAuto(planId: string): Promise<Plan> {
    const plan = await this.approvePlan(planId);
    this.db.updatePlan(planId, { status: 'running', started_at: new Date().toISOString() });
    const updated = this.db.getPlanById(planId)!;

    this.executePlan(updated).catch(err => {
      this.db.updatePlan(planId, {
        status: 'failed',
        completed_at: new Date().toISOString(),
      });
      this.progress.planFailed(updated, err.message);
    });

    return this.db.getPlanById(planId)!;
  }

  // ─── Task Lifecycle ────────────────────────────────────

  async taskStart(taskId: string): Promise<PlanTask> {
    const task = this.db.getTaskById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (task.status !== 'pending') throw new Error(`Task is not pending: ${task.status}`);

    const now = new Date().toISOString();
    this.db.updateTask(taskId, { status: 'running', started_at: now });

    // Auto-transition phase to running if still pending
    const phase = this.db.getPhaseById(task.phase_id);
    if (phase && phase.status === 'pending') {
      this.db.updatePhase(phase.id, { status: 'running', started_at: now });
    }

    // Auto-transition plan to running if still approved
    const plan = this.db.getPlanById(task.plan_id);
    if (plan && plan.status === 'approved') {
      this.db.updatePlan(plan.id, { status: 'running', started_at: now });
    }

    this.logPlanEvent(task.plan_id, 'task_started', `Task "${task.name}" started`, task.phase_id, taskId);
    this.progress.emit({
      plan_id: task.plan_id,
      phase_id: task.phase_id,
      task_id: taskId,
      event: 'task_started',
      message: `Task "${task.name}" started`,
      timestamp: now,
    }).catch(() => {});

    return this.db.getTaskById(taskId)!;
  }

  async taskComplete(taskId: string, summary?: string): Promise<PlanTask> {
    const task = this.db.getTaskById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (task.status !== 'running') throw new Error(`Task is not running: ${task.status}`);

    const now = new Date().toISOString();
    this.db.updateTask(taskId, {
      status: 'completed',
      completed_at: now,
      summary: summary || '',
    });

    this.logPlanEvent(task.plan_id, 'task_completed', `Task "${task.name}" completed${summary ? ': ' + summary.substring(0, 200) : ''}`, task.phase_id, taskId);

    // Clawck auto-log
    if (this.config.clawck.enabled && this.config.clawck.auto_log) {
      this.clawckLogTask(task, summary || '').catch(() => {});
    }

    this.checkPhaseCompletion(task.phase_id);

    return this.db.getTaskById(taskId)!;
  }

  async taskFail(taskId: string, reason?: string): Promise<PlanTask> {
    const task = this.db.getTaskById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (task.status !== 'running') throw new Error(`Task is not running: ${task.status}`);

    const now = new Date().toISOString();
    this.db.updateTask(taskId, {
      status: 'failed',
      completed_at: now,
      summary: reason || '',
    });

    this.logPlanEvent(task.plan_id, 'task_failed', `Task "${task.name}" failed${reason ? ': ' + reason.substring(0, 200) : ''}`, task.phase_id, taskId);

    // If phase continue_on_task_failure=false, fail the phase
    const phase = this.db.getPhaseById(task.phase_id);
    if (phase && !phase.continue_on_task_failure) {
      this.db.updatePhase(phase.id, { status: 'failed', completed_at: now });
      this.logPlanEvent(task.plan_id, 'phase_failed', `Phase "${phase.name}" failed due to task failure`, task.phase_id);
    }

    this.checkPhaseCompletion(task.phase_id);

    return this.db.getTaskById(taskId)!;
  }

  async taskSkip(taskId: string, reason?: string): Promise<PlanTask> {
    const task = this.db.getTaskById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (task.status !== 'pending') throw new Error(`Task is not pending: ${task.status}`);

    this.db.updateTask(taskId, {
      status: 'skipped',
      summary: reason || '',
    });

    this.logPlanEvent(task.plan_id, 'task_skipped', `Task "${task.name}" skipped${reason ? ': ' + reason.substring(0, 200) : ''}`, task.phase_id, taskId);

    this.checkPhaseCompletion(task.phase_id);

    return this.db.getTaskById(taskId)!;
  }

  async taskNote(taskId: string, note: string): Promise<void> {
    const task = this.db.getTaskById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);

    this.logPlanEvent(task.plan_id, 'task_note', note, task.phase_id, taskId);
  }

  // ─── Phase Completion Check ────────────────────────────

  private checkPhaseCompletion(phaseId: string): void {
    const phase = this.db.getPhaseById(phaseId);
    if (!phase) return;
    // Already terminal — no-op
    if (phase.status === 'completed' || phase.status === 'failed') return;

    const tasks = this.db.getTasksByPhase(phaseId);
    const allTerminal = tasks.every(t => t.status === 'completed' || t.status === 'failed' || t.status === 'skipped');
    if (!allTerminal) return;

    const anyFailed = tasks.some(t => t.status === 'failed');
    const now = new Date().toISOString();

    if (anyFailed && !phase.continue_on_task_failure) {
      this.db.updatePhase(phaseId, { status: 'failed', completed_at: now });
      this.logPlanEvent(phase.plan_id, 'phase_failed', `Phase "${phase.name}" failed`, phaseId);
    } else {
      this.db.updatePhase(phaseId, { status: 'completed', completed_at: now });
      this.logPlanEvent(phase.plan_id, 'phase_completed', `Phase "${phase.name}" completed`, phaseId);
    }
  }

  // ─── Plan Review, Completion, Snapshot ─────────────────

  reviewPlan(planId: string): { plan: Plan; completion_pct: number; phases: Array<{ phase: Phase; tasks: PlanTask[] }> } | null {
    const plan = this.db.getPlanById(planId);
    if (!plan) return null;

    const phases = this.db.getPhasesByPlan(planId);
    const allTasks = this.db.getTasksByPlan(planId);
    const completedTasks = allTasks.filter(t => t.status === 'completed').length;
    const pct = allTasks.length > 0 ? Math.round((completedTasks / allTasks.length) * 100) : 0;

    return {
      plan,
      completion_pct: pct,
      phases: phases.map(p => ({
        phase: p,
        tasks: allTasks.filter(t => t.phase_id === p.id),
      })),
    };
  }

  async completePlan(planId: string, summary?: string): Promise<Plan> {
    const plan = this.db.getPlanById(planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);
    if (plan.status !== 'approved' && plan.status !== 'running') {
      throw new Error(`Plan cannot be completed from status: ${plan.status}`);
    }

    const now = new Date().toISOString();
    const report = this.generatePostcompReport(planId, summary);

    this.db.updatePlan(planId, {
      status: 'completed',
      completed_at: now,
      postcomp_report: JSON.stringify(report),
    });

    this.logPlanEvent(planId, 'plan_completed', `Plan "${plan.name}" completed`);

    // POST report to channel_notify_url if configured
    if (this.config.channel_notify_url) {
      try {
        await fetch(this.config.channel_notify_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'plan_completed',
            plan_id: planId,
            plan_name: plan.name,
            message: `Plan "${plan.name}" completed`,
            report,
          }),
        });
      } catch {}
    }

    const updated = this.db.getPlanById(planId)!;
    this.progress.planCompleted(updated).catch(() => {});

    return updated;
  }

  snapshot(planId: string): PlanSnapshot {
    const plan = this.db.getPlanById(planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);

    const phases = this.db.getPhasesByPlan(planId);
    const allTasks = this.db.getTasksByPlan(planId);
    const completedTasks = allTasks.filter(t => t.status === 'completed').length;
    const totalTasks = allTasks.length;
    const pct = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

    const elapsed = plan.started_at
      ? ((plan.completed_at ? new Date(plan.completed_at).getTime() : Date.now()) - new Date(plan.started_at).getTime()) / 60000
      : 0;

    const phaseSnapshots = phases.map(p => {
      const pTasks = allTasks.filter(t => t.phase_id === p.id);
      const done = pTasks.filter(t => t.status === 'completed' || t.status === 'failed' || t.status === 'skipped').length;

      return {
        name: p.name,
        status: p.status,
        tasks_done: done,
        tasks_total: pTasks.length,
        tasks: pTasks.map(t => ({
          name: t.name,
          status: t.status,
          duration_minutes: t.started_at && t.completed_at
            ? (new Date(t.completed_at).getTime() - new Date(t.started_at).getTime()) / 60000
            : null,
        })),
      };
    });

    // Build formatted text
    const lines: string[] = [];
    lines.push(`Plan: ${plan.name} [${plan.status}]`);
    lines.push(`Progress: ${completedTasks}/${totalTasks} tasks (${pct}%)`);
    lines.push(`Elapsed: ${elapsed.toFixed(1)}m`);
    lines.push('');

    for (const ps of phaseSnapshots) {
      const icon = ps.status === 'completed' ? '✅' : ps.status === 'failed' ? '❌' : ps.status === 'running' ? '⚡' : '⏳';
      lines.push(`${icon} ${ps.name} [${ps.tasks_done}/${ps.tasks_total}]`);
      for (const t of ps.tasks) {
        const tIcon = t.status === 'completed' ? '✅' : t.status === 'failed' ? '❌' : t.status === 'running' ? '⚡' : t.status === 'skipped' ? '⏭' : '⏳';
        const dur = t.duration_minutes !== null ? ` (${t.duration_minutes.toFixed(1)}m)` : '';
        lines.push(`  ${tIcon} ${t.name} [${t.status}]${dur}`);
      }
    }

    return {
      plan_id: planId,
      plan_name: plan.name,
      status: plan.status,
      completion_pct: pct,
      elapsed_minutes: Math.round(elapsed * 10) / 10,
      phases: phaseSnapshots,
      formatted: lines.join('\n'),
    };
  }

  private generatePostcompReport(planId: string, summary?: string): PostcompReport {
    const plan = this.db.getPlanById(planId)!;
    const allTasks = this.db.getTasksByPlan(planId);

    const completed = allTasks.filter(t => t.status === 'completed').length;
    const failed = allTasks.filter(t => t.status === 'failed').length;
    const skipped = allTasks.filter(t => t.status === 'skipped').length;

    const timePerTask = allTasks.map(t => {
      const dur = t.started_at && t.completed_at
        ? (new Date(t.completed_at).getTime() - new Date(t.started_at).getTime()) / 60000
        : 0;
      return { task_id: t.id, name: t.name, duration_minutes: Math.round(dur * 10) / 10, status: t.status };
    });

    const totalDuration = plan.started_at
      ? (Date.now() - new Date(plan.started_at).getTime()) / 60000
      : 0;

    return {
      plan_id: planId,
      plan_name: plan.name,
      completed_at: new Date().toISOString(),
      summary: summary || '',
      total_duration_minutes: Math.round(totalDuration * 10) / 10,
      tasks_completed: completed,
      tasks_failed: failed,
      tasks_skipped: skipped,
      total_tasks: allTasks.length,
      time_per_task: timePerTask,
      total_cost_usd: plan.total_cost_usd,
    };
  }

  // ─── Templates ─────────────────────────────────────────

  templateSave(planId: string, templateName: string): PlanTemplate {
    const plan = this.db.getPlanById(planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);

    const phases = this.db.getPhasesByPlan(planId);
    const allTasks = this.db.getTasksByPlan(planId);

    const phaseInputs: PhaseInput[] = phases.map(p => {
      const pTasks = allTasks.filter(t => t.phase_id === p.id);
      return {
        name: p.name,
        description: p.description,
        tasks: pTasks.map(t => ({
          name: t.name,
          prompt: t.prompt,
          task_type: t.task_type,
          runtime: t.runtime || undefined,
        } as any)),
        review_prompt: p.review_prompt || undefined,
        continue_on_task_failure: p.continue_on_task_failure,
      };
    });

    const template: PlanTemplate = {
      name: templateName,
      description: plan.description,
      created_from_plan: planId,
      created_at: new Date().toISOString(),
      phases: phaseInputs,
      client: plan.client,
      project: plan.project,
      runtime: plan.runtime,
      runtime_config: plan.runtime_config,
    };

    const templatesDir = join(this.config.data_dir, 'templates');
    if (!existsSync(templatesDir)) mkdirSync(templatesDir, { recursive: true });
    writeFileSync(join(templatesDir, `${templateName}.json`), JSON.stringify(template, null, 2));

    return template;
  }

  templateList(): PlanTemplate[] {
    const templatesDir = join(this.config.data_dir, 'templates');
    if (!existsSync(templatesDir)) return [];

    const files = readdirSync(templatesDir).filter(f => f.endsWith('.json'));
    return files.map(f => {
      const content = readFileSync(join(templatesDir, f), 'utf-8');
      return JSON.parse(content) as PlanTemplate;
    });
  }

  planFromTemplate(templateName: string, planName: string, overrides?: { client?: string; project?: string; runtime?: any; runtime_config?: Record<string, any> }): Plan {
    const templatesDir = join(this.config.data_dir, 'templates');
    const filePath = join(templatesDir, `${templateName}.json`);
    if (!existsSync(filePath)) throw new Error(`Template not found: ${templateName}`);

    const template: PlanTemplate = JSON.parse(readFileSync(filePath, 'utf-8'));

    const input: PlanInput = {
      name: planName,
      description: template.description,
      phases: template.phases,
      client: overrides?.client || template.client,
      project: overrides?.project || template.project,
      runtime: overrides?.runtime || template.runtime,
      runtime_config: overrides?.runtime_config || template.runtime_config,
    };

    return this.createPlan(input);
  }

  // ─── Get Plan ─────────────────────────────────────────

  getPlan(id: string): { plan: Plan; phases: Phase[]; tasks: PlanTask[] } | null {
    const plan = this.db.getPlanById(id);
    if (!plan) return null;
    const phases = this.db.getPhasesByPlan(id);
    const tasks = this.db.getTasksByPlan(id);
    return { plan, phases, tasks };
  }

  listPlans(filters?: { status?: string; project?: string; client?: string; limit?: number }): Plan[] {
    return this.db.queryPlans(filters);
  }

  cancelPlan(id: string): Plan | null {
    const plan = this.db.getPlanById(id);
    if (!plan) return null;

    this.db.updatePlan(id, {
      status: 'cancelled',
      completed_at: new Date().toISOString(),
    });

    // Cancel all pending tasks
    const tasks = this.db.getTasksByPlan(id);
    for (const task of tasks) {
      if (task.status === 'pending' || task.status === 'queued') {
        this.db.updateTask(task.id, { status: 'skipped' });
        if (task.job_id) {
          this.engine.cancel(task.job_id);
        }
      }
    }

    return this.db.getPlanById(id);
  }

  getPlanLog(id: string): ProgressEvent[] {
    return this.db.getPlanLog(id);
  }

  // ─── Plan Execution (legacy, used by executePlanAuto) ──

  private async executePlan(plan: Plan): Promise<void> {
    await this.progress.planStarted(plan);

    const phases = this.db.getPhasesByPlan(plan.id);

    for (const phase of phases) {
      // Check if plan was cancelled
      const currentPlan = this.db.getPlanById(plan.id)!;
      if (currentPlan.status === 'cancelled') return;

      this.db.updatePhase(phase.id, { status: 'running', started_at: new Date().toISOString() });
      await this.progress.phaseStarted(currentPlan, phase);

      try {
        await this.executePhaseTasks(currentPlan, phase);
      } catch (err: any) {
        this.db.updatePhase(phase.id, { status: 'failed', completed_at: new Date().toISOString() });
        await this.progress.phaseFailed(currentPlan, phase, err.message);

        if (!currentPlan.continue_on_phase_failure) {
          this.db.updatePlan(plan.id, { status: 'failed', completed_at: new Date().toISOString() });
          await this.progress.planFailed(currentPlan, `Phase "${phase.name}" failed: ${err.message}`);
          return;
        }
        continue;
      }

      // Phase review if configured
      if (phase.review_prompt) {
        this.db.updatePhase(phase.id, { status: 'reviewing' });
        await this.progress.phaseReviewing(currentPlan, phase);

        const reviewPassed = await this.reviewPhase(currentPlan, phase);
        if (!reviewPassed) {
          const updatedPhase = this.db.getPhaseById(phase.id)!;
          if (updatedPhase.retry_count < updatedPhase.max_retries) {
            this.db.updatePhase(phase.id, {
              status: 'replanning',
              retry_count: updatedPhase.retry_count + 1,
            });
            await this.replanPhase(currentPlan, updatedPhase);

            // Re-execute phase after replan
            const rePhase = this.db.getPhaseById(phase.id)!;
            this.db.updatePhase(rePhase.id, { status: 'running', started_at: new Date().toISOString() });

            try {
              await this.executePhaseTasks(currentPlan, rePhase);
            } catch (err: any) {
              this.db.updatePhase(phase.id, { status: 'failed', completed_at: new Date().toISOString() });
              await this.progress.phaseFailed(currentPlan, rePhase, err.message);

              if (!currentPlan.continue_on_phase_failure) {
                this.db.updatePlan(plan.id, { status: 'failed', completed_at: new Date().toISOString() });
                await this.progress.planFailed(currentPlan, `Phase "${phase.name}" failed after replan`);
                return;
              }
              continue;
            }
          } else {
            this.db.updatePhase(phase.id, { status: 'failed', completed_at: new Date().toISOString() });
            await this.progress.phaseFailed(currentPlan, phase, 'Review failed, retries exhausted');

            if (!currentPlan.continue_on_phase_failure) {
              this.db.updatePlan(plan.id, { status: 'failed', completed_at: new Date().toISOString() });
              await this.progress.planFailed(currentPlan, `Phase "${phase.name}" review failed, retries exhausted`);
              return;
            }
            continue;
          }
        }
      }

      this.db.updatePhase(phase.id, { status: 'completed', completed_at: new Date().toISOString() });
      await this.progress.phaseCompleted(currentPlan, phase);
    }

    // Aggregate costs
    const allTasks = this.db.getTasksByPlan(plan.id);
    let totalCost = 0, totalIn = 0, totalOut = 0;
    for (const task of allTasks) {
      if (task.job_id) {
        const job = this.engine.get(task.job_id);
        if (job) {
          totalCost += job.cost_usd;
          totalIn += job.tokens_in;
          totalOut += job.tokens_out;
        }
      }
    }

    this.db.updatePlan(plan.id, {
      status: 'completed',
      completed_at: new Date().toISOString(),
      total_cost_usd: totalCost,
      total_tokens_in: totalIn,
      total_tokens_out: totalOut,
    });

    const finalPlan = this.db.getPlanById(plan.id)!;
    await this.progress.planCompleted(finalPlan);
  }

  // ─── Phase Task Execution ─────────────────────────────

  private async executePhaseTasks(plan: Plan, phase: Phase): Promise<void> {
    const tasks = this.db.getTasksByPhase(phase.id);
    if (tasks.length === 0) return;

    // Track completion
    const completed = new Set<string>();
    const failed = new Set<string>();

    const isDepMet = (task: PlanTask): boolean => {
      if (!task.depends_on_tasks || task.depends_on_tasks.trim() === '') return true;
      const deps = task.depends_on_tasks.split(',').map(s => s.trim()).filter(Boolean);
      return deps.every(d => completed.has(d));
    };

    const isDepFailed = (task: PlanTask): boolean => {
      if (!task.depends_on_tasks || task.depends_on_tasks.trim() === '') return false;
      const deps = task.depends_on_tasks.split(',').map(s => s.trim()).filter(Boolean);
      return deps.some(d => failed.has(d));
    };

    // Queue and poll loop
    while (completed.size + failed.size < tasks.length) {
      // Check for cancelled plan
      const currentPlan = this.db.getPlanById(plan.id)!;
      if (currentPlan.status === 'cancelled') return;

      for (const task of tasks) {
        if (task.status !== 'pending') continue;

        // Check if deps failed
        if (isDepFailed(task)) {
          if (phase.continue_on_task_failure) {
            this.db.updateTask(task.id, { status: 'skipped' });
            task.status = 'skipped';
            failed.add(task.id);
          } else {
            throw new Error(`Task "${task.name}" dependency failed`);
          }
          continue;
        }

        // Queue if deps met
        if (isDepMet(task)) {
          const runtime = (task.runtime || plan.runtime) as any;
          const runtimeConfig = { ...plan.runtime_config, ...task.runtime_config };

          const job = this.engine.queue({
            name: task.name,
            prompt: task.prompt,
            runtime,
            runtime_config: runtimeConfig,
            client: plan.client,
            project: plan.project,
          });

          this.db.updateTask(task.id, { status: 'queued', job_id: job.id });
          task.status = 'queued';
          task.job_id = job.id;
        }
      }

      // Poll for completion of queued/running tasks
      await this.sleep(1000);

      for (const task of tasks) {
        if (task.status === 'queued' || task.status === 'running') {
          const job = this.engine.get(task.job_id);
          if (!job) continue;

          if (job.status === 'completed') {
            this.db.updateTask(task.id, { status: 'completed' });
            task.status = 'completed';
            completed.add(task.id);
            await this.progress.taskCompleted(plan, phase, task, job);
          } else if (job.status === 'failed') {
            this.db.updateTask(task.id, { status: 'failed' });
            task.status = 'failed';
            failed.add(task.id);
            await this.progress.taskFailed(plan, phase, task, job);

            if (!phase.continue_on_task_failure) {
              throw new Error(`Task "${task.name}" failed: ${job.error.substring(0, 200)}`);
            }
          } else if (job.status === 'running' || job.status === 'retrying' || job.status === 'diagnosing') {
            this.db.updateTask(task.id, { status: 'running' });
            task.status = 'running';
          }
        }
      }
    }
  }

  // ─── Phase Review ─────────────────────────────────────

  private async reviewPhase(plan: Plan, phase: Phase): Promise<boolean> {
    const tasks = this.db.getTasksByPhase(phase.id);
    const taskSummaries = tasks
      .filter(t => t.status === 'completed' && t.job_id)
      .map(t => {
        const job = this.engine.get(t.job_id);
        return `Task "${t.name}": ${job?.result?.substring(0, 500) || 'no result'}`;
      })
      .join('\n\n');

    const reviewPrompt = `${phase.review_prompt}\n\nTASK OUTPUTS:\n${taskSummaries}\n\nRespond with PASS if the phase output is satisfactory, or FAIL with explanation.`;

    const reviewJob = this.engine.queue({
      name: `Review: ${phase.name}`,
      prompt: reviewPrompt,
      runtime: plan.runtime,
      runtime_config: plan.runtime_config,
      client: plan.client,
      project: plan.project,
    });

    // Poll for review completion
    while (true) {
      await this.sleep(1000);
      const job = this.engine.get(reviewJob.id);
      if (!job) break;
      if (job.status === 'completed') {
        const result = job.result.toUpperCase();
        this.db.updatePhase(phase.id, { review_result: job.result });
        return result.includes('PASS');
      }
      if (job.status === 'failed') {
        this.db.updatePhase(phase.id, { review_result: `Review failed: ${job.error}` });
        return false;
      }
    }

    return false;
  }

  // ─── Phase Replan ─────────────────────────────────────

  private async replanPhase(plan: Plan, phase: Phase): Promise<void> {
    // Reset all tasks in the phase to pending
    const tasks = this.db.getTasksByPhase(phase.id);
    for (const task of tasks) {
      this.db.updateTask(task.id, { status: 'pending', job_id: '' });
    }
  }

  // ─── Utilities ────────────────────────────────────────

  private logPlanEvent(planId: string, event: string, message: string, phaseId?: string, taskId?: string): void {
    this.db.logPlanEvent({
      plan_id: planId,
      phase_id: phaseId,
      task_id: taskId,
      event,
      message,
      timestamp: new Date().toISOString(),
    });
  }

  private async clawckLogTask(task: PlanTask, summary: string): Promise<void> {
    try {
      const url = `${this.config.clawck.url}/api/start`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: task.name,
          project: this.db.getPlanById(task.plan_id)?.project || 'overclawck',
          client: this.db.getPlanById(task.plan_id)?.client || 'default',
          category: this.config.clawck.default_category,
          agent: 'overclawck-task',
          tags: ['overclawck', 'auto-log'],
        }),
      });
      if (res.ok) {
        const data = await res.json() as any;
        if (data.id) {
          await fetch(`${this.config.clawck.url}/api/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: data.id,
              status: 'completed',
              summary: summary.substring(0, 500),
            }),
          });
        }
      }
    } catch {}
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
