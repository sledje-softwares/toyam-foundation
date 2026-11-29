// Pull to refresh in the app's colours, plus a hook that runs an async refresh once at a time.
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, type RefreshControlProps } from 'react-native';
import { colors } from '../theme';

/** RefreshControl with the theme spinner colours. */
export function ThemedRefreshControl(props: RefreshControlProps) {
  return <RefreshControl colors={[colors.primary]} tintColor={colors.primary} progressBackgroundColor={colors.card} {...props} />;
}

/**
 * `{ refreshing, onRefresh }` around an async function; a second pull while one runs is ignored; errors are passed to
 * `onError` (e.g. a snackbar) instead of being thrown.
 *   const r = useRefresh(load, (e) => snackbar.show({ message: 'Could not refresh', kind: 'error' }));
 *   <FlatList refreshControl={<ThemedRefreshControl {...r} />} … />
 */
export function useRefresh(fn: () => Promise<unknown>, onError?: (e: unknown) => void) {
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);
  const latest = useRef({ fn, onError });
  useEffect(() => { latest.current = { fn, onError }; });
  const onRefresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    latest.current.fn()
      .catch((e: unknown) => latest.current.onError?.(e))
      .finally(() => { running.current = false; setRefreshing(false); });
  }, []);
  return { refreshing, onRefresh };
}
