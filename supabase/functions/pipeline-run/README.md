# `pipeline-run` — processing pipeline runner (D76)

One-shot runner of the processing pipeline (`docs/10-processing-pipeline.md`): woken by the database, it drains the
job queues under a deadline and exits. Stage code: `services/pipeline/src` + `services/labeller/src` (shared with the
container entry `services/pipeline/src/main.ts`); this folder holds only the Deno glue (`index.ts`). Request handling,
configuration and the secret check live in `services/pipeline/src/edge.ts` and are tested under Node
(`services/pipeline/test/edge.test.ts`, `edge-media.test.ts`).

```
POST /functions/v1/pipeline-run
x-pipeline-secret: <PIPELINE_SECRET>          (verify_jwt = false; no user token: the caller is pg_net)
body: ignored
```

| Answer | When |
|---|---|
| `202 {"accepted":true}` | secret right; the run starts in `EdgeRuntime.waitUntil` |
| `202 {"accepted":true,"already_running":true}` | a run in this isolate is still claiming; it will pick the new jobs up |
| `401 {"error":"unauthorized"}` | header missing or wrong (constant-time compare of SHA-256 digests) |
| `405` | not POST |
| `503 {"error":"misconfigured"}` | configuration errors (logged at start as `config_error`), e.g. `PIPELINE_SECRET` shorter than 32 characters |

Nothing about jobs or files is ever returned; logs are JSON lines with ids, codes, counts and durations only.

## Who calls it

`private.wake_pipeline()` (migration `20261203000000_pipeline_runner.sql`): a statement-level trigger on
`processing_jobs` (insert; update leaving a job queued and due), the `pg_cron` job `pipeline-sweep` every 5 minutes,
debounced to one call per 10 s, a no-op while the Vault secrets are missing. The function also POSTs to itself when a
run ran out of time with work done (`PIPELINE_SELF_URL`, default `$SUPABASE_URL/functions/v1/pipeline-run`).

## A run

1. Every job source in `SOURCES` (`index.ts`) in order, in rounds, until a round does no work or less than
   `PIPELINE_CLAIM_CUTOFF_S` is left (`runSources`, `services/pipeline/src/job-source.ts`).
2. The evidence source (`EvidenceJobSource`) claims with `claim_processing_jobs` (FOR UPDATE SKIP LOCKED) up to
   `PIPELINE_CONCURRENCY` for the enabled stages, runs the stage, completes with `complete_processing_job`; stops
   claiming `PIPELINE_CLAIM_CUTOFF_S` before the deadline; at the deadline (`PIPELINE_DEADLINE_S` after the call
   arrived) aborts what runs — the provider fetch included — and hands it back with `release_processing_job`
   (`deadline_exceeded` log line; `failed` once `max_attempts` is reached). Stale `running` jobs (older than
   `STALE_MINUTES`) are handed back first. `beforeunload` (isolate shutting down) aborts and hands back at once.
3. Labels: **off without `ANTHROPIC_API_KEY`** (or `LABEL_PROVIDER=off`): the `label` stage is not claimed, label jobs
   stay queued, the later stages of those files wait. Set the secret to turn labelling on (Q21 first).

## Registering another job source

```ts
// supabase/functions/pipeline-run/index.ts
export const SOURCES: JobSource[] = [
  evidence,
  mailAnalysisSource(sb, log),        // <- one line per queue
];
```

`JobSource` (`services/pipeline/src/job-source.ts`):
`{ name: string; runOnce(ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<{ worked: number }> }`.
Contract: claim until nothing is left or the deadline is near, abort and hand back at `deadline` or when `signal`
aborts, never throw for one job's failure, return how many jobs were finished or handed back (0 = idle). A source
that throws is logged (`source_failed`) and skipped for the rest of the call.

## Sources registered

`mail_analysis` (D77), `compiled_pdf` (D83: operator-requested PDFs of sent photos, `services/pipeline/src/compiled-pdf/`; needs the
R2 read and write tokens, `COMPILED_PDF=off` turns it off; pdf-lib 1.17.1 is imported from jsDelivr, the self-contained ESM build),
`recording_cut` (D86 piece C: 48 h after an operator's crop save, one file per crop cut from the recording's parts
without re-encoding, then every part erased from R2; `services/pipeline/src/recording-cut-job/`, cutter
`services/pipeline/src/recording-cut/`; needs the R2 **write** token, which it uses for ranged GETs, multipart upload,
copy and delete (`supabase/functions/_shared/r2/s3.ts`); `RECORDING_CUT=off` turns it off and the jobs stay queued),
`fe_signed_copy` (D85: a field operator's signed agreement page photos → one PDF at
`people/{uid}/signed/{copy_id}/{sha}.pdf`, `record_fe_signed_copy_pdf`; `services/pipeline/src/fe-signed-copy/`, same
pdf-lib builder as `compiled_pdf`; every page must be readable, hash-checked and embeddable or the job fails; needs the
R2 read and write tokens, `FE_SIGNED_COPY=off` turns it off and the jobs stay queued),
`evidence`.

## Environment

Same names as `services/pipeline/src/config.ts` (see `services/pipeline/README.md`), with edge defaults and limits:

| Variable | Default | |
|---|---|---|
| `PIPELINE_SECRET` | required (≥ 32 chars) | Same value as the Vault secret `pipeline_run_secret` |
| `PIPELINE_DEADLINE_S` | `110` (20–140) | Abort and hand back after this; free-plan wall clock is 150 s |
| `PIPELINE_CLAIM_CUTOFF_S` | `45` | Stop claiming when less than this is left |
| `PIPELINE_MIN_RUN_S` | `15` | Keep polling an empty queue this long (wakes debounced while the run started) |
| `PIPELINE_PDF_TEXT` | `on` | `off`: `text_extract` jobs end `skipped` / `pdf_text_off` (pdf.js never loaded) |
| `PIPELINE_SELF_URL` | `$SUPABASE_URL/functions/v1/pipeline-run` | Next run when time ran out with work left |
| `PIPELINE_CONCURRENCY` | `2` | 256 MB memory |
| `MAX_FILE_MB` | `20` (≤ 50) | Original / PDF download cap |
| `PDF_MAX_PAGES` | `10` | Text layer pages read (CPU ~2 s per invocation) |
| `STALE_MINUTES` | `5` | No job can run longer than one invocation |
| `LABEL_ORIGINAL_MAX_MB` | `7.5` | Original sent as is (no resizer here) |
| `LABEL_PDF_DOCUMENT_MAX_MB` | `10` | Scanned PDF sent as a document block; `0` = skip such PDFs |
| `ANTHROPIC_API_KEY`, `LABEL_*` | off | As in the container; `LABEL_PROVIDER=manual` is container-only (treated as off) |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_READ_ACCESS_KEY_ID`, `R2_READ_SECRET_ACCESS_KEY` | – | Field files and copies |
| `OCR_ENGINE` | forced `none` | Server OCR dropped on the edge (D76) |
| `RECORDING_CUT` | `on` | `off`: recording cut jobs stay queued (D86) |
| `RECORDING_CUT_MBPS` | `8` (0.5–200) | Assumed R2 throughput each way (MiB/s), to decide whether a crop still fits the run; measure on hosted |
| `RECORDING_CUT_VERIFY_PARTS` | `on` | `off`: skip re-hashing each part against `evidence.sha256` before cutting (~0.5 s CPU per 200 MB) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` come from the platform. The service-role key never leaves the function.

## Deploy (hosted; needs approval)

1. `npx -y supabase@3.1.0 db push --linked --yes` — includes `20261203000000_pipeline_runner.sql` (enables `pg_net`
   and `pg_cron`, creates the wake function, triggers, `release_processing_job`, the 5-minute sweep).
2. Secrets on the function: `npx -y supabase@3.1.0 secrets set PIPELINE_SECRET=<openssl rand -hex 32>` (R2 read
   secrets are already set for `evidence-view`; add `ANTHROPIC_API_KEY` only once Q21 is approved).
3. `npx -y supabase@3.1.0 functions deploy pipeline-run --no-verify-jwt --use-api --yes`.
4. Vault (SQL editor, once; values never in git):
   `select vault.create_secret('https://<ref>.supabase.co/functions/v1/pipeline-run', 'pipeline_run_url');`
   `select vault.create_secret('<the PIPELINE_SECRET value>', 'pipeline_run_secret');`
   Until both exist, nothing calls the function.
5. Check: `select * from net._http_response order by id desc limit 5;` shows `202 {"accepted":true}` after the next
   evidence insert or within 5 minutes; function logs show `run_finished`.

Rotate: set the new `PIPELINE_SECRET`, then `select vault.update_secret((select id from vault.secrets where name =
'pipeline_run_secret'), '<new>');`.

## Verified / not verified

- Bundled with the edge runtime 1.78.1 (`edge-runtime bundle`, the same bundler the CLI uses): 12 MB. Imports outside
  `supabase/functions` (`../../../services/...`) resolve; **not yet deployed**, so `--use-api` bundling of those paths
  is not confirmed on hosted (fallback: deploy with Docker bundling, i.e. without `--use-api`).
- Run in the edge runtime 1.78.1 against the local stack: secret check, 202, PDF text layer (pdf.js from jsDelivr),
  `skipped` for a scan, label jobs left queued without a key; and end to end: evidence insert → trigger →
  `wake_pipeline()` → pg_net → this function → job claimed and completed.
- Not run: a real model call (no key; Q21), the deadline on hosted, R2 reads from the edge, CPU use of a large PDF.
- `recording_cut` (D86): tested with fake database + fake R2 (real signer and client) only. Not run on hosted: R2
  multipart / copy / ranged GET with real credentials, throughput between the function and R2, CPU of a 10-minute crop
  against the 2 s limit, a real MediaRecorder part.
