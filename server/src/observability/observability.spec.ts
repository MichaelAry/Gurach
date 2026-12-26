import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { ApiErrorFilter } from '../common/api-error.filter.js';
import { RequestIdMiddleware } from '../common/request-id.middleware.js';
import { ALERT_RULES } from './alert-rules.js';
import { AlertManager, CompositeAlertSink, FileAlertSink, StructuredLogAlertSink, type AlertEnvelope } from './alerts.js';
import { currentRequestId, runWithCorrelation } from './correlation.js';
import { emitLog } from './logging.js';
import { MetricsRegistry } from './metrics.js';
import { MetricsController } from './observability.controller.js';
import { TrackUploadJobsService } from '../track/track-upload-jobs.service.js';
import { FileService, FileType } from '../file/file.service.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

interface AlertContract {
  schema: {
    required: string[];
    properties: {
      labels: { properties: Record<string, { pattern?: string }> };
      annotations: { properties: Record<string, unknown> };
      [key: string]: unknown;
    };
  };
  runbook: string;
}

function loadAlertContract(): AlertContract {
  return {
    schema: JSON.parse(readFileSync(path.join(repoRoot, 'docs/operations/alert-envelope.schema.json'), 'utf8')) as AlertContract['schema'],
    runbook: readFileSync(path.join(repoRoot, 'docs/operations/incident-response.md'), 'utf8'),
  };
}

function validateEnvelope(envelope: AlertEnvelope, contract: AlertContract): void {
  const required = [
    'schemaVersion', 'alertId', 'status', 'severity', 'rule', 'detectedAt', 'service', 'environment',
    'impact', 'ownerRole', 'communicationRole', 'runbook', 'closingCondition', 'labels', 'annotations',
  ];
  expect(Object.keys(envelope).sort()).toEqual(expect.arrayContaining(required));
  expect(envelope.schemaVersion).toBe(1);
  expect(['firing', 'acknowledged', 'resolved']).toContain(envelope.status);
  expect(['critical', 'high', 'medium', 'info']).toContain(envelope.severity);
  expect(['next', 'api', 'mongodb', 'media-worker', 'backup', 'provider', 'proxy', 'operations']).toContain(envelope.service);
  expect(['local-synthetic', 'staging', 'production']).toContain(envelope.environment);
  expect(Number.isNaN(Date.parse(envelope.detectedAt))).toBe(false);
  expect(envelope.ownerRole).toMatch(/^role-[a-z-]+$/);
  expect(envelope.communicationRole).toMatch(/^role-[a-z-]+$/);
  expect(envelope.runbook).toMatch(/^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  if (envelope.escalationRole) expect(envelope.escalationRole).toMatch(/^role-[a-z-]+$/);
  for (const field of ['alertId', 'rule', 'impact', 'closingCondition']) {
    expect(envelope[field as keyof AlertEnvelope]).toBeTruthy();
  }
  const allowedRoot = new Set([
    'schemaVersion', 'alertId', 'status', 'severity', 'rule', 'detectedAt', 'service', 'environment',
    'impact', 'ownerRole', 'communicationRole', 'escalationRole', 'runbook', 'closingCondition', 'labels', 'annotations',
  ]);
  for (const key of Object.keys(envelope)) expect(allowedRoot.has(key), `unexpected field ${key}`).toBe(true);
  const allowedLabels = new Set(['scenario', 'component', 'routePattern', 'method', 'statusClass', 'errorCode', 'backend', 'releaseVersion']);
  for (const [key, value] of Object.entries(envelope.labels)) {
    expect(allowedLabels.has(key), `unexpected label ${key}`).toBe(true);
    expect(typeof value).toBe('string');
    expect(value).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    expect(value).not.toMatch(/(?:token|password|secret|cookie|session)\s*=/i);
  }
  const allowedAnnotations = new Set(['summary', 'description', 'runbookUrl', 'statusRef']);
  for (const key of Object.keys(envelope.annotations)) expect(allowedAnnotations.has(key), `unexpected annotation ${key}`).toBe(true);
  expect(envelope.annotations.summary?.trim()).toBeTruthy();
  expect(JSON.stringify(envelope)).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  expect(JSON.stringify(envelope)).not.toMatch(/(?:token|password|secret|cookie|session)\s*=/i);
  expect(Object.keys(envelope).sort()).toEqual(expect.arrayContaining(contract.schema.required));
  for (const key of Object.keys(envelope)) expect(contract.schema.properties[key]).toBeDefined();
  const anchor = envelope.runbook.split('#')[1]!;
  expect(contract.runbook).toContain(`<a id="${anchor}"></a>`);
  for (const [key, value] of Object.entries(envelope.labels)) {
    const pattern = contract.schema.properties.labels.properties[key]?.pattern;
    expect(pattern, `label ${key} not in ready schema`).toBeDefined();
    if (pattern && value !== undefined) expect(value).toMatch(new RegExp(pattern));
  }
  expect(envelope.runbook).toMatch(/^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  expect(envelope.annotations.runbookUrl ?? envelope.runbook).toMatch(/^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  for (const key of Object.keys(envelope.annotations)) {
    expect(Object.hasOwn(contract.schema.properties.annotations.properties, key)).toBe(true);
  }
}

function fakeResponse() {
  const headers: Record<string, string> = {};
  return {
    statusCode: 200,
    writableEnded: false,
    body: undefined as unknown,
    headers,
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
    once(event: string, listener: () => void) {
      if (event === 'finish') setImmediate(listener);
      return this;
    },
    status(code: number) { this.statusCode = code; return this; },
    send(value: unknown) { this.body = value; this.writableEnded = true; return this; },
    end() { this.writableEnded = true; return this; },
  };
}

describe('request correlation, structured logs and metrics', () => {
  it('propagates request ID into the request context and writes a safe structured access log', async () => {
    const output: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { output.push(String(chunk)); return true; }) as typeof process.stdout.write);
    const registry = new MetricsRegistry();
    const middleware = new RequestIdMiddleware(registry);
    const request = {
      method: 'GET',
      headers: { 'x-request-id': 'web-request-123' } as Record<string, string>,
      path: '/playlists/shared/secret-token-abcdefghijklmnop',
      originalUrl: '/playlists/shared/secret-token-abcdefghijklmnop?token=private-token',
      route: { path: '/playlists/shared/:token' },
    };
    const response = fakeResponse();
    let insideContext: string | undefined;
    middleware.use(
      request as never,
      response as never,
      (() => { insideContext = currentRequestId(); }) as never,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(insideContext).toBe('web-request-123');
    expect(response.headers['x-request-id']).toBe('web-request-123');
    const logged = output.join('');
    expect(logged).not.toContain('secret-token');
    expect(logged).not.toContain('private-token');
    const record = JSON.parse(logged.trim()) as Record<string, unknown>;
    expect(record).toMatchObject({
      level: 'info',
      event: 'http.request',
      requestId: 'web-request-123',
      method: 'GET',
      route: '/playlists/shared/:token',
      status: 200,
    });
    const rendered = registry.render();
    expect(rendered).toContain('gurach_http_requests_total{method="GET",route="/playlists/shared/:token",status="200"} 1');
    expect(rendered).not.toContain('secret-token');
    expect(rendered).not.toContain('private-token');
  });

  it('replaces invalid request IDs and normalizes arbitrary paths', async () => {
    const registry = new MetricsRegistry();
    const middleware = new RequestIdMiddleware(registry);
    const request = { method: 'POST', headers: { 'x-request-id': 'bad id' } as Record<string, string>, path: '/unknown/8f1c2c6d0d5a4e8fa8c9b9c0a1b2c3d4' };
    const response = fakeResponse();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    middleware.use(request as never, response as never, (() => undefined) as never);
    await new Promise((resolve) => setImmediate(resolve));
    expect(request.headers['x-request-id']).toMatch(/^[\da-f-]{36}$/);
    expect(response.headers['x-request-id']).toBe(request.headers['x-request-id']);
    expect(registry.render()).toContain('route="/unknown/*"');
  });

  it('links background operation logs to the originating request ID and redacts sensitive strings', () => {
    const output: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { output.push(String(chunk)); return true; }) as typeof process.stdout.write);
    runWithCorrelation({ requestId: 'web-request-456', operationId: 'operation-789' }, () => {
      emitLog('info', 'background.job.completed', {
        kind: 'upload',
        message: 'mongodb://user:secret@db.example/gurach password=another-secret',
      });
    });
    const record = JSON.parse(output.join('').trim()) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: 'background.job.completed',
      requestId: 'web-request-456',
      operationId: 'operation-789',
    });
    expect(JSON.stringify(record)).not.toContain('another-secret');
    expect(JSON.stringify(record)).not.toContain('mongodb://user:secret');
  });

  it('persists the current request ID when enqueuing a durable upload job', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-prod18-upload-'));
    const audioPath = path.join(tempRoot, 'audio.upload');
    const picturePath = path.join(tempRoot, 'picture.upload');
    await writeFile(audioPath, 'audio', { mode: 0o600 });
    await writeFile(picturePath, 'picture', { mode: 0o600 });
    const output: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { output.push(String(chunk)); return true; }) as typeof process.stdout.write);
    try {
      const created: Record<string, unknown>[] = [];
      const operationModel = {
        create: vi.fn(async (doc: Record<string, unknown>) => {
          created.push(doc);
          return { ...doc, trackId: new Types.ObjectId() };
        }),
      };
      const fileService = {
        allocateFile: (type: FileType, name: string) => ({ name, dir: type === FileType.AUDIO ? 'audio' : 'picture', ext: '.mp3', size: 0, mimeType: 'audio/mpeg' }),
      };
      const publication = {};
      const service = new TrackUploadJobsService(operationModel as never, fileService as unknown as FileService, publication as never);
      const audio = { path: audioPath, originalname: 'audio.upload', size: 5 } as Express.Multer.File;
      const picture = { path: picturePath, originalname: 'picture.upload', size: 7 } as Express.Multer.File;
      const middleware = new RequestIdMiddleware(new MetricsRegistry());
      let enqueuePromise: Promise<unknown> | undefined;
      middleware.use(
        {
          method: 'POST',
          headers: { 'x-request-id': 'request-upload-1' } as Record<string, string>,
          path: '/tracks/uploads',
          route: { path: '/tracks/uploads' },
        } as never,
        { setHeader: vi.fn(), once: vi.fn() } as never,
        (() => {
          enqueuePromise = service.enqueue(
            { name: 'Fixture track' } as never,
            picture,
            audio,
            'operation-fixture-1',
            { id: String(new Types.ObjectId()), username: 'fixture', displayName: 'Fixture', role: 'user' },
          );
        }) as never,
      );
      await enqueuePromise;
      expect(created[0]).toMatchObject({ operationId: 'operation-fixture-1', requestId: 'request-upload-1' });
      const enqueued = JSON.parse(output.join('').trim()) as Record<string, unknown>;
      expect(enqueued).toMatchObject({
        event: 'background.job.enqueued',
        requestId: 'request-upload-1',
        operationId: 'operation-fixture-1',
        kind: 'upload',
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('renders Prometheus text and protects the internal scrape with a synthetic token', () => {
    const registry = new MetricsRegistry();
    registry.increment('gurach_http_requests_total', { method: 'GET', route: '/tracks', status: '200' }, 2);
    registry.observeHistogram('gurach_http_request_duration_seconds', { method: 'GET', route: '/tracks' }, 0.03);
    registry.setGauge('gurach_process_resident_memory_bytes', {}, 123);
    const rendered = registry.render();
    expect(rendered).toContain('gurach_http_requests_total{method="GET",route="/tracks",status="200"} 2');
    expect(rendered).toContain('gurach_http_request_duration_seconds_bucket{method="GET",route="/tracks",le="0.05"} 1');
    expect(rendered).toContain('gurach_process_resident_memory_bytes 123');

    const controller = new MetricsController();
    const token = 'm'.repeat(43);
    vi.stubEnv('METRICS_TOKEN', token);
    const rejected = fakeResponse();
    controller.scrape({ headers: {} } as never, rejected as never);
    expect(rejected.statusCode).toBe(401);
    expect(rejected.headers['cache-control']).toBeUndefined();
    const missingConfig = fakeResponse();
    vi.stubEnv('METRICS_TOKEN', 'short');
    controller.scrape({ headers: {} } as never, missingConfig as never);
    expect(missingConfig.statusCode).toBe(404);
    vi.stubEnv('METRICS_TOKEN', token);
    const accepted = fakeResponse();
    controller.scrape({ headers: { authorization: `Bearer ${token}` } } as never, accepted as never);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['content-type']).toContain('text/plain');
    expect(accepted.headers['cache-control']).toBe('no-store');
    expect(String(accepted.body)).toContain('gurach_process_resident_memory_bytes');
  });

  it('keeps the ApiErrorFilter structured event redacted and correlated', () => {
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write);
    const filter = new ApiErrorFilter();
    const response = fakeResponse();
    const json = vi.fn();
    const expressResponse = {
      setHeader: response.setHeader.bind(response),
      status(code: number) {
        response.statusCode = code;
        return { json };
      },
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          path: '/tracks',
          headers: { 'x-request-id': 'request-error-1' },
        }),
        getResponse: () => expressResponse,
      }),
    };
    filter.catch(new Error('mongodb://private:password@db.local/gurach failed'), host as never);
    const record = JSON.parse(stderr.join('').trim()) as Record<string, unknown>;
    expect(record).toMatchObject({ event: 'http.unhandled_error', requestId: 'request-error-1', status: 500 });
    expect(JSON.stringify(record)).not.toContain('password');
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ requestId: 'request-error-1', code: 'INTERNAL_ERROR' }),
    }));
  });
});

describe('safe alerts, ready envelope contract and local control signal', () => {
  it('defines complete alert metadata compatible with the ready alert envelope contract', () => {
    const contract = loadAlertContract();
    for (const rule of ALERT_RULES) {
      expect(rule.ownerRole).toMatch(/^role-[a-z-]+$/);
      expect(rule.communicationRole).toMatch(/^role-[a-z-]+$/);
      if (rule.escalationRole) expect(rule.escalationRole).toMatch(/^role-[a-z-]+$/);
      expect(rule.runbook).toMatch(/^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
      expect(rule.impact.trim()).toBeTruthy();
      expect(rule.closeCondition.trim()).toBeTruthy();
      if (contract) {
        const anchor = rule.runbook.split('#')[1]!;
        expect(contract.runbook).toContain(`<a id="${anchor}"></a>`);
        for (const [key, value] of Object.entries(rule.labels)) {
          const pattern = contract.schema.properties.labels.properties[key]?.pattern;
          expect(pattern, `label ${key} missing from ready schema`).toBeDefined();
          if (pattern && value !== undefined) expect(value).toMatch(new RegExp(pattern));
        }
      }
    }
  });

  it('delivers firing and resolved envelopes to a local file sink and structured log without duplicates or secrets', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-prod18-alerts-'));
    const alertFile = path.join(tempRoot, 'alerts.jsonl');
    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write);
    try {
      const registry = new MetricsRegistry();
      const contract = loadAlertContract();
      const sink = new CompositeAlertSink([
        new FileAlertSink(alertFile),
        new StructuredLogAlertSink(),
      ]);
      const manager = new AlertManager(sink, () => registry.snapshot());

      registry.increment('gurach_http_requests_total', { method: 'GET', route: '/tracks', status: '200' }, 1);
      await manager.evaluate(new Date('2026-12-26T10:00:00.000Z'));

      for (let index = 0; index < 20; index += 1) {
        registry.increment('gurach_http_requests_total', { method: 'GET', route: '/tracks', status: '500' }, 1);
        registry.observeHistogram('gurach_http_request_duration_seconds', { method: 'GET', route: '/tracks' }, 0.05);
      }
      const fired = await manager.evaluate(new Date('2026-12-26T10:01:00.000Z'));
      const firing = fired.find((envelope) => envelope.alertId === 'http-5xx-burst');
      expect(firing).toBeDefined();
      expect(firing).toMatchObject({
        schemaVersion: 1,
        status: 'firing',
        severity: 'critical',
        rule: 'gurach.http.5xx-rate',
        service: 'api',
        environment: 'local-synthetic',
        ownerRole: 'role-infrastructure',
        communicationRole: 'role-support',
        runbook: 'docs/operations/incident-response.md#mongo-unavailable',
      });
      validateEnvelope(firing!, contract);

      // An idle interval keeps the firing state and suppresses duplicate envelopes.
      const duplicate = await manager.evaluate(new Date('2026-12-26T10:02:00.000Z'));
      expect(duplicate.some((envelope) => envelope.alertId === 'http-5xx-burst')).toBe(false);

      for (let index = 0; index < 40; index += 1) {
        registry.increment('gurach_http_requests_total', { method: 'GET', route: '/tracks', status: '200' }, 1);
        registry.observeHistogram('gurach_http_request_duration_seconds', { method: 'GET', route: '/tracks' }, 0.04);
      }
      const resolved = await manager.evaluate(new Date('2026-12-26T10:03:00.000Z'));
      const recovery = resolved.find((envelope) => envelope.alertId === 'http-5xx-burst');
      expect(recovery).toBeDefined();
      expect(recovery).toMatchObject({
        schemaVersion: 1,
        alertId: 'http-5xx-burst',
        status: 'resolved',
        detectedAt: '2026-12-26T10:01:00.000Z',
      });
      expect(recovery?.annotations.description).toContain('Recovered at 2026-12-26T10:03:00.000Z');
      validateEnvelope(recovery!, contract);

      const fileLines = (await readFile(alertFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as AlertEnvelope);
      expect(fileLines.map((envelope) => envelope.status)).toEqual(['firing', 'resolved']);
      for (const envelope of fileLines) validateEnvelope(envelope, contract);
      expect(await readFile(alertFile, 'utf8')).not.toContain('secret');
      const mode = (await stat(alertFile)).mode & 0o777;
      expect(mode & 0o077).toBe(0);
      const logs = `${stdout.join('')}${stderr.join('')}`;
      expect(logs).toContain('"event":"alert.firing"');
      expect(logs).toContain('"event":"alert.resolved"');
      expect(logs).not.toContain('secret');
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('validates job failure and queue age alerts against the same envelope contract', async () => {
    const contract = loadAlertContract();
    const notifications: AlertEnvelope[] = [];
    const registry = new MetricsRegistry();
    const manager = new AlertManager({ deliver: (envelope) => { notifications.push(envelope); } }, () => registry.snapshot());
    await manager.evaluate(new Date('2026-12-26T11:00:00.000Z'));
    for (const kind of ['upload', 'delete', 'upload']) {
      registry.increment('gurach_background_jobs_total', { kind, outcome: 'failed' }, 1);
      registry.increment('gurach_background_errors_total', { kind, code: 'DecodeFailed' }, 1);
    }
    registry.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'mediaoperations' }, 420);
    registry.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'cacheevents' }, 360);
    await manager.evaluate(new Date('2026-12-26T11:01:00.000Z'));
    expect(notifications.map((envelope) => envelope.alertId).sort()).toEqual([
      'background-job-failures',
      'cache-event-backlog',
      'media-queue-stalled',
    ]);
    for (const envelope of notifications) validateEnvelope(envelope, contract);
  });
});
