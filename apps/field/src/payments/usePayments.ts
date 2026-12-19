// D93: the operator's payments (and fees) for a screen. Loaded when the screen gets focus and again whenever the app
// returns to the foreground (no push yet, docs/27). Online only: a failed load keeps what was shown.
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { FieldFee, FieldPayment } from '../ui-logic/payments';
import { fetchFees, fetchPayments } from './api';

export interface PaymentsState {
  /** null until the server answered once (or when it never did) */
  payments: FieldPayment[] | null;
  fees: FieldFee[] | null;
  loaded: boolean;
  /** the last load failed (no signal, or the server has no accounting yet) */
  failed: boolean;
  reload: () => Promise<boolean>;
}

/** `caseId`: only that case. `withFees`: also the agreed fees (case info row). */
export function usePayments(o: { caseId?: string; withFees?: boolean } = {}): PaymentsState {
  const { caseId, withFees = false } = o;
  const [payments, setPayments] = useState<FieldPayment[] | null>(null);
  const [fees, setFees] = useState<FieldFee[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const reload = useCallback(async () => {
    const [p, f] = await Promise.all([fetchPayments(caseId), withFees ? fetchFees(caseId) : Promise.resolve(null)]);
    if (!live.current) return !!p;
    if (p) setPayments(p);
    if (f) setFees(f);
    setFailed(!p);
    setLoaded(true);
    return !!p;
  }, [caseId, withFees]);

  useFocusEffect(useCallback(() => {
    void reload();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void reload(); });
    return () => sub.remove();
  }, [reload]));

  return { payments, fees, loaded, failed, reload };
}
