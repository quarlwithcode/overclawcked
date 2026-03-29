/**
 * ⚡🦀 OverClawck — Database Layer
 * SQLite persistence for the job queue.
 */

import initSqlJs from 'sql.js';
import path from 'path';
import fs from 'fs';
import { Job, JobStatus, JobPriority, QueueStats, JobHistoryRow, OverClawckConfig, DEFAULT_CONFIG, Plan, Phase, PlanTask, ProgressEvent, Shift, ShiftItem } from './types';

export class OverClawckDB {
  private db!: any;
  private config: OverClawckConfig;
  private dbPath: string;
  private _ready: Promise<void>;

  constructor(config: OverClawckConfig) {
    this.config = config;
    const dbDir = path.resolve(config.data_dir);
    if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
    this.dbPath = path.join(dbDir, 'overclawck.db');
    this._ready = this.init();
  }

  private async init(): Promise<void> {
    const SQL = await initSqlJs();
    if (fs.existsSync(this.dbPath)) {
      this.db = new SQL.Database(fs.readFileSync(this.dbPath));
    } else {
      this.db = new SQL.Database();
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium',
      runtime TEXT NOT NULL DEFAULT 'openclaw',
      runtime_config TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      scheduled_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      result TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      diagnose_count INTEGER NOT NULL DEFAULT 0,
      max_diagnose_retries INTEGER NOT NULL DEFAULT 3,
      continue_on_failure INTEGER NOT NULL DEFAULT 0,
      depends_on TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      client TEXT NOT NULL DEFAULT '',
      project TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      clawck_entry_id TEXT NOT NULL DEFAULT '',
      cost_usd REAL NOT NULL DEFAULT 0,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      cron TEXT,
      spec_version TEXT NOT NULL DEFAULT '0.1.0',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);

    this.db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_priority ON jobs(priority)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_scheduled ON jobs(scheduled_at)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_client ON jobs(client)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at)`);

    // v0.2.0: Add output column to jobs table
    try { this.db.run("ALTER TABLE jobs ADD COLUMN output TEXT NOT NULL DEFAULT ''"); } catch {}

    // v0.2.0: Plan tables
    this.db.run(`CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      approved_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      client TEXT NOT NULL DEFAULT '',
      project TEXT NOT NULL DEFAULT '',
      runtime TEXT NOT NULL DEFAULT 'openclaw',
      runtime_config TEXT NOT NULL DEFAULT '{}',
      max_phase_retries INTEGER NOT NULL DEFAULT 2,
      continue_on_phase_failure INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      total_tokens_in INTEGER NOT NULL DEFAULT 0,
      total_tokens_out INTEGER NOT NULL DEFAULT 0,
      spec_version TEXT NOT NULL DEFAULT '0.2.0'
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_plans_status ON plans(status)`);

    this.db.run(`CREATE TABLE IF NOT EXISTS phases (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      order_index INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      completed_at TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 2,
      review_prompt TEXT NOT NULL DEFAULT '',
      review_result TEXT NOT NULL DEFAULT '',
      continue_on_task_failure INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (plan_id) REFERENCES plans(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_phases_plan ON phases(plan_id)`);

    this.db.run(`CREATE TABLE IF NOT EXISTS plan_tasks (
      id TEXT PRIMARY KEY,
      phase_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      job_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      depends_on_tasks TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      task_type TEXT NOT NULL DEFAULT 'execute',
      runtime TEXT NOT NULL DEFAULT '',
      runtime_config TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (phase_id) REFERENCES phases(id),
      FOREIGN KEY (plan_id) REFERENCES plans(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_plantasks_phase ON plan_tasks(phase_id)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_plantasks_plan ON plan_tasks(plan_id)`);

    this.db.run(`CREATE TABLE IF NOT EXISTS plan_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id TEXT NOT NULL,
      phase_id TEXT NOT NULL DEFAULT '',
      task_id TEXT NOT NULL DEFAULT '',
      job_id TEXT NOT NULL DEFAULT '',
      event TEXT NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      metadata TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (plan_id) REFERENCES plans(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_planlog_plan ON plan_log(plan_id)`);

    // v0.2.2: Task lifecycle columns
    try { this.db.run("ALTER TABLE plan_tasks ADD COLUMN started_at TEXT"); } catch {}
    try { this.db.run("ALTER TABLE plan_tasks ADD COLUMN completed_at TEXT"); } catch {}
    try { this.db.run("ALTER TABLE plan_tasks ADD COLUMN summary TEXT NOT NULL DEFAULT ''"); } catch {}
    try { this.db.run("ALTER TABLE plans ADD COLUMN postcomp_report TEXT NOT NULL DEFAULT ''"); } catch {}

    this.db.run(`CREATE TABLE IF NOT EXISTS job_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      event TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (job_id) REFERENCES jobs(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_joblog_job ON job_log(job_id)`);

    // v0.2.3: Shift tables
    this.db.run(`CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      status TEXT NOT NULL DEFAULT 'idle',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_run_at TEXT,
      last_report TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      delivery_channel TEXT NOT NULL DEFAULT '',
      delivery_target TEXT NOT NULL DEFAULT ''
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_shifts_name ON shifts(name)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_shifts_status ON shifts(status)`);

    this.db.run(`CREATE TABLE IF NOT EXISTS shift_items (
      id TEXT PRIMARY KEY,
      shift_id TEXT NOT NULL,
      plan_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'queued',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      completed_at TEXT,
      summary TEXT NOT NULL DEFAULT '',
      runtime TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (shift_id) REFERENCES shifts(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_shiftitems_shift ON shift_items(shift_id)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_shiftitems_status ON shift_items(status)`);

    this.save();
  }

  async ensureReady(): Promise<void> { await this._ready; }

  private save(): void {
    const data = this.db.export();
    fs.writeFileSync(this.dbPath, Buffer.from(data));
  }

  // ─── Insert ────────────────────────────────────────────

  insert(job: Job): Job {
    this.db.run(
      `INSERT INTO jobs (id, name, prompt, priority, runtime, runtime_config, created_at, scheduled_at, started_at, completed_at, status, result, error, retry_count, max_retries, diagnose_count, max_diagnose_retries, continue_on_failure, depends_on, tags, client, project, source, clawck_entry_id, cost_usd, tokens_in, tokens_out, cron, spec_version, output)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [job.id, job.name, job.prompt, job.priority, job.runtime, JSON.stringify(job.runtime_config), job.created_at, job.scheduled_at, job.started_at, job.completed_at, job.status, job.result, job.error, job.retry_count, job.max_retries, job.diagnose_count, job.max_diagnose_retries, job.continue_on_failure ? 1 : 0, job.depends_on, JSON.stringify(job.tags), job.client, job.project, job.source, job.clawck_entry_id, job.cost_usd, job.tokens_in, job.tokens_out, job.cron, job.spec_version, job.output || '']
    );
    this.logEvent(job.id, 'created', `Priority: ${job.priority}, Runtime: ${job.runtime}`);
    this.save();
    return job;
  }

  // ─── Update ────────────────────────────────────────────

  update(id: string, updates: Partial<Job>): Job | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      status: v => v,
      result: v => v,
      error: v => v,
      started_at: v => v,
      completed_at: v => v,
      retry_count: v => v,
      diagnose_count: v => v,
      clawck_entry_id: v => v,
      cost_usd: v => v,
      tokens_in: v => v,
      tokens_out: v => v,
      priority: v => v,
      prompt: v => v,
      name: v => v,
      scheduled_at: v => v,
      continue_on_failure: v => v ? 1 : 0,
      output: v => v,
      tags: v => JSON.stringify(v),
      runtime_config: v => JSON.stringify(v),
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }

    fields.push("updated_at = datetime('now')");
    if (fields.length === 1) return existing;

    values.push(id);
    this.db.run(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getById(id);
  }

  // ─── Query ─────────────────────────────────────────────

  getById(id: string): Job | null {
    const stmt = this.db.prepare('SELECT * FROM jobs WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToJob(row); }
    stmt.free();
    return null;
  }

  /**
   * Get the next job(s) ready to execute.
   * Respects: priority, scheduled_at, dependencies, status.
   */
  getNextReady(limit: number = 1): Job[] {
    const now = new Date().toISOString();
    // Get queued/scheduled jobs that are due
    const candidates = this.queryRows(
      `SELECT * FROM jobs
       WHERE status IN ('queued', 'scheduled')
       AND (scheduled_at IS NULL OR scheduled_at <= ?)
       ORDER BY
         CASE priority
           WHEN 'critical' THEN 0
           WHEN 'high' THEN 1
           WHEN 'medium' THEN 2
           WHEN 'low' THEN 3
         END,
         created_at ASC
       LIMIT ?`,
      [now, 200] // Large window so independent ready jobs aren't missed
    );

    // Filter out jobs with unmet dependencies
    const ready: Job[] = [];
    for (const job of candidates) {
      if (ready.length >= limit) break;
      if (this.areDependenciesMet(job)) {
        ready.push(job);
      }
    }
    return ready;
  }

  /**
   * Check if all dependencies for a job are completed.
   */
  areDependenciesMet(job: Job): boolean {
    return this.checkDependencies(job).ready;
  }

  /**
   * Rich dependency check — returns whether deps are met, stuck, or still pending.
   */
  checkDependencies(job: Job): { ready: boolean; stuck: boolean; reason?: string } {
    if (!job.depends_on || job.depends_on.trim() === '') return { ready: true, stuck: false };
    const depIds = job.depends_on.split(',').map(s => s.trim()).filter(Boolean);
    for (const depId of depIds) {
      const dep = this.getById(depId);
      if (!dep) return { ready: false, stuck: true, reason: `Dependency ${depId} does not exist` };
      if (dep.status === 'failed' || dep.status === 'cancelled') {
        return { ready: false, stuck: true, reason: `Dependency ${depId} is ${dep.status}` };
      }
      if (dep.status !== 'completed') return { ready: false, stuck: false };
    }
    return { ready: true, stuck: false };
  }

  /**
   * Auto-fail queued jobs whose dependencies can never be met.
   */
  failStuckJobs(): Job[] {
    const candidates = this.queryRows(
      "SELECT * FROM jobs WHERE status IN ('queued', 'scheduled') AND depends_on != ''"
    );
    const failed: Job[] = [];
    for (const job of candidates) {
      const check = this.checkDependencies(job);
      if (check.stuck) {
        this.update(job.id, {
          status: 'failed',
          completed_at: new Date().toISOString(),
          error: `Unresolvable dependency: ${check.reason}`,
        });
        this.logEvent(job.id, 'failed', `Auto-failed: ${check.reason}`);
        failed.push(this.getById(job.id)!);
      }
    }
    if (failed.length > 0) this.save();
    return failed;
  }

  getRunning(): Job[] {
    return this.queryRows("SELECT * FROM jobs WHERE status IN ('running', 'retrying', 'diagnosing') ORDER BY started_at ASC");
  }

  query(filters: {
    status?: string;
    priority?: string;
    runtime?: string;
    client?: string;
    project?: string;
    tag?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  } = {}): Job[] {
    const conds: string[] = [];
    const params: any[] = [];

    if (filters.status) { conds.push('status = ?'); params.push(filters.status); }
    if (filters.priority) { conds.push('priority = ?'); params.push(filters.priority); }
    if (filters.runtime) { conds.push('runtime = ?'); params.push(filters.runtime); }
    if (filters.client) { conds.push('client = ?'); params.push(filters.client); }
    if (filters.project) { conds.push('project = ?'); params.push(filters.project); }
    if (filters.from) { conds.push('created_at >= ?'); params.push(filters.from); }
    if (filters.to) { conds.push('created_at <= ?'); params.push(filters.to); }

    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    return this.queryRows(
      `SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ${filters.limit || 200} OFFSET ${filters.offset || 0}`,
      params
    );
  }

  private queryRows(sql: string, params: any[] = []): Job[] {
    const results: Job[] = [];
    const stmt = this.db.prepare(sql);
    if (params.length > 0) stmt.bind(params);
    while (stmt.step()) results.push(this.rowToJob(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  // ─── Stats ─────────────────────────────────────────────

  getStats(): QueueStats {
    const count = (sql: string, params: any[] = []): number => {
      const s = this.db.prepare(sql);
      if (params.length > 0) s.bind(params);
      s.step();
      const v = s.getAsObject();
      s.free();
      return (v.c as number) || 0;
    };

    const sum = (sql: string, params: any[] = []): number => {
      const s = this.db.prepare(sql);
      if (params.length > 0) s.bind(params);
      s.step();
      const v = s.getAsObject();
      s.free();
      return (v.s as number) || 0;
    };

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayISO = todayStart.toISOString();

    return {
      total_jobs: count('SELECT COUNT(*) as c FROM jobs'),
      queued: count("SELECT COUNT(*) as c FROM jobs WHERE status = 'queued'"),
      scheduled: count("SELECT COUNT(*) as c FROM jobs WHERE status = 'scheduled'"),
      running: count("SELECT COUNT(*) as c FROM jobs WHERE status IN ('running', 'retrying', 'diagnosing')"),
      completed: count("SELECT COUNT(*) as c FROM jobs WHERE status = 'completed'"),
      failed: count("SELECT COUNT(*) as c FROM jobs WHERE status = 'failed'"),
      paused: count("SELECT COUNT(*) as c FROM jobs WHERE status = 'paused'"),
      total_cost_usd: sum('SELECT SUM(cost_usd) as s FROM jobs'),
      total_tokens: sum('SELECT SUM(tokens_in + tokens_out) as s FROM jobs'),
      jobs_today: count("SELECT COUNT(*) as c FROM jobs WHERE created_at >= ?", [todayISO]),
      cost_today: sum("SELECT SUM(cost_usd) as s FROM jobs WHERE completed_at >= ?", [todayISO]),
    };
  }

  getDailySpend(): number {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const s = this.db.prepare("SELECT SUM(cost_usd) as s FROM jobs WHERE completed_at >= ?");
    s.bind([todayStart.toISOString()]);
    s.step();
    const v = s.getAsObject();
    s.free();
    return (v.s as number) || 0;
  }

  // ─── Log ───────────────────────────────────────────────

  logEvent(jobId: string, event: string, detail: string = ''): void {
    this.db.run(
      'INSERT INTO job_log (job_id, event, detail) VALUES (?,?,?)',
      [jobId, event, detail]
    );
  }

  getJobLog(jobId: string): Array<{ timestamp: string; event: string; detail: string }> {
    const results: Array<{ timestamp: string; event: string; detail: string }> = [];
    const stmt = this.db.prepare('SELECT timestamp, event, detail FROM job_log WHERE job_id = ? ORDER BY id ASC');
    stmt.bind([jobId]);
    while (stmt.step()) {
      const row = stmt.getAsObject();
      results.push({ timestamp: row.timestamp as string, event: row.event as string, detail: row.detail as string });
    }
    stmt.free();
    return results;
  }

  // ─── Export ────────────────────────────────────────────

  exportJSON(filters: { status?: string; client?: string; from?: string; to?: string } = {}): string {
    const jobs = this.query({ ...filters, limit: 10000 });
    return JSON.stringify(jobs, null, 2);
  }

  // ─── Helpers ───────────────────────────────────────────

  getDistinct(col: string): string[] {
    const r: string[] = [];
    const stmt = this.db.prepare(`SELECT DISTINCT ${col} FROM jobs WHERE ${col} != '' ORDER BY ${col}`);
    while (stmt.step()) { const row = stmt.getAsObject(); r.push(row[col] as string); }
    stmt.free();
    return r;
  }

  private rowToJob(row: any): Job {
    return {
      id: row.id,
      name: row.name,
      prompt: row.prompt,
      priority: row.priority,
      runtime: row.runtime,
      runtime_config: JSON.parse(row.runtime_config || '{}'),
      created_at: row.created_at,
      scheduled_at: row.scheduled_at || null,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      status: row.status,
      result: row.result,
      error: row.error,
      retry_count: row.retry_count,
      max_retries: row.max_retries,
      diagnose_count: row.diagnose_count,
      max_diagnose_retries: row.max_diagnose_retries,
      continue_on_failure: Boolean(row.continue_on_failure),
      depends_on: row.depends_on,
      tags: JSON.parse(row.tags || '[]'),
      client: row.client,
      project: row.project,
      source: row.source,
      clawck_entry_id: row.clawck_entry_id,
      cost_usd: row.cost_usd,
      tokens_in: row.tokens_in,
      tokens_out: row.tokens_out,
      cron: row.cron || null,
      spec_version: row.spec_version,
      output: row.output || '',
    };
  }

  // ─── Plan CRUD ──────────────────────────────────────────

  insertPlan(plan: Plan): Plan {
    this.db.run(
      `INSERT INTO plans (id, name, description, status, created_at, approved_at, started_at, completed_at, client, project, runtime, runtime_config, max_phase_retries, continue_on_phase_failure, total_cost_usd, total_tokens_in, total_tokens_out, spec_version, postcomp_report)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [plan.id, plan.name, plan.description, plan.status, plan.created_at, plan.approved_at, plan.started_at, plan.completed_at, plan.client, plan.project, plan.runtime, JSON.stringify(plan.runtime_config), plan.max_phase_retries, plan.continue_on_phase_failure ? 1 : 0, plan.total_cost_usd, plan.total_tokens_in, plan.total_tokens_out, plan.spec_version, plan.postcomp_report || '']
    );
    this.save();
    return plan;
  }

  updatePlan(id: string, updates: Partial<Plan>): Plan | null {
    const existing = this.getPlanById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      name: v => v, description: v => v, status: v => v,
      approved_at: v => v, started_at: v => v, completed_at: v => v,
      client: v => v, project: v => v, runtime: v => v,
      runtime_config: v => JSON.stringify(v),
      max_phase_retries: v => v,
      continue_on_phase_failure: v => v ? 1 : 0,
      total_cost_usd: v => v, total_tokens_in: v => v, total_tokens_out: v => v,
      postcomp_report: v => v,
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }
    if (fields.length === 0) return existing;

    values.push(id);
    this.db.run(`UPDATE plans SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getPlanById(id);
  }

  getPlanById(id: string): Plan | null {
    const stmt = this.db.prepare('SELECT * FROM plans WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToPlan(row); }
    stmt.free();
    return null;
  }

  queryPlans(filters: { status?: string; project?: string; client?: string; limit?: number } = {}): Plan[] {
    const conds: string[] = [];
    const params: any[] = [];
    if (filters.status) { conds.push('status = ?'); params.push(filters.status); }
    if (filters.project) { conds.push('project = ?'); params.push(filters.project); }
    if (filters.client) { conds.push('client = ?'); params.push(filters.client); }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const results: Plan[] = [];
    const stmt = this.db.prepare(`SELECT * FROM plans ${where} ORDER BY created_at DESC LIMIT ${filters.limit || 200}`);
    if (params.length > 0) stmt.bind(params);
    while (stmt.step()) results.push(this.rowToPlan(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  // ─── Phase CRUD ─────────────────────────────────────────

  insertPhase(phase: Phase): Phase {
    this.db.run(
      `INSERT INTO phases (id, plan_id, name, description, order_index, status, created_at, started_at, completed_at, retry_count, max_retries, review_prompt, review_result, continue_on_task_failure)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [phase.id, phase.plan_id, phase.name, phase.description, phase.order_index, phase.status, phase.created_at, phase.started_at, phase.completed_at, phase.retry_count, phase.max_retries, phase.review_prompt, phase.review_result, phase.continue_on_task_failure ? 1 : 0]
    );
    this.save();
    return phase;
  }

  updatePhase(id: string, updates: Partial<Phase>): Phase | null {
    const existing = this.getPhaseById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      name: v => v, description: v => v, status: v => v,
      started_at: v => v, completed_at: v => v,
      retry_count: v => v, max_retries: v => v,
      review_prompt: v => v, review_result: v => v,
      continue_on_task_failure: v => v ? 1 : 0,
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }
    if (fields.length === 0) return existing;

    values.push(id);
    this.db.run(`UPDATE phases SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getPhaseById(id);
  }

  getPhasesByPlan(planId: string): Phase[] {
    const results: Phase[] = [];
    const stmt = this.db.prepare('SELECT * FROM phases WHERE plan_id = ? ORDER BY order_index ASC');
    stmt.bind([planId]);
    while (stmt.step()) results.push(this.rowToPhase(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  getPhaseById(id: string): Phase | null {
    const stmt = this.db.prepare('SELECT * FROM phases WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToPhase(row); }
    stmt.free();
    return null;
  }

  // ─── Task CRUD ──────────────────────────────────────────

  insertTask(task: PlanTask): PlanTask {
    this.db.run(
      `INSERT INTO plan_tasks (id, phase_id, plan_id, job_id, name, prompt, order_index, depends_on_tasks, status, task_type, runtime, runtime_config, created_at, started_at, completed_at, summary)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [task.id, task.phase_id, task.plan_id, task.job_id, task.name, task.prompt, task.order_index, task.depends_on_tasks, task.status, task.task_type, task.runtime, JSON.stringify(task.runtime_config), task.created_at, task.started_at || null, task.completed_at || null, task.summary || '']
    );
    this.save();
    return task;
  }

  updateTask(id: string, updates: Partial<PlanTask>): PlanTask | null {
    const existing = this.getTaskById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      job_id: v => v, status: v => v, name: v => v, prompt: v => v,
      depends_on_tasks: v => v, task_type: v => v, runtime: v => v,
      runtime_config: v => JSON.stringify(v),
      started_at: v => v, completed_at: v => v, summary: v => v,
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }
    if (fields.length === 0) return existing;

    values.push(id);
    this.db.run(`UPDATE plan_tasks SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getTaskById(id);
  }

  getTasksByPhase(phaseId: string): PlanTask[] {
    const results: PlanTask[] = [];
    const stmt = this.db.prepare('SELECT * FROM plan_tasks WHERE phase_id = ? ORDER BY order_index ASC');
    stmt.bind([phaseId]);
    while (stmt.step()) results.push(this.rowToTask(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  getTasksByPlan(planId: string): PlanTask[] {
    const results: PlanTask[] = [];
    const stmt = this.db.prepare('SELECT * FROM plan_tasks WHERE plan_id = ? ORDER BY order_index ASC');
    stmt.bind([planId]);
    while (stmt.step()) results.push(this.rowToTask(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  getTaskById(id: string): PlanTask | null {
    const stmt = this.db.prepare('SELECT * FROM plan_tasks WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToTask(row); }
    stmt.free();
    return null;
  }

  // ─── Plan Log ────────────────────────────────────────────

  logPlanEvent(event: ProgressEvent): void {
    this.db.run(
      'INSERT INTO plan_log (plan_id, phase_id, task_id, job_id, event, message, timestamp, metadata) VALUES (?,?,?,?,?,?,?,?)',
      [event.plan_id, event.phase_id || '', event.task_id || '', event.job_id || '', event.event, event.message, event.timestamp, JSON.stringify(event.metadata || {})]
    );
    this.save();
  }

  getPlanLog(planId: string): ProgressEvent[] {
    const results: ProgressEvent[] = [];
    const stmt = this.db.prepare('SELECT * FROM plan_log WHERE plan_id = ? ORDER BY id ASC');
    stmt.bind([planId]);
    while (stmt.step()) {
      const row = stmt.getAsObject();
      results.push({
        plan_id: row.plan_id as string,
        phase_id: (row.phase_id as string) || undefined,
        task_id: (row.task_id as string) || undefined,
        job_id: (row.job_id as string) || undefined,
        event: row.event as string,
        message: row.message as string,
        timestamp: row.timestamp as string,
        metadata: JSON.parse((row.metadata as string) || '{}'),
      });
    }
    stmt.free();
    return results;
  }

  // ─── Purge ──────────────────────────────────────────────

  purgeJobs(filters: { before?: string; status?: string; olderThanDays?: number } = {}): number {
    const conds: string[] = [];
    const params: any[] = [];

    if (filters.status) { conds.push('status = ?'); params.push(filters.status); }
    if (filters.before) { conds.push('created_at < ?'); params.push(filters.before); }
    if (filters.olderThanDays) {
      const cutoff = new Date(Date.now() - filters.olderThanDays * 86400000).toISOString();
      conds.push('created_at < ?'); params.push(cutoff);
    }

    if (conds.length === 0) return 0;

    const where = `WHERE ${conds.join(' AND ')}`;

    // Get count before delete
    const countStmt = this.db.prepare(`SELECT COUNT(*) as c FROM jobs ${where}`);
    if (params.length > 0) countStmt.bind(params);
    countStmt.step();
    const count = (countStmt.getAsObject().c as number) || 0;
    countStmt.free();

    if (count > 0) {
      // Delete log entries first
      this.db.run(`DELETE FROM job_log WHERE job_id IN (SELECT id FROM jobs ${where})`, params);
      this.db.run(`DELETE FROM jobs ${where}`, params);
      this.save();
    }

    return count;
  }

  // ─── Row Converters ─────────────────────────────────────

  private rowToPlan(row: any): Plan {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      status: row.status,
      created_at: row.created_at,
      approved_at: row.approved_at || null,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      client: row.client || '',
      project: row.project || '',
      runtime: row.runtime,
      runtime_config: JSON.parse(row.runtime_config || '{}'),
      max_phase_retries: row.max_phase_retries,
      continue_on_phase_failure: Boolean(row.continue_on_phase_failure),
      total_cost_usd: row.total_cost_usd || 0,
      total_tokens_in: row.total_tokens_in || 0,
      total_tokens_out: row.total_tokens_out || 0,
      spec_version: row.spec_version,
      postcomp_report: row.postcomp_report || '',
    };
  }

  private rowToPhase(row: any): Phase {
    return {
      id: row.id,
      plan_id: row.plan_id,
      name: row.name,
      description: row.description || '',
      order_index: row.order_index,
      status: row.status,
      created_at: row.created_at,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      retry_count: row.retry_count,
      max_retries: row.max_retries,
      review_prompt: row.review_prompt || '',
      review_result: row.review_result || '',
      continue_on_task_failure: Boolean(row.continue_on_task_failure),
    };
  }

  private rowToTask(row: any): PlanTask {
    return {
      id: row.id,
      phase_id: row.phase_id,
      plan_id: row.plan_id,
      job_id: row.job_id || '',
      name: row.name,
      prompt: row.prompt,
      order_index: row.order_index,
      depends_on_tasks: row.depends_on_tasks || '',
      status: row.status,
      task_type: row.task_type || 'execute',
      runtime: row.runtime || '',
      runtime_config: JSON.parse(row.runtime_config || '{}'),
      created_at: row.created_at,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      summary: row.summary || '',
    };
  }

  // ─── Shift CRUD ────────────────────────────────────────

  insertShift(shift: Shift): Shift {
    this.db.run(
      `INSERT INTO shifts (id, name, start_time, end_time, timezone, status, created_at, last_run_at, last_report, enabled, delivery_channel, delivery_target)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [shift.id, shift.name, shift.start_time, shift.end_time, shift.timezone, shift.status, shift.created_at, shift.last_run_at, shift.last_report, shift.enabled ? 1 : 0, shift.delivery_channel, shift.delivery_target]
    );
    this.save();
    return shift;
  }

  updateShift(id: string, updates: Partial<Shift>): Shift | null {
    const existing = this.getShiftById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      name: v => v, start_time: v => v, end_time: v => v,
      timezone: v => v, status: v => v,
      last_run_at: v => v, last_report: v => v,
      enabled: v => v ? 1 : 0,
      delivery_channel: v => v, delivery_target: v => v,
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }
    if (fields.length === 0) return existing;

    values.push(id);
    this.db.run(`UPDATE shifts SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getShiftById(id);
  }

  getShiftById(id: string): Shift | null {
    const stmt = this.db.prepare('SELECT * FROM shifts WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToShift(row); }
    stmt.free();
    return null;
  }

  getShiftByName(name: string): Shift | null {
    const stmt = this.db.prepare('SELECT * FROM shifts WHERE name = ?');
    stmt.bind([name]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToShift(row); }
    stmt.free();
    return null;
  }

  queryShifts(filters: { status?: string; enabled?: boolean; limit?: number } = {}): Shift[] {
    const conds: string[] = [];
    const params: any[] = [];
    if (filters.status) { conds.push('status = ?'); params.push(filters.status); }
    if (filters.enabled !== undefined) { conds.push('enabled = ?'); params.push(filters.enabled ? 1 : 0); }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const results: Shift[] = [];
    const stmt = this.db.prepare(`SELECT * FROM shifts ${where} ORDER BY created_at DESC LIMIT ${filters.limit || 200}`);
    if (params.length > 0) stmt.bind(params);
    while (stmt.step()) results.push(this.rowToShift(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  deleteShift(id: string): boolean {
    const existing = this.getShiftById(id);
    if (!existing) return false;
    this.db.run('DELETE FROM shift_items WHERE shift_id = ?', [id]);
    this.db.run('DELETE FROM shifts WHERE id = ?', [id]);
    this.save();
    return true;
  }

  private rowToShift(row: any): Shift {
    return {
      id: row.id,
      name: row.name,
      start_time: row.start_time,
      end_time: row.end_time,
      timezone: row.timezone || 'America/New_York',
      status: row.status,
      created_at: row.created_at,
      last_run_at: row.last_run_at || null,
      last_report: row.last_report || '',
      enabled: Boolean(row.enabled),
      delivery_channel: row.delivery_channel || '',
      delivery_target: row.delivery_target || '',
    };
  }

  // ─── ShiftItem CRUD ────────────────────────────────────

  insertShiftItem(item: ShiftItem): ShiftItem {
    this.db.run(
      `INSERT INTO shift_items (id, shift_id, plan_id, name, prompt, priority, status, created_at, started_at, completed_at, summary, runtime)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [item.id, item.shift_id, item.plan_id, item.name, item.prompt, item.priority, item.status, item.created_at, item.started_at, item.completed_at, item.summary, item.runtime]
    );
    this.save();
    return item;
  }

  updateShiftItem(id: string, updates: Partial<ShiftItem>): ShiftItem | null {
    const existing = this.getShiftItemById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: any[] = [];

    const map: Record<string, (v: any) => any> = {
      plan_id: v => v, name: v => v, prompt: v => v,
      priority: v => v, status: v => v,
      started_at: v => v, completed_at: v => v,
      summary: v => v, runtime: v => v,
    };

    for (const [key, transform] of Object.entries(map)) {
      if ((updates as any)[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(transform((updates as any)[key]));
      }
    }
    if (fields.length === 0) return existing;

    values.push(id);
    this.db.run(`UPDATE shift_items SET ${fields.join(', ')} WHERE id = ?`, values);
    this.save();
    return this.getShiftItemById(id);
  }

  getShiftItemById(id: string): ShiftItem | null {
    const stmt = this.db.prepare('SELECT * FROM shift_items WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return this.rowToShiftItem(row); }
    stmt.free();
    return null;
  }

  getShiftItemsByShift(shiftId: string, status?: string): ShiftItem[] {
    const results: ShiftItem[] = [];
    const sql = status
      ? 'SELECT * FROM shift_items WHERE shift_id = ? AND status = ? ORDER BY CASE priority WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 WHEN \'low\' THEN 3 END, created_at ASC'
      : 'SELECT * FROM shift_items WHERE shift_id = ? ORDER BY CASE priority WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 WHEN \'low\' THEN 3 END, created_at ASC';
    const stmt = this.db.prepare(sql);
    stmt.bind(status ? [shiftId, status] : [shiftId]);
    while (stmt.step()) results.push(this.rowToShiftItem(stmt.getAsObject()));
    stmt.free();
    return results;
  }

  deleteShiftItem(id: string): boolean {
    const existing = this.getShiftItemById(id);
    if (!existing) return false;
    this.db.run('DELETE FROM shift_items WHERE id = ?', [id]);
    this.save();
    return true;
  }

  private rowToShiftItem(row: any): ShiftItem {
    return {
      id: row.id,
      shift_id: row.shift_id,
      plan_id: row.plan_id || '',
      name: row.name,
      prompt: row.prompt,
      priority: row.priority || 'medium',
      status: row.status,
      created_at: row.created_at,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      summary: row.summary || '',
      runtime: row.runtime || '',
    };
  }

  close(): void { this.save(); this.db.close(); }
}
