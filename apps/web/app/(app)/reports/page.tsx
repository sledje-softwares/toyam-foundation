import { Suspense } from "react";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { Enums } from "@/lib/database.types";
import { formatDate, formatRelativeDay } from "@/lib/format";
import { applyListParams, escapeSearchTerm, parseListParams, type ListConfig, type ListParams, type SearchParams } from "@/lib/list-params";
import {
  dueLabel,
  isReportStage,
  latestVersionNo,
  LISTED_STATUSES,
  listStage,
  OPEN_LIST_STATUSES,
  REPORT_STAGE_KEYS,
  REPORT_STAGES,
  showOwnerColumn,
  splitPageRange,
  STAGE_STATUSES,
  sumProgress,
} from "@/lib/reports";
import { Badge, DataTable, EmptyState, ErrorState, FilterBar, Pagination, PageHeader, type Column } from "@/components/ui";

export const metadata = { title: "Reports" };

type CaseStatus = Enums<"case_status">;

const BASE = "/reports";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Matches no case: keeps "Awaiting approval" empty when nothing is pending. */
const NO_ID = "00000000-0000-0000-0000-000000000000";
/** Not a column: the default order (open reports by due date, overdue first; then the sent ones, newest first). */
const PRIORITY = "priority";

const LIST: ListConfig = {
  sortable: ["case_ref", "due_at", "updated_at"],
  defaultSort: { key: PRIORITY, dir: "asc" },
  filters: ["stage", "insurer", "owner"],
  searchColumns: ["case_ref", "insurer_claim_no"],
};

const SELECT =
  "id, case_ref, insurer_claim_no, status, due_at, updated_at, office_owner_id, owner:profiles!cases_office_owner_id_fkey(full_name), report_approvals(decision, requested_at), reports(version)";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const me = await requireRole(STAFF_ROLES);
  const showOwner = showOwnerColumn(me.role);
  const sp = await searchParams;
  const list = parseListParams(sp, LIST);
  const stage = isReportStage(list.filters.stage) ? list.filters.stage : null;
  const insurer = list.filters.insurer && GUID.test(list.filters.insurer) ? list.filters.insurer : null;
  const ownerParam = showOwner ? (list.filters.owner ?? "") : "";
  const owner = ownerParam === "me" ? me.id : ownerParam === "none" || GUID.test(ownerParam) ? ownerParam : null;

  const supabase = await createClient();

  // Awaiting vs approved share the status orchestrator_review; they differ by a pending approval (few rows).
  let pendingIds: string[] = [];
  if (stage === "awaiting_approval" || stage === "approved") {
    const { data } = await supabase.from("report_approvals").select("case_id").eq("decision", "pending").limit(1000);
    pendingIds = [...new Set((data ?? []).map((r) => r.case_id))];
  }

  /** Cases with a template in these statuses, with the page's filters (no search, order or range). */
  const build = (statuses: CaseStatus[], opts: { ids?: string[]; notIds?: string[]; head?: boolean } = {}) => {
    let q = supabase.from("cases").select(SELECT, { count: "exact", head: opts.head ?? false }).not("template_id", "is", null).in("status", statuses);
    if (opts.ids) q = q.in("id", opts.ids.length ? opts.ids : [NO_ID]);
    if (opts.notIds?.length) q = q.not("id", "in", `(${opts.notIds.join(",")})`);
    if (insurer) q = q.eq("insurer_id", insurer);
    if (owner === "none") q = q.is("office_owner_id", null);
    else if (owner) q = q.eq("office_owner_id", owner);
    return q;
  };
  type Result = Awaited<ReturnType<typeof build>>;

  const stageQuery = () =>
    !stage
      ? build(LISTED_STATUSES)
      : stage === "awaiting_approval"
        ? build(["orchestrator_review"], { ids: pendingIds })
        : stage === "approved"
          ? build(["orchestrator_review"], { notIds: pendingIds })
          : build(STAGE_STATUSES[stage]);

  // The default order needs two queries when nothing narrows the stage: open reports first, then the sent ones.
  const loadRows = async (): Promise<Pick<Result, "data" | "count" | "error">> => {
    if (list.sort !== PRIORITY) return applyListParams(stageQuery(), { ...list, filters: {} }, LIST);
    if (stage) {
      const order: Pick<ListParams, "sort" | "dir"> = stage === "sent" ? { sort: "updated_at", dir: "desc" } : { sort: "due_at", dir: "asc" };
      return applyListParams(stageQuery(), { ...list, ...order, filters: {} }, LIST);
    }
    const term = escapeSearchTerm(list.q);
    const search = <Q extends { or(f: string): Q }>(q: Q): Q => (term ? q.or(`case_ref.ilike.*${term}*,insurer_claim_no.ilike.*${term}*`) : q);
    const [openHead, sentHead] = await Promise.all([search(build(OPEN_LIST_STATUSES, { head: true })), search(build(STAGE_STATUSES.sent, { head: true }))]);
    const err = openHead.error ?? sentHead.error;
    if (err) return { data: null, count: null, error: err };
    const openTotal = openHead.count ?? 0;
    const sentTotal = sentHead.count ?? 0;
    const split = splitPageRange(list.from, list.to, openTotal);
    const [openRes, sentRes] = await Promise.all([
      split.first
        ? search(build(OPEN_LIST_STATUSES)).order("due_at", { ascending: true }).order("id", { ascending: true }).range(split.first[0], split.first[1])
        : null,
      split.second && split.second[0] < sentTotal
        ? search(build(STAGE_STATUSES.sent)).order("updated_at", { ascending: false }).order("id", { ascending: true }).range(split.second[0], split.second[1])
        : null,
    ]);
    const error = openRes?.error ?? sentRes?.error ?? null;
    if (error) return { data: null, count: null, error };
    return { data: [...(openRes?.data ?? []), ...(sentRes?.data ?? [])], count: openTotal + sentTotal, error: null };
  };

  const [{ data, count, error }, insurers, staff] = await Promise.all([
    loadRows(),
    supabase.from("insurers").select("id, name").eq("is_active", true).order("name"),
    showOwner
      ? supabase.from("profiles").select("id, full_name").in("role", ["office", "admin"]).eq("is_active", true).order("full_name")
      : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
  ]);

  const rows = data ?? [];
  const ids = rows.map((r) => r.id);
  const [progressRes, insuredRes] = ids.length
    ? await Promise.all([
        supabase.from("v_report_progress").select("case_id, required_total, required_filled, fields_total, fields_filled").in("case_id", ids).limit(5000),
        supabase.from("case_field_values").select("case_id, value, case_template_fields!inner(key)").in("case_id", ids).eq("case_template_fields.key", "insured_name"),
      ])
    : [null, null];
  const progress = sumProgress(progressRes?.data ?? []);
  const insured = new Map((insuredRes?.data ?? []).map((r) => [r.case_id, r.value]));

  type Row = (typeof rows)[number];
  const filtered = Boolean(list.q || stage || insurer || owner);

  const columns: Column<Row>[] = [
    {
      key: "case_ref",
      header: "Case",
      sortable: true,
      cell: (r) => {
        const name = insured.get(r.id)?.trim();
        return (
          <span className="block min-w-0">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="whitespace-nowrap">{r.case_ref}</span>
              {name && <span className="max-w-64 truncate font-normal text-text">{name}</span>}
            </span>
            <span className="block max-w-64 truncate text-xs font-normal text-text-muted">{r.insurer_claim_no}</span>
          </span>
        );
      },
    },
    ...(showOwner
      ? [
          {
            key: "owner",
            header: "Owner",
            cell: (r: Row) => <span className="whitespace-nowrap">{one(r.owner)?.full_name ?? <span className="text-text-muted">Unassigned</span>}</span>,
          },
        ]
      : []),
    {
      key: "due_at",
      header: "Due",
      sortable: true,
      cell: (r) => {
        const due = dueLabel(r.due_at);
        const sent = (STAGE_STATUSES.sent as string[]).includes(r.status);
        return (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="whitespace-nowrap">{formatDate(r.due_at)}</span>
            {due?.overdue && !sent && <Badge tone="danger">Overdue</Badge>}
          </span>
        );
      },
    },
    {
      key: "progress",
      header: "Progress",
      cell: (r) => {
        const p = progress.get(r.id);
        if (!p || p.requiredTotal === 0) return <span className="text-text-muted">—</span>;
        const done = p.requiredFilled >= p.requiredTotal;
        const pct = Math.round((Math.min(p.requiredFilled, p.requiredTotal) / p.requiredTotal) * 100);
        return (
          <span className="flex items-center gap-2" title={`${p.requiredFilled} of ${p.requiredTotal} required fields filled`}>
            <span aria-hidden="true" className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-slate-100">
              <span className={`block h-full rounded-full ${done ? "bg-success" : "bg-primary"}`} style={{ width: `${pct}%` }} />
            </span>
            <span className={`whitespace-nowrap text-xs tabular-nums ${done ? "font-medium text-success" : "text-text-muted"}`}>
              {p.requiredFilled}/{p.requiredTotal}
              <span className="sr-only"> required fields filled</span>
            </span>
          </span>
        );
      },
    },
    {
      key: "stage",
      mobile: "badge",
      header: "Stage",
      cell: (r) => {
        const s = listStage(r.status, r.report_approvals);
        const v = latestVersionNo(r.reports);
        return (
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            {s ? <Badge tone={s.tone}>{s.label}</Badge> : <span className="text-text-muted">—</span>}
            {v > 0 && (
              <span className="text-xs tabular-nums text-text-muted" title={`Latest version: v${v}`}>
                v{v}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: "updated_at",
      header: "Last change",
      sortable: true,
      mobile: "hide",
      cell: (r) => (
        <span className="whitespace-nowrap text-text-muted" title={formatDate(r.updated_at)}>
          {formatRelativeDay(r.updated_at)}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Reports" titleHidden />
      <Suspense>
        <FilterBar
          searchLabel="Search case ref or claim no."
          total={count ?? 0}
          filters={[
            { name: "stage", label: "Stage", options: REPORT_STAGE_KEYS.map((k) => ({ value: k, label: REPORT_STAGES[k].label })) },
            { name: "insurer", label: "Insurer", options: (insurers.data ?? []).map((i) => ({ value: i.id, label: i.name })) },
            ...(showOwner
              ? [
                  {
                    name: "owner",
                    label: "Owner",
                    options: [
                      { value: "me", label: "Mine" },
                      { value: "none", label: "Unassigned" },
                      ...(staff.data ?? []).filter((p) => p.id !== me.id).map((p) => ({ value: p.id, label: p.full_name })),
                    ],
                  },
                ]
              : []),
          ]}
        />
      </Suspense>
      {error ? (
        <ErrorState what="Reports" />
      ) : (
        <>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            rowHref={(r) => `${BASE}/${encodeURIComponent(r.case_ref)}`}
            basePath={BASE}
            searchParams={sp}
            list={list}
            caption="Reports by case"
            empty={<EmptyState filtered={filtered} title="No reports yet" />}
          />
          <Pagination page={list.page} pageSize={list.pageSize} total={count ?? 0} basePath={BASE} searchParams={sp} />
        </>
      )}
    </>
  );
}
