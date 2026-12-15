// "Acknowledge" on the alarm notification opens toyamalert://sos/<id>?ack=<token>: the alert screen acknowledges at once
// and shows the result. The token is made and checked by the native alarm (AlarmStore.ackToken), so a link from a web
// page or another app can open the screen but never acknowledge.
import { useEffect, useEffectEvent, useRef } from 'react';
import { alarmNative } from '../alarm/native';

export function useAckLink(id: string, token: string | undefined, acknowledge: () => Promise<void>): void {
  const used = useRef<string | null>(null);
  const run = useEffectEvent(acknowledge);
  useEffect(() => {
    if (!token || !alarmNative || used.current === token) return;
    used.current = token;
    void alarmNative.checkAckToken(id, token).then((ok) => (ok ? run() : undefined), () => undefined);
  }, [id, token]);
}
