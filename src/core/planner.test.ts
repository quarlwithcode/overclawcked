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
    it('transitions draft → running', async () => {
      const plan = planner.createPlan(createTestPlan());
      const approved = await planner.approvePlan(plan.id);

      expect(approved.status).toBe('running');
      expect(approved.approved_at).not.toBeNull();
      expect(approved.started_at).not.toBeNull();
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
});
