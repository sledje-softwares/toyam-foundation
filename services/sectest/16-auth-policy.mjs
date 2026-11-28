// Sign-in error messages (enumeration) and password policy (weak password on own account; restored
// immediately if it is accepted). No emails are triggered (no signup / recover / OTP calls).
import { URL_, ANON, USERS, signIn, log, short, TARGET } from './lib.mjs';
const who = process.env.WHO || 'field2';
const tok = async (body) => { const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return `${r.status} ${short(await r.text(), 120)}`; };
const u = USERS[who];
const idf = u.email ? { email: u.email } : { phone: u.phone };
log(TARGET, 'existing user, wrong password :', await tok({ ...idf, password: 'Wrong-Passw0rd-xyz' }));
log(TARGET, 'unknown user                  :', await tok(u.email ? { email: 'nobody-sectest@example.invalid', password: 'Wrong-Passw0rd-xyz' } : { phone: '919899999999', password: 'Wrong-Passw0rd-xyz' }));
const s = await signIn(who);
for (const weak of ['aaaaaaaa', 'password1', 'Abcdefgh1']) {
  const r = await fetch(`${URL_}/auth/v1/user`, { method: 'PUT', headers: { apikey: ANON, authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ password: weak }) });
  const txt = await r.text();
  log(`weak password ${weak.padEnd(10)} -> ${r.status} ${short(txt, 160)}`);
  if (r.ok) {
    const back = await fetch(`${URL_}/auth/v1/user`, { method: 'PUT', headers: { apikey: ANON, authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ password: u.password || 'DevPassw0rd!' }) });
    log('  RESTORED original password ->', back.status); break;
  }
}
