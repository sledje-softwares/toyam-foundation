import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandTrigger } from "@/components/command/command-palette";
import { OfficeDashboard } from "@/components/dashboard/office-dashboard";
import { navItemsFor } from "@/lib/nav";
import { buildOfficeDashboard } from "@/lib/office-dashboard";

// Development-only design preview of the office dashboard with sample data (no sign-in, no database).
// 404 in production builds; the middleware lets /dev-preview through only under `next dev`.
export const metadata = { title: "Preview · Office dashboard" };

const ME = { id: "me", full_name: "Priya Verma" };
const OTHER = "someone-else";

export default async function OfficeDashboardPreview({ searchParams }: { searchParams: Promise<{ empty?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { empty } = await searchParams;
  const now = new Date();
  const day = (d: number, h = 0) => new Date(now.getTime() + d * 86_400_000 + h * 3_600_000).toISOString();

  const c = (n: number, status: string, due: string | null, claim: string) => ({
    id: `c${n}`,
    case_ref: `INV-2026-0000${String(n).padStart(2, "0")}`,
    insurer_claim_no: claim,
    status,
    due_at: due,
    office_owner_id: ME.id,
  });
  const cases = empty
    ? []
    : [
        c(12, "office_review", day(-2), "MOT18275353"),
        c(14, "office_review", day(1), "3126375442"),
        c(15, "assigned", day(4), "3226001585"),
        c(16, "intake_confirmed", day(6), "3126387329"),
        c(17, "field_in_progress", day(-1), "3126349032"),
        c(18, "field_in_progress", day(3), "MOT18290017"),
        c(19, "field_in_progress", day(8), "MOT18301142"),
        c(20, "orchestrator_review", day(2), "3126401178"),
        c(21, "office_review", day(9), "3126412290"),
        c(22, "received", null, "MOT18310455"),
        { ...c(23, "office_review", day(5), "3126420001"), office_owner_id: OTHER },
      ];
  const tasks = empty
    ? []
    : [
        { case_id: "c12", assignee_id: "f1", status: "completed", due_at: day(-4) },
        { case_id: "c14", assignee_id: "f2", status: "completed", due_at: day(-1) },
        { case_id: "c17", assignee_id: "f1", status: "in_progress", due_at: day(-1) },
        { case_id: "c18", assignee_id: "f2", status: "pending", due_at: day(2) },
        { case_id: "c19", assignee_id: "f3", status: "in_progress", due_at: day(5) },
        { case_id: "c19", assignee_id: "f1", status: "pending", due_at: day(6) },
        { case_id: "c21", assignee_id: "f3", status: "completed", due_at: day(-3) },
      ];
  const approvals = empty
    ? []
    : [
        { case_id: "c20", decision: "pending" as const, requested_at: day(-1) },
        { case_id: "c21", decision: "changes_requested" as const, requested_at: day(-1, 3) },
      ];
  const operators = [
    { id: "f1", full_name: "Ravi Kumar" },
    { id: "f2", full_name: "Amit Singh" },
    { id: "f3", full_name: "Sunil Yadav" },
  ];

  const data = buildOfficeDashboard({ me: ME, cases, tasks, approvals, operators, submittedThisMonth: empty ? 0 : 12, now });
  const badges = { intake: 2 };
  const items = navItemsFor("office");

  return (
    <AppShell
      brand={
        <Link href="/dev-preview/office-dashboard" className="block truncate text-base font-semibold text-text">
          Claims Investigation
        </Link>
      }
      sidebar={<AppSidebar user={{ full_name: ME.full_name, role: "office" }} items={items} badges={badges} preview />}
    >
      <OfficeDashboard data={data} />
      {/* Same floating search button as the app layout on phones (the palette itself needs a session). */}
      <CommandTrigger compact className="fixed bottom-4 right-4 z-40 lg:hidden" />
    </AppShell>
  );
}
