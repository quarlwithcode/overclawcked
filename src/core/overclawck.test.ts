import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OverClawck } from './overclawck';
import { createTestConfig, createTestJob, cleanupDir } from '../test-helpers';
import { EventEmitter } from 'events';
import { Readable } from 'stream';

// Mock child_process.spawn
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

import { spawn } from 'child_process';
const mockSpawn = vi.mocked(spawn);

function createMockProcess(exitCode = 0, stdout = '', stderr = '') {
  const proc = new EventEmitter() as any;
  proc.stdout = new Readable({
    read() {
      if (stdout) { this.push(stdout); stdout = ''; }
      else this.push(null);
    },
  });
  proc.stderr = new Readable({
    read() {
      if (stderr) { this.push(stderr); stderr = ''; }
      else this.push(null);
    },
  });
  proc.kill = vi.fn();
  proc.stdin = { end: vi.fn() };
  // Auto-emit close after a tick
  setTimeout(() => proc.emit('close', exitCode), 10);
  return proc;
}

describe('OverClawck', () => {
  let engine: OverClawck;
  let dataDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const config = createTestConfig({ poll_interval: 60, max_concurrent: 2 });
    dataDir = config.data_dir;
    engine = new OverClawck(config);
    await engine.ready();
  });

  afterEach(() => {
    try { engine.close(); } catch {}
    cleanupDir(dataDir);
  });

  // ─── queue ─────────────────────────────────────────────

  describe('queue', () => {
    it('creates a job with defaults', () => {
      const job = engine.queue(createTestJob());
      expect(job.id).toBeDefined();
      expect(job.status).toBe('queued');
      expect(job.priority).toBe('medium');
      expect(job.runtime).toBe('shell');
    });

    it('sets status to scheduled when scheduled_at is provided', () => {
      const future = new Date(Date.now() + 3600000).toISOString();
      const job = engine.queue(createTestJob({ scheduled_at: future }));
      expect(job.status).toBe('scheduled');
      expect(job.scheduled_at).toBe(future);
    });

    it('applies config defaults for client/project', async () => {
      const config = createTestConfig({ default_client: 'acme', default_project: 'proj' });
      const eng = new OverClawck(config);
      await eng.ready();
      const job = eng.queue(createTestJob());
      expect(job.client).toBe('acme');
      expect(job.project).toBe('proj');
      eng.close();
      cleanupDir(config.data_dir);
    });

    it('joins depends_on array', () => {
      const job = engine.queue(createTestJob({ depends_on: ['id-1', 'id-2'] }));
      expect(job.depends_on).toBe('id-1,id-2');
    });

    it('stores cron expression', () => {
      const job = engine.queue(createTestJob({ cron: 'every:30m' }));
      expect(job.cron).toBe('every:30m');
    });
  });

  // ─── complete ──────────────────────────────────────────

  describe('complete', () => {
    it('updates job fields and logs event', () => {
      // Stub fetch for notify
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
      const job = engine.queue(createTestJob());
      const completed = engine.complete({ id: job.id, result: 'done', cost_usd: 0.5 });
      expect(completed!.status).toBe('completed');
      expect(completed!.result).toBe('done');
      expect(completed!.completed_at).toBeDefined();
      vi.unstubAllGlobals();
    });

    it('returns null for missing job', () => {
      expect(engine.complete({ id: 'nonexistent' })).toBeNull();
    });
  });

  // ─── pause/resume/cancel ──────────────────────────────

  describe('pause/resume/cancel', () => {
    it('pause sets status to paused', () => {
      const job = engine.queue(createTestJob());
      const paused = engine.pause(job.id);
      expect(paused!.status).toBe('paused');
    });

    it('resume sets status to queued', () => {
      const job = engine.queue(createTestJob());
      engine.pause(job.id);
      const resumed = engine.resume(job.id);
      expect(resumed!.status).toBe('queued');
    });

    it('cancel sets status to cancelled with completed_at', () => {
      const job = engine.queue(createTestJob());
      const cancelled = engine.cancel(job.id);
      expect(cancelled!.status).toBe('cancelled');
      expect(cancelled!.completed_at).toBeDefined();
    });

    it('returns null for missing id', () => {
      expect(engine.pause('missing')).toBeNull();
      expect(engine.resume('missing')).toBeNull();
      expect(engine.cancel('missing')).toBeNull();
    });
  });

  // ─── get/running/stats/query ──────────────────────────

  describe('delegation methods', () => {
    it('get returns job by id', () => {
      const job = engine.queue(createTestJob());
      expect(engine.get(job.id)!.id).toBe(job.id);
    });

    it('running returns running jobs', () => {
      expect(engine.running()).toEqual([]);
    });

    it('stats returns QueueStats shape', () => {
      const stats = engine.stats();
      expect(stats).toHaveProperty('total_jobs');
      expect(stats).toHaveProperty('queued');
      expect(stats).toHaveProperty('completed');
    });

    it('query works with filters', () => {
      engine.queue(createTestJob({ client: 'acme' }));
      engine.queue(createTestJob({ client: 'beta' }));
      const results = engine.query({ client: 'acme' });
      expect(results.length).toBe(1);
    });
  });

  // ─── start/stop ────────────────────────────────────────

  describe('start/stop', () => {
    it('toggles isRunning', () => {
      expect(engine.isRunning).toBe(false);
      engine.start();
      expect(engine.isRunning).toBe(true);
      engine.stop();
      expect(engine.isRunning).toBe(false);
    });

    it('start is idempotent', () => {
      engine.start();
      engine.start(); // should not throw
      expect(engine.isRunning).toBe(true);
      engine.stop();
    });

    it('stop is idempotent', () => {
      engine.stop();
      engine.stop(); // should not throw
      expect(engine.isRunning).toBe(false);
    });
  });

  // ─── tick + dispatch ──────────────────────────────────

  describe('tick + dispatch', () => {
    it('picks up a queued job and dispatches it', async () => {
      const proc = createMockProcess(0, 'output');
      mockSpawn.mockReturnValue(proc as any);

      engine.queue(createTestJob({ runtime: 'shell', prompt: 'echo hi' }));

      // Call tick directly (private method accessed for testing)
      await (engine as any).tick();

      // Wait for async dispatch
      await new Promise(r => setTimeout(r, 50));

      expect(mockSpawn).toHaveBeenCalled();
    });
  });

  // ─── cron ──────────────────────────────────────────────

  describe('cron scheduling', () => {
    it('every:30m schedules next job after completion', async () => {
      const proc = createMockProcess(0, 'done');
      mockSpawn.mockReturnValue(proc as any);

      engine.queue(createTestJob({ cron: 'every:30m', runtime: 'shell' }));

      await (engine as any).tick();
      await new Promise(r => setTimeout(r, 50));

      // Original job + cron-scheduled next job
      const allJobs = engine.query();
      expect(allJobs.length).toBe(2);
      const scheduled = allJobs.find(j => j.status === 'scheduled');
      expect(scheduled).toBeDefined();
      expect(scheduled!.cron).toBe('every:30m');
    });

    it('no cron means no next job', async () => {
      const proc = createMockProcess(0, 'done');
      mockSpawn.mockReturnValue(proc as any);

      engine.queue(createTestJob({ runtime: 'shell' }));

      await (engine as any).tick();
      await new Promise(r => setTimeout(r, 50));

      const allJobs = engine.query();
      expect(allJobs.length).toBe(1);
    });
  });

  // ─── dependency validation on queue ──────────────────

  describe('dependency validation', () => {
    it('warns on nonexistent dependency IDs', () => {
      const logSpy = vi.spyOn(console, 'log');
      engine.queue(createTestJob({ depends_on: ['nonexistent-id'] }));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('does not exist'));
      logSpy.mockRestore();
    });

    it('warns when dependency is already failed', () => {
      const logSpy = vi.spyOn(console, 'log');
      const dep = engine.queue(createTestJob());
      engine.complete({ id: dep.id, status: 'failed', error: 'boom' });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
      engine.queue(createTestJob({ depends_on: [dep.id] }));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('already failed'));
      logSpy.mockRestore();
      vi.unstubAllGlobals();
    });
  });

  // ─── stuck job cleanup in tick ───────────────────────

  describe('stuck job cleanup', () => {
    it('auto-fails jobs with unresolvable deps on tick', async () => {
      const dep = engine.queue(createTestJob());
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
      engine.complete({ id: dep.id, status: 'failed', error: 'boom' });

      const dependent = engine.queue(createTestJob({ depends_on: [dep.id] }));

      await (engine as any).tick();

      const updated = engine.get(dependent.id)!;
      expect(updated.status).toBe('failed');
      expect(updated.error).toContain('Unresolvable dependency');
      vi.unstubAllGlobals();
    });
  });

  // ─── workspace config ───────────────────────────────

  describe('workspace config', () => {
    it('propagates workspace as cwd to dispatched job', async () => {
      const proc = createMockProcess(0, 'done');
      mockSpawn.mockReturnValue(proc as any);

      const config = createTestConfig({ workspace: '/tmp/test-workspace', poll_interval: 60 });
      const eng = new OverClawck(config);
      await eng.ready();

      eng.queue(createTestJob({ runtime: 'shell' }));
      await (eng as any).tick();
      await new Promise(r => setTimeout(r, 50));

      expect(mockSpawn).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ cwd: '/tmp/test-workspace' }),
      );

      eng.close();
      cleanupDir(config.data_dir);
    });
  });

  // ─── configurable retry delay ───────────────────────

  describe('configurable retry delay', () => {
    it('uses config retry_base_delay', async () => {
      const config = createTestConfig({ retry_base_delay: 10000 });
      const eng = new OverClawck(config) as any;
      await eng.ready();
      const job = { runtime_config: {}, runtime: 'shell' };
      expect(eng.getRetryBaseDelay(job)).toBe(10000);
      eng.close();
      cleanupDir(config.data_dir);
    });

    it('uses runtime-specific retry_base_delay over global', async () => {
      const config = createTestConfig({
        retry_base_delay: 5000,
        runtimes: {
          openclaw: { command: 'openclaw', args: ['run'], env: {}, timeout: 600, retry_base_delay: 15000 },
        },
      });
      const eng = new OverClawck(config) as any;
      await eng.ready();
      const job = { runtime_config: {}, runtime: 'openclaw' };
      expect(eng.getRetryBaseDelay(job)).toBe(15000);
      eng.close();
      cleanupDir(config.data_dir);
    });

    it('uses job runtime_config retry_base_delay over all', async () => {
      const config = createTestConfig({ retry_base_delay: 5000 });
      const eng = new OverClawck(config) as any;
      await eng.ready();
      const job = { runtime_config: { retry_base_delay: 20000 }, runtime: 'shell' };
      expect(eng.getRetryBaseDelay(job)).toBe(20000);
      eng.close();
      cleanupDir(config.data_dir);
    });
  });

  // ─── cwd in queue input ─────────────────────────────

  describe('cwd in queue input', () => {
    it('passes cwd from QueueJobInput into runtime_config', () => {
      const job = engine.queue(createTestJob({ cwd: '/tmp/my-dir' }));
      expect(job.runtime_config.cwd).toBe('/tmp/my-dir');
    });
  });

  // ─── notifications ────────────────────────────────────

  describe('notifications', () => {
    it('calls webhook on completion', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', mockFetch);

      const config = createTestConfig({
        notifications: { webhooks: ['http://hook.test/notify'], notify_on: ['completed', 'failed'] },
      });
      const eng = new OverClawck(config);
      await eng.ready();

      const proc = createMockProcess(0, 'result');
      mockSpawn.mockReturnValue(proc as any);

      eng.queue(createTestJob({ runtime: 'shell' }));
      await (eng as any).tick();
      await new Promise(r => setTimeout(r, 50));

      expect(mockFetch).toHaveBeenCalledWith(
        'http://hook.test/notify',
        expect.objectContaining({ method: 'POST' }),
      );

      eng.close();
      cleanupDir(config.data_dir);
      vi.unstubAllGlobals();
    });

    it('calls channel_notify_url', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', mockFetch);

      const config = createTestConfig({
        channel_notify_url: 'http://channel.test/notify',
        notifications: { webhooks: [], notify_on: ['completed', 'failed'] },
      });
      const eng = new OverClawck(config);
      await eng.ready();

      const proc = createMockProcess(0, 'result');
      mockSpawn.mockReturnValue(proc as any);

      eng.queue(createTestJob({ runtime: 'shell' }));
      await (eng as any).tick();
      await new Promise(r => setTimeout(r, 50));

      expect(mockFetch).toHaveBeenCalledWith(
        'http://channel.test/notify',
        expect.objectContaining({ method: 'POST' }),
      );

      eng.close();
      cleanupDir(config.data_dir);
      vi.unstubAllGlobals();
    });

    it('respects notify_on filter', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', mockFetch);

      const config = createTestConfig({
        notifications: { webhooks: ['http://hook.test/notify'], notify_on: ['failed'] }, // only failed
      });
      const eng = new OverClawck(config);
      await eng.ready();

      const proc = createMockProcess(0, 'result');
      mockSpawn.mockReturnValue(proc as any);

      eng.queue(createTestJob({ runtime: 'shell' }));
      await (eng as any).tick();
      await new Promise(r => setTimeout(r, 50));

      // Should NOT have called webhook since job completed (not failed)
      expect(mockFetch).not.toHaveBeenCalledWith(
        'http://hook.test/notify',
        expect.any(Object),
      );

      eng.close();
      cleanupDir(config.data_dir);
      vi.unstubAllGlobals();
    });

    it('handles webhook failures silently', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error('network error'));
      vi.stubGlobal('fetch', mockFetch);

      const config = createTestConfig({
        notifications: { webhooks: ['http://hook.test/notify'], notify_on: ['completed', 'failed'] },
      });
      const eng = new OverClawck(config);
      await eng.ready();

      const proc = createMockProcess(0, 'result');
      mockSpawn.mockReturnValue(proc as any);

      eng.queue(createTestJob({ runtime: 'shell' }));
      // Should not throw
      await (eng as any).tick();
      await new Promise(r => setTimeout(r, 50));

      eng.close();
      cleanupDir(config.data_dir);
      vi.unstubAllGlobals();
    });
  });
});
