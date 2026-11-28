// Security test harness (agent B, 2026-11-28). Attacker = anon key + user JWTs only.
// TARGET=local (default) or TARGET=hosted. Hosted logins are read at runtime from
// ~/toyam-hosted-test-logins.txt (tab separated: role, email, password); never printed.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

export const TARGET = process.env.TARGET || 'local';
export const TAG = 'SECTEST-2026-11-28';

let cfg;
if (TARGET === 'hosted') {
  cfg = {
    url: 'https://tsephhjfppmyccufmewb.supabase.co',
    // Publishable (public) key, same as in the web bundle.
    anon: process.env.SB_ANON || 'sb_publishable_rt_bT9CU60zHGWMhTj0jng_h4GNbrDB',
  };
} else {
  const env = execSync('npx -y supabase@3.1.0 status -o env 2>/dev/null', {
    cwd: new URL('../..', import.meta.url).pathname, encoding: 'utf8' });
  const get = (k) => (env.match(new RegExp(`^${k}="(.*)"$`, 'm')) || [])[1];
  cfg = { url: get('API_URL'), anon: get('ANON_KEY'), publishable: get('PUBLISHABLE_KEY') };
}
export const URL_ = cfg.url;
export const ANON = cfg.anon;

const LOCAL_USERS = {
  admin: { email: 'admin@example.com' },
  orchestrator: { email: 'orchestrator@example.com' },
  office: { email: 'office@example.com' },        // Uma
  office2: { email: 'office2@example.com' },      // Neel
  field1: { phone: '919800000001' },              // Farid: cases 1,2,7,11
  field2: { phone: '919800000002' },              // Fatima: 6,9
  field3: { phone: '919800000003' },              // Feroz: 8,10
};
function hostedUsers() {
  const out = {};
  const lines = readFileSync(`${homedir()}/toyam-hosted-test-logins.txt`, 'utf8').split('\n');
  let officeN = 0;
  for (const l of lines) {
    if (!l.trim() || l.startsWith('#')) continue;
    const [role, email, password] = l.split('\t');
    let key = role;
    if (role === 'office') key = officeN++ ? 'office2' : 'office';
    if (role === 'field') key = 'field2';
    out[key] = { email, password };
  }
  return out;
}
export const USERS = TARGET === 'hosted' ? hostedUsers() : LOCAL_USERS;

const tokenCache = {};
export async function signIn(who) {
  if (tokenCache[who]) return tokenCache[who];
  const u = USERS[who];
  if (!u) throw new Error(`no user ${who} on ${TARGET}`);
  const body = { password: u.password || 'DevPassw0rd!' };
  if (u.email) body.email = u.email; else body.phone = u.phone;
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.access_token) throw new Error(`sign-in ${who} failed: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  tokenCache[who] = j;
  return j;
}
export async function jwt(who) { return (await signIn(who)).access_token; }

export async function rest(token, method, path, { body, headers = {}, profile } = {}) {
  const h = { apikey: ANON, 'content-type': 'application/json', ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (profile) { h['Accept-Profile'] = profile; h['Content-Profile'] = profile; }
  const r = await fetch(`${URL_}/rest/v1/${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, headers: r.headers };
}
export const rpc = (token, fn, args = {}) => rest(token, 'POST', `rpc/${fn}`, { body: args });

export function short(x, n = 300) { const s = typeof x === 'string' ? x : JSON.stringify(x); return s.length > n ? s.slice(0, n) + '…' : s; }
export function log(...a) { console.log(...a); }
