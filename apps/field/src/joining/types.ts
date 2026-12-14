// D85 joining documents (docs/22-fe-agreement.md): the FE's own rows as the field app reads them under RLS.
// Pure types; no React Native imports (tested under vitest).

export type OnboardingStatus =
  | 'cards_needed' | 'cards_review' | 'details_needed' | 'awaiting_signed_copy' | 'signed_review' | 'active';

export const ONBOARDING_STATUSES: readonly OnboardingStatus[] = [
  'cards_needed', 'cards_review', 'details_needed', 'awaiting_signed_copy', 'signed_review', 'active',
];

export type CardKind = 'aadhaar_front' | 'aadhaar_back' | 'pan';
export const CARD_KINDS: readonly CardKind[] = ['aadhaar_front', 'aadhaar_back', 'pan'];

/** `fe_id_photos` (own rows). */
export interface IdPhotoRow {
  id: string;
  kind: CardKind;
  created_at: string;
  decision: 'accepted' | 'ask_again' | null;
  reason: string | null;
  reviewed_at: string | null;
}

/** `fe_agreements` (own rows, released only: RLS hides the rest). */
export interface AgreementRow {
  id: string;
  version: number;
  page_count: number;
  page_code: string;
  released_at: string | null;
  withdrawn_at: string | null;
  created_at: string;
}

/** `fe_signed_copies` (own rows). */
export interface CopyRow {
  id: string;
  agreement_id: string;
  source: 'page_photos' | 'scanned_pdf' | 'office_upload';
  created_at: string;
  finished_at: string | null;
  pdf_recorded_at: string | null;
  review_decision: 'accepted' | 'ask_again' | null;
  reason: string | null;
  reviewed_at: string | null;
}

export interface JoiningData {
  status: OnboardingStatus;
  current_agreement_id: string | null;
  photos: IdPhotoRow[];
  agreements: AgreementRow[];
  copies: CopyRow[];
}
