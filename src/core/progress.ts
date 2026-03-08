/**
 * ⚡🦀 OverClawck — Progress Streamer
 * One-way status updates to channel_notify_url and plan_log throughout execution.
 */

import { Plan, Phase, PlanTask, Job, ProgressEvent } from './types';
import { OverClawckDB } from './database';

export class ProgressStreamer {
  constructor(private defaultUrl: string, private db?: OverClawckDB) {}

  async emit(event: ProgressEvent, url?: string): Promise<void> {
    // Log to plan_log table
    if (this.db) {
      try { this.db.logPlanEvent(event); } catch {}
    }

    // POST to channel_notify_url (fire-and-forget)
    const targetUrl = url || this.defaultUrl;
    if (targetUrl) {
      try {
        await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(event),
        });
      } catch {
        // Silently ignore fetch failures
      }
    }
  }

  async planStarted(plan: Plan): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      event: 'plan_started',
      message: `Plan "${plan.name}" started`,
      timestamp: new Date().toISOString(),
      metadata: { plan_name: plan.name },
    });
  }

  async phaseStarted(plan: Plan, phase: Phase): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      event: 'phase_started',
      message: `Phase "${phase.name}" started (${phase.order_index + 1})`,
      timestamp: new Date().toISOString(),
      metadata: { phase_name: phase.name, order_index: phase.order_index },
    });
  }

  async taskCompleted(plan: Plan, phase: Phase, task: PlanTask, job: Job): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      task_id: task.id,
      job_id: job.id,
      event: 'task_completed',
      message: `Task "${task.name}" completed`,
      timestamp: new Date().toISOString(),
      metadata: { task_name: task.name, cost_usd: job.cost_usd },
    });
  }

  async taskFailed(plan: Plan, phase: Phase, task: PlanTask, job: Job): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      task_id: task.id,
      job_id: job.id,
      event: 'task_failed',
      message: `Task "${task.name}" failed: ${job.error.substring(0, 200)}`,
      timestamp: new Date().toISOString(),
      metadata: { task_name: task.name, error: job.error.substring(0, 500) },
    });
  }

  async phaseReviewing(plan: Plan, phase: Phase): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      event: 'phase_reviewing',
      message: `Phase "${phase.name}" under review`,
      timestamp: new Date().toISOString(),
    });
  }

  async phaseCompleted(plan: Plan, phase: Phase): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      event: 'phase_completed',
      message: `Phase "${phase.name}" completed`,
      timestamp: new Date().toISOString(),
    });
  }

  async phaseFailed(plan: Plan, phase: Phase, reason: string): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      phase_id: phase.id,
      event: 'phase_failed',
      message: `Phase "${phase.name}" failed: ${reason}`,
      timestamp: new Date().toISOString(),
      metadata: { reason },
    });
  }

  async planCompleted(plan: Plan): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      event: 'plan_completed',
      message: `Plan "${plan.name}" completed`,
      timestamp: new Date().toISOString(),
    });
  }

  async planFailed(plan: Plan, reason: string): Promise<void> {
    await this.emit({
      plan_id: plan.id,
      event: 'plan_failed',
      message: `Plan "${plan.name}" failed: ${reason}`,
      timestamp: new Date().toISOString(),
      metadata: { reason },
    });
  }

  async jobStarted(jobId: string, jobName: string, runtime: string): Promise<void> {
    await this.emitSimple('job_started', `Job "${jobName}" started via ${runtime}`, jobId);
  }

  async jobCompleted(jobId: string, jobName: string): Promise<void> {
    await this.emitSimple('job_completed', `Job "${jobName}" completed`, jobId);
  }

  async jobFailed(jobId: string, jobName: string, error: string): Promise<void> {
    await this.emitSimple('job_failed', `Job "${jobName}" failed: ${error.substring(0, 200)}`, jobId);
  }

  async jobStdoutChunk(jobId: string, jobName: string, chunk: string): Promise<void> {
    const targetUrl = this.defaultUrl;
    if (!targetUrl) return;
    try {
      await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'job_stdout',
          job_id: jobId,
          message: chunk,
          timestamp: new Date().toISOString(),
          metadata: { job_name: jobName, chunk_size: chunk.length },
        }),
      });
    } catch {}
  }

  private async emitSimple(event: string, message: string, jobId?: string): Promise<void> {
    const targetUrl = this.defaultUrl;
    if (!targetUrl) return;
    try {
      await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, message, job_id: jobId, timestamp: new Date().toISOString() }),
      });
    } catch {}
  }
}
