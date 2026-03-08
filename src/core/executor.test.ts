import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RuntimeExecutor } from './executor';
import { Job, SPEC_VERSION } from './types';
import { createTestConfig } from '../test-helpers';
import { EventEmitter } from 'events';
import { Readable } from 'stream';

// Mock child_process.spawn
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

import { spawn } from 'child_process';
const mockSpawn = vi.mocked(spawn);

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'test-id',
    name: 'test',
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

function createMockProcess() {
  const proc = new EventEmitter() as any;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  proc.stdin = { end: vi.fn() };
  return proc;
}

describe('RuntimeExecutor', () => {
  let executor: RuntimeExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    executor = new RuntimeExecutor(createTestConfig({
      runtimes: {
        ...createTestConfig().runtimes,
        http: { command: '', args: [], env: {}, timeout: 60 },
      },
    }));
  });

  // ─── dispatch / unknown runtime ────────────────────────

  describe('dispatch', () => {
    it('returns error for unknown runtime', async () => {
      const job = makeJob({ runtime: 'unknown-runtime' as any });
      const result = await executor.execute(job);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Unknown runtime');
    });

    it('spawns correct command for shell runtime', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({ runtime: 'shell', prompt: 'ls -la' });
      const promise = executor.execute(job);

      proc.emit('close', 0);

      const result = await promise;
      expect(mockSpawn).toHaveBeenCalledWith(
        '/bin/bash',
        expect.arrayContaining(['-c', 'ls -la']),
        expect.any(Object),
      );
      expect(result.success).toBe(true);
    });

    it('spawns correct command for claude-code runtime', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({ runtime: 'claude-code', prompt: 'fix the bug' });
      const promise = executor.execute(job);

      proc.emit('close', 0);

      await promise;
      expect(mockSpawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['-p', 'fix the bug']),
        expect.any(Object),
      );
    });

    it('spawns correct command for openclaw runtime', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({ runtime: 'openclaw', prompt: 'do task' });
      const promise = executor.execute(job);

      proc.emit('close', 0);

      await promise;
      expect(mockSpawn).toHaveBeenCalledWith(
        'openclaw',
        expect.arrayContaining(['run', '--prompt', 'do task']),
        expect.any(Object),
      );
    });
  });

  // ─── Shell execution ──────────────────────────────────

  describe('shell execution', () => {
    it('reports success on exit code 0', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const promise = executor.execute(makeJob());
      proc.stdout.emit('data', Buffer.from('output data'));
      proc.emit('close', 0);

      const result = await promise;
      expect(result.success).toBe(true);
      expect(result.output).toBe('output data');
      expect(result.exit_code).toBe(0);
    });

    it('reports failure on non-zero exit code', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const promise = executor.execute(makeJob());
      proc.stderr.emit('data', Buffer.from('error msg'));
      proc.emit('close', 1);

      const result = await promise;
      expect(result.success).toBe(false);
      expect(result.exit_code).toBe(1);
      expect(result.error).toContain('error msg');
    });

    it('captures stdout and stderr', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const promise = executor.execute(makeJob());
      proc.stdout.emit('data', Buffer.from('out1'));
      proc.stdout.emit('data', Buffer.from('out2'));
      proc.stderr.emit('data', Buffer.from('err1'));
      proc.emit('close', 0);

      const result = await promise;
      expect(result.output).toBe('out1out2');
    });

    it('handles spawn errors', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const promise = executor.execute(makeJob());
      proc.emit('error', new Error('ENOENT'));

      const result = await promise;
      expect(result.success).toBe(false);
      expect(result.error).toContain('ENOENT');
    });
  });

  // ─── HTTP execution ───────────────────────────────────

  describe('HTTP execution', () => {
    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('POSTs with prompt and succeeds on 2xx', async () => {
      const mockFetch = vi.mocked(globalThis.fetch);
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve('response body'),
      } as any);

      const job = makeJob({ runtime: 'http', runtime_config: { url: 'http://example.com/api' } });
      const result = await executor.execute(job);

      expect(result.success).toBe(true);
      expect(result.output).toBe('response body');
      expect(mockFetch).toHaveBeenCalledWith(
        'http://example.com/api',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('fails on non-2xx response', async () => {
      const mockFetch = vi.mocked(globalThis.fetch);
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        text: () => Promise.resolve('server error'),
      } as any);

      const job = makeJob({ runtime: 'http', runtime_config: { url: 'http://example.com/api' } });
      const result = await executor.execute(job);

      expect(result.success).toBe(false);
      expect(result.error).toContain('500');
    });

    it('handles network errors', async () => {
      const mockFetch = vi.mocked(globalThis.fetch);
      mockFetch.mockRejectedValue(new Error('Network failure'));

      const job = makeJob({ runtime: 'http', runtime_config: { url: 'http://example.com/api' } });
      const result = await executor.execute(job);

      expect(result.success).toBe(false);
      expect(result.error).toContain('Network failure');
    });
  });

  // ─── OpenClaw session-id ────────────────────────────────

  describe('OpenClaw session-id', () => {
    it('includes --session-id when set in runtime_config', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({
        runtime: 'openclaw',
        prompt: 'do task',
        runtime_config: { session_id: 'my-session-123' },
      });
      const promise = executor.execute(job);
      proc.emit('close', 0);
      await promise;

      expect(mockSpawn).toHaveBeenCalledWith(
        'openclaw',
        expect.arrayContaining(['--session-id', 'my-session-123']),
        expect.any(Object),
      );
    });

    it('does not include --session-id when not set', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({ runtime: 'openclaw', prompt: 'do task' });
      const promise = executor.execute(job);
      proc.emit('close', 0);
      await promise;

      const args = mockSpawn.mock.calls[0][1] as string[];
      expect(args).not.toContain('--session-id');
    });
  });

  // ─── workspace/cwd propagation ─────────────────────────

  describe('cwd propagation', () => {
    it('passes cwd from runtime_config to spawn', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({
        runtime: 'shell',
        prompt: 'pwd',
        runtime_config: { cwd: '/tmp/workspace' },
      });
      const promise = executor.execute(job);
      proc.emit('close', 0);
      await promise;

      expect(mockSpawn).toHaveBeenCalledWith(
        '/bin/bash',
        expect.any(Array),
        expect.objectContaining({ cwd: '/tmp/workspace' }),
      );
    });
  });

  // ─── onStdoutChunk callback ─────────────────────────────

  describe('onStdoutChunk callback', () => {
    it('invokes callback on each stdout chunk', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const chunks: string[] = [];
      const job = makeJob({ runtime: 'shell', prompt: 'echo hi' });
      const promise = executor.execute(job, (chunk) => chunks.push(chunk));

      proc.stdout.emit('data', Buffer.from('hello '));
      proc.stdout.emit('data', Buffer.from('world'));
      proc.emit('close', 0);

      const result = await promise;
      expect(result.success).toBe(true);
      expect(result.output).toBe('hello world');
      expect(chunks).toEqual(['hello ', 'world']);
    });

    it('does not break if callback throws', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({ runtime: 'shell', prompt: 'echo hi' });
      const promise = executor.execute(job, () => { throw new Error('callback error'); });

      proc.stdout.emit('data', Buffer.from('data'));
      proc.emit('close', 0);

      const result = await promise;
      expect(result.success).toBe(true);
      expect(result.output).toBe('data');
    });

    it('passes --channel-notify-url to openclaw when configured', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as any);

      const job = makeJob({
        runtime: 'openclaw',
        prompt: 'do task',
        runtime_config: { channel_notify_url: 'http://notify.test/events' },
      });
      const promise = executor.execute(job);
      proc.emit('close', 0);
      await promise;

      const args = mockSpawn.mock.calls[0][1] as string[];
      expect(args).toContain('--channel-notify-url');
      expect(args).toContain('http://notify.test/events');
    });
  });

  // ─── buildDiagnosisPrompt ─────────────────────────────

  describe('buildDiagnosisPrompt', () => {
    it('includes original prompt, error, and instructions', () => {
      const job = makeJob({ prompt: 'original task' });
      const prompt = executor.buildDiagnosisPrompt(job, 'it broke');

      expect(prompt).toContain('original task');
      expect(prompt).toContain('it broke');
      expect(prompt).toContain('different approach');
    });

    it('truncates error to 2000 chars', () => {
      const job = makeJob({ prompt: 'original task' });
      const longError = 'x'.repeat(5000);
      const prompt = executor.buildDiagnosisPrompt(job, longError);

      // The prompt should contain at most 2000 'x' chars from the error
      const errorSection = prompt.split('LATEST ERROR:\n')[1].split('\n\nINSTRUCTIONS')[0];
      expect(errorSection.length).toBe(2000);
    });

    it('always uses the original prompt, not a compounded one', () => {
      const job = makeJob({ prompt: 'do the thing' });
      // Simulate what would happen if diagnosis prompt was fed back
      const diagPrompt = executor.buildDiagnosisPrompt(job, 'error 1');
      const diagJob = makeJob({ prompt: diagPrompt });

      // When building from the original job (not diagJob), prompt should be simple
      const secondDiag = executor.buildDiagnosisPrompt(job, 'error 2');
      expect(secondDiag).toContain('do the thing');
      expect(secondDiag).not.toContain('error 1');
    });
  });
});
