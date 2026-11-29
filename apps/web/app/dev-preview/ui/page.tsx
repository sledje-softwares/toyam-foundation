import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { AppSidebar } from "@/components/app-sidebar";
import {
  Badge,
  Button,
  ButtonLink,
  Checkbox,
  DataTable,
  EmptyState,
  FilterBar,
  InlineAlert,
  PageHeader,
  Pagination,
  Select,
  StatusBadge,
  TableSkeleton,
  TextInput,
  type Column,
} from "@/components/ui";
import { navItemsFor } from "@/lib/nav";
import type { SearchParams } from "@/lib/list-params";

// Development-only gallery of the shared building blocks as a list page uses them (sample data, no sign-in).
// 404 in production builds; the middleware lets /dev-preview through only under `next dev`.
export const metadata = { title: "Preview · Shared UI" };

type Row = { ref: string; claim: string; insurer: string; status: string; owner: string; due: string };
const ROWS: Row[] = [
  { ref: "INV-2026-000012", claim: "MOT18275353", insurer: "ICICI Lombard", status: "office_review", owner: "Priya Verma", due: "27 Nov" },
  { ref: "INV-2026-000014", claim: "3126375442", insurer: "IndusInd (Reliance)", status: "office_review", owner: "Priya Verma", due: "30 Nov" },
  { ref: "INV-2026-000015", claim: "3226001585", insurer: "IndusInd (Reliance)", status: "assigned", owner: "Priya Verma", due: "3 Dec" },
  { ref: "INV-2026-000017", claim: "3126349032", insurer: "IndusInd (Reliance)", status: "field_in_progress", owner: "Rohit Jain", due: "28 Nov" },
  { ref: "INV-2026-000020", claim: "3126401178", insurer: "ICICI Lombard", status: "orchestrator_review", owner: "Rohit Jain", due: "1 Dec" },
  { ref: "INV-2026-000009", claim: "MOT18190021", insurer: "ICICI Lombard", status: "submitted", owner: "Priya Verma", due: "20 Nov" },
];

const COLUMNS: Column<Row>[] = [
  {
    key: "ref",
    header: "Case",
    sortable: true,
    cell: (r) => (
      <span className="block">
        <span className="block whitespace-nowrap">{r.ref}</span>
        <span className="block text-xs font-normal text-text-muted">{r.claim}</span>
      </span>
    ),
  },
  { key: "insurer", header: "Insurer", cell: (r) => <span className="whitespace-nowrap">{r.insurer.startsWith("ICICI") ? "ICL" : "IGI"}<span className="text-text-muted"> · Motor</span></span> },
  { key: "insured", header: "Insured", cell: (r) => (r.owner === "Rohit Jain" ? "Test Insured A" : "Test Insured B") },
  { key: "status", header: "Status", mobile: "badge", cell: (r) => <StatusBadge kind="case_status" value={r.status} /> },
  { key: "owner", header: "Owner" },
  { key: "due", header: "Due", sortable: true },
];

export default async function UiPreview({ searchParams }: { searchParams: Promise<SearchParams> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const base = "/dev-preview/ui";

  return (
    <AppShell
      brand={
        <Link href={base} className="block truncate text-base font-semibold text-text">
          Claims Investigation
        </Link>
      }
      sidebar={<AppSidebar user={{ full_name: "Priya Verma", role: "office" }} items={navItemsFor("office")} badges={{ intake: 2 }} preview />}
    >
      <PageHeader
        title="Cases"
        titleHidden
        actions={
          <>
            <Button variant="secondary">Export</Button>
            <ButtonLink href={base}>New case</ButtonLink>
          </>
        }
      />

      <Suspense>
        <FilterBar
          searchLabel="Search ref, claim no. or insured"
          total={ROWS.length}
          filters={[
            { name: "status", label: "Status", options: [{ value: "office_review", label: "Office review" }, { value: "assigned", label: "Assigned" }] },
            { name: "insurer", label: "Insurer", options: [{ value: "icl", label: "ICICI Lombard" }, { value: "igi", label: "IndusInd" }] },
          ]}
        />
      </Suspense>

      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.ref}
        rowHref={() => base}
        basePath={base}
        searchParams={sp}
        list={{ sort: "ref", dir: "asc" }}
        caption="Cases"
      />
      <Pagination page={1} pageSize={6} total={18} basePath={base} searchParams={sp} />

      <h2 className="mb-3 mt-12 text-base font-semibold">Buttons, badges and inputs</h2>
      <div className="dash-card space-y-5 p-5">
        <div className="flex flex-wrap gap-2">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="ghost">Ghost</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge>Neutral</Badge>
          <Badge tone="info">Info</Badge>
          <Badge tone="success">Success</Badge>
          <Badge tone="warning">Warning</Badge>
          <Badge tone="danger">Danger</Badge>
          <StatusBadge kind="task_status" value="in_progress" />
          <StatusBadge kind="email_status" value="failed" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextInput placeholder="Text input" />
          <Select options={[{ value: "a", label: "Option A" }]} placeholder="Select…" />
          <TextInput placeholder="Invalid" aria-invalid />
        </div>
        <Checkbox label="Checkbox" defaultChecked />
      </div>

      <h2 className="mb-3 mt-12 text-base font-semibold">Alerts and states</h2>
      <div className="space-y-3">
        <InlineAlert title="Heads up">Field work on this case is still open.</InlineAlert>
        <InlineAlert tone="warning" title="Check before sending">The seal image was not supplied.</InlineAlert>
        <InlineAlert tone="danger">This report could not be generated.</InlineAlert>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <EmptyState title="No cases yet" description="New cases appear here when insurer emails arrive." action={{ label: "New case", href: base }} />
        <EmptyState title="" filtered />
      </div>
      <h2 className="mb-3 mt-12 text-base font-semibold">Loading</h2>
      <TableSkeleton rows={4} />
    </AppShell>
  );
}
