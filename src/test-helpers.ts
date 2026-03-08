import os from 'os';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { OverClawckConfig, DEFAULT_CONFIG, QueueJobInput } from './core/types';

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
