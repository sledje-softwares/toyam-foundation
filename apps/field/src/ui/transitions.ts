// Screen transitions for expo-router Stacks: slide for pushes, fade for modal-like screens, none with reduce motion.
import { useMemo } from 'react';
import { useReducedMotion } from './motion';

export type StackAnimation = 'slide_from_right' | 'fade' | 'fade_from_bottom' | 'none';

/** `{ push, modal }` animation names to put in Stack screen options. */
export function useStackAnimation(): { push: StackAnimation; modal: StackAnimation; reduced: boolean } {
  const reduced = useReducedMotion();
  return useMemo(() => ({
    push: reduced ? 'none' : 'slide_from_right',
    modal: reduced ? 'none' : 'fade',
    reduced,
  }), [reduced]);
}
