import { describe, expect, it } from "vitest";
import { dueFact, overviewDetails, sourceMarker, taskChipIds } from "./case-page";
import { dueState, type IntakeFieldRow } from "./cases";

const NOW = new Date("2026-11-30T06:00:00Z");

describe("dueFact", () => {
  it("puts an on-track due date on the facts line with the countdown", () => {
    expect(dueFact("2026-12-05T00:00:00Z", dueState("2026-12-05T00:00:00Z", "office_review", NOW))).toEqual({ text: "Due 5 Dec 2026 (in 4 d)", badge: null });
  });

  it("raises a badge when the case is due soon or overdue", () => {
    const soon = dueFact("2026-12-01T00:00:00Z", dueState("2026-12-01T00:00:00Z", "office_review", NOW));
    expect(soon).toEqual({ text: "Due 1 Dec 2026", badge: { tone: "warning", label: "Due in 18 h" } });
    const late = dueFact("2026-11-28T00:00:00Z", dueState("2026-11-28T00:00:00Z", "assigned", NOW));
    expect(late?.badge).toEqual({ tone: "danger", label: "Overdue 2 d" });
  });

  it("shows nothing for finished cases or cases without a due date", () => {
    expect(dueFact("2026-12-05T00:00:00Z", dueState("2026-12-05T00:00:00Z", "submitted", NOW))).toBeNull();
    expect(dueFact(null, dueState(null, "assigned", NOW))).toBeNull();
  });
});

const row = (key: string, value: string | null, section: string | null = "Insured details", source: string | null = value ? "email_parser" : null): IntakeFieldRow => ({
  key,
  label: key.replace(/_/g, " "),
  section,
  value,
  source,
});

describe("overviewDetails", () => {
  it("drops what the header and referral brief show, keeps sections in order and counts empty fields", () => {
    const d = overviewDetails([
      row("insured_name", "Test Insured"),
      row("insurer_claim_no", "99001"),
      row("policy_no", "POL-1"),
      row("insured_email", null),
      row("investigation_points", "1. Verify the spot."),
      row("loss_datetime", "19/11/2026 21:30", "Loss"),
      row("delay_reason", null, "Loss"),
    ]);
    expect(d.points).toEqual({ label: "investigation points", value: "1. Verify the spot." });
    expect(d.sections.map((s) => [s.title, s.fields.map((f) => f.key)])).toEqual([
      ["Insured details", ["policy_no", "insured_email"]],
      ["Loss", ["loss_datetime", "delay_reason"]],
    ]);
    expect(d.emptyCount).toBe(2);
  });

  it("has no points when the intake left them empty", () => {
    expect(overviewDetails([row("investigation_points", null)]).points).toBeNull();
    expect(overviewDetails([]).sections).toEqual([]);
  });
});

describe("sourceMarker", () => {
  it("marks only AI and file suggestions", () => {
    expect(sourceMarker("llm")).toBe("AI");
    expect(sourceMarker("suggestion")).toBe("From a file");
    expect(sourceMarker("office")).toBeNull();
    expect(sourceMarker("email_parser")).toBeNull();
    expect(sourceMarker(null)).toBeNull();
  });
});

describe("taskChipIds", () => {
  const t = (title: string) => ({ title });
  it("names the task once per run of messages", () => {
    const ids = taskChipIds([
      { id: "s1", kind: "system", task: null },
      { id: "r1", kind: "request", task: t("Spot visit") },
      { id: "m1", kind: "text", task: t("Spot visit") },
      { id: "m2", kind: "text", task: t("Spot visit") },
      { id: "s2", kind: "system", task: t("Spot visit") },
      { id: "m3", kind: "text", task: t("Spot visit") },
      { id: "o1", kind: "text", task: null },
      { id: "m4", kind: "text", task: t("Spot visit") },
      { id: "g1", kind: "text", task: t("Garage") },
    ]);
    expect([...ids]).toEqual(["r1", "m4", "g1"]);
  });

  it("shows the task on the first message when there is no request", () => {
    expect([...taskChipIds([{ id: "a", kind: "text", task: t("X") }, { id: "b", kind: "text", task: t("X") }])]).toEqual(["a"]);
  });
});
