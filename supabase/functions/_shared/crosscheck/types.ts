// Cross-check types (docs/17 "D. Cross-verification (D63)"). Pure data, no I/O.

export type CheckKind =
  | 'date'
  | 'datetime'
  | 'amount'
  | 'reg_no'
  | 'chassis_no'
  | 'engine_no'
  | 'policy_no'
  | 'claim_no'
  | 'name';

export type CheckSource = 'report' | 'intake' | 'ocr';

/** One value read from one place. `value` is the text as stored (never altered). */
export interface CheckValue {
  source: CheckSource;
  field_key: string;
  value: string;
  evidence_id?: string;
}

/** The values of one `check.group`, collected by the caller (report values, intake extraction, OCR suggestions). */
export interface CheckGroupInput {
  group: string;
  kind: CheckKind;
  /** Template field keys of the group (shown by the UI to open the right field). */
  field_keys: string[];
  values: CheckValue[];
}

export type NameVerdictValue = 'same' | 'different' | 'unsure';

/** A cached or fresh answer of the name model, keyed by `namePairHash(a, b)`. */
export interface NameVerdict {
  verdict: NameVerdictValue;
  reason: string;
}

export interface CrosscheckInput {
  groups: CheckGroupInput[];
  /** Name-model verdicts by pair hash (cache + this call). Missing pair = not asked yet. */
  verdicts?: Record<string, NameVerdict>;
  /** Fingerprints (Finding.id) the office has acknowledged. */
  acknowledged?: string[];
}

export type FindingStatus = 'match' | 'mismatch' | 'unconfirmed' | 'acknowledged';

export interface FindingValue {
  source: CheckSource;
  field_key: string;
  value: string;
  /** Comparable form; '' when the value could not be read. */
  normalised: string;
  evidence_id?: string;
}

export interface Finding {
  /** Fingerprint of the compared normalised values (changes when a value changes). */
  id: string;
  group: string;
  kind: CheckKind;
  field_keys: string[];
  status: FindingStatus;
  values: FindingValue[];
  reason: string;
  decided_by: 'rule' | 'model';
}

/** A name pair the rules could not settle; send to the name model, answer under `hash`. */
export interface NamePair {
  hash: string;
  /** Raw texts (what the model reads), ordered by normalised form so the pair is symmetric. */
  a: string;
  b: string;
  a_normalised: string;
  b_normalised: string;
  /** Why the rules could not settle it. */
  why: string;
  /** Findings (ids) waiting on this pair. */
  finding_ids: string[];
}

export interface CrosscheckResult {
  findings: Finding[];
  /** Deduplicated by hash. Callers ask at most MAX_NAME_PAIRS_PER_CALL per model call. */
  unsettled: NamePair[];
}

export const MAX_NAME_PAIRS_PER_CALL = 20;
