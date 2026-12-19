import { requireRole, STAFF_ROLES, type CurrentProfile } from "@/lib/auth";
import { buildOfficeDashboard, istMonthStart } from "@/lib/office-dashboard";
import { buildFirmDashboard } from "@/lib/firm-dashboard";
import { OfficeDashboard } from "@/components/dashboard/office-dashboard";
import { FirmDashboard, type SystemHealth } from "@/components/dashboard/firm-dashboard";
import type { Escalation } from "@/components/dashboard/common";
import { createClient } from "@/lib/supabase/server";
import { casesLink, CLOSED_STATUS_LIST, ESCALATION_KINDS, ROW_CAP, stageTurnaround } from "@/lib/dashboard";
import { loadMoneyBand } from "@/lib/accounts/load";
import { disputedNotificationHref } from "@/lib/accounts/summary";

export const metadata = { title: "Dashboard" };
// Numbers must be current; the page reads per request under the user's session.
export const dynamic = "force-dynamic";

const HISTORY_DAYS = 90;

type Client = Awaited<ReturnType<typeof createClient>>;

/** Escalation alerts sent to the signed-in user (notifications RLS: own rows only). */
function escalationsQuery(supabase: Client) {
  return supabase
    .from("notifications")
    .select("id, kind, title, created_at, read_at, dedupe_key, cases(case_ref)")
    .in("kind", [...ESCALATION_KINDS])
    .order("created_at", { ascending: false })
    .limit(6);
}

type EscalationRow = { id: number; kind: string; title: string; created_at: string; read_at: string | null; dedupe_key: string | null; cases: { case_ref: string } | null };

function toEscalations(rows: EscalationRow[]): Escalation[] {
  return rows.map((n) => {
    const ref = n.cases?.case_ref;
    return {
      id: String(n.id),
      title: n.title,
      // D93: a disputed FE payment opens that field operator's account (orchestrators / admins only get these).
      href:
        (n.kind === "fe_payment_disputed" ? disputedNotificationHref(n.dedupe_key) : null) ??
        (ref ? `/cases/${encodeURIComponent(ref)}` : n.kind === "intake_retry_stuck" ? "/intake/failed" : casesLink()),
      createdAt: n.created_at,
      unread: !n.read_at,
    };
  });
}

/** A read that reached the row cap means some figures are partial. */
function atCap(...lists: (unknown[] | null | undefined)[]): boolean {
  return lists.some((l) => (l?.length ?? 0) >= ROW_CAP);
}

/** Office employees: their own work only (RLS limits every read to the cases assigned to them, D44). */
async function OfficeDashboardView({ me }: { me: CurrentProfile }) {
  const supabase = await createClient();
  const now = new Date();
  const [cases, tasks, approvals, operators, submitted, escalations] = await Promise.all([
    supabase.from("cases").select("id, case_ref, insurer_claim_no, status, due_at, office_owner_id").not("status", "in", CLOSED_STATUS_LIST).limit(ROW_CAP),
    supabase.from("tasks").select("case_id, assignee_id, status, due_at").in("status", ["pending", "in_progress", "completed"]).limit(ROW_CAP),
    supabase.from("report_approvals").select("case_id, decision, requested_at").limit(ROW_CAP),
    supabase.from("profiles").select("id, full_name").eq("role", "field"),
    supabase.from("case_status_history").select("case_id", { count: "exact", head: true }).eq("to_status", "submitted").gte("changed_at", istMonthStart(now)),
    escalationsQuery(supabase),
  ]);
  const data = buildOfficeDashboard({
    me: { id: me.id, full_name: me.full_name },
    cases: cases.data ?? [],
    tasks: tasks.data ?? [],
    approvals: approvals.data ?? [],
    operators: operators.data ?? [],
    submittedThisMonth: submitted.count ?? 0,
    now,
  });
  return (
    <OfficeDashboard
      data={data}
      queueFailed={!!(cases.error || tasks.error || approvals.error)}
      escalations={escalations.error ? null : toEscalations(escalations.data ?? [])}
      partial={atCap(cases.data, tasks.data, approvals.data)}
    />
  );
}

/** Orchestrators and admins: the whole firm (they see every case, D44). Admins also get System and Setup. */
async function FirmDashboardView({ me }: { me: CurrentProfile }) {
  const supabase = await createClient();
  const now = new Date();
  const since = new Date(now.getTime() - HISTORY_DAYS * 86_400_000).toISOString();
  const head = { count: "exact", head: true } as const;
  const admin = me.role === "admin";

  const [money, cases, tasks, approvals, office, field, insurers, submitted, intake, failedMail, history, escalations, lastEmail, staffCount] = await Promise.all([
    // D93: orchestrators and admins only (this view is theirs); office employees never see money.
    loadMoneyBand(supabase, now),
    supabase.from("cases").select("id, case_ref, insurer_claim_no, status, due_at, office_owner_id, insurer_id").not("status", "in", CLOSED_STATUS_LIST).limit(ROW_CAP),
    supabase.from("tasks").select("case_id, assignee_id, status").in("status", ["pending", "in_progress", "completed"]).limit(ROW_CAP),
    supabase.from("report_approvals").select("case_id, decision, requested_at").limit(ROW_CAP),
    supabase.from("profiles").select("id, full_name").eq("role", "office").eq("is_active", true).order("full_name"),
    supabase.from("profiles").select("id, full_name").eq("role", "field").eq("is_active", true).order("full_name"),
    supabase.from("insurers").select("id, name"),
    supabase.from("case_status_history").select("case_id", head).eq("to_status", "submitted").gte("changed_at", istMonthStart(now)),
    supabase.from("intake_extractions").select("id", head).eq("status", "pending_review"),
    supabase.from("emails").select("id", head).in("status", ["failed", "retry_requested"]),
    supabase.from("case_status_history").select("case_id, to_status, changed_at").gte("changed_at", since).order("changed_at", { ascending: false }).limit(ROW_CAP),
    escalationsQuery(supabase),
    admin ? supabase.from("emails").select("received_at").order("received_at", { ascending: false }).limit(1) : null,
    admin ? supabase.from("profiles").select("id", head).in("role", ["admin", "orchestrator", "office"]).eq("is_active", true) : null,
  ]);

  const data = buildFirmDashboard({
    me: { id: me.id, full_name: me.full_name },
    cases: cases.data ?? [],
    tasks: tasks.data ?? [],
    approvals: approvals.data ?? [],
    officeStaff: office.data ?? [],
    operators: field.data ?? [],
    insurers: insurers.data ?? [],
    submittedThisMonth: submitted.count ?? 0,
    intakePending: intake.error ? null : (intake.count ?? 0),
    failedMail: failedMail.error ? null : (failedMail.count ?? 0),
    now,
  });

  const esc = toEscalations(escalations.data ?? []);

  const system: SystemHealth | undefined = admin
    ? {
        failedMail: data.attention.find((a) => a.key === "failed")?.count ?? null,
        stuckRetries: (escalations.data ?? []).filter((n) => n.kind === "intake_retry_stuck" && !n.read_at).length,
        lastEmailAt: lastEmail?.data?.[0]?.received_at ?? null,
        activeUsers: { staff: staffCount?.count ?? 0, field: (field.data ?? []).length },
      }
    : undefined;

  return (
    <FirmDashboard
      data={data}
      money={money}
      escalations={escalations.error ? null : esc}
      turnaround={history.error ? null : stageTurnaround(history.data ?? [])}
      system={system}
      now={now}
      failed={{ queue: !!(cases.error || tasks.error || approvals.error), cases: !!cases.error, team: !!(office.error || field.error || cases.error || tasks.error) }}
      partial={atCap(cases.data, tasks.data, approvals.data, history.data)}
    />
  );
}

export default async function DashboardPage() {
  const me = await requireRole(STAFF_ROLES);
  return me.role === "office" ? <OfficeDashboardView me={me} /> : <FirmDashboardView me={me} />;
}
