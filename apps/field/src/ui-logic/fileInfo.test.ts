import { describe, expect, it } from 'vitest';
import type { CommentSnapshot } from '../comments/queue';
import type { PendingComment } from '../comments/types';
import { attachInfo, cleanTranscript, commentsByEvidence, detailName, parseDetails, labelRowsFromView, labelsByEvidence, serverCommentIds } from '../thread/info';
import { mergeThread, type ServerFile, type ThreadFile } from '../thread/model';
import {
  COMMENT_STATUS, commentBadge, commentSignOutView, commentStatus, fileInfoView, labelChips, labelDescription, labelTranscriptEn, labelTranscript, newlySentComments,
  NOT_SENT_COMMENT_TEXT, transcriptCollapsible, TRANSCRIPT_LINES,
} from './fileInfo';

const NOW = new Date('2026-11-27T12:00:00Z');
const ME = 'u-me';

const sfile = (id: string, over: Partial<ServerFile> = {}): ServerFile => ({
  id, message_id: 'm1', evidence_type: 'photo', mime_type: 'image/jpeg', size_bytes: 1, original_filename: `${id}.jpg`, sha256: `sha-${id}`,
  copies: [], processing: 'done', ...over,
});
const tf = (over: Partial<ThreadFile> = {}): ThreadFile => ({
  key: 'k', sha256: 'k', evidenceId: 'e1', kind: 'image', name: 'a.jpg', sizeBytes: 1, mime: 'image/jpeg', local: null, copies: [],
  state: null, progress: null, labels: [], comments: [], processing: 'done', frame: false, durationMs: null, compressing: null, location: null, ...over,
});
const pending = (id: string, over: Partial<PendingComment> = {}): PendingComment => ({
  client_comment_id: id, case_id: 'c1', evidence_id: 'e1', body: `body ${id}`, created_at: '2026-11-27T11:58:00Z', state: 'queued',
  attempts: 0, last_attempt_at: null, last_error: null, held_reason: null, comment_id: null, sent_at: null, ...over,
});
const snap = (comments: PendingComment[] = [], over: Partial<CommentSnapshot> = {}): CommentSnapshot => ({
  comments, online: true, paused: false, next_retry_at: null, ...over,
});

describe('info mapping (thread/info)', () => {
  it('labels: active only, category embedded as object or array, no confidence or model fields', () => {
    const m = labelsByEvidence([
      {
        id: 'e1',
        labels: [
          { is_active: true, source: 'llm', description: '  Front view of the car at the garage ', category: { code: 'vehicle', name: 'Vehicle photo' } },
          { is_active: false, source: 'model', description: 'old', category: { code: 'spot', name: 'Spot photo' } },
          { is_active: true, source: 'operator', description: null, category: [{ code: 'spot', name: 'Spot photo' }] },
          { is_active: true, source: 'llm', description: null, category: null },
        ],
      },
      { id: 'e2', labels: null },
    ]);
    expect(m.get('e1')).toEqual([
      { code: 'vehicle', name: 'Vehicle photo', source: 'llm', description: 'Front view of the car at the garage' },
      { code: 'spot', name: 'Spot photo', source: 'operator', description: null },
    ]);
    expect(m.get('e2')).toEqual([]);
  });

  it('comments per file, oldest first, blank ones dropped', () => {
    const m = commentsByEvidence([
      { id: 'b', evidence_id: 'e1', body: 'second', author_id: 'o', created_at: '2026-11-27T11:00:00Z', client_comment_id: null },
      { id: 'a', evidence_id: 'e1', body: ' first ', author_id: ME, created_at: '2026-11-27T10:00:00+00:00', client_comment_id: 'cc-1' },
      { id: 'c', evidence_id: 'e2', body: '  ', author_id: ME, created_at: '2026-11-27T10:00:00Z', client_comment_id: null },
    ]);
    expect(m.get('e1')!.map((c) => [c.id, c.body])).toEqual([['a', 'first'], ['b', 'second']]);
    expect(m.has('e2')).toBe(false);
  });

  it('labelRowsFromView: the transcript (D56, visible to operators) is mapped, paragraphs kept, only where present', () => {
    const m = labelsByEvidence(labelRowsFromView([
      { evidence_id: 'e1', source: 'llm', description: 'Statement', transcript: '  मैं राम कुमार।\r\n\r\n\r\n\r\nOn 12 Nov   \nthe car was hit.  ',
        category_code: 'written_statement', category_name: 'Written statement' },
      { evidence_id: 'e1', source: 'llm', description: null, transcript: null, category_code: 'other', category_name: 'Other' },
      { evidence_id: 'e2', source: 'llm', description: null, transcript: '  \n ', category_code: 'spot_photo', category_name: 'Spot photo' },
    ]));
    expect(m.get('e1')).toEqual([
      { code: 'written_statement', name: 'Written statement', source: 'llm', description: 'Statement', transcript: 'मैं राम कुमार।\n\nOn 12 Nov\nthe car was hit.' },
      { code: 'other', name: 'Other', source: 'llm', description: null },
    ]);
    expect('transcript' in (m.get('e1')?.[1] ?? {})).toBe(false);
    expect('transcript' in (m.get('e2')?.[0] ?? {})).toBe(false);
    expect([cleanTranscript(null), cleanTranscript(''), cleanTranscript(' \n\n ')]).toEqual([null, null, null]);
  });

  it('labelRowsFromView: the English translation (D75) is mapped with its transcript only', () => {
    const m = labelsByEvidence(labelRowsFromView([
      { evidence_id: 'e1', source: 'llm', description: 'Statement', transcript: 'मैं राम कुमार।', transcript_en: '  I, Ram Kumar.\r\n',
        category_code: 'written_statement', category_name: 'Written statement' },
      { evidence_id: 'e2', source: 'llm', description: null, transcript: null, transcript_en: 'orphan', category_code: 'other', category_name: 'Other' },
    ]));
    expect(m.get('e1')?.[0]).toEqual({
      code: 'written_statement', name: 'Written statement', source: 'llm', description: 'Statement', transcript: 'मैं राम कुमार।', transcriptEn: 'I, Ram Kumar.',
    });
    expect('transcriptEn' in (m.get('e2')?.[0] ?? {})).toBe(false);
  });

  it('labelRowsFromView: view rows (D56) grouped per file for labelsByEvidence', () => {
    const rows = labelRowsFromView([
      { evidence_id: 'e1', source: 'llm', description: 'Handwritten statement; transcript below.', category_code: 'written_statement', category_name: 'Written statement' },
      { evidence_id: 'e2', source: 'operator', description: null, category_code: 'spot_photo', category_name: 'Spot photo' },
      { evidence_id: 'e1', source: 'operator', description: null, category_code: 'insured_photo', category_name: 'Insured photo' },
    ]);
    expect(rows.map((r) => [r.id, r.labels?.length])).toEqual([['e1', 2], ['e2', 1]]);
    const m = labelsByEvidence(rows);
    expect(m.get('e1')).toEqual([
      { code: 'written_statement', name: 'Written statement', source: 'llm', description: 'Handwritten statement; transcript below.' },
      { code: 'insured_photo', name: 'Insured photo', source: 'operator', description: null },
    ]);
    expect(m.get('e2')?.[0]?.name).toBe('Spot photo');
    expect(labelRowsFromView([])).toEqual([]);
  });

  it('attachInfo: a failed read keeps what the previous fetch had; serverCommentIds', () => {
    const prev = [sfile('e1', { labels: [{ code: 'x', name: 'X', source: 'llm', description: null }], comments: [] })];
    const out = attachInfo([sfile('e1'), sfile('e2')], null, [
      { id: 'a', evidence_id: 'e2', body: 'hi', author_id: ME, created_at: '2026-11-27T10:00:00Z', client_comment_id: 'cc-9' },
    ], prev);
    expect(out[0]!.labels).toEqual(prev[0]!.labels);
    expect(out[1]!.labels).toEqual([]);
    expect(out[1]!.comments!.map((c) => c.body)).toEqual(['hi']);
    expect([...serverCommentIds(out)]).toEqual(['cc-9']);
  });

  it('mergeThread carries labels, comments and processing to the thread file (old caches: none)', () => {
    const rows = mergeThread({
      server: [{ id: 'm1', kind: 'media', body: null, sender_id: 'office', created_at: '2026-11-27T10:00:00Z', withdrawn_at: null }],
      files: [sfile('e1', { processing: 'pending', comments: [{ id: 'a', body: 'b', author_id: ME, created_at: 'x', client_comment_id: null }] }), sfile('e2')],
      outbox: [], me: ME, staffLastReadAt: null, send: { online: true, paused: false, next_retry_at: null }, now: NOW,
    });
    const [a, b] = rows[0]!.images;
    expect([a!.processing, a!.comments.length, a!.labels]).toEqual(['pending', 1, []]);
    expect([b!.comments, b!.labels]).toEqual([[], []]);
  });
});

describe('labelChips / labelDescription', () => {
  it('one chip per category, people and the reading first, the operator tag marked as own', () => {
    expect(labelChips([
      { code: 'spot', name: 'Spot photo', source: 'operator', description: null },
      { code: 'rc', name: 'RC book', source: 'llm', description: 'RC' },
      { code: 'spot', name: 'Spot photo', source: 'llm', description: null },
      { code: 'dl', name: 'Driving licence', source: 'human', description: null },
    ])).toEqual([
      { key: 'dl', text: 'Driving licence', own: false },
      { key: 'rc', text: 'RC book', own: false },
      { key: 'spot', text: 'Spot photo', own: true },
    ]);
  });
  it('description: the LLM one first, else any active row that has one', () => {
    expect(labelDescription([
      { code: 'a', name: 'A', source: 'human', description: 'by a person' },
      { code: 'b', name: 'B', source: 'llm', description: 'by the reading' },
    ])).toBe('by the reading');
    expect(labelDescription([{ code: 'a', name: 'A', source: 'model', description: ' model text ' }])).toBe('model text');
    expect(labelDescription([{ code: 'a', name: 'A', source: 'llm', description: null }])).toBeNull();
  });
});

describe('fileInfoView', () => {
  it('description line says it is being generated until the AI answers; labels from tags or rules do not count', () => {
    const own = [{ code: 'spot', name: 'Spot photo', source: 'operator', description: null }];
    expect(fileInfoView(tf({ processing: 'pending', labels: own }), snap(), ME, NOW)).toMatchObject({ generating: true, chips: [{ text: 'Spot photo', own: true }] });
    const rule = [{ code: 'rc', name: 'RC book', source: 'filename_rule', description: null }];
    expect(fileInfoView(tf({ processing: 'processing', labels: rule }), snap(), ME, NOW).generating).toBe(true);
    expect(fileInfoView(tf({ processing: 'done' }), snap(), ME, NOW).generating).toBe(false);
    expect(fileInfoView(tf({ processing: 'failed' }), snap(), ME, NOW).generating).toBe(false);
    const answered = [{ code: 'rc', name: 'RC book', source: 'llm', description: null }];
    expect(fileInfoView(tf({ processing: 'pending', labels: answered }), snap(), ME, NOW).generating).toBe(false);
    const found = fileInfoView(tf({ processing: 'pending', labels: [{ code: 'rc', name: 'RC book', source: 'llm', description: 'RC of the car' }] }), snap(), ME, NOW);
    expect([found.generating, found.description]).toEqual([false, 'RC of the car']);
  });

  it('transcript under the description: LLM label first, none while generating, collapsible only when long', () => {
    const short = 'I was driving home.\n\nThe truck hit us.';
    const v = fileInfoView(tf({ processing: 'done', labels: [
      { code: 'tag', name: 'Statement', source: 'operator', description: null },
      { code: 'ws', name: 'Written statement', source: 'llm', description: 'Statement of the insured', transcript: short },
    ] }), snap(), ME, NOW);
    expect([v.description, v.transcript, v.transcriptCollapsible]).toEqual(['Statement of the insured', short, false]);
    expect(fileInfoView(tf({ processing: 'done', labels: [{ code: 'a', name: 'A', source: 'llm', description: 'x' }] }), snap(), ME, NOW).transcript).toBeNull();
    // still being generated: nothing extra (an operator tag cannot carry one anyway; the view never sends one there)
    const gen = fileInfoView(tf({ processing: 'pending', labels: [{ code: 'tag', name: 'T', source: 'operator', description: null, transcript: 'x' }] }), snap(), ME, NOW);
    expect([gen.generating, gen.transcript, gen.transcriptCollapsible]).toEqual([true, null, false]);
    const many = Array.from({ length: TRANSCRIPT_LINES + 1 }, (_, i) => `line ${i}`).join('\n');
    expect([transcriptCollapsible(many), transcriptCollapsible('a'.repeat(281)), transcriptCollapsible('a'.repeat(280)), transcriptCollapsible(null)])
      .toEqual([true, true, false, false]);
    expect(labelTranscript([{ code: 'h', name: 'H', source: 'human', description: null, transcript: 'h' }, { code: 'l', name: 'L', source: 'llm', description: null, transcript: 'l' }])).toBe('l');
  });

  it('D75: the English translation follows its transcript (same label), collapsible when long; none without a transcript', () => {
    const hindi = 'मैं राम कुमार, गाड़ी का मालिक हूँ।';
    const v = fileInfoView(tf({ processing: 'done', labels: [
      { code: 'ws', name: 'Written statement', source: 'llm', description: 'Statement', transcript: hindi, transcriptEn: '  I, Ram Kumar, own the car. ' },
    ] }), snap(), ME, NOW);
    expect([v.transcript, v.transcriptEn, v.transcriptEnCollapsible]).toEqual([hindi, 'I, Ram Kumar, own the car.', false]);
    const long = fileInfoView(tf({ processing: 'done', labels: [
      { code: 'ws', name: 'W', source: 'llm', description: null, transcript: hindi, transcriptEn: 'a'.repeat(281) },
    ] }), snap(), ME, NOW);
    expect(long.transcriptEnCollapsible).toBe(true);
    // the translation of another label is never paired with the transcript shown
    expect(labelTranscriptEn([
      { code: 'l', name: 'L', source: 'llm', description: null, transcript: 'English as written' },
      { code: 'h', name: 'H', source: 'human', description: null, transcript: 'h', transcriptEn: 'other' },
    ])).toBeNull();
    const gen = fileInfoView(tf({ processing: 'pending', labels: [] }), snap(), ME, NOW);
    expect([gen.transcriptEn, gen.transcriptEnCollapsible]).toEqual([null, false]);
  });

  it('comments do not wait for any label or description: a file on the server takes them at once', () => {
    const v = fileInfoView(tf({ processing: 'pending', labels: [] }), snap(), ME, NOW);
    expect([v.canComment, v.cannotCommentText, v.generating, v.description]).toEqual([true, null, true, null]);
  });

  it('server comments: "You" or "Office", with time; the phone\'s own follow until fetched', () => {
    const v = fileInfoView(
      tf({
        comments: [
          { id: 's1', body: 'Please retake', author_id: 'office-1', created_at: '2026-11-27T11:00:00Z', client_comment_id: null },
          { id: 's2', body: 'Done', author_id: ME, created_at: '2026-11-27T11:30:00Z', client_comment_id: 'cc-1' },
        ],
      }),
      snap([pending('cc-1', { state: 'sent' }), pending('cc-2'), pending('cc-3', { evidence_id: 'other' })]),
      ME, NOW,
    );
    expect(v.comments.map((c) => [c.author, c.body, c.time, c.status])).toEqual([
      ['Office', 'Please retake', '1 h ago', null],
      ['You', 'Done', '30 min ago', null],
      ['You', 'body cc-2', '2 min ago', COMMENT_STATUS.sending],
    ]);
    expect(v.count).toBe(3);
    expect(v.comments[2]!.removable).toBe(true);
    expect(v.canComment).toBe(true);
  });

  it('files still on the phone cannot be commented on', () => {
    const v = fileInfoView(tf({ evidenceId: null, processing: null }), snap([pending('x')]), ME, NOW);
    expect([v.canComment, v.cannotCommentText, v.comments, v.generating]).toEqual([false, NOT_SENT_COMMENT_TEXT, [], false]);
  });
});

describe('commentStatus', () => {
  it('offline, sending, retrying, session, held', () => {
    expect(commentStatus(pending('a'), { online: false, paused: false })).toEqual({ text: COMMENT_STATUS.offline, stuck: false, retry: false });
    expect(commentStatus(pending('a', { state: 'sending' }), { online: true, paused: false }).text).toBe(COMMENT_STATUS.sending);
    expect(commentStatus(pending('a', { last_error: 'transient:network' }), { online: true, paused: false })).toEqual({ text: COMMENT_STATUS.retrying, stuck: true, retry: true });
    expect(commentStatus(pending('a'), { online: true, paused: true }).text).toBe(COMMENT_STATUS.session);
    expect(commentStatus(pending('a', { state: 'held', held_reason: 'no_task' }), { online: true, paused: false })).toEqual({ text: COMMENT_STATUS.noTask, stuck: true, retry: true });
    expect(commentStatus(pending('a', { state: 'held', held_reason: 'rejected' }), { online: false, paused: false })).toEqual({ text: COMMENT_STATUS.rejected, stuck: true, retry: false });
    expect(commentStatus(pending('a', { state: 'sent' }), { online: true, paused: false }).text).toBeNull();
  });
  it('never says "failed"', () => {
    for (const t of Object.values(COMMENT_STATUS)) expect(t.toLowerCase()).not.toContain('fail');
  });
});

describe('badge, refetch trigger, sign-out', () => {
  it('commentBadge counts server comments', () => {
    expect(commentBadge(tf())).toBeNull();
    expect(commentBadge(tf({ comments: [{ id: 'a', body: 'b', author_id: null, created_at: 'x', client_comment_id: null }] }))).toBe('💬 1');
  });
  it('newlySentComments fires once per newly sent comment of the case', () => {
    const list = [pending('a', { state: 'sent' }), pending('b', { state: 'sent', case_id: 'c2' }), pending('c')];
    expect(newlySentComments(new Set(), list, 'c1')).toEqual(['a']);
    expect(newlySentComments(new Set(['a']), list, 'c1')).toBeNull();
  });
  it('commentSignOutView', () => {
    expect(commentSignOutView([pending('a', { state: 'sent' })]).allowed).toBe(true);
    const v = commentSignOutView([pending('a'), pending('b', { state: 'held', held_reason: 'no_task' })]);
    expect([v.allowed, v.count, v.title]).toEqual([false, 2, '2 comments not sent yet']);
    expect(v.body).toContain('lost');
    expect(commentSignOutView([pending('a')]).title).toBe('1 comment not sent yet');
  });
});

describe('details read by AI (D78)', () => {
  const row = (details: unknown) => ({ evidence_id: 'e1', source: 'llm', description: 'Plate', details, category_code: 'x', category_name: 'Plate' });
  const labelsOf = (details: unknown) => labelsByEvidence(labelRowsFromView([row(details)])).get('e1') ?? [];

  it('parses tolerantly: bad entries dropped, max 20, unknown kind -> other, no value -> dropped', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ kind: 'amount', value: String(i + 1), label: null }));
    expect(parseDetails(many)).toHaveLength(20);
    expect(parseDetails(null)).toEqual([]);
    expect(parseDetails('nope')).toEqual([]);
    expect(parseDetails({ kind: 'amount' })).toEqual([]);
    expect(parseDetails([null, 3, { kind: 'amount', value: '  ' }, { value: 'X1', label: ' ctx ' }, { kind: 'amount', value: 5 }]))
      .toEqual([{ kind: 'other', value: 'X1', label: 'ctx' }, { kind: 'amount', value: '5', label: null }]);
  });
  it('names per kind; label on a known kind is context; other uses its label', () => {
    expect(detailName({ kind: 'registration_no', value: 'v', label: null })).toBe('Registration no.');
    expect(detailName({ kind: 'odometer_km', value: 'v', label: null })).toBe('Odometer (km)');
    expect(detailName({ kind: 'stamp_datetime', value: 'v', label: null })).toBe('Photo date/time');
    expect(detailName({ kind: 'amount', value: 'v', label: 'Repair estimate' })).toBe('Amount (Repair estimate)');
    expect(detailName({ kind: 'other', value: 'v', label: 'Colour' })).toBe('Colour');
    expect(detailName({ kind: 'handwritten_note', value: 'v', label: 'Note on estimate margin' })).toBe('Handwritten note (Note on estimate margin)');
  });
  it('view model: rows, handwritten note and multi-line as full-width blocks (line breaks kept, 1000 chars), hidden when empty', () => {
    const note = 'मरम्मत ठीक\r\nदूसरी लाइन';
    const file = tf({ labels: labelsOf([{ kind: 'registration_no', value: 'MH12AB1234', label: null }, { kind: 'handwritten_note', value: note, label: 'Margin' }]) });
    const v = fileInfoView(file, snap(), ME, NOW);
    expect(v.details.map((d) => [d.name, d.block])).toEqual([['Registration no.', false], ['Handwritten note (Margin)', true]]);
    expect(v.details[1]?.value).toBe('मरम्मत ठीक\nदूसरी लाइन');
    expect(parseDetails([{ kind: 'handwritten_note', value: 'a'.repeat(1500) }])[0]?.value).toHaveLength(1000);
    expect(fileInfoView(tf({ labels: labelsOf(null) }), snap(), ME, NOW).details).toEqual([]);
  });
});
