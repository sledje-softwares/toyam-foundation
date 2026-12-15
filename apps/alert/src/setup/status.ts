// Home status card ("Will this phone ring?") and the first-run setup steps (docs/26 "Office phone" screens 1–2).
// Pure: tested in status.test.ts. Inputs come from the native module's getSetup() and the registration state.

export interface NativeSetup {
  /** app notifications allowed (Android 13+ permission, or not blocked in settings) */
  notifications: boolean;
  /** the "SOS alarms" channel is on at high importance */
  channel: boolean;
  /** full-screen intent allowed (always true before Android 14) */
  fullScreen: boolean;
  /** battery optimisation off ("Unrestricted") */
  battery: boolean;
  online: boolean;
  /** this build has google-services.json (FCM can start) */
  firebase: boolean;
  sdk: number;
  /** RECEIVE_SMS granted (decision 11: rings for an SOS sent by SMS with no internet) */
  sms: boolean;
  /** the phone can receive SMS at all (false on a Wi-Fi-only tablet, or a build before decision 11) */
  telephony: boolean;
}

export type Registration = 'unknown' | 'registering' | 'registered' | 'failed' | 'refused' | 'no_push';

export type FixAction = 'notifications' | 'channel' | 'full_screen' | 'battery' | 'register' | 'recheck' | 'sms';

export interface Problem {
  key: string;
  title: string;
  text: string;
  fix: { label: string; action: FixAction } | null;
}

export interface StatusCard {
  state: 'loading' | 'on' | 'off';
  title: string;
  line: string;
  /** stop this phone from ringing: each with its fix */
  problems: Problem[];
  /** it rings, but less reliably / not over the lock screen */
  warnings: Problem[];
}

export function parseNativeSetup(v: unknown): NativeSetup | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const b = (k: string) => r[k] === true;
  return {
    notifications: b('notifications'),
    channel: b('channel'),
    fullScreen: b('fullScreen'),
    battery: b('battery'),
    online: b('online'),
    firebase: b('firebase'),
    sdk: typeof r.sdk === 'number' ? r.sdk : 0,
    sms: b('sms'),
    telephony: b('telephony'),
  };
}

/** Android 15: the SMS permission of an app installed from a file is blocked until "Allow restricted settings" */
export const SMS_RESTRICTED_SDK = 35;
export const SMS_RESTRICTED_HELP = 'If Android blocks it: in App info tap ⋮ (top right), "Allow restricted settings", then '
  + 'Permissions, SMS, Allow.';

const P = {
  noNative: {
    key: 'no_native', title: 'This build cannot ring',
    text: 'The alarm part is missing. Install the Toyam Alert app from the office.', fix: null,
  },
  noFirebase: {
    key: 'no_firebase', title: 'Push is not set up in this build',
    text: 'SOS rings only while this app is open. Ask for the Toyam Alert app with push.', fix: null,
  },
  notifications: {
    key: 'notifications', title: 'Notifications are off',
    text: 'An SOS would sound, but nothing on the screen shows who needs help or where.',
    fix: { label: 'Turn on', action: 'notifications' },
  },
  channel: {
    key: 'channel', title: 'SOS alarms are turned down',
    text: 'In Android settings the "SOS alarms" notifications are off or not set to pop up.',
    fix: { label: 'Open settings', action: 'channel' },
  },
  notRegistered: {
    key: 'not_registered', title: 'This phone is not registered',
    text: 'The office cannot reach this phone yet.', fix: { label: 'Register', action: 'register' },
  },
  registering: {
    key: 'registering', title: 'Registering this phone…', text: 'This takes a few seconds.', fix: null,
  },
  offline: {
    key: 'offline', title: 'No internet',
    text: 'An SOS cannot reach this phone until it is back online.', fix: { label: 'Check again', action: 'recheck' },
  },
  fullScreen: {
    key: 'full_screen', title: 'Full-screen alerts are off',
    text: 'It rings, but the alert cannot show over the lock screen.',
    fix: { label: 'Allow', action: 'full_screen' },
  },
  battery: {
    key: 'battery', title: 'Battery saver may delay alerts',
    text: 'Set Battery to "Unrestricted" for Toyam Alert.', fix: { label: 'Open settings', action: 'battery' },
  },
  sms: {
    key: 'sms', title: 'Cannot read SOS SMS',
    text: 'Without internet this phone does not ring for an SOS sent by SMS.', fix: { label: 'Allow', action: 'sms' },
  },
} satisfies Record<string, Problem>;

export function statusCard(input: { native: boolean; setup: NativeSetup | null; registration: Registration }): StatusCard {
  if (!input.native) {
    return { state: 'off', title: 'Not ready for SOS', line: 'Fix the item below.', problems: [P.noNative], warnings: [] };
  }
  const s = input.setup;
  if (!s) return { state: 'loading', title: 'Checking this phone…', line: '', problems: [], warnings: [] };
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  if (!s.firebase || input.registration === 'no_push') problems.push(P.noFirebase);
  if (!s.notifications) problems.push(P.notifications);
  else if (!s.channel) problems.push(P.channel);
  if (s.firebase && input.registration !== 'no_push') {
    if (input.registration === 'failed' || input.registration === 'refused') problems.push(P.notRegistered);
    else if (input.registration === 'registering' || input.registration === 'unknown') warnings.push(P.registering);
  }
  if (!s.online) problems.push(P.offline);
  if (!s.fullScreen) warnings.push(P.fullScreen);
  if (!s.battery) warnings.push(P.battery);
  if (s.telephony && !s.sms) {
    warnings.push(s.sdk >= SMS_RESTRICTED_SDK ? { ...P.sms, text: `${P.sms.text} ${SMS_RESTRICTED_HELP}` } : P.sms);
  }
  if (problems.length === 0) {
    return { state: 'on', title: 'Alerts are on', line: 'This phone rings for SOS from field staff.', problems, warnings };
  }
  return {
    state: 'off',
    title: 'Not ready for SOS',
    line: problems.length === 1 ? 'Fix the item below.' : `Fix the ${problems.length} items below.`,
    problems,
    warnings,
  };
}

// ------------------------------------------------------------------ first-run steps

export type StepKey = 'notifications' | 'full_screen' | 'battery' | 'sms';

export interface Step {
  key: StepKey;
  title: string;
  body: string;
  action: string;
  done: boolean;
}

/** Only the steps this phone needs: notifications 13+, full-screen 14+, battery always, SMS when it can receive SMS. */
export function setupSteps(s: NativeSetup): Step[] {
  const steps: Step[] = [];
  if (s.sdk >= 33) {
    steps.push({
      key: 'notifications', title: 'Allow notifications', action: 'Allow notifications', done: s.notifications && s.channel,
      body: 'The SOS alert shows as a notification: who needs help and where. Without it the phone only sounds.',
    });
  }
  if (s.sdk >= 34) {
    steps.push({
      key: 'full_screen', title: 'Allow full-screen alerts', action: 'Open settings', done: s.fullScreen,
      body: 'So the alert shows over the lock screen. In the next screen, turn on "Allow full screen notifications".',
    });
  }
  steps.push({
    key: 'battery', title: 'Battery: Unrestricted', action: 'Open settings', done: s.battery,
    body: 'Some phones stop apps to save battery. In the next screen open Battery and choose "Unrestricted".',
  });
  if (s.telephony) {
    steps.push({
      key: 'sms', title: 'Read SOS SMS', action: 'Allow', done: s.sms,
      body: 'Lets this phone ring for an SOS sent by SMS when there is no internet. Toyam Alert only looks at messages '
        + 'that start with "TOYAM SOS" and never sends SMS.'
        + (s.sdk >= SMS_RESTRICTED_SDK ? `\n\n${SMS_RESTRICTED_HELP}` : ''),
    });
  }
  return steps;
}

/** the step to show now: first not done and not skipped; null = setup finished */
export function nextStep(steps: Step[], skipped: ReadonlySet<StepKey>): { step: Step; index: number; count: number } | null {
  const index = steps.findIndex((st) => !st.done && !skipped.has(st.key));
  if (index < 0) return null;
  return { step: steps[index]!, index, count: steps.length };
}
