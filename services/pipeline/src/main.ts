// Container entry point: `node src/main.ts` (Node >= 22.18, type stripping). One always-on container (D38). Since D76
// the hosted pipeline runs as the edge function supabase/functions/pipeline-run (same stages and job core); this
// entry stays for a container (manual model, server OCR sidecar, sharp resizing, page rendering).
import { hostname } from 'node:os';
import { createClient } from '@supabase/supabase-js';
import { loadConfig, describeConfig } from './config.ts';
import { createLogger, errorText } from './log.ts';
import { createSupabaseDb } from './db.ts';
import { createObjectStore } from './storage.ts';
import { createNodePdfTools, createSharpResizer } from './media-node.ts';
import { createManualModel } from './manual-model.ts';
import { createHttpEngine, createNoneEngine } from './ocr-engine.ts';
import { assembleHandlers } from './assemble.ts';
import { Worker } from './worker.ts';
import { healthStatus, startHealthServer } from './health.ts';

const { config, errors, warnings } = loadConfig({ ...process.env, WORKER_ID: process.env.WORKER_ID || `pipeline-${hostname()}` });
const log = createLogger({ level: config.logLevel });
for (const w of warnings) log.log('warn', 'config_warning', { message: w });
if (errors.length) {
  for (const e of errors) log.log('error', 'config_error', { message: e });
  process.exit(2);
}

const sb = createClient(config.supabaseUrl, config.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { headers: { 'x-client-info': 'toyam-pipeline' } },
});
const db = createSupabaseDb(sb);
const { handlers, stages } = assembleHandlers(config, {
  db,
  store: createObjectStore({ r2: config.r2, supabase: sb }),
  log,
  pdf: createNodePdfTools(),
  resizer: createSharpResizer(),
  ocrEngine: config.ocr.engine === 'http' && config.ocr.url
    ? createHttpEngine({ url: config.ocr.url, token: config.ocr.token ?? undefined, timeoutMs: config.ocr.timeoutMs })
    : createNoneEngine(),
  manualModel: () => createManualModel({ dir: config.label.manualDir as string, name: config.label.manualName, timeoutMs: config.label.manualTimeoutMs }),
});

const worker = new Worker(db, handlers, log, {
  workerId: config.workerId, stages, concurrency: config.concurrency, pollMs: config.pollMs, maxIdleMs: config.maxIdleMs,
  staleMinutes: config.staleMinutes, shutdownGraceMs: config.shutdownGraceMs,
});

const health = config.healthPort
  ? startHealthServer(config.healthPort, () => healthStatus(worker.stats, { label_mode: config.label.mode, ocr_engine: config.ocr.engine },
      Date.now(), Math.max(60_000, config.maxIdleMs * 3)))
  : null;

log.log('info', 'starting', describeConfig(config));
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.log('info', 'shutdown', { signal });
  await worker.stop();
  health?.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.log('error', 'unhandled_rejection', { error: errorText(err) }));

worker.start().catch((err) => {
  log.log('error', 'worker_crashed', { error: errorText(err) });
  process.exit(1);
});
