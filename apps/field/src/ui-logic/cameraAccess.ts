// Camera screen permissions (pure decisions and texts). The screen answers one question when the camera is not
// allowed: "Why can't I take photos and how do I fix it?" with one action (ask again, or open the phone settings).
// Location is asked only after the camera preview is up, and a missing location never blocks a photo.

/** The parts of an expo PermissionResponse these decisions read. */
export interface PermissionLike {
  granted: boolean;
  canAskAgain: boolean;
}

/** loading: permission not read yet · preview: camera allowed · ask: the system prompt can be shown · settings: only the phone settings can turn it on */
export type CameraGate = 'loading' | 'preview' | 'ask' | 'settings';

export function cameraGate(perm: PermissionLike | null | undefined): CameraGate {
  if (!perm) return 'loading';
  if (perm.granted) return 'preview';
  // Android "Only this time" grants come back as not granted with canAskAgain = true on the next open: ask again.
  return perm.canAskAgain ? 'ask' : 'settings';
}

/**
 * Opening the camera is the operator's request for it, so the system prompt is shown once per open without an extra
 * tap. If it is dismissed or denied, the screen stays with its "Allow camera" button.
 */
export function shouldAutoAskCamera(gate: CameraGate, askedThisOpen: boolean): boolean {
  return gate === 'ask' && !askedThisOpen;
}

export interface CameraGateText {
  title: string;
  body: string;
  action: 'ask' | 'settings';
  actionLabel: string;
  dismissLabel: string;
}

export function cameraGateText(gate: CameraGate): CameraGateText | null {
  if (gate === 'ask') {
    return { title: 'Camera access needed', body: 'To photograph evidence for this case.', action: 'ask', actionLabel: 'Allow camera', dismissLabel: 'Not now' };
  }
  if (gate === 'settings') {
    return {
      title: 'Camera is turned off for Toyam Field', body: 'Turn it on in Settings → Permissions → Camera.',
      action: 'settings', actionLabel: 'Open settings', dismissLabel: 'Not now',
    };
  }
  return null;
}

/** wait: not yet (no preview, or permission not read) · ask: show the system prompt · use: read the position · none: photos go without location */
export type LocationStep = 'wait' | 'ask' | 'use' | 'none';

/**
 * Location for the photo metadata: never before the camera preview is showing (so the two system prompts are never
 * stacked), asked at most once per camera open, and a refusal only means photos are sent without location.
 */
export function locationStep(input: { previewReady: boolean; perm: PermissionLike | null | undefined; askedThisOpen: boolean }): LocationStep {
  if (!input.previewReady || !input.perm) return 'wait';
  if (input.perm.granted) return 'use';
  if (input.perm.canAskAgain && !input.askedThisOpen) return 'ask';
  return 'none';
}
