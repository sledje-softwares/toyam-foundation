"use client";

import { Button, toast } from "@/components/ui";

export function ToastDemo() {
  return (
    <>
      <Button variant="secondary" onClick={() => toast("User saved.")}>Success toast</Button>
      <Button variant="secondary" onClick={() => toast({ kind: "info", message: "Task assigned to Ravi.", action: { label: "View task", href: "/dev/ui#g-ux" } })}>
        Info + action link
      </Button>
      <Button variant="secondary" onClick={() => toast({ kind: "warning", title: "Partly saved", message: "2 fields were changed by someone else." })}>
        Warning toast
      </Button>
      <Button variant="secondary" onClick={() => toast({ kind: "success", message: "Comment deleted.", undo: { onUndo: () => toast("Comment restored.", "info") } })}>
        Undo toast
      </Button>
      <Button variant="secondary" onClick={() => toast("Could not save. Try again.", "error")}>Error toast</Button>
    </>
  );
}
