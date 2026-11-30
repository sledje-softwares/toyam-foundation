import { describe, expect, it } from "vitest";
import {
  draftErrorText,
  draftIsCurrent,
  draftStep,
  elapsedText,
  nextPending,
  nextPollDelay,
  outcomeEffects,
  parseDraftOutput,
  parseOutcomes,
  pendingBySection,
  planMatchesChoices,
  planPayload,
  reviewCounts,
  reviewSuggestions,
  sameValue,
  sectionPlan,
  showFailureOnLoad,
  toDraftRow,
  validateNotes,
  wordDiff,
  type DraftRow,
  type FieldMeta,
} from "./report-draft";

const J1 = "11111111-1111-4111-8111-111111111111";
const J2 = "22222222-2222-4222-8222-222222222222";

describe("judgement", () => {
  const raw = {
    outcomes: [
      {
        key: "recommended",
        label: "Claim recommended",
        sets: { investigation_status: "Recommended", repudiate_ground: null },
      },
      {
        key: "repudiate",
        label: "Repudiation",
        sets: { investigation_status: "Repudiate" },
      },
      { label: "no key" },
    ],
  };
  it("parses outcomes and skips malformed ones", () => {
    const o = parseOutcomes(raw)!;
    expect(o.map((x) => x.key)).toEqual(["recommended", "repudiate"]);
    expect(parseOutcomes(null)).toBeNull();
    expect(parseOutcomes({ outcomes: [] })).toBeNull();
  });
  it("lists the fixed values in field order", () => {
    const labels = new Map([
      ["repudiate_ground", "Repudiate ground"],
      ["investigation_status", "Investigation status"],
    ]);
    expect(outcomeEffects(parseOutcomes(raw)![0], labels)).toEqual(["Repudiate ground: left empty", "Investigation status: Recommended"]);
  });
  it("checks notes", () => {
    expect(validateNotes("  ")).toMatch(/Write/);
    expect(validateNotes("x".repeat(4001))).toMatch(/4 000/);
    expect(validateNotes("Licence expired.")).toBeNull();
  });
});

describe("polling", () => {
  it("2 s, then 5 s after 30 s, gives up at 7 min", () => {
    expect(nextPollDelay(0)).toBe(2000);
    expect(nextPollDelay(29_999)).toBe(2000);
    expect(nextPollDelay(30_000)).toBe(5000);
    expect(nextPollDelay(7 * 60_000 - 1)).toBe(5000);
    expect(nextPollDelay(7 * 60_000)).toBeNull();
  });
  it("steps and elapsed text", () => {
    expect(draftStep("queued", 0)).toBe(0);
    expect(draftStep("running", 1000)).toBe(1);
    expect(draftStep("running", 60_000)).toBe(2);
    expect(elapsedText(65_400)).toBe("1:05");
  });
  it("plain error text per code", () => {
    expect(draftErrorText("contradicts_judgement")).toMatch(/did not match your judgement/);
    expect(draftErrorText("budget_exhausted")).toMatch(/budget/);
    expect(draftErrorText("weird")).toBe("The draft failed. Try again.");
    expect(draftErrorText(null)).toBe("The draft failed. Try again.");
  });
});

const output = {
  fields: [
    {
      key: "brief",
      value: "The vehicle was parked.",
      kind: "fill",
      refs: [{ handle: "E3", evidence_id: "e3", label: "Spot photo" }],
      supported: true,
      note: "From the statement",
    },
    {
      key: "status",
      value: "Repudiate",
      kind: "change",
      refs: [],
      supported: true,
    },
    { key: "place", value: "Nashik", kind: "same", refs: [], supported: false },
    { key: "unknown", value: "x", kind: "fill", refs: [] },
    { value: "no key" },
  ],
  photos: [
    {
      handle: "E9",
      evidence_id: "e9",
      section_key: "spot",
      position: 5,
      caption: "Front",
    },
    {
      handle: "E8",
      evidence_id: "e8",
      section_key: "spot",
      position: 2,
      caption: "",
    },
    {
      handle: "E7",
      evidence_id: "e7",
      section_key: "garage",
      position: 1,
      caption: "Odometer",
    },
  ],
  gaps: ["No FIR copy", ""],
  dropped: [{ key: "policy_no", reason: "not in the case data" }],
  context: { files: 9, truncated: false, redactions: 0 },
};

const meta: FieldMeta[] = [
  {
    key: "brief",
    label: "Brief remarks",
    type: "long_text",
    sectionKey: "claim",
    sectionTitle: "Claim",
  },
  {
    key: "place",
    label: "Place",
    type: "text",
    sectionKey: "claim",
    sectionTitle: "Claim",
  },
  {
    key: "status",
    label: "Investigation status",
    type: "choice",
    sectionKey: "conclusion",
    sectionTitle: "Conclusion",
  },
];

describe("draft output", () => {
  it("parses defensively", () => {
    const o = parseDraftOutput(output)!;
    expect(o.fields.map((f) => f.key)).toEqual(["brief", "status", "place", "unknown"]);
    expect(o.fields[0].refs).toEqual([{ handle: "E3", evidenceId: "e3", label: "Spot photo" }]);
    expect(o.fields[2].supported).toBe(false);
    expect(o.gaps).toEqual(["No FIR copy"]);
    expect(parseDraftOutput("nope")).toBeNull();
  });
  it("row: output only when done", () => {
    const base = {
      id: "d",
      judgement_id: J1,
      error_code: null,
      created_at: "2026-11-30T08:00:00Z",
      started_at: null,
      finished_at: null,
      output,
    };
    expect(toDraftRow({ ...base, status: "running" }).output).toBeNull();
    expect(
      toDraftRow({
        ...base,
        status: "done",
        finished_at: "2026-11-30T08:01:00Z",
      }).output?.fields,
    ).toHaveLength(4);
    expect(toDraftRow({ ...base, status: "weird" }).status).toBe("failed");
  });
});

describe("review", () => {
  const o = parseDraftOutput(output)!;
  it("classes suggestions against the values now, in field order", () => {
    const s = reviewSuggestions(o, meta, {
      brief: "",
      place: "Nashik\r\n",
      status: "Recommended",
    });
    expect(s.map((x) => [x.key, x.kind])).toEqual([
      ["brief", "fill"],
      ["place", "same"],
      ["status", "change"],
    ]);
    // After the office saved the AI text, the fill is "same".
    expect(reviewSuggestions(o, meta, { brief: "The vehicle was parked. " })[0].kind).toBe("same");
  });
  it("counts pending without decided ones, per section", () => {
    const s = reviewSuggestions(o, meta, {
      brief: "",
      place: "Nashik",
      status: "Recommended",
    });
    expect(reviewCounts(s, new Set())).toEqual({
      fill: 1,
      change: 1,
      same: 1,
      pending: 2,
    });
    expect(reviewCounts(s, new Set(["brief"])).pending).toBe(1);
    expect([...pendingBySection(s, new Set())]).toEqual([
      ["claim", 1],
      ["conclusion", 1],
    ]);
  });
  it("walks to the next pending suggestion and wraps", () => {
    const s = reviewSuggestions(o, meta, {
      brief: "",
      place: "Nashik",
      status: "Recommended",
    });
    const order = ["claim", "conclusion"];
    expect(nextPending(s, new Set(), order, { section: null, field: null })?.key).toBe("brief");
    expect(nextPending(s, new Set(), order, { section: "claim", field: "brief" })?.key).toBe("status");
    expect(
      nextPending(s, new Set(), order, {
        section: "conclusion",
        field: "status",
      })?.key,
    ).toBe("brief");
    expect(nextPending(s, new Set(), order, { section: "conclusion", field: null })?.key).toBe("status");
    expect(
      nextPending(s, new Set(["brief", "status"]), order, {
        section: null,
        field: null,
      }),
    ).toBeNull();
  });
  it("multi-choice compares as a set", () => {
    expect(sameValue("multi_choice", '["a","b"]', '["b","a"]')).toBe(true);
    expect(sameValue("text", " a\r\nb ", "a\nb")).toBe(true);
  });
  it("is current only for the latest judgement", () => {
    const row = { judgementId: J1 } as DraftRow;
    expect(draftIsCurrent(row, J1)).toBe(true);
    expect(draftIsCurrent(row, J2)).toBe(false);
    expect(draftIsCurrent(null, J1)).toBe(false);
  });
  it("shows an old failure only for an hour", () => {
    const now = Date.parse("2026-11-30T10:00:00Z");
    const row = {
      status: "failed",
      finishedAt: "2026-11-30T09:30:00Z",
    } as DraftRow;
    expect(showFailureOnLoad(row, now)).toBe(true);
    expect(showFailureOnLoad({ ...row, finishedAt: "2026-11-30T08:30:00Z" }, now)).toBe(false);
  });
});

describe("word diff", () => {
  it("marks added and removed words", () => {
    expect(wordDiff("The car was parked", "The vehicle was parked outside")).toEqual([
      { text: "The ", op: "same" },
      { text: "car", op: "del" },
      { text: "vehicle", op: "add" },
      { text: " was parked", op: "same" },
      { text: " outside", op: "add" },
    ]);
  });
  it("falls back to before / after for huge inputs", () => {
    const big = Array.from({ length: 500 }, (_, i) => `w${i}`).join(" ");
    expect(wordDiff(big, `${big} x`).map((p) => p.op)).toEqual(["del", "add"]);
  });
});

describe("photo plan", () => {
  const o = parseDraftOutput(output)!;
  it("orders and renumbers a section's photos; payload for the RPC", () => {
    const plan = sectionPlan(o, "spot");
    expect(plan.map((p) => [p.evidenceId, p.position])).toEqual([
      ["e8", 1],
      ["e9", 2],
    ]);
    expect(planPayload(plan)).toEqual([
      { evidence_id: "e8", position: 1, caption: null },
      { evidence_id: "e9", position: 2, caption: "Front" },
    ]);
    expect(sectionPlan(null, "spot")).toEqual([]);
  });
  it("knows when the plan is already chosen", () => {
    const plan = sectionPlan(o, "spot");
    const choices = [
      {
        sectionKey: "spot",
        evidenceId: "e8",
        position: 1,
        caption: null,
        draftId: "d",
      },
      {
        sectionKey: "spot",
        evidenceId: "e9",
        position: 2,
        caption: "Front",
        draftId: "d",
      },
    ];
    expect(planMatchesChoices(plan, choices)).toBe(true);
    expect(planMatchesChoices(plan, choices.slice(0, 1))).toBe(false);
    expect(
      planMatchesChoices(
        plan,
        [...choices].reverse().map((c, i) => ({ ...c, position: i + 1 })),
      ),
    ).toBe(false);
  });
});
