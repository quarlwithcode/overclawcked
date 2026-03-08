import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ProgressStreamer } from './progress';
import { OverClawckDB } from './database';
import { Plan, Phase, PlanTask, Job, SPEC_VERSION } from './types';
import { createTestConfig, cleanupDir } from '../test-helpers';

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'plan-1',
    name: 'Test Plan',
    description: '',
    status: 'running',
    created_at: new Date().toISOString(),
    approved_at: null,
    started_at: null,
    completed_at: null,
    client: '',
    project: '',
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

function makePhase(overrides: Partial<Phase> = {}): Phase {
  return {
    id: 'phase-1',
    plan_id: 'plan-1',
    name: 'Test Phase',
    description: '',
    order_index: 0,
    status: 'running',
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

function makeTask(overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id: 'task-1',
    phase_id: 'phase-1',
    plan_id: 'plan-1',
    job_id: 'job-1',
    name: 'Test Task',
    prompt: 'echo test',
    order_index: 0,
    depends_on_tasks: '',
    status: 'completed',
    task_type: 'execute',
    runtime: '',
    runtime_config: {},
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    name: 'Test Job',
    prompt: 'echo test',
    priority: 'medium',
    runtime: 'shell',
    runtime_config: {},
    created_at: new Date().toISOString(),
    scheduled_at: null,
    started_at: null,
    completed_at: null,
    status: 'completed',
    result: 'done',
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
    cost_usd: 0.5,
    tokens_in: 100,
    tokens_out: 50,
    cron: null,
    spec_version: SPEC_VERSION,
    output: '',
    ...overrides,
  };
}

describe('ProgressStreamer', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs event to URL', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.planStarted(makePlan());

    expect(mockFetch).toHaveBeenCalledWith(
      'http://notify.test/events',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('logs to plan_log via DB', async () => {
    const config = createTestConfig();
    const db = new OverClawckDB(config);
    await db.ensureReady();

    const streamer = new ProgressStreamer('', db);
    const plan = makePlan();
    await streamer.planStarted(plan);

    const log = db.getPlanLog(plan.id);
    expect(log.length).toBe(1);
    expect(log[0].event).toBe('plan_started');

    db.close();
    cleanupDir(config.data_dir);
  });

  it('handles fetch failures silently', async () => {
    mockFetch.mockRejectedValue(new Error('network error'));
    const streamer = new ProgressStreamer('http://notify.test/events');

    // Should not throw
    await streamer.planStarted(makePlan());
  });

  it('does not POST when no URL configured', async () => {
    const streamer = new ProgressStreamer('');
    await streamer.planStarted(makePlan());
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('phaseStarted includes phase info', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.phaseStarted(makePlan(), makePhase({ name: 'Build' }));

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('phase_started');
    expect(body.message).toContain('Build');
  });

  it('taskCompleted includes task and job info', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.taskCompleted(makePlan(), makePhase(), makeTask({ name: 'Compile' }), makeJob());

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('task_completed');
    expect(body.message).toContain('Compile');
  });

  it('taskFailed includes error', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.taskFailed(makePlan(), makePhase(), makeTask(), makeJob({ error: 'boom' }));

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('task_failed');
    expect(body.message).toContain('boom');
  });

  it('planCompleted emits correct event', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.planCompleted(makePlan({ name: 'Deploy' }));

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('plan_completed');
    expect(body.message).toContain('Deploy');
  });

  it('jobStdoutChunk POSTs chunk to URL', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.jobStdoutChunk('job-1', 'Test Job', 'hello world\n');

    expect(mockFetch).toHaveBeenCalledWith(
      'http://notify.test/events',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('job_stdout');
    expect(body.job_id).toBe('job-1');
    expect(body.message).toBe('hello world\n');
    expect(body.metadata.job_name).toBe('Test Job');
    expect(body.metadata.chunk_size).toBe(12);
  });

  it('jobStdoutChunk does nothing when no URL configured', async () => {
    const streamer = new ProgressStreamer('');
    await streamer.jobStdoutChunk('job-1', 'Test Job', 'hello');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('planFailed emits correct event', async () => {
    const streamer = new ProgressStreamer('http://notify.test/events');
    await streamer.planFailed(makePlan(), 'phase 2 failed');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.event).toBe('plan_failed');
    expect(body.message).toContain('phase 2 failed');
  });
});
