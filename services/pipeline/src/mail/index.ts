// Mail analysis job source (D77). One job per insurer email linked to a case (queued by the database): one model
// pass (Claude Haiku 5.5) over the mail text and ALL its attachments, in calls of at most 20 files, which labels the
// attachments the file-name rule missed (record_llm_labels via record_email_analysis; their per-file label jobs are
// finished `skipped`, so the model is not called twice) and suggests field-work items for the office (staff only).
//
// JobSource contract (../job-source.ts): claims one job at a time while at least `minCallMs` is left before the
// deadline; a call that would cross the deadline is aborted and the job handed back (release: attempt not charged);
// progress survives a hand-back (files already sent or skipped are not sent again). Without a model (no
// ANTHROPIC_API_KEY, or MAIL_ANALYSIS=off) nothing is claimed: the jobs stay queued (Q21).
//
// Registration in supabase/functions/pipeline-run/index.ts (SOURCES):
//   mailAnalysisSource(createMailDeps(sb, Deno.env.toObject(), config.workerId)),
import type { JobSource } from '../job-source.ts';
import { DeadlineExceeded } from '../job-source.ts';
import type { Logger } from '../log.ts';
import { errorText } from '../log.ts';
import { DEFAULT_LIMITS, isPdfBytes, planFiles, sha256Hex, sniffImage, toBase64 } from './files.ts';
import type { MailLimits, PlannedFile } from './files.ts';
import { buildMailSystemPrompt, buildMailText, callInstruction, checklistKeys, DEFAULT_BODY_CHARS, fileIntro, MAIL_PROMPT_VERSION, standardKeys } from './prompt.ts';
import { parseMailAnswer } from './parse.ts';
import { createAnthropicMailModel, DEFAULT_MAIL_MODEL, DEFAULT_MAX_OUTPUT, mailCost, ModelHttpError } from './model.ts';
import type { ContentBlock, MailModel, MailReply } from './model.ts';
import { createSupabaseMailDb, MailStoreError } from './db.ts';
import type { MailContext, MailDb, MailJob, MailRecord, MailSupabase } from './db.ts';

export { createSupabaseMailDb, createAnthropicMailModel, MAIL_PROMPT_VERSION };
export type { MailDb, MailModel };

export interface MailSourceOptions {
  limits: MailLimits;
  /** do not start a model call with less than this left before the deadline */
  minCallMs: number;
  /** one call at most (a hung call is a failure, retried with back-off) */
  callTimeoutMs: number;
  bodyChars: number;
  leaseMinutes: number;
  /** jobs claimed per runOnce at most */
  jobsPerRun: number;
}

export const DEFAULT_OPTIONS: MailSourceOptions = {
  limits: DEFAULT_LIMITS,
  minCallMs: 60_000,
  callTimeoutMs: 100_000,
  bodyChars: DEFAULT_BODY_CHARS,
  leaseMinutes: 15,
  jobsPerRun: 3,
};

export interface MailSourceDeps {
  db: MailDb;
  /** null = mail analysis off: jobs stay queued */
  model: MailModel | null;
  workerId: string;
  offReason?: string;
  options?: Partial<MailSourceOptions>;
  now?: () => number;
}

type Outcome = 'done' | 'skipped' | 'failed' | 'handed_back';

class Unusable extends Error {}

export function mailAnalysisSource(deps: MailSourceDeps): JobSource {
  const opts: MailSourceOptions = { ...DEFAULT_OPTIONS, ...(deps.options ?? {}) };
  const limits = { ...DEFAULT_LIMITS, ...opts.limits, maxBlocks: Math.min(Math.max(opts.limits.maxBlocks, 1), 20) };
  const now = deps.now ?? (() => Date.now());
  const { db, workerId } = deps;
  let offLogged = false;

  async function callModel(model: MailModel, req: Parameters<MailModel['call']>[0], deadline: number, outer: AbortSignal): Promise<MailReply> {
    const ctrl = new AbortController();
    const onOuter = () => ctrl.abort(outer.reason ?? new Error('runner stopping'));
    if (outer.aborted) onOuter();
    outer.addEventListener('abort', onOuter, { once: true });
    const untilDeadline = Math.max(deadline - now(), 0);
    const timer = setTimeout(() => ctrl.abort(untilDeadline <= opts.callTimeoutMs ? new DeadlineExceeded() : new Error('model call timed out')),
      Math.min(untilDeadline, opts.callTimeoutMs));
    try {
      return await model.call(req, ctrl.signal);
    } catch (err) {
      if (ctrl.signal.aborted) throw ctrl.signal.reason ?? err;
      throw err;
    } finally {
      clearTimeout(timer);
      outer.removeEventListener('abort', onOuter);
    }
  }

  async function runJob(job: MailJob, model: MailModel, ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<Outcome> {
    const { log } = ctx;
    const modelKey = `${model.provider}/${model.model}`;
    let pendingSkips: MailRecord['skipped'] = [];
    const record = (r: Partial<MailRecord>) => db.record(job.id, workerId, {
      model: modelKey, provider: model.provider, prompt_version: MAIL_PROMPT_VERSION, sent: [], skipped: pendingSkips, labels: [], suggestions: [], ...r,
    });
    try {
      const c: MailContext = await db.context(job.id);
      if (c.case.status === 'closed' || c.case.status === 'cancelled') {
        await db.complete(job.id, workerId, 'skipped', 'case_closed');
        return 'skipped';
      }
      const done = new Set([...c.job.files_sent, ...c.job.files_skipped.map((s) => s.evidence_id)]);
      const plan = planFiles(c.files, done, limits);
      pendingSkips = [...plan.skipped];
      const system = buildMailSystemPrompt(c);
      const codes = new Set(c.categories.map((x) => x.code));
      const fieldKeys = new Set(c.sections.flatMap((s) => s.fields.map((f) => f.key)));
      const keys = checklistKeys(c.checklist);
      const standard = standardKeys(c.checklist);
      const names = new Map(c.categories.map((x) => [x.code, x.name]));
      const mail = buildMailText(c.email, c.files.length, opts.bodyChars);
      let calls = c.job.calls;
      const chunks: PlannedFile[][] = plan.chunks.length ? plan.chunks : calls === 0 ? [[]] : [];

      for (let i = 0; i < chunks.length; i++) {
        if (ctx.signal.aborted || ctx.deadline - now() < opts.minCallMs) {
          if (pendingSkips.length) await record({});
          await db.release(job.id, workerId);
          log.log('info', 'mail_job_handed_back', { job_id: job.id, case_id: job.case_id, calls, reason: 'deadline' });
          return 'handed_back';
        }
        const content: ContentBlock[] = [{ type: 'text', text: mail.text, cache_control: { type: 'ephemeral' } }];
        const sent: PlannedFile[] = [];
        for (const f of chunks[i]) {
          const skip = (reason: string) => pendingSkips.push({ evidence_id: f.file.evidence_id, reason });
          let bytes: Uint8Array;
          try {
            bytes = await db.download(f.file.storage_backend, f.file.storage_path as string,
              f.kind === 'pdf' ? limits.maxPdfBytes : limits.maxImageBytes);
          } catch (err) {
            if (err instanceof MailStoreError && !err.retryable) { skip('download_refused'); continue; }
            throw err;
          }
          if ((await sha256Hex(bytes)) !== f.file.sha256.toLowerCase()) { skip('hash_mismatch'); continue; }
          if (f.kind === 'pdf') {
            if (!isPdfBytes(bytes)) { skip('not_a_pdf'); continue; }
            content.push({ type: 'text', text: fileIntro(f, names) },
              { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: toBase64(bytes) } });
          } else {
            const img = sniffImage(bytes);
            if (!img) { skip('not_an_image'); continue; }
            if (Math.max(img.width, img.height) > limits.maxImagePx) { skip('image_too_large_px'); continue; }
            content.push({ type: 'text', text: fileIntro(f, names) },
              { type: 'image', source: { type: 'base64', media_type: img.mime, data: toBase64(bytes) } });
          }
          sent.push(f);
        }
        if (sent.length === 0 && chunks[i].length > 0 && calls > 0) continue;   // nothing left to show in this part
        content.push({ type: 'text', text: callInstruction(sent, i + 1, chunks.length, c.files.length) });

        let reply: MailReply;
        try {
          reply = await callModel(model, { system, content, meta: { job_id: job.id, case_id: job.case_id, files: sent.length, part: i + 1, parts: chunks.length } },
            ctx.deadline, ctx.signal);
        } catch (err) {
          log.log('warn', 'model_call', { job_id: job.id, case_id: job.case_id, stage: 'mail_analysis', model: modelKey, ok: false,
            files: sent.length, error: errorText(err) });
          throw err;
        }
        const labelFiles = new Map(sent.filter((f) => f.label).map((f) => [f.n, f.file.evidence_id]));
        const answer = parseMailAnswer(reply.text, { labelFiles, codes, fieldKeys, checklist: keys, standard });
        const cost = mailCost(model.provider, model.model, reply.usage);
        log.log('info', 'model_call', {
          job_id: job.id, case_id: job.case_id, stage: 'mail_analysis', model: modelKey, part: i + 1, parts: chunks.length,
          files: sent.length, files_to_label: labelFiles.size, ok: answer.ok, stop_reason: reply.stopReason,
          labels: answer.labels.length, suggestions: answer.suggestions.length, problems: answer.problems.length,
          redactions: mail.redactions, input_tokens: reply.usage.input_tokens, cached_read_tokens: reply.usage.cached_tokens,
          cache_write_tokens: reply.usage.cache_write_tokens, output_tokens: reply.usage.output_tokens, cost_usd: cost, latency_ms: reply.latencyMs,
        });
        if (!answer.ok) throw new Unusable(`unusable_answer: ${answer.problems[0] ?? reply.stopReason ?? ''}`);
        const out = await record({
          sent: sent.map((f) => f.file.evidence_id),
          labels: answer.labels.map((l) => ({
            evidence_id: l.evidence_id,
            result: {
              pipeline_version: MAIL_PROMPT_VERSION, model: modelKey,
              labels: l.answer.labels, fields: l.answer.fields, needs_detail: l.answer.needs_detail,
              detail_reason: l.answer.detail_reason, description: l.answer.description, transcript: null,
              details: l.answer.details.length ? l.answer.details : null,   // D78
            },
          })),
          suggestions: answer.suggestions,
          usage: { ...reply.usage, cost_usd: cost, latency_ms: reply.latencyMs, ok: true, error_code: null },
        });
        pendingSkips = [];
        calls++;
        log.log('info', 'mail_results_recorded', { job_id: job.id, case_id: job.case_id, labelled: out.labelled, suggestions: out.suggestions });
      }
      if (pendingSkips.length) await record({});
      await db.complete(job.id, workerId, 'done');
      return 'done';
    } catch (err) {
      if (ctx.signal.aborted || (err as { name?: string } | null)?.name === 'DeadlineExceeded') {
        await db.release(job.id, workerId).catch((e) => log.log('error', 'mail_release_failed', { job_id: job.id, error: errorText(e) }));
        log.log('info', 'mail_job_handed_back', { job_id: job.id, case_id: job.case_id, reason: ctx.signal.aborted ? 'aborted' : 'deadline' });
        return 'handed_back';
      }
      const reason = err instanceof ModelHttpError ? `http_${err.status}` : err instanceof Unusable ? err.message : errorText(err);
      await db.complete(job.id, workerId, 'failed', reason.slice(0, 300))
        .catch((e) => log.log('error', 'mail_complete_failed', { job_id: job.id, error: errorText(e) }));
      log.log('warn', 'mail_job_failed', { job_id: job.id, case_id: job.case_id, error: reason.slice(0, 300) });
      return 'failed';
    }
  }

  return {
    name: 'mail_analysis',
    async runOnce(ctx) {
      if (!deps.model) {
        if (!offLogged) ctx.log.log('warn', 'mail_analysis_off', { reason: deps.offReason ?? 'no model configured' });
        offLogged = true;
        return { worked: 0 };
      }
      let worked = 0;
      while (worked < opts.jobsPerRun && !ctx.signal.aborted && ctx.deadline - now() >= opts.minCallMs) {
        const [job] = await db.claim(1, workerId, opts.leaseMinutes);
        if (!job) break;
        const outcome = await runJob(job, deps.model, ctx);
        worked++;
        if (outcome === 'handed_back') break;
      }
      return { worked };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Configuration from the environment
// ---------------------------------------------------------------------------------------------

function num(v: string | undefined, def: number, min: number, max: number): number {
  const x = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(x) ? Math.min(Math.max(x, min), max) : def;
}

/** Options and model from env: ANTHROPIC_API_KEY, MAIL_ANALYSIS (on|off), MAIL_MODEL, MAIL_MAX_OUTPUT_TOKENS, MAIL_EFFORT,
 *  MAIL_MIN_CALL_S, MAIL_CALL_TIMEOUT_S, MAIL_MAX_BLOCKS, MAIL_CHUNK_MB, MAIL_BODY_CHARS, MAIL_LEASE_MINUTES, MAIL_JOBS_PER_RUN. */
export function mailConfigFromEnv(env: Record<string, string | undefined>, fetchFn?: Parameters<typeof createAnthropicMailModel>[0]['fetch']):
    { model: MailModel | null; offReason: string | null; options: MailSourceOptions } {
  const options: MailSourceOptions = {
    limits: {
      ...DEFAULT_LIMITS,
      maxBlocks: Math.round(num(env.MAIL_MAX_BLOCKS, DEFAULT_LIMITS.maxBlocks, 1, 20)),
      chunkBytes: Math.round(num(env.MAIL_CHUNK_MB, DEFAULT_LIMITS.chunkBytes / 1e6, 1, 22) * 1e6),
    },
    minCallMs: num(env.MAIL_MIN_CALL_S, DEFAULT_OPTIONS.minCallMs / 1000, 5, 600) * 1000,
    callTimeoutMs: num(env.MAIL_CALL_TIMEOUT_S, DEFAULT_OPTIONS.callTimeoutMs / 1000, 10, 600) * 1000,
    bodyChars: Math.round(num(env.MAIL_BODY_CHARS, DEFAULT_BODY_CHARS, 500, 100_000)),
    leaseMinutes: Math.round(num(env.MAIL_LEASE_MINUTES, DEFAULT_OPTIONS.leaseMinutes, 1, 120)),
    jobsPerRun: Math.round(num(env.MAIL_JOBS_PER_RUN, DEFAULT_OPTIONS.jobsPerRun, 1, 20)),
  };
  const mode = (env.MAIL_ANALYSIS ?? 'on').trim().toLowerCase();
  if (mode === 'off') return { model: null, offReason: 'MAIL_ANALYSIS=off', options };
  const key = (env.ANTHROPIC_API_KEY ?? '').trim();
  if (!key) return { model: null, offReason: 'no ANTHROPIC_API_KEY (Q21): mail jobs stay queued', options };
  const effort = env.MAIL_EFFORT === 'low' || env.MAIL_EFFORT === 'medium' || env.MAIL_EFFORT === 'high' ? env.MAIL_EFFORT : undefined;
  return {
    model: createAnthropicMailModel({
      apiKey: key, model: (env.MAIL_MODEL ?? '').trim() || DEFAULT_MAIL_MODEL,
      maxTokens: Math.round(num(env.MAIL_MAX_OUTPUT_TOKENS, DEFAULT_MAX_OUTPUT, 1024, 64_000)), effort,
      ...(fetchFn ? { fetch: fetchFn } : {}),
    }),
    offReason: null,
    options,
  };
}

/** Everything the runner needs from its Supabase client (service role) and env. */
export function createMailDeps(sb: MailSupabase, env: Record<string, string | undefined>, workerId: string): MailSourceDeps {
  const cfg = mailConfigFromEnv(env);
  return { db: createSupabaseMailDb(sb), model: cfg.model, workerId: `${workerId}-mail`.slice(0, 100), offReason: cfg.offReason ?? undefined, options: cfg.options };
}
