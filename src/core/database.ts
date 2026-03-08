/**
 * ⚡🦀 OverClawck — Database Layer
 * SQLite persistence for the job queue.
 */

import initSqlJs from 'sql.js';
import path from 'path';
import fs from 'fs';
import { Job, JobStatus, JobPriority, QueueStats, JobHistoryRow, OverClawckConfig, DEFAULT_CONFIG } from './types';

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

    this.db.run(`CREATE TABLE IF NOT EXISTS job_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      event TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (job_id) REFERENCES jobs(id)
    )`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_joblog_job ON job_log(job_id)`);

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
      `INSERT INTO jobs (id, name, prompt, priority, runtime, runtime_config, created_at, scheduled_at, started_at, completed_at, status, result, error, retry_count, max_retries, diagnose_count, max_diagnose_retries, continue_on_failure, depends_on, tags, client, project, source, clawck_entry_id, cost_usd, tokens_in, tokens_out, cron, spec_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [job.id, job.name, job.prompt, job.priority, job.runtime, JSON.stringify(job.runtime_config), job.created_at, job.scheduled_at, job.started_at, job.completed_at, job.status, job.result, job.error, job.retry_count, job.max_retries, job.diagnose_count, job.max_diagnose_retries, job.continue_on_failure ? 1 : 0, job.depends_on, JSON.stringify(job.tags), job.client, job.project, job.source, job.clawck_entry_id, job.cost_usd, job.tokens_in, job.tokens_out, job.cron, job.spec_version]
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
      [now, limit * 3] // Fetch extra to filter dependencies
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
    };
  }

  close(): void { this.save(); this.db.close(); }
}
