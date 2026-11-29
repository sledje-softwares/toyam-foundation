import { supabase } from './supabase';
import type { TaskInfo } from '../ui-logic/caseCards';

/** Open tasks of this operator (RLS limits to own tasks). Null when offline: cards then show no due date. */
export async function fetchTaskInfo(): Promise<TaskInfo[] | null> {
  const { data, error } = await supabase.from('tasks').select('id, case_id, title, due_at, status, created_at').in('status', ['pending', 'in_progress']);
  if (error) return null;
  return (data ?? []).map((t) => ({ task_id: String(t.id), case_id: String(t.case_id), title: String(t.title ?? ''), due_at: t.due_at ? String(t.due_at) : null, status: String(t.status), created_at: String(t.created_at) }));
}
