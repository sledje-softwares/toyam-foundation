# D — office web app (`apps/web`) security review, 2026-11-28

Scope: all server actions (`"use server"` modules: 15 files, 43 exported actions), the file routes, the middleware and
auth helpers, `?next=`, the flash cookie, the command palette search, the report writers and the browser report build,
`dangerouslySetInnerHTML`, CSV exports, error boundaries, the build output and the headers on hosted
(`https://toyam-web.sledjesoftwares.workers.dev`, web version current on 2026-11-28). No code was changed.

## Findings

| ID | Sev | Claim | Repro | Where |
|----|-----|-------|-------|-------|
| SEC-WEB-1 | Medium | No security headers on any page: no CSP, no `frame-ancestors` / `X-Frame-Options`, no `X-Content-Type-Options`, no `Referrer-Policy`, no HSTS; `X-Powered-By: Next.js` is sent. The signed-in app can be framed (clickjacking on one-click buttons such as Request approval and Send), and an XSS anywhere would have no second barrier. That matters more because the session cookie is readable by scripts (see SEC-WEB-4). `*.dev` is HSTS-preloaded, so HSTS only matters on the firm's domain later. | `curl -sD- -o/dev/null …/login` and `/dashboard` with a session: only `x-powered-by` and Cloudflare headers. `lib/__tests__/sec-config.test.ts` 1a–1e (`it.fails`). | `apps/web/next.config.ts:3-10` (no `headers()`, no `poweredByHeader:false`) |
| SEC-WEB-2 | Low | Sign-in is a server action, so every attempt reaches Supabase Auth from Cloudflare Worker egress IPs and not from the user's IP. Supabase's per-IP limit on sign-ins then either covers many users at once (one attacker can lock out real staff) or never trips for a spread-out attacker. The app has no lockout or CAPTCHA of its own. Not exercised live, because that would lock out the hosted test users. | Read the code; 15 sign-ins via the action on hosted all succeeded. | `apps/web/app/login/actions.ts:15-16` |
| SEC-WEB-3 | Low | `bodySizeLimit: "11mb"` applies to every server action, including anonymous calls. A signed-out POST of 10.5 MB to `/login` with the signIn action id is read in full and answered (4.6 s); 12 MB → 500. Cost and DoS amplification on the Worker. Only the `.docx` upload needs the large limit. | Node script: multipart `_1_pad` of 10.5 MB, `Next-Action: <signIn id>`, no cookie → 200 "Enter your email and password." | `apps/web/next.config.ts:5` |
| SEC-WEB-4 | Low | The auth cookie `sb-<ref>-auth-token` has no `Secure` flag and `Max-Age` of 400 days. Not `HttpOnly`, which @supabase/ssr needs because the browser client builds reports. There is no plain-HTTP path on `*.workers.dev`, but there will be on a custom domain without HSTS. | `Set-Cookie` from the signIn action: `Path=/; Max-Age=34560000; SameSite=lax`. `sec-config.test.ts` SEC-WEB-4 (`it.fails`). | `apps/web/lib/supabase/server.ts:8`, `apps/web/middleware.ts:22` (no `cookieOptions`) |
| SEC-WEB-5 | Low | Changing the password at `/account` needs only the session: there is no current password and no reauthentication, so a stolen session becomes a permanent account takeover. This is already an open question in CLAUDE.md. | Read the code. | `apps/web/app/(app)/account/actions.ts:18` |
| SEC-WEB-6 | Low | Send to insurer takes free-text To/Cc (up to 30 addresses). The case owner can send the approved report, which holds personal data and, since D55, unmasked Aadhaar from OCR text, to any address. The orchestrator's approval does not cover the recipients. | Read the code; `request_report_send` checks only the count and cleans the addresses. | `apps/web/lib/report-send-core.ts:227-228`, `supabase/migrations/20261116100000_report_send.sql` (`request_report_send`) |
| SEC-WEB-7 | Low / design | Report files (PDF/Word) and the Aadhaar masking of embedded photos (D51, D55) are built in the office user's browser and uploaded with their session. The server cannot check that the stored file matches the value snapshot or that the masking ran. A modified client can store any PDF as version n. Overwrite after the fact is blocked (`reports_staff_update` refuses generated objects; there is no delete policy), and the approver sees the actual file. | Read the code. | `apps/web/lib/report-build/browser.ts:78-92`, `run.ts:185-206`, `mask-image.ts` |
| SEC-WEB-8 | Low | A field user (or an inactive profile) who signs in on the web is sent away with `supabase.auth.signOut()`, whose default scope is **global**. That revokes every refresh token of the user, including the field app on their phone, which then has to sign in again (the outbox is held). `/login?error=field` does the same for a field session. | Read the code (auth-js `signOut` default `scope: 'global'`). Not run on hosted, to keep field2's phone signed in. | `apps/web/app/login/actions.ts:26,30`, `apps/web/app/login/page.tsx:25` |
| SEC-WEB-9 | Info | The browser file cache (IndexedDB) keeps verified evidence bytes, including unmasked ID photos, until sign-out, the next visit to the login page, a user switch or 7 idle days. If the browser is closed without signing out on a shared office PC, the files stay on disk. | Read the code. | `apps/web/lib/file-cache/core.ts:10-11` |
| SEC-WEB-10 | Info | Pages that call `notFound()` under a `loading.tsx` answer HTTP 200 (the 404 is streamed). No data leaks; office.test got the not-found body for INV-2026-000002 (office2's case), its task and its report. | `GET /cases/INV-2026-000002` as office.test: 200, flight data holds `NEXT_HTTP_ERROR_FALLBACK;404` and no case data. | Next streaming behaviour |
| SEC-WEB-11 | Info | The `/dev/ui` inline server action (sleeps 1 s, no auth) stays registered in the production build. The page itself 404s. Harmless. | Read the code. | `apps/web/app/(app)/dev/ui/page.tsx:83` |

## Checked and holding

- **`?next=`:** I replayed 14 variants against hosted signIn (`//evil.com`, `/\evil.com`, `https:evil.com`, `/%2F%2F…`, `%2F%2F…`, `javascript:`, tab, `/.//`, `%5C`, double-encoded, `\\evil.com`, `/login?next=…`). All went to `/dashboard`. `/..%2F%2Fevil.com` is kept but resolves to the same origin. More variants are in the unit test.
- **Flash cookie:** a forged `javascript:`, `//`, `/\` or `data:` action link is dropped both when the cookie is decoded and when it is rendered (`safeFlashHref` in the Toaster). The message is rendered as text.
- **CSRF:** Next's Origin check rejects `Origin: https://evil.example`, `null` and a sibling `*.sledjesoftwares.workers.dev` with 500. The session cookie is `SameSite=Lax`.
- **Role gates:** every exported server action calls `requireRole` / `getCurrentProfile` before any data access (static variant scan, 43 actions). On hosted, field2 is refused by `fileCacheLinks` (→ `/forbidden`), gets `[]` from `searchCases` and 403 from `/files/evidence/<id>`, and `/dashboard` sends field2 to `/login?error=field`. Office calling `reassignCaseAction` → `/forbidden`. Anonymous calls via `/login` get `{}`.
- **D44 (office for another office's case, INV-2026-000002):** the case, report and task pages show not-found; `/files/evidence/<id>` → 404; `fileCacheLinks` → "does not exist or you cannot open it"; `fileCacheCaseStatuses` → `[]`; `completeTaskAction` → "task not found"; `createFieldTaskAction` with a tampered `case_id` → "case not found"; `searchCases("INV-2026")` returns only the six cases office.test owns. The actions rely on RLS and on RPC checks (`private.can_manage_case`). That is enough here, because every action reads through the user's session and there is no service-role key in the app.
- **Sessions:** the middleware uses `getClaims()` and the server guards use `getUser()`. `getSession()` is never trusted server-side. An inactive profile is treated as signed out.
- **Secrets:** no service-role key, `sb_secret_`, R2, Gmail, intake or Anthropic secrets in `.next/static`, `.open-next/assets` or the hosted chunks. The only `sb_secret_` hit is supabase-js library code. The client env holds only `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `NEXT_PUBLIC_FIELD_SIGN_IN`.
- **XSS sinks:** there is no `dangerouslySetInnerHTML`, `innerHTML` or `srcdoc` in `apps/web`. The preview is a pdfmake PDF in a blob iframe. Thumbnails become object URLs only for jpeg/png/webp/gif, so an SVG never gets the app origin. The HTML writer escapes every value (`**bold**` markup included) and sniffs the image MIME type; the injection matrix is in `services/intake/test/report-html.test.ts`. The Word writer escapes XML.
- **Palette search:** `escapeSearchTerm` strips the `or()` grammar characters, and the queries run under RLS.
- **Other:** there are no CSV exports. The error boundaries show no `error.message`, and server errors come back as a digest only. The file routes send `no-store`, `no-referrer` and `nosniff`.

## Semgrep

`semgrep --config p/typescript --config p/react --config p/nextjs --config p/secrets --config p/owasp-top-ten apps/web`
(OSS, 117 rules, 322 files): **0 findings**, 0 errors. There was nothing to triage. The rule set has no Next.js server-action or
Supabase-specific rules, so the variant scan and the manual review above cover those.

## Tests added

- `apps/web/lib/__tests__/sec-redirects.test.ts`: the safeNext matrix, loginPathFor, forged flash cookies (all pass).
- `apps/web/app/__tests__/sec-action-gates.test.ts`: a role gate before data access in every server action, found automatically (all pass).
- `apps/web/lib/__tests__/sec-config.test.ts`: headers SEC-WEB-1a–e and the cookie Secure flag SEC-WEB-4 (`it.fails`), body limit SEC-WEB-3 (`it.todo`), anon key only.

## Hosted writes (all as test users, 2026-11-28)

- Supabase Auth sign-ins, which create session rows only: about 20 for office.test (15 through the signIn action, the rest by password grant), 2 for orchestrator.test and 1 for field2.test.
- Refused attempts that wrote nothing: `completeTaskAction` (note `SECTEST-2026-11-28 should fail`), `createFieldTaskAction` (title `SECTEST-2026-11-28`) and `reassignCaseAction` with a staff-note payload (`SECTEST-2026-11-28 must be refused`, refused by the role gate). All of them targeted INV-2026-000002 as office.test.
- Two anonymous oversized sign-in POSTs (10.5 MB and 12 MB, no account).
