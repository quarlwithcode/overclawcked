import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlanEngine } from './planner';
import { ProgressStreamer } from './progress';
import { OverClawck } from './overclawck';
import { OverClawckDB } from './database';
import { createTestConfig, createTestPlan, createTestPhase, cleanupDir } from '../test-helpers';
import { PlanInput, OverClawckConfig } from './types';

describe('PlanEngine', () => {
  let engine: OverClawck;
  let db: OverClawckDB;
  let progress: ProgressStreamer;
  let planner: PlanEngine;
  let config: OverClawckConfig;

  beforeEach(async () => {
    vi.clearAllMocks();
    config = createTestConfig({ max_concurrent: 4 });
    engine = new OverClawck(config);
    await engine.ready();
    db = engine.database;
    progress = new ProgressStreamer('');
    planner = new PlanEngine(engine, db, progress, config);
  });

  afterEach(() => {
    try { engine.close(); } catch {}
    cleanupDir(config.data_dir);
  });

  // ─── createPlan ───────────────────────────────────────

  describe('createPlan', () => {
    it('stores plan + phases + tasks', () => {
      const input = createTestPlan();
      const plan = planner.createPlan(input);

      expect(plan.id).toBeDefined();
      expect(plan.status).toBe('draft');
      expect(plan.name).toBe(input.name);

      const result = planner.getPlan(plan.id)!;
      expect(result.phases.length).toBe(2);
      expect(result.tasks.length).toBe(4); // 2 phases × 2 tasks
    });

    it('resolves depends_on_index to task IDs', () => {
      const input: PlanInput = {
        name: 'Dep Test',
        phases: [{
          name: 'Phase 1',
          tasks: [
            { name: 'Task A', prompt: 'a' },
            { name: 'Task B', prompt: 'b', depends_on_index: [0] },
          ],
        }],
      };

      const plan = planner.createPlan(input);
      const result = planner.getPlan(plan.id)!;
      const taskB = result.tasks.find(t => t.name === 'Task B')!;
      const taskA = result.tasks.find(t => t.name === 'Task A')!;

      expect(taskB.depends_on_tasks).toBe(taskA.id);
    });

    it('sets defaults from config', async () => {
      const cfg = createTestConfig({ default_client: 'acme', default_project: 'proj' });
      const eng = await new OverClawck(cfg).ready();
      const p = new PlanEngine(eng, eng.database, progress, cfg);

      const plan = p.createPlan({ name: 'test', phases: [{ name: 'P1', tasks: [{ name: 'T', prompt: 'x' }] }] });
      expect(plan.client).toBe('acme');
      expect(plan.project).toBe('proj');

      eng.close();
      cleanupDir(cfg.data_dir);
    });
  });

  // ─── approvePlan ──────────────────────────────────────

  describe('approvePlan', () => {
    it('transitions draft → approved', async () => {
      const plan = planner.createPlan(createTestPlan());
      const approved = await planner.approvePlan(plan.id);

      expect(approved.status).toBe('approved');
      expect(approved.approved_at).not.toBeNull();
    });

    it('rejects non-draft plans', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);

      await expect(planner.approvePlan(plan.id)).rejects.toThrow('not in draft');
    });

    it('rejects missing plans', async () => {
      await expect(planner.approvePlan('nonexistent')).rejects.toThrow('not found');
    });
  });

  // ─── cancelPlan ───────────────────────────────────────

  describe('cancelPlan', () => {
    it('sets plan to cancelled and skips pending tasks', () => {
      const plan = planner.createPlan(createTestPlan());
      const cancelled = planner.cancelPlan(plan.id)!;

      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.completed_at).not.toBeNull();

      const result = planner.getPlan(plan.id)!;
      for (const task of result.tasks) {
        expect(task.status).toBe('skipped');
      }
    });

    it('returns null for missing plan', () => {
      expect(planner.cancelPlan('nonexistent')).toBeNull();
    });
  });

  // ─── listPlans ────────────────────────────────────────

  describe('listPlans', () => {
    it('lists plans with filters', () => {
      planner.createPlan(createTestPlan({ name: 'Plan A' }));
      planner.createPlan(createTestPlan({ name: 'Plan B' }));

      expect(planner.listPlans().length).toBe(2);
      expect(planner.listPlans({ status: 'draft' }).length).toBe(2);
    });
  });

  // ─── getPlanLog ───────────────────────────────────────

  describe('getPlanLog', () => {
    it('returns empty log for new plan', () => {
      const plan = planner.createPlan(createTestPlan());
      expect(planner.getPlanLog(plan.id)).toEqual([]);
    });
  });

  // ─── getPlan ──────────────────────────────────────────

  describe('getPlan', () => {
    it('returns null for missing plan', () => {
      expect(planner.getPlan('nonexistent')).toBeNull();
    });

    it('returns plan with phases ordered by order_index', () => {
      const input: PlanInput = {
        name: 'Ordered',
        phases: [
          { name: 'First', tasks: [{ name: 'T1', prompt: 'x' }] },
          { name: 'Second', tasks: [{ name: 'T2', prompt: 'y' }] },
          { name: 'Third', tasks: [{ name: 'T3', prompt: 'z' }] },
        ],
      };
      const plan = planner.createPlan(input);
      const result = planner.getPlan(plan.id)!;
      expect(result.phases.map(p => p.name)).toEqual(['First', 'Second', 'Third']);
    });
  });

  // ─── Graceful degradation ────────────────────────────

  describe('graceful degradation', () => {
    it('continue_on_phase_failure allows plan to continue', () => {
      const plan = planner.createPlan(createTestPlan({ continue_on_phase_failure: true }));
      const result = planner.getPlan(plan.id)!;
      expect(result.plan.continue_on_phase_failure).toBe(true);
    });

    it('continue_on_task_failure in phase input', () => {
      const input: PlanInput = {
        name: 'Resilient',
        phases: [{
          name: 'P1',
          tasks: [{ name: 'T1', prompt: 'x' }],
          continue_on_task_failure: true,
        }],
      };
      const plan = planner.createPlan(input);
      const result = planner.getPlan(plan.id)!;
      expect(result.phases[0].continue_on_task_failure).toBe(true);
    });
  });

  // ─── taskStart ──────────────────────────────────────────

  describe('taskStart', () => {
    it('task transitions to running, started_at set', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      const updated = await planner.taskStart(tasks[0].id);
      expect(updated.status).toBe('running');
      expect(updated.started_at).not.toBeNull();
    });

    it('phase auto-transitions to running if pending', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const result = planner.getPlan(plan.id)!;
      const task = result.tasks[0];

      expect(result.phases[0].status).toBe('pending');
      await planner.taskStart(task.id);

      const afterStart = planner.getPlan(plan.id)!;
      expect(afterStart.phases[0].status).toBe('running');
    });

    it('plan auto-transitions to running if approved', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      expect(planner.getPlan(plan.id)!.plan.status).toBe('approved');
      await planner.taskStart(tasks[0].id);

      expect(planner.getPlan(plan.id)!.plan.status).toBe('running');
    });

    it('rejects non-pending tasks', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      await expect(planner.taskStart(tasks[0].id)).rejects.toThrow('not pending');
    });

    it('rejects missing tasks', async () => {
      await expect(planner.taskStart('nonexistent')).rejects.toThrow('not found');
    });
  });

  // ─── taskComplete ───────────────────────────────────────

  describe('taskComplete', () => {
    it('task transitions to completed, summary stored', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      const completed = await planner.taskComplete(tasks[0].id, 'Done successfully');

      expect(completed.status).toBe('completed');
      expect(completed.summary).toBe('Done successfully');
    });

    it('phase auto-completes when all tasks done', async () => {
      const input: PlanInput = {
        name: 'Single Phase',
        phases: [{ name: 'P1', tasks: [{ name: 'T1', prompt: 'x' }] }],
      };
      const plan = planner.createPlan(input);
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      await planner.taskComplete(tasks[0].id);

      const afterComplete = planner.getPlan(plan.id)!;
      expect(afterComplete.phases[0].status).toBe('completed');
    });

    it('rejects non-running tasks', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await expect(planner.taskComplete(tasks[0].id)).rejects.toThrow('not running');
    });
  });

  // ─── taskFail ───────────────────────────────────────────

  describe('taskFail', () => {
    it('task transitions to failed', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      const failed = await planner.taskFail(tasks[0].id, 'Something broke');

      expect(failed.status).toBe('failed');
      expect(failed.summary).toBe('Something broke');
    });

    it('phase fails if continue_on_task_failure=false', async () => {
      const input: PlanInput = {
        name: 'Strict Phase',
        phases: [{
          name: 'P1',
          tasks: [{ name: 'T1', prompt: 'x' }],
          continue_on_task_failure: false,
        }],
      };
      const plan = planner.createPlan(input);
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      await planner.taskFail(tasks[0].id, 'broke');

      const afterFail = planner.getPlan(plan.id)!;
      expect(afterFail.phases[0].status).toBe('failed');
    });
  });

  // ─── taskSkip ───────────────────────────────────────────

  describe('taskSkip', () => {
    it('task transitions to skipped', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      const skipped = await planner.taskSkip(tasks[0].id, 'Not needed');
      expect(skipped.status).toBe('skipped');
      expect(skipped.summary).toBe('Not needed');
    });

    it('rejects non-pending tasks', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      await expect(planner.taskSkip(tasks[0].id)).rejects.toThrow('not pending');
    });
  });

  // ─── taskNote ───────────────────────────────────────────

  describe('taskNote', () => {
    it('creates plan_log entry', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskNote(tasks[0].id, 'Important observation');
      const log = planner.getPlanLog(plan.id);

      expect(log.length).toBeGreaterThan(0);
      const noteEntry = log.find(e => e.message === 'Important observation');
      expect(noteEntry).toBeDefined();
      expect(noteEntry!.event).toBe('task_note');
    });
  });

  // ─── completePlan ───────────────────────────────────────

  describe('completePlan', () => {
    it('plan transitions to completed, postcomp_report populated', async () => {
      const plan = planner.createPlan(createTestPlan());
      await planner.approvePlan(plan.id);

      const completed = await planner.completePlan(plan.id, 'All done');
      expect(completed.status).toBe('completed');
      expect(completed.completed_at).not.toBeNull();
      expect(completed.postcomp_report).toBeTruthy();

      const report = JSON.parse(completed.postcomp_report);
      expect(report.plan_id).toBe(plan.id);
      expect(report.summary).toBe('All done');
    });

    it('rejects wrong status', async () => {
      const plan = planner.createPlan(createTestPlan());
      // Plan is still in 'draft' status
      await expect(planner.completePlan(plan.id)).rejects.toThrow('cannot be completed');
    });
  });

  // ─── reviewPlan ─────────────────────────────────────────

  describe('reviewPlan', () => {
    it('returns structured review with completion %', async () => {
      const input: PlanInput = {
        name: 'Review Test',
        phases: [{ name: 'P1', tasks: [{ name: 'T1', prompt: 'x' }, { name: 'T2', prompt: 'y' }] }],
      };
      const plan = planner.createPlan(input);
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      // Complete one of two tasks
      await planner.taskStart(tasks[0].id);
      await planner.taskComplete(tasks[0].id, 'first done');

      const review = planner.reviewPlan(plan.id)!;
      expect(review).not.toBeNull();
      expect(review.plan.id).toBe(plan.id);
      expect(review.completion_pct).toBe(50);
      expect(review.phases.length).toBe(1);
      expect(review.phases[0].tasks.length).toBe(2);
    });
  });

  // ─── snapshot ───────────────────────────────────────────

  describe('snapshot', () => {
    it('returns formatted snapshot with completion %', async () => {
      const input: PlanInput = {
        name: 'Snap Test',
        phases: [{ name: 'P1', tasks: [{ name: 'T1', prompt: 'x' }, { name: 'T2', prompt: 'y' }] }],
      };
      const plan = planner.createPlan(input);
      await planner.approvePlan(plan.id);
      const tasks = planner.getPlan(plan.id)!.tasks;

      await planner.taskStart(tasks[0].id);
      await planner.taskComplete(tasks[0].id, 'done');

      const snap = planner.snapshot(plan.id);
      expect(snap.plan_id).toBe(plan.id);
      expect(snap.plan_name).toBe('Snap Test');
      expect(snap.completion_pct).toBe(50);
      expect(snap.formatted).toContain('Snap Test');
      expect(snap.formatted).toContain('50%');
      expect(snap.phases.length).toBe(1);
    });
  });

  // ─── templateSave / templateList / planFromTemplate ─────

  describe('templateSave/templateList/planFromTemplate', () => {
    it('round-trip: save template, list it, create plan from it', () => {
      const plan = planner.createPlan(createTestPlan({ name: 'Template Source' }));

      // Save as template
      const template = planner.templateSave(plan.id, 'my-template');
      expect(template.name).toBe('my-template');
      expect(template.created_from_plan).toBe(plan.id);

      // List templates
      const templates = planner.templateList();
      expect(templates.length).toBeGreaterThanOrEqual(1);
      const found = templates.find(t => t.name === 'my-template');
      expect(found).toBeDefined();

      // Create plan from template
      const newPlan = planner.planFromTemplate('my-template', 'From Template');
      expect(newPlan.name).toBe('From Template');
      expect(newPlan.status).toBe('draft');

      const result = planner.getPlan(newPlan.id)!;
      expect(result.phases.length).toBe(2);
      expect(result.tasks.length).toBe(4);
    });
  });

  // ─── executePlanAuto ────────────────────────────────────

  describe('executePlanAuto', () => {
    it('transitions to running (old behavior escape hatch)', async () => {
      const plan = planner.createPlan(createTestPlan());
      const result = await planner.executePlanAuto(plan.id);

      expect(result.status).toBe('running');
      expect(result.started_at).not.toBeNull();
    });
  });
});
