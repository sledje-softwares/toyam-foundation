// D89 Start duty flow (docs/25 "Start duty" steps 1-5), pure orchestration over injected platform calls so the order
// and the outcomes are tested (src/trail/trail.test.ts). Wired in src/ui/DutyProvider.tsx.

/** Bump when the explanation text changes: the FE sees it again before the next Start duty. */
export const EXPLANATION_VERSION = 1;

export const EXPLANATION = {
  title: 'Start duty',
  body:
    'While you are on duty, Toyam Field sends your location to the office every 10 minutes, also when the app is closed. ' +
    'A notification shows the whole time. Office staff see your route for the cases you work on; your points are deleted ' +
    '30 days after those cases are closed. End duty when you stop work.',
  start: 'Start duty',
  later: 'Not now',
} as const;

/** The explanation screen comes first when the FE never saw this version of the text. */
export function needsExplanation(seenVersion: string | null): boolean {
  return seenVersion !== String(EXPLANATION_VERSION);
}

export interface StartDeps {
  /** current foreground location permission */
  locationPermission(): Promise<{ granted: boolean; canAskAgain: boolean }>;
  /** system prompt (while-in-use); resolves granted or not */
  requestLocationPermission(): Promise<boolean>;
  notificationsGranted(): Promise<boolean>;
  /** Android 13+ prompt; resolves granted or not */
  requestNotifications(): Promise<boolean>;
  locationServicesOn(): Promise<boolean>;
  /** Google "Turn on location" dialog (`Location.enableNetworkProviderAsync()`); true when location is on after it */
  enableLocationServices(): Promise<boolean>;
  /** start the native service (records duty_start and takes a fix at once) */
  start(): Promise<void>;
  /**
   * D90 SOS by SMS (docs/26-sos.md decision 9): SEND_SMS granted, asking once if not. Only given when an SOS number is
   * set (sos_sms_numbers() cached, or EXPO_PUBLIC_SOS_SMS_NUMBER). Refused → duty still starts and the SOS works over the internet ("SMS backup off").
   */
  smsPermission?(): Promise<boolean>;
}

export interface StartResult {
  started: boolean;
  /** duty did not start: the location permission is missing (card: "Location permission needed" + Open settings) */
  blocked: 'permission' | null;
  /** duty started without notification permission: warn the FE */
  warnNotifications: boolean;
  /** duty started with location services off: the problem state and the alert take over */
  locationOff: boolean;
  /** the native start failed */
  error: string | null;
  /** D90: SMS permission refused (only set when `smsPermission` was given): warn "SMS backup off" */
  smsBackupOff?: boolean;
}

export async function runStartDuty(d: StartDeps): Promise<StartResult> {
  const result: StartResult = { started: false, blocked: null, warnNotifications: false, locationOff: false, error: null };
  // 2. location permission (foreground, the one the camera already uses)
  const perm = await d.locationPermission().catch(() => ({ granted: false, canAskAgain: true }));
  let granted = perm.granted;
  if (!granted && perm.canAskAgain) granted = await d.requestLocationPermission().catch(() => false);
  if (!granted) return { ...result, blocked: 'permission' };
  // 3. notifications (Android 13+): denied → duty still starts (the service notification is exempt), warn
  let notif = await d.notificationsGranted().catch(() => false);
  if (!notif) notif = await d.requestNotifications().catch(() => false);
  result.warnNotifications = !notif;
  // 4. location services off → the Google dialog; declined → start anyway, the problem state applies
  let on = await d.locationServicesOn().catch(() => true);
  if (!on) on = await d.enableLocationServices().catch(() => false);
  result.locationOff = !on;
  // D90: SMS permission for the SOS backup (asked here, never at the SOS itself)
  if (d.smsPermission) result.smsBackupOff = !(await d.smsPermission().catch(() => false));
  // 5. the service
  try {
    await d.start();
    result.started = true;
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
  }
  return result;
}
