import { signIn, USERS, TARGET } from './lib.mjs';
for (const k of Object.keys(USERS)) { try { const s = await signIn(k); console.log(TARGET, k, 'ok', s.user.id, s.user.app_metadata?.role); } catch (e) { console.log(k, e.message); } }
