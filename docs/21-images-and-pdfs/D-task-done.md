# D: task done after the first upload, many photos per item (D82)

1. Moment: the operator stands at the garage, the work is finished, and wants to close the task before leaving.
2. Rule: a task can be marked done once at least one of the operator's files on it has reached the server.
3. Before that, "Mark task done" is disabled; under it: "Send at least one photo first".
4. If files are in the outbox: "Waiting for 3 files to send" (they count once sent; the button enables itself).
5. Server: `complete_field_task` refuses a field caller with no files, `P0001` `no_files_on_task`; the count is `private.task_upload_count(task, user)`, the single place operator delete (agent B) extends.
6. Missing required checklist items do not block (staff-only note stays); office "Mark complete" needs no upload.
7. Checklist items take many photos: camera bursts then Done queues all with the item's category.
8. A done item shows "3 photos" and an Add button to send more later; ticking rules (D41) are unchanged.
9. Not built: gallery pick straight from an item (the composer gallery / share still send with the draft category).
10. Tests: pgTAP 62 (and fixtures of 07, 29, 35), field vitest taskDoneGate.test.ts.
