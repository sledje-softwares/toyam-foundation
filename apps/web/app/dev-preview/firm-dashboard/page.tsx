import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandTrigger } from "@/components/command/command-palette";
import { FirmDashboard, type Escalation } from "@/components/dashboard/firm-dashboard";
import { buildFirmDashboard, type FirmCase } from "@/lib/firm-dashboard";
import { navItemsFor } from "@/lib/nav";

// Development-only design preview of the orchestrator / admin dashboard with sample data (no sign-in, no database).
// ?role=admin shows the admin variant. 404 in production builds.
export const metadata = { title: "Preview · Firm dashboard" };

export default async function FirmDashboardPreview({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { role: r } = await searchParams;
  const role = r === "admin" ? "admin" : "orchestrator";
  const now = new Date();
  const day = (d: number) => new Date(now.getTime() + d * 86_400_000).toISOString();
  const me = { id: "me", full_name: role === "admin" ? "Rahul Sharma" : "Anita Desai" };

  const c = (n: number, status: string, due: string | null, owner: string | null, insurer: string): FirmCase => ({
    id: `c${n}`,
    case_ref: `INV-2026-0000${String(n).padStart(2, "0")}`,
    insurer_claim_no: `CL${3126300000 + n}`,
    status,
    due_at: due,
    office_owner_id: owner,
    insurer_id: insurer,
  });
  const cases = [
    c(1, "received", day(5), null, "icl"),
    c(2, "intake_confirmed", day(6), null, "igi"),
    c(3, "assigned", day(-4), "o1", "igi"),
    c(4, "field_in_progress", day(-1), "o1", "icl"),
    c(5, "field_in_progress", day(3), "o2", "igi"),
    c(6, "field_in_progress", day(8), "o2", "icl"),
    c(7, "office_review", day(0.2), "o1", "icl"),
    c(8, "office_review", day(2), "o3", "igi"),
    c(9, "office_review", day(10), "o3", "icl"),
    c(10, "orchestrator_review", day(1), "o2", "igi"),
    c(11, "orchestrator_review", day(4), "o1", "icl"),
    c(12, "assigned", null, "o3", "hdfc"),
    c(13, "field_in_progress", day(-2), "o3", "hdfc"),
  ];
  const tasks = [
    { case_id: "c4", status: "in_progress", assignee_id: "f1" },
    { case_id: "c5", status: "pending", assignee_id: "f2" },
    { case_id: "c6", status: "in_progress", assignee_id: "f1" },
    { case_id: "c13", status: "in_progress", assignee_id: "f3" },
    { case_id: "c7", status: "completed", assignee_id: "f2" },
  ];
  const approvals = [
    { case_id: "c10", decision: "pending" as const, requested_at: day(-1) },
    { case_id: "c11", decision: "pending" as const, requested_at: day(-0.5) },
  ];
  const data = buildFirmDashboard({
    me,
    cases,
    tasks,
    approvals,
    officeStaff: [
      { id: "o1", full_name: "Priya Verma" },
      { id: "o2", full_name: "Rohit Jain" },
      { id: "o3", full_name: "Sneha Iyer" },
    ],
    operators: [
      { id: "f1", full_name: "Ravi Kumar" },
      { id: "f2", full_name: "Amit Singh" },
      { id: "f3", full_name: "Sunil Yadav" },
      { id: "f4", full_name: "Manoj Patel" },
    ],
    insurers: [
      { id: "icl", name: "ICICI Lombard" },
      { id: "igi", name: "IndusInd (Reliance)" },
      { id: "hdfc", name: "HDFC Ergo" },
    ],
    submittedThisMonth: 37,
    intakePending: 2,
    failedMail: role === "admin" ? 1 : 0,
    now,
  });
  const escalations: Escalation[] = [
    { id: "1", title: "INV-2026-000001 has no office owner after 2 hours", href: "#", createdAt: day(-0.1), unread: true },
    { id: "2", title: "INV-2026-000003 has no field task after 1 day", href: "#", createdAt: day(-1), unread: false },
  ];
  const turnaround = [
    { stage: "received", cases: 40, medianMs: 3_600_000 * 2, meanMs: 0 },
    { stage: "assigned", cases: 38, medianMs: 3_600_000 * 9, meanMs: 0 },
    { stage: "field_in_progress", cases: 35, medianMs: 86_400_000 * 2.2, meanMs: 0 },
    { stage: "office_review", cases: 33, medianMs: 86_400_000 * 1.4, meanMs: 0 },
    { stage: "orchestrator_review", cases: 31, medianMs: 3_600_000 * 6, meanMs: 0 },
  ];

  return (
    <AppShell
      brand={
        <Link href="/dev-preview/firm-dashboard" className="block truncate text-base font-semibold text-text">
          Claims Investigation
        </Link>
      }
      sidebar={<AppSidebar user={{ full_name: me.full_name, role }} items={navItemsFor(role)} badges={{ intake: 2, failedMail: role === "admin" ? 1 : 0 }} preview />}
    >
      <FirmDashboard
        data={data}
        escalations={escalations}
        turnaround={turnaround}
        system={role === "admin" ? { failedMail: 1, stuckRetries: 0, lastEmailAt: day(-0.05), activeUsers: { staff: 5, field: 4 } } : undefined}
        now={now}
      />
      <CommandTrigger compact className="fixed bottom-4 right-4 z-40 lg:hidden" />
    </AppShell>
  );
}
