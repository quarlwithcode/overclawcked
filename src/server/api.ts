/**
 * ⚡🦀 OverClawck — REST API Server
 */

import express from 'express';
import cors from 'cors';
import { OverClawck } from '../core/overclawck';
import { OverClawckConfig, DEFAULT_CONFIG } from '../core/types';
import { getDashboardHTML } from '../dashboard/index';

export async function createServer(config: Partial<OverClawckConfig> = {}): Promise<{ app: express.Express; engine: OverClawck }> {
  const fullConfig: OverClawckConfig = { ...DEFAULT_CONFIG, ...config };
  const engine = await new OverClawck(fullConfig).ready();
  const app = express();

  app.use(cors());
  app.use(express.json());

  // ─── Dashboard ──────────────────────────────────────────

  app.get('/', (_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.send(getDashboardHTML(fullConfig.port));
  });

  // ─── Health ─────────────────────────────────────────────

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', version: '0.2.0', engine_running: engine.isRunning });
  });

  app.get('/api/stats', (_req, res) => {
    res.json(engine.stats());
  });

  // ─── Queue a Job ────────────────────────────────────────

  app.post('/api/queue', (req, res) => {
    try {
      const job = engine.queue(req.body);
      res.status(201).json(job);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ─── Complete a Job (external) ──────────────────────────

  app.post('/api/complete', (req, res) => {
    try {
      const job = engine.complete(req.body);
      if (!job) return res.status(404).json({ error: 'Job not found' });
      res.json(job);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ─── Get Job ────────────────────────────────────────────

  app.get('/api/jobs/:id', (req, res) => {
    const job = engine.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  });

  // ─── Get Job Log ────────────────────────────────────────

  app.get('/api/jobs/:id/log', (req, res) => {
    res.json(engine.jobLog(req.params.id));
  });

  // ─── Get Job Output ─────────────────────────────────────

  app.get('/api/jobs/:id/output', (req, res) => {
    const job = engine.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ id: job.id, name: job.name, output: job.output || job.result });
  });

  // ─── Query Jobs ─────────────────────────────────────────

  app.get('/api/jobs', (req, res) => {
    const jobs = engine.query({
      status: req.query.status as string,
      priority: req.query.priority as string,
      runtime: req.query.runtime as string,
      client: req.query.client as string,
      project: req.query.project as string,
      from: req.query.from as string,
      to: req.query.to as string,
      limit: req.query.limit ? parseInt(req.query.limit as string) : undefined,
    });
    res.json(jobs);
  });

  // ─── Running Jobs ───────────────────────────────────────

  app.get('/api/running', (_req, res) => {
    res.json(engine.running());
  });

  // ─── Job Actions ────────────────────────────────────────

  app.post('/api/jobs/:id/pause', (req, res) => {
    const job = engine.pause(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  });

  app.post('/api/jobs/:id/resume', (req, res) => {
    const job = engine.resume(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    const job = engine.cancel(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  });

  // ─── Purge Jobs ─────────────────────────────────────────

  app.delete('/api/jobs/purge', (req, res) => {
    const count = engine.purge({
      status: req.query.status as string,
      before: req.query.before as string,
      olderThanDays: req.query.older_than ? parseInt(req.query.older_than as string) : undefined,
    });
    res.json({ purged: count });
  });

  // ─── Engine Control ─────────────────────────────────────

  app.post('/api/engine/start', (_req, res) => {
    engine.start();
    res.json({ status: 'started' });
  });

  app.post('/api/engine/stop', (_req, res) => {
    engine.stop();
    res.json({ status: 'stopped' });
  });

  // ─── Filter Options ────────────────────────────────────

  app.get('/api/clients', (_req, res) => res.json(engine.clients()));
  app.get('/api/projects', (_req, res) => res.json(engine.projects()));

  // ─── Export ─────────────────────────────────────────────

  app.get('/api/export', (req, res) => {
    const json = engine.exportJSON({
      status: req.query.status as string,
      client: req.query.client as string,
      from: req.query.from as string,
      to: req.query.to as string,
    });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename=overclawck-export.json');
    res.send(json);
  });

  // ─── Plan Endpoints ─────────────────────────────────────

  app.post('/api/plans', (req, res) => {
    try {
      const plan = engine.createPlan(req.body);
      res.status(201).json(plan);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/plans', (req, res) => {
    const plans = engine.listPlans({
      status: req.query.status as string,
      project: req.query.project as string,
      client: req.query.client as string,
      limit: req.query.limit ? parseInt(req.query.limit as string) : undefined,
    });
    res.json(plans);
  });

  app.get('/api/plans/:id', (req, res) => {
    const result = engine.getPlan(req.params.id);
    if (!result) return res.status(404).json({ error: 'Plan not found' });
    res.json(result);
  });

  app.post('/api/plans/:id/approve', async (req, res) => {
    try {
      const plan = await engine.approvePlan(req.params.id);
      res.json(plan);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/plans/:id/cancel', (req, res) => {
    const plan = engine.cancelPlan(req.params.id);
    if (!plan) return res.status(404).json({ error: 'Plan not found' });
    res.json(plan);
  });

  app.get('/api/plans/:id/log', (req, res) => {
    res.json(engine.getPlanLog(req.params.id));
  });

  return { app, engine };
}

export async function startServer(config: Partial<OverClawckConfig> = {}): Promise<void> {
  const fullConfig: OverClawckConfig = { ...DEFAULT_CONFIG, ...config };
  const { app, engine } = await createServer(config);
  const port = fullConfig.port;

  app.listen(port, () => {
    console.log(`\n  ⚡🦀 OverClawck is running!`);
    console.log(`  ├─ Dashboard:  http://localhost:${port}`);
    console.log(`  ├─ API:        http://localhost:${port}/api`);
    console.log(`  ├─ Data dir:   ${fullConfig.data_dir}`);
    console.log(`  └─ Engine:     Waiting (run: POST /api/engine/start)\n`);
  });
}
