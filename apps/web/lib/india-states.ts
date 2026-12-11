/**
 * Indian states and union territories: a field operator's location is one of these (stored in `profiles.region`),
 * and a case's state is read from its addresses, by name or by PIN code. Pure functions, no I/O.
 */

/** Canonical names (the stored value) with the other spellings found in addresses. */
const STATES: readonly { name: string; aliases: readonly string[] }[] = [
  { name: "Andhra Pradesh", aliases: ["AP"] },
  { name: "Arunachal Pradesh", aliases: [] },
  { name: "Assam", aliases: [] },
  { name: "Bihar", aliases: [] },
  { name: "Chhattisgarh", aliases: ["Chattisgarh", "Chhatisgarh", "CG"] },
  { name: "Goa", aliases: [] },
  { name: "Gujarat", aliases: ["Gujrat"] },
  { name: "Haryana", aliases: [] },
  { name: "Himachal Pradesh", aliases: ["HP"] },
  { name: "Jharkhand", aliases: [] },
  { name: "Karnataka", aliases: [] },
  { name: "Kerala", aliases: [] },
  { name: "Madhya Pradesh", aliases: ["MP"] },
  { name: "Maharashtra", aliases: ["Maharastra", "MH"] },
  { name: "Manipur", aliases: [] },
  { name: "Meghalaya", aliases: [] },
  { name: "Mizoram", aliases: [] },
  { name: "Nagaland", aliases: [] },
  { name: "Odisha", aliases: ["Orissa"] },
  { name: "Punjab", aliases: [] },
  { name: "Rajasthan", aliases: [] },
  { name: "Sikkim", aliases: [] },
  { name: "Tamil Nadu", aliases: ["Tamilnadu", "TN"] },
  { name: "Telangana", aliases: ["Telengana"] },
  { name: "Tripura", aliases: [] },
  { name: "Uttar Pradesh", aliases: ["UP"] },
  { name: "Uttarakhand", aliases: ["Uttaranchal"] },
  { name: "West Bengal", aliases: ["WB"] },
  { name: "Andaman and Nicobar Islands", aliases: ["Andaman & Nicobar Islands", "Andaman and Nicobar", "Andaman & Nicobar"] },
  { name: "Chandigarh", aliases: [] },
  {
    name: "Dadra and Nagar Haveli and Daman and Diu",
    aliases: ["Dadra and Nagar Haveli", "Dadra & Nagar Haveli", "Daman and Diu", "Daman & Diu"],
  },
  { name: "Delhi", aliases: ["New Delhi", "NCT of Delhi"] },
  { name: "Jammu and Kashmir", aliases: ["Jammu & Kashmir", "J&K"] },
  { name: "Ladakh", aliases: [] },
  { name: "Lakshadweep", aliases: [] },
  { name: "Puducherry", aliases: ["Pondicherry"] },
];

/** The state / UT names, in the order of the picker (states, then union territories). */
export const INDIA_STATES: readonly string[] = STATES.map((s) => s.name);

const fold = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const BY_SPELLING = new Map<string, string>();
for (const s of STATES) for (const n of [s.name, ...s.aliases]) BY_SPELLING.set(fold(n), s.name);

/** The canonical state for a stored value ("maharashtra", "Orissa" → "Maharashtra", "Odisha"); null when not a state. */
export function canonicalState(value: string | null | undefined): string | null {
  return BY_SPELLING.get(fold(value ?? "")) ?? null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Full names match in any case. Two-letter codes (MH, UP, …) only in capitals, so "up" or "mp" in a sentence does not count.
const NAME_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(${STATES.flatMap((s) => [s.name, ...s.aliases])
    .filter((n) => !/^[A-Z&]{2,3}$/.test(n))
    .sort((a, b) => b.length - a.length)
    .map((n) => escapeRe(n).replace(/ /g, "\\s+"))
    .join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);
const CODE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(${STATES.flatMap((s) => s.aliases)
    .filter((n) => /^[A-Z&]{2,3}$/.test(n))
    .map(escapeRe)
    .join("|")})(?![\\p{L}\\p{N}])`,
  "gu",
);

/**
 * States of a PIN code (India Post circles). A few prefixes span two states (Bihar / Jharkhand, Uttar Pradesh /
 * Uttarakhand, …): both are returned. Empty for a prefix that is not a PIN.
 */
export function statesOfPin(pin: string): string[] {
  const p3 = Number(pin.slice(0, 3));
  const p2 = Math.floor(p3 / 10);
  const by3: Record<number, string[]> = {
    160: ["Chandigarh", "Punjab"],
    194: ["Ladakh"],
    244: ["Uttar Pradesh", "Uttarakhand"],
    246: ["Uttarakhand"],
    247: ["Uttar Pradesh", "Uttarakhand"],
    248: ["Uttarakhand"],
    249: ["Uttarakhand"],
    262: ["Uttarakhand", "Uttar Pradesh"],
    263: ["Uttarakhand"],
    396: ["Gujarat", "Dadra and Nagar Haveli and Daman and Diu"],
    403: ["Goa"],
    605: ["Puducherry", "Tamil Nadu"],
    682: ["Kerala", "Lakshadweep"],
    737: ["Sikkim"],
    744: ["Andaman and Nicobar Islands"],
    790: ["Arunachal Pradesh"],
    791: ["Arunachal Pradesh"],
    792: ["Arunachal Pradesh"],
    793: ["Meghalaya"],
    794: ["Meghalaya"],
    795: ["Manipur"],
    796: ["Mizoram"],
    797: ["Nagaland"],
    798: ["Nagaland"],
    799: ["Tripura"],
  };
  if (by3[p3]) return by3[p3];
  if (p3 >= 800 && p3 <= 855) {
    if ((p3 >= 813 && p3 <= 816) || (p3 >= 825 && p3 <= 835)) return ["Jharkhand"];
    return ["Bihar"];
  }
  const ranges: [number, number, string][] = [
    [11, 11, "Delhi"],
    [12, 13, "Haryana"],
    [14, 16, "Punjab"],
    [17, 17, "Himachal Pradesh"],
    [18, 19, "Jammu and Kashmir"],
    [20, 28, "Uttar Pradesh"],
    [30, 34, "Rajasthan"],
    [36, 39, "Gujarat"],
    [40, 44, "Maharashtra"],
    [45, 48, "Madhya Pradesh"],
    [49, 49, "Chhattisgarh"],
    [50, 50, "Telangana"],
    [51, 53, "Andhra Pradesh"],
    [56, 59, "Karnataka"],
    [60, 64, "Tamil Nadu"],
    [67, 69, "Kerala"],
    [70, 74, "West Bengal"],
    [75, 77, "Odisha"],
    [78, 78, "Assam"],
  ];
  const hit = ranges.find(([from, to]) => p2 >= from && p2 <= to);
  return hit ? [hit[2]] : [];
}

// A PIN: six digits (optionally "411 028"), not part of a longer number.
const PIN_RE = /(?<![\d])([1-9]\d{2})\s?(\d{3})(?![\d])/g;

let cache: { text: string; states: Set<string> } | null = null;

/**
 * The states an address text points to: every state / UT named in it, and the states of its PIN codes. Pass only
 * address-like text (amounts or claim numbers can look like PIN codes). The last answer is cached, as the picker
 * asks once per operator.
 */
export function statesInText(text: string): Set<string> {
  if (cache?.text === text) return cache.states;
  const states = new Set<string>();
  for (const m of text.matchAll(NAME_RE)) {
    const s = canonicalState(m[1].replace(/\s+/g, " "));
    if (s) states.add(s);
  }
  for (const m of text.matchAll(CODE_RE)) {
    const s = canonicalState(m[1]);
    if (s) states.add(s);
  }
  for (const m of text.matchAll(PIN_RE)) for (const s of statesOfPin(m[1] + m[2])) states.add(s);
  cache = { text, states };
  return states;
}
