// D85: the FE's joining rows for a screen (thin hook; logic in view.ts). Loaded on focus; online only.
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { fetchJoining } from './api';
import type { JoiningData } from './types';
import { joiningView, type JoiningView } from './view';

export interface JoiningState {
  data: JoiningData | null;
  view: JoiningView | null;
  /** first load finished (with or without data) */
  loaded: boolean;
  /** the last load failed (offline, or the server has no D85 yet) */
  failed: boolean;
  reload: () => Promise<JoiningData | null>;
}

export function useJoining(withPhotos: boolean): JoiningState {
  const [data, setData] = useState<JoiningData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);

  const reload = useCallback(async () => {
    const d = await fetchJoining(withPhotos);
    if (!live.current) return d;
    if (d) setData(d);
    setFailed(!d);
    setLoaded(true);
    return d;
  }, [withPhotos]);

  useFocusEffect(useCallback(() => {
    live.current = true;
    void reload();
    return () => { live.current = false; };
  }, [reload]));

  const view = useMemo(() => (data ? joiningView(data) : null), [data]);
  return { data, view, loaded, failed, reload };
}
