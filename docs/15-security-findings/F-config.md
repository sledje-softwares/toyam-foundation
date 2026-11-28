# F - secrets, configuration, supply chain (audit 2026-11-28, read-only)

Method: git history sweep (all refs, 177 commits), semgrep p/secrets (0 findings, 638 files), manual config review, Supabase advisors + read-only SQL on hosted `tsephhjfppmyccufmewb`, `npm audit --omit=dev`. The supply-chain-risk-auditor tool was NOT run (manual review only).

## Findings

| ID | Sev | Claim | Location | Fix |
|---|---|---|---|---|
| SEC-CFG-1 | Medium | Real case data (insurer mail PDFs, sample reports, .eml fixtures, photos) tracked in git and history; breaks rule 7 / Q18 | `icici lombard/*.pdf` (3), `reliance od/*.pdf` (5), `services/intake/test/fixtures/*.eml` (8), `fixtures/report/photo-*.jpg`; first in commit 7dc7f6c | Replace by synthetic fixtures; `git filter-repo` before any push or sharing; verify the fixtures are anonymised |
| SEC-CFG-2 | Medium | Web app sends no security headers (no CSP, X-Frame-Options/frame-ancestors, HSTS, nosniff, Referrer-Policy); staff app shows claim data, files | `apps/web/next.config.ts`, `middleware.ts` | Add headers in next.config / middleware; at least frame-ancestors 'none', nosniff, referrer policy; CSP report-only first |
| SEC-CFG-3 | Medium | Hosted Auth: leaked-password protection off (advisor); open sign-up was enabled on hosted per CLAUDE.md (not verifiable via SQL; 6 users, none anonymous) | hosted Auth settings | Turn off sign-up, enable leaked-password check, set min length 10 + complexity to match `config.toml` |
| SEC-CFG-4 | Medium | Field APK release build signed with the debug keystore (password `android` in build.gradle); keystore copy `~/toyam-apk-build/debug.keystore` mode 644. Anyone can build an update that installs over the app | `apps/field/android/app/build.gradle:100-115` (generated, gitignored); signing plugin absent from `apps/field/plugins` | Dedicated release keystore (private, backed up), signingConfig via a config plugin, chmod 600 |
| SEC-CFG-5 | Low | Android `allowBackup="true"` (SecureStore rules limit it, but sqlite outbox with case files/comments is backed up) | generated AndroidManifest; set `android.allowBackup:false` in `app.json` | Set false, or exclude `*.db` and file cache in backup rules |
| SEC-CFG-6 | Low | Workspace named `field` collides with the public npm package `field` (npm audit reports "critical prototype pollution", a false positive on the symlink, but a dependency-confusion risk if the workspace link breaks) | `apps/field/package.json` name | Rename to `@toyam/field` |
| SEC-CFG-7 | Low | Gmail app password in plaintext in repo-root `.env` (gitignored, never committed, verified) | `/.env` | Remove per Next steps 5(f); keep only in Worker secrets |
| SEC-CFG-8 | Low | Worker manual-trigger secret compared with `!==` (not constant time); endpoint public | `services/intake/worker/index.ts:86` | Reuse the constant-time compare |
| SEC-CFG-9 | Low | Production R2 CORS rule allows `http://localhost:3000` | `config/r2-cors.json` | Drop localhost in the production bucket rule |
| SEC-CFG-10 | Low | Deno imports use floating `npm:@supabase/supabase-js@2` in 7 places and there is no `deno.lock` | `supabase/functions/**` | Pin exact version, commit a lock file |
| SEC-CFG-11 | Info | Local `config.toml` has fixed test OTPs (919800000001/2 = 123456) and sign-up off; not applied to hosted | `supabase/config.toml` | Keep out of hosted config; confirm hosted phone provider remains off |

Verified OK: no `.env*` ever committed; `.gitignore` covers `.env`, `apps/field/android`, `.dev.vars`, bakeoff output; no secret values in history (only the AWS documentation example key in a presign test and the public local-demo anon key in `apps/field/.env.example`); intake function fails closed when `INTAKE_SECRET` is empty (`safeEqual` rejects empty); `verify_jwt=false` only on intake, field-drain, report-send, each with in-function secrets; `enable_signup=false`, `jwt_expiry` 3600, refresh rotation on locally; release manifest has no cleartext flag (cleartext only in debug manifests); MainActivity is the only exported component; background location blocked. report-send defaults to test mode.

## Hosted Supabase
Advisors (security): field_devices RLS with no policy (INFO, by design), citext in public (WARN), `rls_auto_enable()` SECURITY DEFINER executable by anon and authenticated (WARN, Supabase's own event-trigger function), 44 SECURITY DEFINER RPCs executable by authenticated (WARN, by design; each must check role internally, other agents' scope), leaked-password protection disabled (WARN). Performance advisors were not fetched.
SQL: all public/private tables have RLS except `private.drain_rate` and `private.drain_lock`, which have no grants to anon/authenticated; all views in public are security_invoker; anon holds no table privileges; the only anon-executable public functions are citext/regexp helpers; every SECURITY DEFINER function in public/private sets search_path.

## Supply chain
`npm audit --omit=dev`: 4 moderate (minimatch ReDoS via @expo/fingerprint, expo, expo-share-intent: build-time tooling) plus the false-positive `field` item (SEC-CFG-6). Lockfile: all registry resolutions come from registry.npmjs.org (workspaces excepted). Deno: only supabase-js (floating major) and postal-mime 4.2.1.

## Not checked
Live hosted Auth settings (sign-up, JWT expiry, SMTP, password rules: no Management API access), Worker/Function secret values and deployed Worker vars, R2 bucket CORS as deployed, performance advisors, install-script review of transitive npm packages, `~/toyam-*` copies beyond permissions.
