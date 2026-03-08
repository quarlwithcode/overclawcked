import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { OverClawckDB } from './database';
import { Job, SPEC_VERSION } from './types';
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
