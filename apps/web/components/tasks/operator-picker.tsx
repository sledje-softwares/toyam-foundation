"use client";

import { plural } from "@/lib/tasks";
import type { OperatorChoice } from "@/lib/case-flow";

/**
 * Field operators as radio cards: region, open tasks and availability at a glance. One native radio group, so the
 * arrow keys move the choice and Tab leaves the group. The suggested operator carries a "Suggested" chip.
 */
export function OperatorPicker({
  operators,
  value,
  onChange,
  name = "assignee_id",
  suggested,
  suggestedNote,
  legend = "Field operator",
  required = true,
  error,
}: {
  operators: OperatorChoice[];
  value: string;
  onChange: (id: string) => void;
  name?: string;
  suggested?: string;
  suggestedNote?: string;
  legend?: string;
  required?: boolean;
  error?: string;
}) {
  const errId = `${name}-err`;
  return (
    <fieldset aria-describedby={error ? errId : undefined}>
      <legend className="text-sm font-medium">
        {legend}
        {required && (
          <>
            <span aria-hidden="true" className="text-danger"> *</span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </legend>
      <p className="text-xs text-text-muted">Arrow keys move between operators.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {operators.map((o) => {
          const checked = value === o.id;
          const away = o.availability !== null;
          return (
            <label
              key={o.id}
              className={`relative flex min-h-14 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${
                checked ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-border bg-surface hover:border-border-input"
              } ${error ? "border-danger" : ""}`}
            >
              <input
                type="radio"
                name={name}
                value={o.id}
                checked={checked}
                onChange={() => onChange(o.id)}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{o.full_name}</span>
                  {suggested === o.id && (
                    <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-white">{suggestedNote ?? "Suggested"}</span>
                  )}
                </span>
                <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-muted">
                  <span>{o.region || "No region"}</span>
                  <span aria-hidden="true">·</span>
                  <span className={o.open_tasks === 0 ? "text-success" : o.open_tasks >= 5 ? "text-warning" : ""}>{plural(o.open_tasks, "open task")}</span>
                </span>
                <span className={`mt-1 inline-flex items-center gap-1 text-xs ${away ? "text-warning" : "text-success"}`}>
                  <span aria-hidden="true" className={`size-2 rounded-full ${away ? "bg-amber-500" : "bg-green-600"}`} />
                  {o.availability ?? "Available"}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {error && (
        <p id={errId} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
