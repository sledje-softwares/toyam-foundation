import { describe, expect, it } from 'vitest';
import { ServerError } from '../outbox/server';
import type { ThreadFile } from '../thread/model';
import { PdfQueue } from './queue';
import { finishedRequestIds, pdfRows } from './rows';
import { checkPdfName, commonChecklistItem, isSelectable, move, pageNumber, pdfFailureText, PDF_MAX_PHOTOS, selectedText, toggle } from './selection';
import { classifyPdfError, pdfServer, type PdfServer } from './server';
import { MemoryPdfStore } from './store';
import type { PdfJob, PendingPdf } from './types';

const file = (over: Partial<ThreadFile> = {}): ThreadFile => ({
  key: 'k', sha256: 'a'.repeat(64), evidenceId: 'e1', kind: 'image', name: 'p.jpg', sizeBytes: 1, mime: 'image/jpeg', local: null,
  copies: [512, 1024], state: null, progress: null, labels: [], comments: [], processing: 'done', frame: false, durationMs: null,
  compressing: null, location: null, taskId: 't1', captureSource: 'gallery', checklistItemId: null, ...over,
});
const own = { mine: true, withdrawn: false };

describe('selection', () => {
  it('own stored photos of the shown task only', () => {
    expect(isSelectable(file(), own, 't1')).toBe(true);
    expect(isSelectable(file(), { mine: false, withdrawn: false }, 't1')).toBe(false);
    expect(isSelectable(file(), { mine: true, withdrawn: true }, 't1')).toBe(false);
    expect(isSelectable(file(), own, null)).toBe(false);
    expect(isSelectable(file({ taskId: 't2' }), own, 't1')).toBe(false);
    expect(isSelectable(file({ kind: 'video' }), own, 't1')).toBe(false);
    expect(isSelectable(file({ evidenceId: null }), own, 't1')).toBe(false);
    expect(isSelectable(file({ state: 'sending' }), own, 't1')).toBe(false);
    expect(isSelectable(file({ captureSource: 'email_attachment' }), own, 't1')).toBe(false);
    expect(isSelectable(file({ captureSource: 'compiled_pdf' }), own, 't1')).toBe(false);
    expect(isSelectable(file({ taskId: undefined, captureSource: undefined }), own, 't1')).toBe(true);
  });

  it('toggle keeps the order of taps, stops at 50; move and page numbers', () => {
    let s = toggle([], 'a');
    s = toggle(s, 'b');
    s = toggle(s, 'c');
    expect(s).toEqual(['a', 'b', 'c']);
    expect(toggle(s, 'b')).toEqual(['a', 'c']);
    const full = Array.from({ length: PDF_MAX_PHOTOS }, (_, i) => 'x' + i);
    expect(toggle(full, 'y')).toHaveLength(PDF_MAX_PHOTOS);
    expect(move(s, 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(move(s, 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(move(s, 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(pageNumber(s, 'b')).toBe(2);
    expect(pageNumber(s, 'z')).toBeNull();
    expect(selectedText(1)).toBe('1 selected');
    expect(selectedText(4)).toBe('4 selected');
  });

  it('checklist item pre-selected only when all photos share it', () => {
    const m = new Map<string, string | null>([['a', 'i1'], ['b', 'i1'], ['c', 'i2'], ['d', null]]);
    expect(commonChecklistItem(m, ['a', 'b'])).toBe('i1');
    expect(commonChecklistItem(m, ['a', 'c'])).toBeNull();
    expect(commonChecklistItem(m, ['a', 'd'])).toBeNull();
    expect(commonChecklistItem(m, [])).toBeNull();
  });

  it('name: 3 to 80 characters after trimming', () => {
    expect(checkPdfName('  RC   copy ')).toBeNull();
    expect(checkPdfName('    ')).toMatch(/Give the PDF a name/);
    expect(checkPdfName('ab')).toMatch(/at least 3/);
    expect(checkPdfName('n'.repeat(81))).toMatch(/at most 80/);
  });

  it('failure texts', () => {
    expect(pdfFailureText('too_large')).toMatch(/25 MB/);
    expect(pdfFailureText('something')).toBe('Something went wrong on the server.');
  });
});

class FakeServer implements PdfServer {
  stored = new Map<string, string>();
  calls: string[] = [];
  errors: (ServerError | undefined)[] = [];
  async request(r: Parameters<PdfServer['request']>[0]): Promise<string> {
    this.calls.push(r.client_request_id);
    const had = this.stored.get(r.client_request_id);
    if (had) return had;
    const e = this.errors.shift();
    if (e) throw e;
    this.stored.set(r.client_request_id, 'job-' + r.client_request_id);
    return 'job-' + r.client_request_id;
  }
  async retry(): Promise<void> {}
}

function setup() {
  const store = new MemoryPdfStore();
  const server = new FakeServer();
  let n = 0;
  const timers: (() => void)[] = [];
  const q = new PdfQueue({ store, server, uuid: () => 'r-' + (++n), now: () => new Date('2026-12-08T10:00:00Z'), random: () => 0.5,
    setTimer: (fn) => { timers.push(fn); return () => {}; } });
  return { q, store, server, timers };
}
const input = { case_id: 'c1', task_id: 't1', evidence_ids: ['e2', 'e1', 'e2'], title: ' RC  copy ', checklist_item_id: 'i1' };

describe('PdfQueue', () => {
  it('saves offline, sends when online, once', async () => {
    const { q, store, server } = setup();
    await q.init();
    const r = await q.add(input);
    expect(r.ok).toBe(true);
    expect(q.snapshot().requests[0]!).toMatchObject({ state: 'queued', title: 'RC copy', evidence_ids: ['e2', 'e1'] });
    expect(store.rows.size).toBe(1);
    q.setOnline(true);
    await q.whenIdle();
    expect(q.snapshot().requests[0]!).toMatchObject({ state: 'sent', job_id: 'job-r-1' });
    expect(server.calls).toEqual(['r-1']);
  });

  it('refuses a bad name before saving', async () => {
    const { q, store } = setup();
    await q.init();
    expect(await q.add({ ...input, title: 'ab' })).toMatchObject({ ok: false });
    expect(store.rows.size).toBe(0);
  });

  it('holds a refused request with its reason; network errors back off and keep the client id', async () => {
    const { q, server, timers } = setup();
    await q.init();
    server.errors.push(new ServerError('transient', 'network'));
    await q.add(input);
    q.setOnline(true);
    await q.whenIdle();
    expect(q.snapshot().requests[0]!.state).toBe('queued');
    expect(timers).toHaveLength(1);
    timers[0]!();
    await q.whenIdle();
    expect(q.snapshot().requests[0]!.state).toBe('sent');
    expect(server.calls).toEqual(['r-1', 'r-1']);
    server.errors.push(new ServerError('rejected', '22023'));
    await q.add(input);
    await q.whenIdle();
    expect(q.snapshot().requests[1]!).toMatchObject({ state: 'held', held_reason: 'rejected' });
    expect(await q.remove('r-2')).toBe(true);
    expect(q.snapshot().requests).toHaveLength(1);
  });

  it('a request cut off while sending goes back to the queue after a restart; confirm drops sent copies', async () => {
    const { q, store, server } = setup();
    await q.init();
    await q.add(input);
    const row = JSON.parse(store.rows.get('r-1') as string) as PendingPdf;
    store.rows.set('r-1', JSON.stringify({ ...row, state: 'sending' }));
    const q2 = new PdfQueue({ store, server, uuid: () => 'x' });
    await q2.init();
    expect(q2.snapshot().requests[0]!.state).toBe('queued');
    q2.setOnline(true);
    await q2.whenIdle();
    await q2.confirm(new Set(['r-1']));
    expect(q2.snapshot().requests).toHaveLength(0);
    expect(store.rows.size).toBe(0);
  });
});

const job = (over: Partial<PdfJob> = {}): PdfJob => ({
  id: 'j1', client_request_id: 'r-1', case_id: 'c1', title: 'RC copy', status: 'queued', last_error: null, evidence_id: null,
  page_count: null, created_at: '2026-12-08T10:00:00Z', ...over,
});
const req = (over: Partial<PendingPdf> = {}): PendingPdf => ({
  client_request_id: 'r-1', case_id: 'c1', task_id: 't1', evidence_ids: ['a', 'b'], title: 'RC copy', checklist_item_id: null,
  created_at: '2026-12-08T10:00:00Z', state: 'queued', attempts: 0, last_attempt_at: null, last_error: null, held_reason: null,
  job_id: null, sent_at: null, ...over,
});

describe('pdfRows', () => {
  it('making while on its way or on the server; waiting offline; nothing once in the thread', () => {
    expect(pdfRows('c1', [req()], [], new Set(), true)[0]!).toMatchObject({ state: 'making', text: 'Making PDF...', title: 'RC copy.pdf', pages: 2 });
    expect(pdfRows('c1', [req()], [], new Set(), false)[0]!).toMatchObject({ state: 'waiting', removeId: 'r-1' });
    expect(pdfRows('c1', [req({ state: 'sent' })], [job({ status: 'running' })], new Set(), false)[0]!.state).toBe('making');
    expect(pdfRows('c1', [req({ state: 'sent' })], [job({ status: 'done' })], new Set(), true)).toEqual([]);
    expect(pdfRows('c1', [req({ state: 'sent' })], [], new Set(['r-1']), true)).toEqual([]);
    expect(pdfRows('c2', [req()], [job()], new Set(), true)).toEqual([]);
  });

  it('failed jobs offer Try again; held requests offer Remove; jobs without a phone copy still show', () => {
    const f = pdfRows('c1', [], [job({ status: 'failed', last_error: 'too_large' })], new Set(), true)[0]!;
    expect(f).toMatchObject({ state: 'failed', retryJobId: 'j1', removeId: null });
    expect(f.text).toMatch(/25 MB/);
    expect(pdfRows('c1', [req({ state: 'held', held_reason: 'no_task' })], [], new Set(), true)[0]!).toMatchObject({ state: 'held', removeId: 'r-1' });
    const done = finishedRequestIds([job({ status: 'done' }), job({ client_request_id: 'r-2', status: 'running' })], new Set(['m']));
    expect([...done].sort()).toEqual(['m', 'r-1']);
  });
});

describe('pdfServer', () => {
  it('calls request_compiled_pdf with the client id and classifies refusals', async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const s = pdfServer({ rpc: async (fn, args) => { calls.push({ fn, args }); return { data: 'job-1', error: null }; } });
    expect(await s.request({ task_id: 't', evidence_ids: ['a'], title: 'RC copy', checklist_item_id: null, client_request_id: 'r' })).toBe('job-1');
    expect(calls[0]!.fn).toBe('request_compiled_pdf');
    expect(calls[0]!.args).toMatchObject({ p_task_id: 't', p_evidence_ids: ['a'], p_title: 'RC copy', p_checklist_item_id: null, p_client_request_id: 'r' });
    expect(classifyPdfError({ code: '22023', message: 'Photo 1 was withdrawn' }).kind).toBe('rejected');
    expect(classifyPdfError({ code: '42501', message: 'x' }).code).toBe('42501');
  });
});
