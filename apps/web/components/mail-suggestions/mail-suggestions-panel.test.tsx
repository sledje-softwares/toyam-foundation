// D77: what the suggestions card shows in each state. Rendered to static markup (no clicks: the actions are covered in
// actions.test.ts). Nothing is ticked or added by itself; the AI origin is marked.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ addMailSuggestionAction: vi.fn(), dismissMailSuggestionAction: vi.fn() }));

import { openRows, type MailSuggestion } from "@/lib/mail-suggestions";
import { MailSuggestionsPanel, PENDING_TEXT } from "./mail-suggestions-panel";

const s = (n: number, over: Partial<MailSuggestion> = {}): MailSuggestion => ({
  id: `s${n}`,
  action: `Photograph the chassis number ${n}`,
  reason: `The insurer asks to verify the chassis number ${n}.`,
  category_id: "cat",
  category_name: "Chassis photo",
  duplicate_of: null,
  decision: null,
  task_id: null,
  task_title: null,
  email_id: "m1",
  email_subject: "Claim 123",
  email_received_at: "2026-12-01T10:00:00Z",
  ...over,
});

function render(p: Partial<Parameters<typeof MailSuggestionsPanel>[0]> & { suggestions: MailSuggestion[] }) {
  return renderToStaticMarkup(
    <MailSuggestionsPanel
      variant="case"
      caseRef="INV-2026-000005"
      rows={openRows(p.suggestions, [])}
      decided=""
      job="done"
      tasks={[]}
      assignHref="/tasks/new?case=INV-2026-000005"
      {...p}
    />,
  );
}

describe("MailSuggestionsPanel", () => {
  it("lists open suggestions with the AI mark, reason and category; no open task: points to Assign field work, no Add", () => {
    const html = render({ suggestions: [s(1)] });
    expect(html).toContain("Suggested from the insurer&#x27;s mail");
    expect(html).toContain(">AI<");
    expect(html).toContain("The insurer asks to verify the chassis number 1.");
    expect(html).toContain("Chassis photo");
    expect(html).toContain('href="/tasks/new?case=INV-2026-000005"');
    expect(html).toContain("Dismiss");
    expect(html).not.toContain(">Add<");
    expect(html).not.toContain("checked");
  });
  it("one open task: Add, and the line names the task", () => {
    const html = render({ suggestions: [s(1)], tasks: [{ id: "t1", label: "Garage visit · Farid" }] });
    expect(html).toContain(">Add<");
    expect(html).toContain("Garage visit · Farid");
    expect(html).not.toContain("<select");
  });
  it("several open tasks: a task picker", () => {
    const html = render({
      suggestions: [s(1)],
      tasks: [
        { id: "t1", label: "Garage visit" },
        { id: "t2", label: "Spot visit" },
      ],
    });
    expect(html).toContain("<select");
    expect(html).toContain("Spot visit");
  });
  it("pending: a line that promises no time", () => {
    expect(render({ suggestions: [], job: "pending" })).toContain(PENDING_TEXT.replace("'", "&#x27;"));
  });
  it("all decided: only the summary; nothing at all when there is nothing to say", () => {
    const html = render({ suggestions: [s(1, { decision: "dismissed" })], decided: "1 dismissed" });
    expect(html).toContain("1 dismissed");
    expect(html).not.toContain(">Dismiss<");
    expect(render({ suggestions: [], job: "none" })).toBe("");
    expect(render({ suggestions: [], job: "failed", variant: "task" })).toBe("");
  });
  it("a suggestion already on a task: Dismiss only", () => {
    const sug = s(1, { duplicate_of: { id: "std", description: "RC book", is_extra: false, checklist_id: "cl" } });
    const html = renderToStaticMarkup(
      <MailSuggestionsPanel
        variant="task"
        caseRef="INV-2026-000006"
        rows={openRows([sug], [{ task_id: "t1", task_title: "Garage visit", source_template_item_id: "std", description: "RC book" }])}
        suggestions={[sug]}
        decided=""
        job="done"
        tasks={[{ id: "t1", label: "Garage visit" }]}
      />,
    );
    expect(html).toContain("Already on this task: “RC book”");
    expect(html).not.toContain(">Add<");
    expect(html).toContain(">Dismiss<");
  });
});
