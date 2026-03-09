import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { OverClawckDB } from './database';
import { Job, Plan, Phase, PlanTask, ProgressEvent, SPEC_VERSION } from './types';
import { createTestConfig, createTestJob, cleanupDir } from '../test-helpers';
import { v4 as uuid } from 'uuid';

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: uuid(),
    name: 'test-job',
    prompt: 'echo hello',
    priority: 'medium',
    runtime: 'shell',
    runtime_config: {},
    created_at: new Date().toISOString(),
    scheduled_at: null,
    started_at: null,
    completed_at: null,
    status: 'queued',
    result: '',
    error: '',
    retry_count: 0,
    max_retries: 3,
    diagnose_count: 0,
    max_diagnose_retries: 3,
    continue_on_failure: true,
    depends_on: '',
    tags: [],
    client: '',
    project: '',
    source: 'manual',
    clawck_entry_id: '',
    cost_usd: 0,
    tokens_in: 0,
    tokens_out: 0,
    cron: null,
    spec_version: SPEC_VERSION,
    output: '',
    ...overrides,
  };
}

describe('OverClawckDB', () => {
  let db: OverClawckDB;
  let dataDir: string;

  beforeEach(async () => {
    const config = createTestConfig();
    dataDir = config.data_dir;
    db = new OverClawckDB(config);
    await db.ensureReady();
  });

  afterEach(() => {
    try { db.close(); } catch {}
    cleanupDir(dataDir);
  });

  // ─── Init ──────────────────────────────────────────────

  describe('init', () => {
    it('creates the data directory and database file', async () => {
      const fs = await import('fs');
      const path = await import('path');
      expect(fs.existsSync(path.join(dataDir, 'overclawck.db'))).toBe(true);
    });

    it('creates tables successfully', () => {
      // Insert should work if tables exist
      const job = makeJob();
      const result = db.insert(job);
      expect(result.id).toBe(job.id);
    });

    it('reloads existing database', async () => {
      const job = makeJob();
      db.insert(job);
      db.close();

      const config = createTestConfig({ data_dir: dataDir });
      const db2 = new OverClawckDB(config);
      await db2.ensureReady();
      const found = db2.getById(job.id);
      expect(found).not.toBeNull();
      expect(found!.name).toBe(job.name);
      db2.close();
    });
  });

  // ─── Insert ────────────────────────────────────────────

  describe('insert', () => {
    it('round-trips all basic fields', () => {
      const job = makeJob({ name: 'round-trip', prompt: 'test prompt', priority: 'high', runtime: 'claude-code' });
      db.insert(job);
      const found = db.getById(job.id)!;
      expect(found.name).toBe('round-trip');
      expect(found.prompt).toBe('test prompt');
      expect(found.priority).toBe('high');
      expect(found.runtime).toBe('claude-code');
      expect(found.status).toBe('queued');
    });

    it('round-trips JSON fields (runtime_config, tags)', () => {
      const job = makeJob({
        runtime_config: { timeout: 120, env: { FOO: 'bar' } },
        tags: ['alpha', 'beta'],
      });
      db.insert(job);
      const found = db.getById(job.id)!;
      expect(found.runtime_config).toEqual({ timeout: 120, env: { FOO: 'bar' } });
      expect(found.tags).toEqual(['alpha', 'beta']);
    });

    it('round-trips boolean continue_on_failure', () => {
      const jobTrue = makeJob({ continue_on_failure: true });
      const jobFalse = makeJob({ continue_on_failure: false });
      db.insert(jobTrue);
      db.insert(jobFalse);
      expect(db.getById(jobTrue.id)!.continue_on_failure).toBe(true);
      expect(db.getById(jobFalse.id)!.continue_on_failure).toBe(false);
    });

    it('creates a log entry on insert', () => {
      const job = makeJob();
      db.insert(job);
      const log = db.getJobLog(job.id);
      expect(log.length).toBeGreaterThanOrEqual(1);
      expect(log[0].event).toBe('created');
    });
  });

  // ─── Update ────────────────────────────────────────────

  describe('update', () => {
    it('applies partial updates', () => {
      const job = makeJob();
      db.insert(job);
      const updated = db.update(job.id, { status: 'running', started_at: '2025-01-01T00:00:00Z' });
      expect(updated!.status).toBe('running');
      expect(updated!.started_at).toBe('2025-01-01T00:00:00Z');
      // Unchanged fields preserved
      expect(updated!.name).toBe(job.name);
    });

    it('returns null for missing id', () => {
      expect(db.update('nonexistent', { status: 'running' })).toBeNull();
    });

    it('handles JSON fields in updates', () => {
      const job = makeJob();
      db.insert(job);
      db.update(job.id, { tags: ['new-tag'] } as any);
      const found = db.getById(job.id)!;
      expect(found.tags).toEqual(['new-tag']);
    });

    it('handles continue_on_failure update', () => {
      const job = makeJob({ continue_on_failure: true });
      db.insert(job);
      db.update(job.id, { continue_on_failure: false });
      expect(db.getById(job.id)!.continue_on_failure).toBe(false);
    });
  });

  // ─── getById ───────────────────────────────────────────

  describe('getById', () => {
    it('returns job when found', () => {
      const job = makeJob();
      db.insert(job);
      expect(db.getById(job.id)).not.toBeNull();
    });

    it('returns null when not found', () => {
      expect(db.getById('does-not-exist')).toBeNull();
    });
  });

  // ─── getNextReady ──────────────────────────────────────

  describe('getNextReady', () => {
    it('returns jobs in priority order (critical > high > medium > low)', () => {
      db.insert(makeJob({ priority: 'low', name: 'low' }));
      db.insert(makeJob({ priority: 'critical', name: 'critical' }));
      db.insert(makeJob({ priority: 'high', name: 'high' }));
      db.insert(makeJob({ priority: 'medium', name: 'medium' }));

      const ready = db.getNextReady(4);
      expect(ready.map(j => j.priority)).toEqual(['critical', 'high', 'medium', 'low']);
    });

    it('respects scheduled_at (future jobs not returned)', () => {
      const future = new Date(Date.now() + 3600000).toISOString();
      db.insert(makeJob({ scheduled_at: future, status: 'scheduled' }));
      db.insert(makeJob({ name: 'now-job' }));

      const ready = db.getNextReady(10);
      expect(ready.length).toBe(1);
      expect(ready[0].name).toBe('now-job');
    });

    it('filters unmet dependencies', () => {
      const dep = makeJob({ status: 'queued', name: 'dependency' });
      db.insert(dep);
      const dependent = makeJob({ depends_on: dep.id, name: 'dependent' });
      db.insert(dependent);

      const ready = db.getNextReady(10);
      // dep is ready, dependent is not (dep not completed)
      expect(ready.map(j => j.name)).toContain('dependency');
      expect(ready.map(j => j.name)).not.toContain('dependent');
    });

    it('respects limit parameter', () => {
      for (let i = 0; i < 5; i++) db.insert(makeJob());
      const ready = db.getNextReady(2);
      expect(ready.length).toBe(2);
    });

    it('ignores non-queued statuses', () => {
      db.insert(makeJob({ status: 'running' }));
      db.insert(makeJob({ status: 'completed' }));
      db.insert(makeJob({ status: 'failed' }));
      db.insert(makeJob({ status: 'queued', name: 'queued-one' }));

      const ready = db.getNextReady(10);
      expect(ready.length).toBe(1);
      expect(ready[0].name).toBe('queued-one');
    });
  });

  // ─── areDependenciesMet ────────────────────────────────

  describe('areDependenciesMet', () => {
    it('returns true for empty depends_on', () => {
      const job = makeJob({ depends_on: '' });
      db.insert(job);
      expect(db.areDependenciesMet(job)).toBe(true);
    });

    it('returns true when all dependencies completed', () => {
      const dep1 = makeJob({ status: 'completed' });
      const dep2 = makeJob({ status: 'completed' });
      db.insert(dep1);
      db.insert(dep2);
      const job = makeJob({ depends_on: `${dep1.id},${dep2.id}` });
      db.insert(job);
      expect(db.areDependenciesMet(job)).toBe(true);
    });

    it('returns false when any dependency is incomplete', () => {
      const dep1 = makeJob({ status: 'completed' });
      const dep2 = makeJob({ status: 'running' });
      db.insert(dep1);
      db.insert(dep2);
      const job = makeJob({ depends_on: `${dep1.id},${dep2.id}` });
      db.insert(job);
      expect(db.areDependenciesMet(job)).toBe(false);
    });
  });

  // ─── checkDependencies ─────────────────────────────────

  describe('checkDependencies', () => {
    it('returns ready:true for empty depends_on', () => {
      const job = makeJob({ depends_on: '' });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(true);
      expect(result.stuck).toBe(false);
    });

    it('returns ready:true when all deps completed', () => {
      const dep = makeJob({ status: 'completed' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(true);
      expect(result.stuck).toBe(false);
    });

    it('returns stuck:true for failed dependency', () => {
      const dep = makeJob({ status: 'failed' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(false);
      expect(result.stuck).toBe(true);
      expect(result.reason).toContain('failed');
    });

    it('returns stuck:true for cancelled dependency', () => {
      const dep = makeJob({ status: 'cancelled' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(false);
      expect(result.stuck).toBe(true);
      expect(result.reason).toContain('cancelled');
    });

    it('returns stuck:true for nonexistent dependency', () => {
      const job = makeJob({ depends_on: 'nonexistent-id' });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(false);
      expect(result.stuck).toBe(true);
      expect(result.reason).toContain('does not exist');
    });

    it('returns ready:false, stuck:false for running dependency', () => {
      const dep = makeJob({ status: 'running' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id });
      db.insert(job);
      const result = db.checkDependencies(job);
      expect(result.ready).toBe(false);
      expect(result.stuck).toBe(false);
    });
  });

  // ─── failStuckJobs ───────────────────────────────────

  describe('failStuckJobs', () => {
    it('auto-fails jobs with failed dependencies', () => {
      const dep = makeJob({ status: 'failed' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id, status: 'queued' });
      db.insert(job);

      const failed = db.failStuckJobs();
      expect(failed.length).toBe(1);
      expect(failed[0].id).toBe(job.id);
      expect(failed[0].status).toBe('failed');
      expect(failed[0].error).toContain('Unresolvable dependency');
    });

    it('auto-fails jobs with nonexistent dependencies', () => {
      const job = makeJob({ depends_on: 'does-not-exist', status: 'queued' });
      db.insert(job);

      const failed = db.failStuckJobs();
      expect(failed.length).toBe(1);
      expect(failed[0].status).toBe('failed');
    });

    it('does not fail jobs with pending dependencies', () => {
      const dep = makeJob({ status: 'running' });
      db.insert(dep);
      const job = makeJob({ depends_on: dep.id, status: 'queued' });
      db.insert(job);

      const failed = db.failStuckJobs();
      expect(failed.length).toBe(0);
      expect(db.getById(job.id)!.status).toBe('queued');
    });
  });

  // ─── getRunning ────────────────────────────────────────

  describe('getRunning', () => {
    it('returns running, retrying, and diagnosing jobs', () => {
      db.insert(makeJob({ status: 'running' }));
      db.insert(makeJob({ status: 'retrying' }));
      db.insert(makeJob({ status: 'diagnosing' }));
      db.insert(makeJob({ status: 'queued' }));
      db.insert(makeJob({ status: 'completed' }));

      const running = db.getRunning();
      expect(running.length).toBe(3);
      const statuses = running.map(j => j.status);
      expect(statuses).toContain('running');
      expect(statuses).toContain('retrying');
      expect(statuses).toContain('diagnosing');
    });
  });

  // ─── query ─────────────────────────────────────────────

  describe('query', () => {
    it('filters by status', () => {
      db.insert(makeJob({ status: 'queued' }));
      db.insert(makeJob({ status: 'completed' }));
      const results = db.query({ status: 'completed' });
      expect(results.length).toBe(1);
      expect(results[0].status).toBe('completed');
    });

    it('filters by client', () => {
      db.insert(makeJob({ client: 'acme' }));
      db.insert(makeJob({ client: 'other' }));
      const results = db.query({ client: 'acme' });
      expect(results.length).toBe(1);
      expect(results[0].client).toBe('acme');
    });

    it('filters by project', () => {
      db.insert(makeJob({ project: 'proj-a' }));
      db.insert(makeJob({ project: 'proj-b' }));
      const results = db.query({ project: 'proj-a' });
      expect(results.length).toBe(1);
    });

    it('respects limit and offset', () => {
      for (let i = 0; i < 5; i++) db.insert(makeJob());
      expect(db.query({ limit: 2 }).length).toBe(2);
      expect(db.query({ limit: 2, offset: 3 }).length).toBe(2);
    });

    it('orders by created_at DESC', () => {
      const j1 = makeJob({ created_at: '2025-01-01T00:00:00Z' });
      const j2 = makeJob({ created_at: '2025-06-01T00:00:00Z' });
      db.insert(j1);
      db.insert(j2);
      const results = db.query();
      expect(results[0].created_at).toBe('2025-06-01T00:00:00Z');
    });
  });

  // ─── getStats ──────────────────────────────────────────

  describe('getStats', () => {
    it('returns correct counts', () => {
      db.insert(makeJob({ status: 'queued' }));
      db.insert(makeJob({ status: 'queued' }));
      db.insert(makeJob({ status: 'completed', cost_usd: 1.5, tokens_in: 100, tokens_out: 50 }));
      db.insert(makeJob({ status: 'failed' }));

      const stats = db.getStats();
      expect(stats.total_jobs).toBe(4);
      expect(stats.queued).toBe(2);
      expect(stats.completed).toBe(1);
      expect(stats.failed).toBe(1);
      expect(stats.total_cost_usd).toBe(1.5);
      expect(stats.total_tokens).toBe(150);
    });
  });

  // ─── logEvent / getJobLog ──────────────────────────────

  describe('logEvent / getJobLog', () => {
    it('records and retrieves events in order', () => {
      const job = makeJob();
      db.insert(job);
      db.logEvent(job.id, 'started', 'Running...');
      db.logEvent(job.id, 'completed', 'Done');

      const log = db.getJobLog(job.id);
      // First entry is 'created' from insert
      expect(log.length).toBe(3);
      expect(log[0].event).toBe('created');
      expect(log[1].event).toBe('started');
      expect(log[2].event).toBe('completed');
      expect(log[2].detail).toBe('Done');
    });
  });

  // ─── getDistinct ───────────────────────────────────────

  describe('getDistinct', () => {
    it('returns unique non-empty values', () => {
      db.insert(makeJob({ client: 'acme' }));
      db.insert(makeJob({ client: 'acme' }));
      db.insert(makeJob({ client: 'beta' }));
      db.insert(makeJob({ client: '' }));

      const clients = db.getDistinct('client');
      expect(clients).toEqual(['acme', 'beta']);
    });
  });

  // ─── Job output field ──────────────────────────────────

  describe('job output field', () => {
    it('round-trips output field', () => {
      const job = makeJob({ output: 'full output content here' });
      db.insert(job);
      const found = db.getById(job.id)!;
      expect(found.output).toBe('full output content here');
    });

    it('updates output via update()', () => {
      const job = makeJob();
      db.insert(job);
      db.update(job.id, { output: 'updated output' } as any);
      const found = db.getById(job.id)!;
      expect(found.output).toBe('updated output');
    });
  });

  // ─── Plan CRUD ────────────────────────────────────────

  describe('Plan CRUD', () => {
    function makePlan(overrides: Partial<Plan> = {}): Plan {
      return {
        id: uuid(),
        name: 'test-plan',
        description: 'A test plan',
        status: 'draft',
        created_at: new Date().toISOString(),
        approved_at: null,
        started_at: null,
        completed_at: null,
        client: 'test-client',
        project: 'test-project',
        runtime: 'shell',
        runtime_config: {},
        max_phase_retries: 2,
        continue_on_phase_failure: false,
        total_cost_usd: 0,
        total_tokens_in: 0,
        total_tokens_out: 0,
        spec_version: SPEC_VERSION,
        ...overrides,
      };
    }

    it('insert and get plan', () => {
      const plan = makePlan();
      db.insertPlan(plan);
      const found = db.getPlanById(plan.id);
      expect(found).not.toBeNull();
      expect(found!.name).toBe('test-plan');
      expect(found!.status).toBe('draft');
      expect(found!.runtime).toBe('shell');
    });

    it('update plan', () => {
      const plan = makePlan();
      db.insertPlan(plan);
      const updated = db.updatePlan(plan.id, { status: 'running', started_at: '2025-01-01T00:00:00Z' });
      expect(updated!.status).toBe('running');
      expect(updated!.started_at).toBe('2025-01-01T00:00:00Z');
    });

    it('updatePlan returns null for missing', () => {
      expect(db.updatePlan('nonexistent', { status: 'running' })).toBeNull();
    });

    it('queryPlans with filters', () => {
      db.insertPlan(makePlan({ status: 'draft', client: 'acme' }));
      db.insertPlan(makePlan({ status: 'running', client: 'beta' }));
      db.insertPlan(makePlan({ status: 'draft', client: 'beta' }));

      expect(db.queryPlans({ status: 'draft' }).length).toBe(2);
      expect(db.queryPlans({ client: 'beta' }).length).toBe(2);
      expect(db.queryPlans({ status: 'draft', client: 'beta' }).length).toBe(1);
    });

    it('round-trips runtime_config and continue_on_phase_failure', () => {
      const plan = makePlan({ runtime_config: { timeout: 120 }, continue_on_phase_failure: true });
      db.insertPlan(plan);
      const found = db.getPlanById(plan.id)!;
      expect(found.runtime_config).toEqual({ timeout: 120 });
      expect(found.continue_on_phase_failure).toBe(true);
    });
  });

  // ─── Phase CRUD ───────────────────────────────────────

  describe('Phase CRUD', () => {
    function makePhase(overrides: Partial<Phase> = {}): Phase {
      return {
        id: uuid(),
        plan_id: 'plan-1',
        name: 'test-phase',
        description: '',
        order_index: 0,
        status: 'pending',
        created_at: new Date().toISOString(),
        started_at: null,
        completed_at: null,
        retry_count: 0,
        max_retries: 2,
        review_prompt: '',
        review_result: '',
        continue_on_task_failure: false,
        ...overrides,
      };
    }

    it('insert and get phase', () => {
      const phase = makePhase();
      db.insertPhase(phase);
      const found = db.getPhaseById(phase.id);
      expect(found).not.toBeNull();
      expect(found!.name).toBe('test-phase');
    });

    it('update phase', () => {
      const phase = makePhase();
      db.insertPhase(phase);
      const updated = db.updatePhase(phase.id, { status: 'running' });
      expect(updated!.status).toBe('running');
    });

    it('getPhasesByPlan orders by order_index', () => {
      db.insertPhase(makePhase({ plan_id: 'p1', order_index: 2, name: 'second' }));
      db.insertPhase(makePhase({ plan_id: 'p1', order_index: 0, name: 'first' }));
      db.insertPhase(makePhase({ plan_id: 'p1', order_index: 1, name: 'middle' }));

      const phases = db.getPhasesByPlan('p1');
      expect(phases.map(p => p.name)).toEqual(['first', 'middle', 'second']);
    });
  });

  // ─── Task CRUD ────────────────────────────────────────

  describe('Task CRUD', () => {
    function makeTask(overrides: Partial<PlanTask> = {}): PlanTask {
      return {
        id: uuid(),
        phase_id: 'phase-1',
        plan_id: 'plan-1',
        job_id: '',
        name: 'test-task',
        prompt: 'echo test',
        order_index: 0,
        depends_on_tasks: '',
        status: 'pending',
        task_type: 'execute',
        runtime: '',
        runtime_config: {},
        created_at: new Date().toISOString(),
        ...overrides,
      };
    }

    it('insert and get task', () => {
      const task = makeTask();
      db.insertTask(task);
      const tasks = db.getTasksByPhase('phase-1');
      expect(tasks.length).toBe(1);
      expect(tasks[0].name).toBe('test-task');
    });

    it('update task', () => {
      const task = makeTask();
      db.insertTask(task);
      const updated = db.updateTask(task.id, { status: 'running', job_id: 'job-123' });
      expect(updated!.status).toBe('running');
      expect(updated!.job_id).toBe('job-123');
    });

    it('getTasksByPlan returns all tasks for a plan', () => {
      db.insertTask(makeTask({ plan_id: 'p1', phase_id: 'ph1' }));
      db.insertTask(makeTask({ plan_id: 'p1', phase_id: 'ph2' }));
      db.insertTask(makeTask({ plan_id: 'p2', phase_id: 'ph3' }));

      expect(db.getTasksByPlan('p1').length).toBe(2);
      expect(db.getTasksByPlan('p2').length).toBe(1);
    });

    it('round-trips runtime_config', () => {
      const task = makeTask({ runtime_config: { timeout: 60 } });
      db.insertTask(task);
      const found = db.getTasksByPhase(task.phase_id)[0];
      expect(found.runtime_config).toEqual({ timeout: 60 });
    });
  });

  // ─── Plan Log ─────────────────────────────────────────

  describe('Plan Log', () => {
    it('logs and retrieves plan events', () => {
      const event: ProgressEvent = {
        plan_id: 'plan-1',
        phase_id: 'phase-1',
        event: 'phase_started',
        message: 'Phase 1 started',
        timestamp: new Date().toISOString(),
        metadata: { foo: 'bar' },
      };
      db.logPlanEvent(event);

      const log = db.getPlanLog('plan-1');
      expect(log.length).toBe(1);
      expect(log[0].event).toBe('phase_started');
      expect(log[0].message).toBe('Phase 1 started');
      expect(log[0].metadata).toEqual({ foo: 'bar' });
    });
  });

  // ─── Purge ────────────────────────────────────────────

  describe('purgeJobs', () => {
    it('purges by status', () => {
      db.insert(makeJob({ status: 'completed' }));
      db.insert(makeJob({ status: 'completed' }));
      db.insert(makeJob({ status: 'queued' }));

      const count = db.purgeJobs({ status: 'completed' });
      expect(count).toBe(2);
      expect(db.query().length).toBe(1);
    });

    it('purges by before date', () => {
      db.insert(makeJob({ created_at: '2024-01-01T00:00:00Z' }));
      db.insert(makeJob({ created_at: '2025-06-01T00:00:00Z' }));

      const count = db.purgeJobs({ before: '2025-01-01T00:00:00Z' });
      expect(count).toBe(1);
    });

    it('returns 0 with no filters', () => {
      db.insert(makeJob());
      expect(db.purgeJobs()).toBe(0);
    });
  });

  // ─── getNextReady parallelism ─────────────────────────

  describe('getNextReady parallelism', () => {
    it('returns multiple independent ready jobs', () => {
      // Create two independent queued jobs
      db.insert(makeJob({ name: 'job-a' }));
      db.insert(makeJob({ name: 'job-b' }));

      const ready = db.getNextReady(2);
      expect(ready.length).toBe(2);
    });

    it('returns independent jobs even when some have unmet deps', () => {
      const dep = makeJob({ status: 'running', name: 'dep' });
      db.insert(dep);
      db.insert(makeJob({ depends_on: dep.id, name: 'dependent' }));
      db.insert(makeJob({ name: 'independent' }));

      const ready = db.getNextReady(2);
      expect(ready.length).toBe(1);
      expect(ready[0].name).toBe('independent');
    });
  });

  // ─── v0.2.2: New task columns ──────────────────────────

  describe('v0.2.2 task columns', () => {
    function makeTask(overrides: Partial<PlanTask> = {}): PlanTask {
      return {
        id: uuid(),
        phase_id: 'phase-1',
        plan_id: 'plan-1',
        job_id: '',
        name: 'test-task',
        prompt: 'echo test',
        order_index: 0,
        depends_on_tasks: '',
        status: 'pending',
        task_type: 'execute',
        runtime: '',
        runtime_config: {},
        created_at: new Date().toISOString(),
        started_at: null,
        completed_at: null,
        summary: '',
        ...overrides,
      };
    }

    it('round-trips started_at, completed_at, summary', () => {
      const task = makeTask({
        started_at: '2025-06-01T00:00:00Z',
        completed_at: '2025-06-01T01:00:00Z',
        summary: 'Task completed successfully',
      });
      db.insertTask(task);
      const found = db.getTaskById(task.id)!;
      expect(found.started_at).toBe('2025-06-01T00:00:00Z');
      expect(found.completed_at).toBe('2025-06-01T01:00:00Z');
      expect(found.summary).toBe('Task completed successfully');
    });

    it('updates new columns via updateTask', () => {
      const task = makeTask();
      db.insertTask(task);
      db.updateTask(task.id, {
        started_at: '2025-06-01T00:00:00Z',
        completed_at: '2025-06-01T01:00:00Z',
        summary: 'Updated summary',
      } as any);
      const found = db.getTaskById(task.id)!;
      expect(found.started_at).toBe('2025-06-01T00:00:00Z');
      expect(found.summary).toBe('Updated summary');
    });
  });

  // ─── v0.2.2: postcomp_report on plans ────────────────

  describe('v0.2.2 postcomp_report', () => {
    it('round-trips postcomp_report on plans', () => {
      const plan = {
        id: uuid(),
        name: 'report-test',
        description: '',
        status: 'draft' as const,
        created_at: new Date().toISOString(),
        approved_at: null,
        started_at: null,
        completed_at: null,
        client: '',
        project: '',
        runtime: 'shell' as const,
        runtime_config: {},
        max_phase_retries: 2,
        continue_on_phase_failure: false,
        total_cost_usd: 0,
        total_tokens_in: 0,
        total_tokens_out: 0,
        spec_version: SPEC_VERSION,
        postcomp_report: '{"summary":"test report"}',
      };
      db.insertPlan(plan);
      const found = db.getPlanById(plan.id)!;
      expect(found.postcomp_report).toBe('{"summary":"test report"}');
    });
  });

  // ─── close ─────────────────────────────────────────────

  describe('close', () => {
    it('persists data after close and reopen', async () => {
      const job = makeJob({ name: 'persist-test' });
      db.insert(job);
      db.close();

      const config = createTestConfig({ data_dir: dataDir });
      const db2 = new OverClawckDB(config);
      await db2.ensureReady();
      const found = db2.getById(job.id);
      expect(found).not.toBeNull();
      expect(found!.name).toBe('persist-test');
      db2.close();
    });
  });
});
