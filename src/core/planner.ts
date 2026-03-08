/**
 * ⚡🦀 OverClawck — Plan Engine
 * Project-level orchestration: phases run sequentially, tasks within a phase run in parallel.
 */

import { v4 as uuid } from 'uuid';
import {
  Plan, Phase, PlanTask, PlanInput, PhaseInput, TaskInput,
  ProgressEvent, OverClawckConfig, SPEC_VERSION,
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
        };
        this.db.insertTask(task);
      }
    }

    return plan;
  }

  // ─── Approve Plan ─────────────────────────────────────

  async approvePlan(planId: string): Promise<Plan> {
    const plan = this.db.getPlanById(planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);
    if (plan.status !== 'draft') throw new Error(`Plan is not in draft status: ${plan.status}`);

    const now = new Date().toISOString();
    this.db.updatePlan(planId, {
      status: 'approved',
      approved_at: now,
    });

    this.db.updatePlan(planId, {
      status: 'running',
      started_at: now,
    });

    const updated = this.db.getPlanById(planId)!;

    // Execute asynchronously (non-blocking)
    this.executePlan(updated).catch(err => {
      this.db.updatePlan(planId, {
        status: 'failed',
        completed_at: new Date().toISOString(),
      });
      this.progress.planFailed(updated, err.message);
    });

    return updated;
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

  // ─── Plan Execution ───────────────────────────────────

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

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
