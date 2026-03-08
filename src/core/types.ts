/**
 * ⚡🦀 OverClawck — Core Types & Schema
 * The data model for autonomous AI agent job orchestration.
 */

// ─── Job Entry ───────────────────────────────────────────

export type JobStatus = 'queued' | 'scheduled' | 'running' | 'completed' | 'failed' | 'retrying' | 'diagnosing' | 'paused' | 'cancelled';

export type JobPriority = 'critical' | 'high' | 'medium' | 'low';

export type RuntimeType = 'openclaw' | 'claude-code' | 'gemini-cli' | 'codex-cli' | 'shell' | 'http';

export interface Job {
  /** Globally unique job ID (UUID v4) */
  id: string;

  /** Human-readable job name */
  name: string;

  /** The prompt or command to execute */
  prompt: string;

  /** Priority level */
  priority: JobPriority;

  /** Which runtime to execute this job with */
  runtime: RuntimeType;

  /** Runtime-specific configuration (JSON) */
  runtime_config: Record<string, any>;

  /** ISO 8601 — when the job was created */
  created_at: string;

  /** ISO 8601 — earliest time this job should run (null = run immediately) */
  scheduled_at: string | null;

  /** ISO 8601 — when the job started executing */
  started_at: string | null;

  /** ISO 8601 — when the job finished */
  completed_at: string | null;

  /** Current status */
  status: JobStatus;

  /** Job output / result text */
  result: string;

  /** Error message if failed */
  error: string;

  /** Standard retry count (phase 1) */
  retry_count: number;

  /** Max standard retries before diagnosis phase */
  max_retries: number;

  /** Diagnosis retry count (phase 2 — "try differently") */
  diagnose_count: number;

  /** Max diagnosis retries */
  max_diagnose_retries: number;

  /** Continue processing queue if this job fails */
  continue_on_failure: boolean;

  /** Comma-separated job IDs this job depends on */
  depends_on: string;

  /** Tags for filtering and categorization */
  tags: string[];

  /** Client name (for multi-client boxes) */
  client: string;

  /** Project name */
  project: string;

  /** Who/what created this job */
  source: string;

  /** Clawck entry ID if integration is enabled */
  clawck_entry_id: string;

  /** Estimated cost from the run */
  cost_usd: number;

  /** Tokens consumed */
  tokens_in: number;

  /** Tokens generated */
  tokens_out: number;

  /** Cron expression for recurring jobs (null = one-shot) */
  cron: string | null;

  /** Spec version */
  spec_version: string;
}

// ─── Job Input Types ─────────────────────────────────────

export interface QueueJobInput {
  name: string;
  prompt: string;
  priority?: JobPriority;
  runtime?: RuntimeType;
  runtime_config?: Record<string, any>;
  scheduled_at?: string;
  max_retries?: number;
  max_diagnose_retries?: number;
  continue_on_failure?: boolean;
  depends_on?: string[];
  tags?: string[];
  client?: string;
  project?: string;
  cron?: string;
  /** Per-job working directory override */
  cwd?: string;
}

export interface CompleteJobInput {
  id: string;
  status?: 'completed' | 'failed';
  result?: string;
  error?: string;
  cost_usd?: number;
  tokens_in?: number;
  tokens_out?: number;
}

// ─── Configuration ───────────────────────────────────────

export interface RuntimeConfig {
  /** Path to the runtime binary */
  command: string;
  /** Default arguments */
  args: string[];
  /** Environment variables */
  env: Record<string, string>;
  /** Working directory */
  cwd?: string;
  /** Timeout in seconds (0 = no timeout) */
  timeout: number;
  /** Base retry delay in ms (runtime-specific override) */
  retry_base_delay?: number;
}

export interface ClawckIntegration {
  enabled: boolean;
  /** URL of the Clawck API */
  url: string;
  /** Default category for Clawck entries */
  default_category: string;
}

export interface SpendLimits {
  enabled: boolean;
  /** Max USD spend per individual job */
  max_per_job: number;
  /** Max USD spend per day across all jobs */
  max_per_day: number;
}

export interface NotificationConfig {
  /** Webhook URLs to POST results to */
  webhooks: string[];
  /** Notify on these statuses */
  notify_on: JobStatus[];
}

export interface OverClawckConfig {
  /** Port for the server */
  port: number;

  /** Path to data directory */
  data_dir: string;

  /** Poll interval in seconds */
  poll_interval: number;

  /** Max concurrent jobs */
  max_concurrent: number;

  /** Default runtime for new jobs */
  default_runtime: RuntimeType;

  /** Default client name */
  default_client: string;

  /** Default project name */
  default_project: string;

  /** Runtime configurations */
  runtimes: Partial<Record<RuntimeType, RuntimeConfig>>;

  /** Clawck integration settings */
  clawck: ClawckIntegration;

  /** API spend limits */
  spend_limits: SpendLimits;

  /** Notification settings */
  notifications: NotificationConfig;

  /** Channel notification callback (for OpenClaw etc) */
  channel_notify_url: string;

  /** Shared working directory for all jobs ('' = use process.cwd()) */
  workspace: string;

  /** Session ID passed to OpenClaw so all jobs share one agent session ('' = none) */
  session_id: string;

  /** Base retry delay in ms (default 5000) */
  retry_base_delay: number;
}

// ─── Queue Stats ─────────────────────────────────────────

export interface QueueStats {
  total_jobs: number;
  queued: number;
  scheduled: number;
  running: number;
  completed: number;
  failed: number;
  paused: number;
  total_cost_usd: number;
  total_tokens: number;
  jobs_today: number;
  cost_today: number;
}

export interface JobHistoryRow {
  date: string;
  jobs_completed: number;
  jobs_failed: number;
  total_cost: number;
  total_tokens: number;
  avg_duration_minutes: number;
}

// ─── Defaults ────────────────────────────────────────────

export const SPEC_VERSION = '0.1.0';

export const DEFAULT_RUNTIME_CONFIGS: Partial<Record<RuntimeType, RuntimeConfig>> = {
  'openclaw': {
    command: 'openclaw',
    args: ['run'],
    env: {},
    timeout: 600,
    retry_base_delay: 15000,
  },
  'claude-code': {
    command: 'claude',
    args: ['-p'],
    env: {},
    timeout: 600,
  },
  'gemini-cli': {
    command: 'gemini',
    args: ['-p'],
    env: {},
    timeout: 600,
  },
  'codex-cli': {
    command: 'codex',
    args: ['-q'],
    env: {},
    timeout: 600,
  },
  'shell': {
    command: '/bin/bash',
    args: ['-c'],
    env: {},
    timeout: 300,
  },
};

export const DEFAULT_CONFIG: OverClawckConfig = {
  port: 3457,
  data_dir: '.overclawck',
  poll_interval: 15,
  max_concurrent: 1,
  default_runtime: 'openclaw',
  default_client: '',
  default_project: '',
  runtimes: DEFAULT_RUNTIME_CONFIGS,
  clawck: {
    enabled: false,
    url: 'http://localhost:3456',
    default_category: 'other',
  },
  spend_limits: {
    enabled: false,
    max_per_job: 5.0,
    max_per_day: 50.0,
  },
  notifications: {
    webhooks: [],
    notify_on: ['completed', 'failed'],
  },
  channel_notify_url: '',
  workspace: '',
  session_id: '',
  retry_base_delay: 5000,
};

export const JOB_PRIORITIES: JobPriority[] = ['critical', 'high', 'medium', 'low'];
export const RUNTIME_TYPES: RuntimeType[] = ['openclaw', 'claude-code', 'gemini-cli', 'codex-cli', 'shell', 'http'];
