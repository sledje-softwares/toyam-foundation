// Public auth settings (what any anonymous client can learn) + anonymous sign-in attempt.
import { URL_, ANON, TARGET, log, short } from './lib.mjs';
const s = await (await fetch(`${URL_}/auth/v1/settings`, { headers: { apikey: ANON } })).json();
log(TARGET, 'settings', JSON.stringify({ disable_signup: s.disable_signup, mailer_autoconfirm: s.mailer_autoconfirm, phone_autoconfirm: s.phone_autoconfirm, anonymous: s.external?.anonymous_users, email: s.external?.email, phone: s.external?.phone, sms_provider: s.sms_provider, saml: s.saml_enabled, enabled_ext: Object.entries(s.external || {}).filter(([, v]) => v).map(([k]) => k) }));
const anon = await fetch(`${URL_}/auth/v1/signup`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: '{}' });
log('anonymous sign-in (empty signup body)', anon.status, short(await anon.text(), 200));
