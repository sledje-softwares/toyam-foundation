"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Button, ModalDialog, TextInput } from "@/components/ui";
import { formatInr } from "@/lib/accounts/money";

/**
 * "Record FE payment" on /accounts: a payment belongs to one field operator and one case, so first pick the person;
 * their page lists the cases with what is owed and a Record payment button on each.
 */
export function PickFeButton({ fes }: { fes: { id: string; name: string; owed: number }[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return fes.filter((f) => !s || f.name.toLowerCase().includes(s)).sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
  }, [fes, q]);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Record FE payment
      </Button>
      <ModalDialog open={open} onClose={() => setOpen(false)} title="Which field operator did you pay?" size="sm" initialFocus="input">
        {fes.length > 6 && (
          <TextInput type="search" aria-label="Search field operators" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="mb-3" />
        )}
        {list.length === 0 ? (
          <p className="text-sm text-text-muted">No field operator found.</p>
        ) : (
          <ul className="-mx-2 max-h-[60vh] overflow-y-auto">
            {list.map((f) => (
              <li key={f.id}>
                <Link
                  href={`/accounts/fe/${f.id}`}
                  onClick={() => setOpen(false)}
                  className="flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2 text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                >
                  <span className="min-w-0 truncate font-medium">{f.name}</span>
                  {f.owed > 0 ? <span className="shrink-0 tabular-nums text-text-muted">owed {formatInr(f.owed)}</span> : <span className="shrink-0 text-slate-400">nothing owed</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </ModalDialog>
    </>
  );
}
