/**
 * ⚡🦀 OverClawck — Runtime Executor
 * Dispatches jobs to different AI agent runtimes.
 */

import { spawn } from 'child_process';
import { Job, RuntimeType, RuntimeConfig, OverClawckConfig, DEFAULT_RUNTIME_CONFIGS } from './types';

export interface ExecutionResult {
  success: boolean;
  output: string;
  error: string;
  exit_code: number;
  duration_ms: number;
}

export class RuntimeExecutor {
  private config: OverClawckConfig;

  constructor(config: OverClawckConfig) {
    this.config = config;
  }

  /**
   * Execute a job using its configured runtime.
   * Returns the execution result.
   */
  async execute(job: Job, onStdoutChunk?: (chunk: string) => void): Promise<ExecutionResult> {
    const runtimeConfig = this.getRuntimeConfig(job.runtime);
    if (!runtimeConfig) {
      return {
        success: false,
        output: '',
        error: `Unknown runtime: ${job.runtime}. Available: ${Object.keys(this.config.runtimes || {}).join(', ')}`,
        exit_code: -1,
        duration_ms: 0,
      };
    }

    // Merge job-specific runtime_config with defaults
    const merged = { ...runtimeConfig, ...job.runtime_config, onStdoutChunk };

    switch (job.runtime) {
      case 'openclaw':
        return this.executeOpenClaw(job, merged);
      case 'claude-code':
        return this.executeClaudeCode(job, merged);
      case 'gemini-cli':
        return this.executeGeminiCLI(job, merged);
      case 'codex-cli':
        return this.executeCodexCLI(job, merged);
      case 'shell':
        return this.executeShell(job, merged);
      case 'http':
        return this.executeHTTP(job, merged);
      default:
        return this.executeGenericCLI(job, merged);
    }
  }

  // ─── Runtime Implementations ───────────────────────────

  private async executeOpenClaw(job: Job, config: any): Promise<ExecutionResult> {
    // OpenClaw: pipe the prompt to `openclaw run`
    const command = config.command || 'openclaw';
    const args = [...(config.args || ['run']), '--prompt', job.prompt];

    // Pass channel_notify_url so OpenClaw can push its own updates
    if (config.channel_notify_url) {
      args.push('--channel-notify-url', config.channel_notify_url);
    }

    // Add session-id if configured (enables session continuity)
    const sessionId = config.session_id || job.runtime_config.session_id;
    if (sessionId) {
      args.push('--session-id', sessionId);
    }

    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  private async executeClaudeCode(job: Job, config: any): Promise<ExecutionResult> {
    // Claude Code CLI: `claude -p "prompt"`
    const command = config.command || 'claude';
    const args = [...(config.args || ['-p']), job.prompt];
    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  private async executeGeminiCLI(job: Job, config: any): Promise<ExecutionResult> {
    const command = config.command || 'gemini';
    const args = [...(config.args || ['-p']), job.prompt];
    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  private async executeCodexCLI(job: Job, config: any): Promise<ExecutionResult> {
    const command = config.command || 'codex';
    const args = [...(config.args || ['-q']), job.prompt];
    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  private async executeShell(job: Job, config: any): Promise<ExecutionResult> {
    const command = config.command || '/bin/bash';
    const args = [...(config.args || ['-c']), job.prompt];
    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  private async executeHTTP(job: Job, config: any): Promise<ExecutionResult> {
    const startTime = Date.now();
    try {
      const url = config.url || job.runtime_config.url;
      const method = config.method || job.runtime_config.method || 'POST';
      const headers = { 'Content-Type': 'application/json', ...config.headers, ...job.runtime_config.headers };
      const body = JSON.stringify({ prompt: job.prompt, job_id: job.id, ...job.runtime_config.body });

      const response = await fetch(url, { method, headers, body });
      const text = await response.text();
      const duration_ms = Date.now() - startTime;

      if (response.ok) {
        return { success: true, output: text, error: '', exit_code: 0, duration_ms };
      } else {
        return { success: false, output: '', error: `HTTP ${response.status}: ${text}`, exit_code: response.status, duration_ms };
      }
    } catch (err: any) {
      return { success: false, output: '', error: err.message, exit_code: -1, duration_ms: Date.now() - startTime };
    }
  }

  private async executeGenericCLI(job: Job, config: any): Promise<ExecutionResult> {
    const command = config.command;
    const args = [...(config.args || []), job.prompt];
    return this.spawnProcess(command, args, config, config.onStdoutChunk);
  }

  // ─── Process Spawner ───────────────────────────────────

  private spawnProcess(command: string, args: string[], config: any, onStdoutChunk?: (chunk: string) => void): Promise<ExecutionResult> {
    return new Promise((resolve) => {
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timeout = (config.timeout || 600) * 1000;

      try {
        const proc = spawn(command, args, {
          cwd: config.cwd || process.cwd(),
          env: { ...process.env, ...config.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: timeout > 0 ? timeout : undefined,
        });

        const timer = timeout > 0 ? setTimeout(() => {
          timedOut = true;
          proc.kill('SIGTERM');
          setTimeout(() => proc.kill('SIGKILL'), 5000);
        }, timeout) : null;

        proc.stdout?.on('data', (data) => {
          const chunk = data.toString();
          stdout += chunk;
          if (onStdoutChunk) {
            try { onStdoutChunk(chunk); } catch {}
          }
        });
        proc.stderr?.on('data', (data) => { stderr += data.toString(); });

        proc.on('close', (code) => {
          if (timer) clearTimeout(timer);
          const duration_ms = Date.now() - startTime;

          if (timedOut) {
            resolve({
              success: false,
              output: stdout,
              error: `Job timed out after ${config.timeout || 600}s. Partial output captured.`,
              exit_code: -1,
              duration_ms,
            });
          } else {
            resolve({
              success: code === 0,
              output: stdout,
              error: stderr || (code !== 0 ? `Process exited with code ${code}` : ''),
              exit_code: code || 0,
              duration_ms,
            });
          }
        });

        proc.on('error', (err) => {
          if (timer) clearTimeout(timer);
          resolve({
            success: false,
            output: stdout,
            error: `Failed to spawn ${command}: ${err.message}`,
            exit_code: -1,
            duration_ms: Date.now() - startTime,
          });
        });
      } catch (err: any) {
        resolve({
          success: false,
          output: '',
          error: `Spawn error: ${err.message}`,
          exit_code: -1,
          duration_ms: Date.now() - startTime,
        });
      }
    });
  }

  // ─── Helpers ───────────────────────────────────────────

  private getRuntimeConfig(runtime: RuntimeType): RuntimeConfig | null {
    return (this.config.runtimes?.[runtime] as RuntimeConfig) ||
           (DEFAULT_RUNTIME_CONFIGS[runtime] as RuntimeConfig) || null;
  }

  /**
   * Build a diagnosis prompt that asks the agent to analyze the failure
   * and try a different approach.
   */
  buildDiagnosisPrompt(job: Job, lastError: string): string {
    const truncatedError = lastError.substring(0, 2000);
    return `The following task failed. Analyze the error and try a completely different approach to accomplish the goal.

ORIGINAL TASK:
${job.prompt}

LATEST ERROR:
${truncatedError}

INSTRUCTIONS:
1. Analyze why the previous attempt failed
2. Come up with an alternative strategy
3. Execute the task using the new approach
4. If the task is fundamentally impossible, explain why clearly`;
  }
}
