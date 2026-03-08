import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createServer } from './api';
import { createTestConfig, createTestJob, cleanupDir } from '../test-helpers';
import type express from 'express';
import type { OverClawck } from '../core/overclawck';

describe('REST API', () => {
  let app: express.Express;
  let engine: OverClawck;
  let dataDir: string;

  beforeAll(async () => {
    const config = createTestConfig();
    dataDir = config.data_dir;
    const server = await createServer(config);
    app = server.app;
    engine = server.engine;
  });

  afterAll(() => {
    try { engine.close(); } catch {}
    cleanupDir(dataDir);
  });

  // ─── Dashboard ────────────────────────────────────────

  describe('GET /', () => {
    it('returns HTML containing OverClawck', async () => {
      const res = await request(app).get('/');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('OverClawck');
    });
  });

  // ─── Health ───────────────────────────────────────────

  describe('GET /api/health', () => {
    it('returns status ok with version and engine_running', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.version).toBe('0.1.1');
      expect(res.body).toHaveProperty('engine_running');
    });
  });

  // ─── Stats ────────────────────────────────────────────

  describe('GET /api/stats', () => {
    it('returns QueueStats shape', async () => {
      const res = await request(app).get('/api/stats');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('total_jobs');
      expect(res.body).toHaveProperty('queued');
      expect(res.body).toHaveProperty('completed');
      expect(res.body).toHaveProperty('total_cost_usd');
    });
  });

  // ─── Queue ────────────────────────────────────────────

  describe('POST /api/queue', () => {
    it('creates a job and returns 201', async () => {
      const res = await request(app)
        .post('/api/queue')
        .send(createTestJob())
        .set('Content-Type', 'application/json');
      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('id');
      expect(res.body.status).toBe('queued');
    });

    it('returns 400 on bad input', async () => {
      const res = await request(app)
        .post('/api/queue')
        .send({})
        .set('Content-Type', 'application/json');
      expect(res.status).toBe(400);
    });
  });

  // ─── Complete ─────────────────────────────────────────

  describe('POST /api/complete', () => {
    it('completes a job', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      const jobId = queueRes.body.id;

      const res = await request(app)
        .post('/api/complete')
        .send({ id: jobId, result: 'done' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('completed');
    });

    it('returns 404 for missing job', async () => {
      const res = await request(app)
        .post('/api/complete')
        .send({ id: 'nonexistent' });
      expect(res.status).toBe(404);
    });
  });

  // ─── Jobs ─────────────────────────────────────────────

  describe('GET /api/jobs', () => {
    it('returns list of jobs', async () => {
      const res = await request(app).get('/api/jobs');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });

  describe('GET /api/jobs/:id', () => {
    it('returns job when found', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      const res = await request(app).get(`/api/jobs/${queueRes.body.id}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(queueRes.body.id);
    });

    it('returns 404 for missing job', async () => {
      const res = await request(app).get('/api/jobs/nonexistent');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/jobs/:id/log', () => {
    it('returns job log array', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      const res = await request(app).get(`/api/jobs/${queueRes.body.id}/log`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });

  // ─── Job Actions ──────────────────────────────────────

  describe('POST /api/jobs/:id/pause', () => {
    it('pauses a job', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      const res = await request(app).post(`/api/jobs/${queueRes.body.id}/pause`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('paused');
    });

    it('returns 404 for missing job', async () => {
      const res = await request(app).post('/api/jobs/nonexistent/pause');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/jobs/:id/resume', () => {
    it('resumes a paused job', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      await request(app).post(`/api/jobs/${queueRes.body.id}/pause`);
      const res = await request(app).post(`/api/jobs/${queueRes.body.id}/resume`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('queued');
    });
  });

  describe('POST /api/jobs/:id/cancel', () => {
    it('cancels a job', async () => {
      const queueRes = await request(app)
        .post('/api/queue')
        .send(createTestJob());
      const res = await request(app).post(`/api/jobs/${queueRes.body.id}/cancel`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('cancelled');
    });
  });

  // ─── Engine Control ───────────────────────────────────

  describe('POST /api/engine/start + stop', () => {
    it('toggles engine_running', async () => {
      await request(app).post('/api/engine/start');
      let health = await request(app).get('/api/health');
      expect(health.body.engine_running).toBe(true);

      await request(app).post('/api/engine/stop');
      health = await request(app).get('/api/health');
      expect(health.body.engine_running).toBe(false);
    });
  });

  // ─── Filter Options ───────────────────────────────────

  describe('GET /api/clients', () => {
    it('returns distinct client values', async () => {
      const res = await request(app).get('/api/clients');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });

  describe('GET /api/projects', () => {
    it('returns distinct project values', async () => {
      const res = await request(app).get('/api/projects');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });

  // ─── Export ───────────────────────────────────────────

  describe('GET /api/export', () => {
    it('returns JSON with Content-Disposition header', async () => {
      const res = await request(app).get('/api/export');
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('overclawck-export.json');
      expect(res.headers['content-type']).toContain('application/json');
    });
  });
});
