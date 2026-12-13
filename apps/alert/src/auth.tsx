// Session + the signed-in person's role. Field operators are refused at sign-in (docs/26 "Office phone"), and signed out
// if their role changes. The role is cached in SecureStore so the app opens offline (the ring does not depend on JS).
import type { Session } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { asRole, signInRefusal, type Role } from './lib/roles';
import { supabase } from './lib/supabase';
import { fetchProfile } from './server';

export interface Profile {
  userId: string;
  role: Role;
  fullName: string | null;
}

type AuthState = {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  /** error message for the screen, or null on success */
  signIn: (email: string, password: string) => Promise<string | null>;
  /** plain sign-out; the app's Sign out (AlarmProvider) unregisters the phone first */
  signOutSession: () => Promise<void>;
};

const PROFILE_KEY = 'toyam_alert_profile';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const Ctx = createContext<AuthState | null>(null);

async function readCachedProfile(userId: string): Promise<Profile | null> {
  try {
    const raw = await SecureStore.getItemAsync(PROFILE_KEY);
    const p = raw ? (JSON.parse(raw) as Partial<Profile>) : null;
    const role = asRole(p?.role);
    return p && p.userId === userId && role ? { userId, role, fullName: p.fullName ?? null } : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  const signOutSession = useCallback(async () => {
    await SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => undefined);
    setProfile(null);
    await supabase.auth.signOut();
  }, []);

  // load (or refresh) the profile for the current session
  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      return;
    }
    const userId = s.user.id;
    const cached = await readCachedProfile(userId);
    if (cached) setProfile(cached);
    const res = await fetchProfile(userId);
    if (!res.ok) return; // offline: keep the cached role
    if (signInRefusal(res.value)) {
      await signOutSession();
      return;
    }
    const role = asRole(res.value.role);
    if (!role) return;
    const p: Profile = { userId, role, fullName: res.value.full_name };
    setProfile(p);
    await SecureStore.setItemAsync(PROFILE_KEY, JSON.stringify(p)).catch(() => undefined);
  }, [signOutSession]);

  useEffect(() => {
    let alive = true;
    void supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return;
      setSession(data.session);
      await loadProfile(data.session);
      if (alive) setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_OUT') setProfile(null);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const signIn = useCallback(async (emailRaw: string, password: string) => {
    const email = emailRaw.trim().toLowerCase();
    if (!EMAIL.test(email)) return 'Enter your work email.';
    if (!password) return 'Enter your password.';
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.user || !data.session) {
      return error && /fetch|network/i.test(error.message)
        ? 'Could not reach the server. Check your internet and try again.'
        : 'The email or password is not right. Please try again.';
    }
    const res = await fetchProfile(data.user.id);
    if (!res.ok) {
      await supabase.auth.signOut();
      return 'Could not check your account. Try again.';
    }
    const refusal = signInRefusal(res.value);
    if (refusal) {
      await supabase.auth.signOut();
      return refusal;
    }
    const p: Profile = { userId: data.user.id, role: asRole(res.value.role)!, fullName: res.value.full_name };
    await SecureStore.setItemAsync(PROFILE_KEY, JSON.stringify(p)).catch(() => undefined);
    setProfile(p);
    setSession(data.session);
    return null;
  }, []);

  const value = useMemo(
    () => ({ session, profile, loading, signIn, signOutSession }),
    [session, profile, loading, signIn, signOutSession],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
