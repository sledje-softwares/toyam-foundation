// D85 joining documents: what the FE sees, derived from their own rows (pure, tested in joining.test.ts).
//   - slot per card (Aadhaar front / back, PAN): empty, Sent, Checking, Accepted, Send again: <reason>
//   - phase of the whole flow: cards → wait for the office → sign → sent → (send again) → done
//   - the card at the top of the case list (never blocks cases) and where it leads
//   - the agreement screen's step and the "My documents" screen
import { CARD_KINDS, type AgreementRow, type CardKind, type CopyRow, type IdPhotoRow, type JoiningData } from './types';

// ------------------------------------------------------------------ card slots

/** DPDP consent, above the card slots (docs/22 "Screens → Field app"); p_consent is sent with the photos. */
export const CONSENT_LINE =
  'Your Aadhaar and PAN are kept by Toyam for your joining agreement and are seen only by the owner and the orchestrators.';

export type SlotState = 'empty' | 'sent' | 'checking' | 'accepted' | 'send_again';

export const CARD_LABEL: Readonly<Record<CardKind, string>> = {
  aadhaar_front: 'Aadhaar front',
  aadhaar_back: 'Aadhaar back',
  pan: 'PAN card',
};

export interface SlotView {
  kind: CardKind;
  label: string;
  state: SlotState;
  /** reason the office gave with "ask again" (send_again only) */
  reason: string | null;
  /** the photo shown as preview: the current one, else the one asked again */
  photoId: string | null;
  /** a new photo may be sent for this card (empty or send_again) */
  canSend: boolean;
  /** status text next to the card ("Sent", "Checking", "Accepted", "Send again: blurred", "Not sent yet") */
  statusText: string;
  tone: 'done' | 'needs' | 'info' | 'neutral';
}

const byNewest = <T extends { created_at: string; id: string }>(a: T, b: T) =>
  a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1;

/** Current photo of a kind = the newest one not asked again (as the server's `fe_card_counts`). */
export function currentPhoto(photos: readonly IdPhotoRow[], kind: CardKind): IdPhotoRow | null {
  return photos.filter((p) => p.kind === kind && p.decision !== 'ask_again').sort(byNewest)[0] ?? null;
}

export function slotViews(photos: readonly IdPhotoRow[]): SlotView[] {
  const allSent = CARD_KINDS.every((k) => currentPhoto(photos, k) !== null);
  return CARD_KINDS.map((kind) => {
    const label = CARD_LABEL[kind];
    const cur = currentPhoto(photos, kind);
    if (cur) {
      if (cur.decision === 'accepted') {
        return { kind, label, state: 'accepted', reason: null, photoId: cur.id, canSend: false, statusText: 'Accepted', tone: 'done' };
      }
      // all three in: the office is checking; else this one waits for the others
      return allSent
        ? { kind, label, state: 'checking', reason: null, photoId: cur.id, canSend: false, statusText: 'Checking', tone: 'info' }
        : { kind, label, state: 'sent', reason: null, photoId: cur.id, canSend: false, statusText: 'Sent', tone: 'info' };
    }
    const asked = photos.filter((p) => p.kind === kind).sort(byNewest)[0];
    if (asked) {
      const reason = (asked.reason ?? '').trim() || 'the office asked for a new photo';
      return { kind, label, state: 'send_again', reason, photoId: asked.id, canSend: true, statusText: `Send again: ${reason}`, tone: 'needs' };
    }
    return { kind, label, state: 'empty', reason: null, photoId: null, canSend: true, statusText: 'Not sent yet', tone: 'neutral' };
  });
}

/** The card the screen's one primary button is for: a "send again" first, then the first empty one. */
export function nextSlot(slots: readonly SlotView[]): SlotView | null {
  return slots.find((s) => s.state === 'send_again') ?? slots.find((s) => s.state === 'empty') ?? null;
}

// ------------------------------------------------------------------ agreement and copies

const releasedOpen = (a: AgreementRow) => a.released_at !== null && a.withdrawn_at === null;
const accepted = (copies: readonly CopyRow[], agreementId: string) =>
  copies.find((c) => c.agreement_id === agreementId && c.review_decision === 'accepted') ?? null;

/** The agreement the FE has to sign now: newest released, not withdrawn, without an accepted copy. */
export function agreementToSign(d: Pick<JoiningData, 'agreements' | 'copies'>): AgreementRow | null {
  return [...d.agreements].filter((a) => releasedOpen(a) && !accepted(d.copies, a.id)).sort((a, b) => b.version - a.version)[0] ?? null;
}

/** The signed agreement and its accepted copy (newest not withdrawn version). */
export function signedAgreement(d: Pick<JoiningData, 'agreements' | 'copies'>): { agreement: AgreementRow; copy: CopyRow } | null {
  const list = [...d.agreements].filter((a) => a.withdrawn_at === null).sort((a, b) => b.version - a.version);
  for (const a of list) {
    const c = accepted(d.copies, a.id);
    if (c) return { agreement: a, copy: c };
  }
  return null;
}

/** Finished copies of one agreement, newest first (unfinished attempts are left-overs of an interrupted send). */
export function finishedCopies(copies: readonly CopyRow[], agreementId: string): CopyRow[] {
  return copies.filter((c) => c.agreement_id === agreementId && c.finished_at !== null).sort(byNewest);
}

export type Phase =
  /** photograph the cards (or wait while the office checks them) */
  | 'cards'
  /** all cards accepted; the office confirms the details and makes the agreement */
  | 'wait_details'
  /** an agreement is released: print, sign, send back */
  | 'sign'
  /** a signed copy waits for the office */
  | 'sent'
  /** the office asked for the signed copy again */
  | 'send_again'
  /** signed and accepted */
  | 'done';

export interface JoiningView {
  phase: Phase;
  slots: SlotView[];
  /** agreement to sign (sign / sent / send_again) */
  agreement: AgreementRow | null;
  /** newest finished copy of that agreement */
  lastCopy: CopyRow | null;
  /** an earlier version is already signed (a new version was released) */
  renewal: boolean;
  signed: { agreement: AgreementRow; copy: CopyRow } | null;
}

export function joiningView(d: JoiningData): JoiningView {
  const slots = slotViews(d.photos);
  const signed = signedAgreement(d);
  const agreement = agreementToSign(d);
  if (agreement) {
    const lastCopy = finishedCopies(d.copies, agreement.id)[0] ?? null;
    const phase: Phase = lastCopy && lastCopy.review_decision === null ? 'sent'
      : lastCopy && lastCopy.review_decision === 'ask_again' ? 'send_again' : 'sign';
    return { phase, slots, agreement, lastCopy, renewal: signed !== null, signed };
  }
  if (signed || d.status === 'active') return { phase: 'done', slots, agreement: null, lastCopy: null, renewal: false, signed };
  if (d.status === 'details_needed' || d.status === 'awaiting_signed_copy' || d.status === 'signed_review') {
    // awaiting / signed_review without a readable agreement (withdrawn meanwhile): the office is making a new one
    return { phase: 'wait_details', slots, agreement: null, lastCopy: null, renewal: false, signed };
  }
  return { phase: 'cards', slots, agreement: null, lastCopy: null, renewal: false, signed };
}

// ------------------------------------------------------------------ where things lead

export type JoiningRoute = '/joining/cards' | '/joining/agreement' | '/joining/documents';

export function routeFor(phase: Phase): JoiningRoute {
  if (phase === 'cards' || phase === 'wait_details') return '/joining/cards';
  if (phase === 'done') return '/joining/documents';
  return '/joining/agreement';
}

// ------------------------------------------------------------------ case list card

export interface JoiningCardView {
  /** needs = amber card (the office asked for something again) */
  tone: 'plain' | 'needs';
  title: string;
  /** the next step in one sentence */
  body: string;
  /** button label when the FE has something to do; null while the office works */
  action: string | null;
  route: JoiningRoute;
  a11y: string;
}

export const JOINING_TITLE = 'Complete your joining documents';

/** The card at the top of the case list; null once the agreement is signed (and no new version waits). */
export function joiningCard(v: JoiningView): JoiningCardView | null {
  const route = routeFor(v.phase);
  const card = (tone: JoiningCardView['tone'], body: string, action: string | null, title = JOINING_TITLE): JoiningCardView =>
    ({ tone, title, body, action, route, a11y: `${title}. ${body}` });
  switch (v.phase) {
    case 'done':
      return null;
    case 'cards': {
      const again = v.slots.filter((s) => s.state === 'send_again');
      if (again.length === 1) return card('needs', `Send your ${again[0]!.label} photo again: ${again[0]!.reason}`, 'Send again');
      if (again.length > 1) return card('needs', `Send ${again.length} card photos again.`, 'Send again');
      const empty = v.slots.filter((s) => s.state === 'empty');
      if (empty.length === 3) return card('plain', 'Photograph your Aadhaar (front and back) and your PAN card.', 'Add photos');
      if (empty.length > 0) return card('plain', `Photograph your ${listLabels(empty.map((s) => s.label))}.`, 'Add photos');
      return card('plain', 'The office is checking your Aadhaar and PAN.', null);
    }
    case 'wait_details':
      return card('plain', 'Your cards are accepted. The office is preparing your agreement.', null);
    case 'sign':
      return v.renewal
        ? card('plain', 'A new version of your agreement is ready. Print it, sign every page and send it back.', 'Open agreement', 'Sign your new agreement')
        : card('plain', 'Your agreement is ready. Print it, sign every page and send it back.', 'Open agreement');
    case 'sent':
      return card('plain', 'Signed agreement sent. The office is checking it.', null, v.renewal ? 'Sign your new agreement' : JOINING_TITLE);
    case 'send_again':
      return card('needs', `Send the signed agreement again: ${reasonText(v.lastCopy?.reason)}`, 'Send again', v.renewal ? 'Sign your new agreement' : JOINING_TITLE);
  }
}

const reasonText = (r: string | null | undefined) => (r ?? '').trim() || 'the office asked for a new copy';

function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// ------------------------------------------------------------------ agreement screen

export type AgreementStep =
  /** 1: "Your agreement is ready", Download PDF */
  | { kind: 'get'; agreement: AgreementRow }
  /** 2: send the signed copy (photos or a scan); `again` = the office's reason when it asked again */
  | { kind: 'send'; agreement: AgreementRow; again: string | null }
  /** 3: sent, waiting for the office */
  | { kind: 'sent'; agreement: AgreementRow; sentAt: string }
  /** nothing to sign (withdrawn meanwhile, or already signed) */
  | { kind: 'none'; signed: boolean };

/**
 * Step shown when the agreement screen opens. Once the PDF of this version was downloaded on this phone, or the
 * office asked for the copy again, the screen opens on "send" (the FE comes back from the print shop).
 */
export function agreementStep(v: JoiningView, downloaded: ReadonlySet<string>): AgreementStep {
  const a = v.agreement;
  if (!a) return { kind: 'none', signed: v.phase === 'done' };
  if (v.phase === 'sent' && v.lastCopy) return { kind: 'sent', agreement: a, sentAt: v.lastCopy.finished_at ?? v.lastCopy.created_at };
  if (v.phase === 'send_again') return { kind: 'send', agreement: a, again: reasonText(v.lastCopy?.reason) };
  return downloaded.has(a.id) ? { kind: 'send', agreement: a, again: null } : { kind: 'get', agreement: a };
}

export const printInstruction = (pages: number): string =>
  pages === 1
    ? 'Print the page, sign at the bottom, then send it back here.'
    : `Print all ${pages} pages, sign at the bottom of every page, then send it back here.`;
