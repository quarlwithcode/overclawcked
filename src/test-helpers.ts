import os from 'os';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { OverClawckConfig, DEFAULT_CONFIG, QueueJobInput, PlanInput, PhaseInput } from './core/types';

export function createTestConfig(overrides: Partial<OverClawckConfig> = {}): OverClawckConfig {
  const data_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overclawck-test-'));
  return { ...DEFAULT_CONFIG, data_dir, ...overrides };
}

export function createTestJob(overrides: Partial<QueueJobInput> = {}): QueueJobInput {
  return {
    name: `test-job-${randomUUID().substring(0, 8)}`,
    prompt: 'echo "hello world"',
    priority: 'medium',
    runtime: 'shell',
    ...overrides,
  };
}

export function cleanupDir(dirPath: string): void {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

export function createTestPlan(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    name: `test-plan-${randomUUID().substring(0, 8)}`,
    description: 'Test plan',
    phases: [
      createTestPhase({ name: 'Phase 1' }),
      createTestPhase({ name: 'Phase 2' }),
    ],
    runtime: 'shell',
    ...overrides,
  };
}

export function createTestPhase(overrides: Partial<PhaseInput> = {}): PhaseInput {
  return {
    name: `test-phase-${randomUUID().substring(0, 8)}`,
    tasks: [
      { name: 'Task 1', prompt: 'echo "task 1"' },
      { name: 'Task 2', prompt: 'echo "task 2"' },
    ],
    ...overrides,
  };
}
