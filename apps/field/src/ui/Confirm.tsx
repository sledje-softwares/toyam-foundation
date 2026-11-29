// In-app confirm sheet that returns a promise. Android Back / backdrop = cancel.
//   const confirm = useConfirm();
//   if (!(await confirm({ title: 'Remove this file?', confirmLabel: 'Remove', tone: 'danger' }))) return;
//   const reason = await confirm({ title: 'Cancel task?', confirmLabel: 'Cancel task', reason: { label: 'Reason' } });
//   if (reason === null) return;   // cancelled; otherwise the trimmed reason text
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Text, TextInput, View } from 'react-native';
import { colors, s, space, tones, typo } from '../theme';
import { canConfirm, reasonHint, type ConfirmReason, type ConfirmTone } from '../ui-logic/confirm';
import { BottomSheet } from './BottomSheet';
import { Icon } from './Icon';
import { Button } from './kit';
import { playHaptic } from './haptics';

export type { ConfirmReason, ConfirmTone } from '../ui-logic/confirm';

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** default "OK" */
  confirmLabel?: string;
  /** default "Cancel" */
  cancelLabel?: string;
  /** danger = red confirm button (deleting, removing); warning = amber note; default = primary */
  tone?: ConfirmTone;
}

export interface ConfirmFn {
  /** resolves true on Confirm, false on Cancel / Back / backdrop */
  (o: ConfirmOptions & { reason?: undefined }): Promise<boolean>;
  /** with a reason input: resolves the trimmed reason, or null when cancelled */
  (o: ConfirmOptions & { reason: ConfirmReason }): Promise<string | null>;
}

type Req = { o: ConfirmOptions & { reason?: ConfirmReason }; resolve: (v: boolean | string | null) => void };

const Ctx = createContext<ConfirmFn | null>(null);

export function useConfirm(): ConfirmFn {
  const c = useContext(Ctx);
  if (!c) throw new Error('useConfirm() needs <ConfirmProvider> (mounted in app/_layout.tsx)');
  return c;
}

export function ConfirmProvider({ children }: { children?: ReactNode }) {
  const [req, setReq] = useState<Req | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const current = useRef<Req | null>(null);

  const finish = useCallback((ok: boolean, reasonText = '') => {
    const r = current.current;
    if (!r) return;
    current.current = null;
    setOpen(false);
    r.resolve(r.o.reason ? (ok ? reasonText.trim() : null) : ok);
  }, []);

  const request = useCallback((o: Req['o']) => new Promise<boolean | string | null>((resolve) => {
    // a new request replaces an open one, which counts as cancelled
    const prev = current.current;
    if (prev) prev.resolve(prev.o.reason ? null : false);
    const r: Req = { o, resolve };
    current.current = r;
    setReq(r);
    setText('');
    setOpen(true);
    if (o.tone === 'danger' || o.tone === 'warning') playHaptic('warning');
  }), []);
  const confirm = request as ConfirmFn;

  const o = req?.o;
  const ok = canConfirm(o?.reason, text);
  const hint = reasonHint(o?.reason, text);
  return (
    <Ctx.Provider value={confirm}>
      {children}
      <BottomSheet visible={open} onClose={() => finish(false)} title={o?.title}>
        {o ? (
          <View style={{ gap: space.md }}>
            {o.body ? (
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                {o.tone === 'warning' ? <Icon name="alert" size={20} color={tones.needs.fg} style={{ marginTop: 1 }} /> : null}
                <Text style={[typo.body, { flex: 1, color: o.tone === 'warning' ? tones.needs.fg : colors.text }]}>{o.body}</Text>
              </View>
            ) : null}
            {o.reason ? (
              <View style={{ gap: space.xs }}>
                <Text style={typo.bodyStrong}>{o.reason.label}</Text>
                <TextInput
                  value={text} onChangeText={setText} multiline autoFocus
                  maxLength={o.reason.maxLength ?? 300}
                  placeholder={o.reason.placeholder} placeholderTextColor={colors.text3}
                  accessibilityLabel={o.reason.label}
                  style={[s.input, { minHeight: 88, paddingVertical: space.md, textAlignVertical: 'top' }]}
                />
                {hint && text.length > 0 ? <Text style={typo.meta}>{hint}</Text> : null}
              </View>
            ) : null}
            <View style={{ gap: space.md, marginTop: space.sm }}>
              <Button
                label={o.confirmLabel ?? 'OK'} tone={o.tone === 'danger' ? 'danger' : undefined}
                disabled={!ok} onPress={() => finish(true, text)}
              />
              <Button label={o.cancelLabel ?? 'Cancel'} variant="secondary" onPress={() => finish(false)} />
            </View>
          </View>
        ) : null}
      </BottomSheet>
    </Ctx.Provider>
  );
}
