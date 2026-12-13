# `sos-sms` — SOS by SMS (D90 decision 9)

Spec: `docs/26-sos.md` (decision 9, "Edge functions", "SMS body", Setup step 4, Q39). When the internet path fails
(no confirmation within 20 s, or no network), the field app sends an SMS to the firm's SOS number
(`EXPO_PUBLIC_SOS_SMS_NUMBER`). The SMS provider (Q39) calls this webhook; it raises the SOS like the internet path,
so every Toyam Alert phone rings. No phone calls anywhere.

```
POST /functions/v1/sos-sms?key=<SOS_SMS_WEBHOOK_KEY>        (verify_jwt = false)
```

## Provider adapters (`SOS_SMS_PROVIDER`, default `generic`)

`generic` — `Content-Type: application/json` or `application/x-www-form-urlencoded` (others: JSON tried, then form):

| field | |
|---|---|
| `from` | sender number as the provider gives it (required) |
| `text` | SMS text (required) |
| `id` | provider message id (optional; without it: `h:` + SHA-256 of from + text + minute, first 40 hex) |
| `received_at` | ISO 8601 receive time (optional; otherwise the server time) |

A real provider gets its own adapter in `supabase/functions/_shared/sos/sms-adapters.ts` once chosen (Q39).

## SMS body (the field app sends exactly this; ≤ 160 GSM-7 characters)

```
TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z
          |        |                 |   |   fix time UTC HHMM + Z (latest past occurrence ≤ 24 h before receipt,
          |        |                 |   |   10 min clock skew allowed); without it the receive time is used
          |        |                 |   battery %
          |        |                 accuracy in metres
          |        lat,lon (5 decimals) or the word nofix
          short id = first 8 hex of the phone's client_sos_id (lower case)
```

`formatSosSms()` in `_shared/sos/sms.ts` builds it. Parser: case-insensitive, extra spaces, `lat, lon` with a space,
parts missing or in another order after the short id. Text that starts with `TOYAM SOS` always raises (no location
when the rest does not parse); anything else is recorded as `not_sos` and raises nothing.

## Answers

| Status | When |
|---|---|
| 405 | not POST |
| 503 `not_configured` | `SOS_SMS_WEBHOOK_KEY` missing / shorter than 24 characters, or unknown `SOS_SMS_PROVIDER` |
| 401 `unauthorized` | wrong or missing `?key=` (constant-time compare) |
| 200 `{ ok: true, outcome: "invalid" }` | valid key but no usable SMS in the request (missing from / text, body over 16 KB) |
| 200 `{ ok: true, outcome, duplicate, sos_id, acknowledged }` | handled (see outcomes) |
| 500 `internal` | the database failed: the provider may retry (idempotent on the message id) |

After a valid key the answer is always 200 except on a database failure, so a provider never retries forever.

Outcomes (`raise_sos_by_sms`, all recorded in `sos_sms_messages`):

- `raised` — new SOS (`source = 'sms'`, `sms_short_id`, `client_sos_id` = short id + random rest), location stored as
  `sos_fix`, the dispatcher is woken;
- `joined` — the FE's SOS with the same short id (within 2 days, **also when already acknowledged**: no new alarm),
  else the FE's open SOS; the location (if any) is added once (deterministic point id);
- `not_sos`, `unknown_sender` (no **active field operator** whose `profiles.phone` matches; logged as
  `sos_sms_unknown_sender`), `ambiguous_sender` (several match; logged the same way), `rate_limited` (10 SMS from
  that number in the last 10 minutes) — nothing raised;
- a provider message id seen before answers the first outcome with `duplicate: true`.

Numbers are compared as E.164 (`private.phone_e164` / `normaliseIndianPhone`): spaces, dashes, dots, brackets
removed; `+…` and `00…` international; 10 digits (optionally after a leading 0) or `91` + 10 digits → `+91…`.

The internet path joins the same SOS: a later `raise` whose `client_sos_id` starts with the short id of an SMS-raised
SOS of that FE answers that SOS (`joined: true`, possibly `acknowledged: true`).

## Server side

```
public.raise_sos_by_sms(p_provider text, p_provider_message_id text, p_from text, p_body text,
                        p_received_at timestamptz, p_is_sos boolean, p_short_id text,
                        p_location jsonb, p_battery integer) → jsonb      -- service role only
→ { outcome, duplicate, sos_id, profile_id } + (when an SOS is involved) the status object
  { raised_at, received_at, acknowledged, acknowledged_at, acknowledged_by_name, ack_note, stored, rejected }
```

`p_location` = `{ lat, lon, accuracy_m?, battery_pct?, recorded_at }` or null. `22023` for a missing provider /
message id. Table `sos_sms_messages` (provider, provider_message_id unique together, from_raw, from_e164, body,
provider_received_at, received_at, profile_id, sos_id, outcome): staff read, never changed or deleted.
Migration `20261213100000_sos.sql`, pgTAP `70_sos.test.sql`.

Logs: `{"event":"sos_sms" | "sos_sms_unknown_sender", outcome, duplicate, from: "*********0001", provider,
has_location}` — the number masked to its last 4 digits, never the key.
Logic: `_shared/sos/sms.ts`, `sms-adapters.ts`, `sms-handler.ts`; tests `services/intake/test/sos-sms.test.ts`.

An SMS can come from a spoofed number; the worst case is a false alarm that an orchestrator acknowledges. No device
secret travels by SMS.

Deploy: `functions deploy sos-sms --no-verify-jwt`; secrets `SOS_SMS_WEBHOOK_KEY`, optional `SOS_SMS_PROVIDER`.
