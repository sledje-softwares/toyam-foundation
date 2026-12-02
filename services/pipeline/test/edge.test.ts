// D76: the edge runner core: configuration, the shared-secret check, the HTTP handler, job sources, deadline handling.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkPipelineSecret, createRunnerState, handlePipelineRequest, loadEdgeConfig, runPipeline } from '../src/edge.ts';
import type { RunnerDeps } from '../src/edge.ts';
import { EvidenceJobSource } from '../src/evidence-source.ts';
import type { Handler } from '../src/evidence-source.ts';
import { DeadlineExceeded, isDeadlineAbort, runSources } from '../src/job-source.ts';
import type { JobSource } from '../src/job-source.ts';
import { assembleHandlers } from '../src/assemble.ts';
import { createNoneEngine } from '../src/ocr-engine.ts';
import { memoryLogger } from '../src/log.ts';
import { FakeDb, FakeStore, fakePdf, job } from './fakes.ts';

const SECRET = 's'.repeat(40);
const BASE = { SUPABASE_URL: 'http://kong:8000', SUPABASE_SERVICE_ROLE_KEY: 'srk', PIPELINE_SECRET: SECRET };

describe('edge configuration', () => {
  test('labelling stays off without ANTHROPIC_API_KEY: the label stage is not claimed at all', () => {
    const { config, errors, edge } = loadEdgeConfig(BASE, 'abc');
    assert.deepEqual(errors, []);
    assert.equal(config.label.mode, 'off');
    const { stages, handlers } = assembleHandlers(config, {
      db: new FakeDb(), store: new FakeStore(), log: memoryLogger(), pdf: fakePdf(), resizer: null, ocrEngine: createNoneEngine(),
    });
    assert.deepEqual(stages, ['text_extract', 'ocr', 'field_suggest']);
    assert.equal(handlers.label, undefined);
    assert.equal(config.workerId, 'pipeline-run-abc');
    assert.deepEqual([config.concurrency, config.maxOriginalBytes, config.pdfMaxPages, config.staleMinutes], [2, 20 * 1024 * 1024, 10, 5]);
    assert.deepEqual([edge.deadlineMs, edge.claimCutoffMs, edge.minRunMs, edge.pdfText], [110_000, 45_000, 15_000, true]);
    assert.equal(edge.selfUrl, 'http://kong:8000/functions/v1/pipeline-run');
  });

  test('setting the key is all it takes to turn labels on (anthropic, Haiku then Sonnet)', () => {
    const { config } = loadEdgeConfig({ ...BASE, ANTHROPIC_API_KEY: 'k' }, 'x');
    assert.equal(config.label.mode, 'api');
    assert.equal(config.label.primary?.model, 'claude-haiku-5-5');
    const { stages } = assembleHandlers(config, {
      db: new FakeDb(), store: new FakeStore(), log: memoryLogger(), pdf: fakePdf(), resizer: null, ocrEngine: createNoneEngine(),
    });
    assert.ok(stages.includes('label'));
  });

  test('manual model and server OCR are container-only; secret and limits are checked', () => {
    const m = loadEdgeConfig({ ...BASE, LABEL_PROVIDER: 'manual', OCR_ENGINE: 'http', OCR_URL: 'http://x' }, 'x');
    assert.equal(m.config.label.mode, 'off');
    assert.equal(m.config.ocr.engine, 'none');
    assert.equal(m.warnings.filter((w) => /container-only|OCR_ENGINE is ignored/.test(w)).length, 2);
    assert.ok(loadEdgeConfig({ ...BASE, PIPELINE_SECRET: 'short' }, 'x').errors.some((e) => /PIPELINE_SECRET/.test(e)));
    assert.ok(loadEdgeConfig({ ...BASE, PIPELINE_DEADLINE_S: '200' }, 'x').errors.some((e) => /PIPELINE_DEADLINE_S/.test(e)));
    assert.ok(loadEdgeConfig({ ...BASE, MAX_FILE_MB: '200' }, 'x').errors.some((e) => /at most 50/.test(e)));
    const long = loadEdgeConfig({ ...BASE, ANTHROPIC_API_KEY: 'k', LABEL_ESCALATION_MAX_TOKENS: '40000' }, 'x');
    assert.ok(long.warnings.some((w) => /may not finish within/.test(w)), 'warns about long transcripts on the free plan');
  });
});

describe('shared secret', () => {
  test('constant-time check: right secret only; empty expected secret refuses everything', async () => {
    assert.equal(await checkPipelineSecret(SECRET, SECRET), true);
    assert.equal(await checkPipelineSecret(SECRET + 'x', SECRET), false);
    assert.equal(await checkPipelineSecret('', SECRET), false);
    assert.equal(await checkPipelineSecret(null, SECRET), false);
    assert.equal(await checkPipelineSecret('', ''), false);
  });
});

function deps(over: Partial<RunnerDeps> = {}): RunnerDeps & { waited: Promise<unknown>[] } {
  const waited: Promise<unknown>[] = [];
  const { edge } = loadEdgeConfig(BASE, 'x');
  return {
    edge, sources: [], log: memoryLogger(), configErrors: [], waitUntil: (p) => { waited.push(p); }, waited, ...over,
  };
}
const post = (secret: string | null, method = 'POST') =>
  new Request('http://x/functions/v1/pipeline-run', { method, headers: secret === null ? {} : { 'x-pipeline-secret': secret }, ...(method === 'POST' ? { body: '{}' } : {}) });

describe('HTTP handler', () => {
  test('405 / 401 / 503 before any work; 202 and the run goes to waitUntil', async () => {
    const d = deps();
    const st = createRunnerState();
    assert.equal((await handlePipelineRequest(post(SECRET, 'GET'), d, st)).status, 405);
    assert.equal((await handlePipelineRequest(post(null), d, st)).status, 401);
    assert.equal((await handlePipelineRequest(post('wrong'), d, st)).status, 401);
    assert.equal(d.waited.length, 0);
    assert.equal((await handlePipelineRequest(post(SECRET), deps({ configErrors: ['x'] }), st)).status, 503);
    const r = await handlePipelineRequest(post(SECRET), d, st);
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { accepted: true });
    assert.equal(d.waited.length, 1);
  });

  test('a second call while a run still claims is a no-op; after the run a new one starts', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const src: JobSource = { name: 'slow', runOnce: async () => { await gate; return { worked: 0 }; } };
    const d = deps({ sources: [src] });
    const st = createRunnerState();
    assert.equal((await handlePipelineRequest(post(SECRET), d, st)).status, 202);
    const again = await handlePipelineRequest(post(SECRET), d, st);
    assert.deepEqual(await again.json(), { accepted: true, already_running: true });
    assert.equal(d.waited.length, 1);
    release();
    await d.waited[0];
    assert.equal((await handlePipelineRequest(post(SECRET), d, st)).status, 202);
    assert.equal(d.waited.length, 2);
  });

  test('a run that ran out of time with work done starts the next run (POST to itself with the secret)', async () => {
    let t = 0;
    const calls: Array<{ url: string; secret: string | null }> = [];
    const src: JobSource = { name: 'busy', runOnce: async (ctx) => { t = ctx.deadline - 1000; return { worked: 3 }; } };
    const d = deps({
      sources: [src], now: () => t,
      fetch: async (url, init) => { calls.push({ url, secret: new Headers(init.headers).get('x-pipeline-secret') }); return new Response('{}', { status: 202 }); },
    });
    const s = await runPipeline(d, 0);
    assert.equal(s.chained, true);
    assert.deepEqual(calls, [{ url: 'http://kong:8000/functions/v1/pipeline-run', secret: SECRET }]);

    t = 0;
    const idle: JobSource = { name: 'idle', runOnce: async () => ({ worked: 0 }) };
    const s2 = await runPipeline(deps({ sources: [idle], now: () => t, fetch: async () => { throw new Error('must not chain'); } }), 0);
    assert.equal(s2.chained, false);
  });
});

describe('job sources (registration point for other queues)', () => {
  test('runSources runs every source in rounds until a round does nothing; a throwing source is isolated', async () => {
    const order: string[] = [];
    let left = 2;
    const a: JobSource = { name: 'evidence', runOnce: async () => { order.push('evidence'); return { worked: left-- > 0 ? 1 : 0 }; } };
    const b: JobSource = { name: 'mail', runOnce: async () => { order.push('mail'); throw new Error('mail table missing'); } };
    const log = memoryLogger();
    const out = await runSources([a, b], { deadline: Date.now() + 60_000, signal: new AbortController().signal, log });
    assert.deepEqual(order, ['evidence', 'mail', 'evidence', 'evidence']);
    assert.deepEqual(out.map((r) => [r.name, r.worked, r.error]), [['evidence', 2, null], ['mail', 0, 'mail table missing']]);
    assert.ok(log.lines.some((l) => l.event === 'source_failed' && l.source === 'mail'));
  });

  test('no source starts when less than minRoundMs is left', async () => {
    let ran = false;
    const a: JobSource = { name: 'a', runOnce: async () => { ran = true; return { worked: 0 }; } };
    await runSources([a], { deadline: Date.now() + 1000, signal: new AbortController().signal, log: memoryLogger() }, { minRoundMs: 5000 });
    assert.equal(ran, false);
  });
});

const src = (db: FakeDb, handlers: Partial<Record<string, Handler>>, over: Record<string, unknown> = {}) =>
  new EvidenceJobSource(db, handlers, { workerId: 'pipeline-run-t', stages: ['text_extract', 'label', 'ocr', 'field_suggest'], concurrency: 2,
    claimCutoffMs: 50, pollMs: 5, staleMinutes: 5, ...over });

describe('evidence source under a deadline', () => {
  test('drains the queue and returns; worked counts finished jobs', async () => {
    const db = new FakeDb();
    db.queue = [job({ id: 1 }), job({ id: 2, stage: 'field_suggest' }), job({ id: 3 })];
    const s = src(db, { label: async () => ({ status: 'done' }), field_suggest: async () => ({ status: 'skipped', reason: 'x' }) });
    const r = await s.runOnce({ deadline: Date.now() + 10_000, signal: new AbortController().signal, log: memoryLogger() });
    assert.equal(r.worked, 3);
    assert.equal(db.completed.length, 3);
    assert.deepEqual(db.claimCalls[0].stages, ['label', 'field_suggest'], 'only stages with a handler are claimed');
  });

  test('stops claiming inside the cutoff; at the deadline running jobs are aborted and handed back', async () => {
    const db = new FakeDb();
    db.queue = [job({ id: 1 }), job({ id: 2 }), job({ id: 3 })];
    const seen: boolean[] = [];
    const h: Handler = (_j, signal) => new Promise((_res, rej) => {
      signal.addEventListener('abort', () => { seen.push(isDeadlineAbort(signal)); rej(new Error('aborted')); });
    });
    const log = memoryLogger();
    const s = src(db, { label: h }, { claimCutoffMs: 60 });
    const t0 = Date.now();
    const r = await s.runOnce({ deadline: t0 + 100, signal: new AbortController().signal, log });
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(db.claimCalls.length, 1, 'claimed once (2 = concurrency), then the cutoff stopped claiming');
    assert.deepEqual(seen, [true, true]);
    assert.deepEqual(db.released.map((x) => x.id), [1, 2]);
    assert.match(db.released[0].reason, /^deadline: /);
    assert.equal(db.completed.length, 0, 'not counted as failures');
    assert.equal(r.worked, 2);
    const lines = log.lines.filter((l) => l.event === 'deadline_exceeded');
    assert.equal(lines.length, 2);
    assert.equal(lines[0].level, 'warn');
    assert.match(String(lines[0].message), /LABEL_ESCALATION_MAX_TOKENS/);
    assert.equal(db.queue.length, 1, 'job 3 was never claimed');
  });

  test('a job handed back at max_attempts ends failed: logged as an error', async () => {
    const db = new FakeDb();
    db.releaseAnswer = 'failed';
    db.queue = [job({ id: 7, attempts: 4 })];
    const log = memoryLogger();
    const s = src(db, { label: (_j, signal) => new Promise((_r, rej) => signal.addEventListener('abort', () => rej(new Error('x')))) }, { claimCutoffMs: 10 });
    await s.runOnce({ deadline: Date.now() + 30, signal: new AbortController().signal, log });
    const l = log.lines.find((x) => x.event === 'deadline_exceeded')!;
    assert.equal(l.level, 'error');
    assert.equal(l.final, true);
  });

  test('a handler that still answers after the deadline abort completes normally (escalation deferred)', async () => {
    const db = new FakeDb();
    db.queue = [job({ id: 1 })];
    const s = src(db, { label: (_j, signal) => new Promise((res) => signal.addEventListener('abort', () => res({ status: 'done', reason: 'escalation_deferred' }))) }, { claimCutoffMs: 10 });
    await s.runOnce({ deadline: Date.now() + 30, signal: new AbortController().signal, log: memoryLogger() });
    assert.deepEqual(db.completed, [{ id: 1, status: 'done', error: 'escalation_deferred' }]);
    assert.deepEqual(db.released, []);
  });

  test('minRunMs: an empty queue is polled for a while, so jobs whose wake-up was debounced are picked up', async () => {
    const db = new FakeDb();
    const s = src(db, { label: async () => ({ status: 'done' }) }, { minRunMs: 80, pollMs: 5 });
    setTimeout(() => { db.queue.push(job({ id: 11 })); }, 30);
    const r = await s.runOnce({ deadline: Date.now() + 10_000, signal: new AbortController().signal, log: memoryLogger() });
    assert.equal(r.worked, 1);
    assert.equal(db.completed[0].id, 11);
  });

  test('stale running jobs (older than staleMinutes) are handed back once per call at most every 5 minutes', async () => {
    const db = new FakeDb();
    db.runningJobs = [{ id: 5, locked_by: 'pipeline-run-old', locked_at: new Date(Date.now() - 10 * 60_000).toISOString() },
                      { id: 6, locked_by: 'pipeline-run-other', locked_at: new Date().toISOString() }];
    const s = src(db, { label: async () => ({ status: 'done' }) });
    await s.runOnce({ deadline: Date.now() + 10_000, signal: new AbortController().signal, log: memoryLogger() });
    await s.runOnce({ deadline: Date.now() + 10_000, signal: new AbortController().signal, log: memoryLogger() });
    assert.deepEqual(db.completed, [{ id: 5, status: 'failed', error: 'stale: no worker finished the job' }]);
  });

  test('DeadlineExceeded is recognised as the abort reason', () => {
    const c = new AbortController();
    c.abort(new DeadlineExceeded());
    assert.equal(isDeadlineAbort(c.signal), true);
    const d = new AbortController();
    d.abort(new Error('stop'));
    assert.equal(isDeadlineAbort(d.signal), false);
    assert.equal(isDeadlineAbort(undefined), false);
  });
});
