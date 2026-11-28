import { notFound } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { chronological, dueState, MESSAGE_MAX, THREAD_LIMIT } from "@/lib/cases";
import { nextStep } from "@/lib/case-flow";
import { EmptyState, ErrorState } from "@/components/ui";
import { Composer } from "@/components/cases/composer";
import { NextStepCard } from "@/components/cases/next-step-card";
import { ThreadView, type ThreadMessage } from "@/components/cases/thread-view";
import { postCaseMessageAction } from "../actions";
import { loadCaseFlow } from "../flow";
import { loadCase, refParam } from "../load";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export default async function CaseThreadPage({ params }: { params: Promise<{ ref: string }> }) {
  const me = await requireRole(STAFF_ROLES);
  const ref = refParam((await params).ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();

  const supabase = await createClient();
  const [{ data, error }, flow] = await Promise.all([
    supabase
      .from("case_messages")
      .select(
        "id, created_at, kind, body, visibility, withdrawn_at, sender:profiles!case_messages_sender_id_fkey(full_name, role), task:tasks!case_messages_task_id_fkey(title, kind, status), files:evidence!evidence_message_id_fkey(id, original_filename, evidence_type, withdrawn_at, comments:evidence_comments(id))",
      )
      .eq("case_id", c.id)
      .order("created_at", { ascending: false })
      .limit(THREAD_LIMIT),
    loadCaseFlow(c.id),
  ]);

  // Read pointer for ticks / unread counts; failure is not worth an error on screen.
  await supabase.rpc("mark_thread_read", { p_case_id: c.id });

  const messages: ThreadMessage[] = chronological(
    (data ?? []).map((m) => ({ ...m, sender: one(m.sender), task: one(m.task), files: m.files ?? [] })),
  );
  const now = new Date();
  const step = nextStep({
    caseRef: c.case_ref,
    status: c.status,
    role: me.role,
    hasOwner: Boolean(c.office_owner_id),
    isOwner: c.office_owner_id === me.id,
    latestDecision: flow.latestDecision,
    tasks: flow.tasks,
    filesOnPhones: flow.filesOnPhones,
    due: dueState(c.due_at, c.status, now),
    now,
  });

  return (
    <div className="max-w-4xl space-y-4">
      {/* Phones and tablets: what to do next, above the thread (the Overview tab shows it on wide screens). */}
      <NextStepCard step={step} className="lg:hidden" />
      {error ? (
        <ErrorState what="The thread" />
      ) : messages.length === 0 ? (
        <EmptyState title="No messages yet" description="System events, requests, field uploads and notes appear here. Write the first note below." />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-text-muted">
            <span>{messages.length >= THREAD_LIMIT ? `Showing the latest ${THREAD_LIMIT} messages.` : `${messages.length} messages, oldest first.`}</span>
            <a href="#composer" className="inline-flex min-h-11 items-center text-primary underline hover:no-underline lg:hidden">
              Jump to latest ↓
            </a>
          </div>
          <ThreadView messages={messages} />
        </>
      )}
      <Composer caseId={c.id} caseRef={c.case_ref} action={postCaseMessageAction} maxLength={MESSAGE_MAX} />
    </div>
  );
}
