import { describe, expect, it } from 'vitest';
import { fromFunctionError, fromRpcError, forSignedCopyView, JoiningError, retryDelayMs } from './errors';
import {
  cardPhotoKey, checkCardPhoto, checkPagePhoto, checkPagesTotal, checkScannedPdf, MB, nextJpegPass, PAGE_PASSES,
  pageBudgetBytes, readPageCode, resizeTo, signedPageKey, signedPdfKey,
} from './files';
import { newCardJob, newPagesJob, newScanJob, runWithRetry, sendCard, sendPages, sendScan, type JoiningServer, type PreparedPhoto } from './flow';
import { canShoot, dropLast, retake, sendCheck, sendLabel, settle, shoot, shutterLabel, startPages, type PageMode } from './pages';
import type { AgreementRow, CopyRow, IdPhotoRow, JoiningData } from './types';
import { agreementStep, joiningCard, joiningView, nextSlot, printInstruction, routeFor, slotViews } from './view';

// the server's key parser (supabase/functions/_shared/fe-files/logic.ts); a non-literal import keeps the field app's
// stricter tsc settings off that Deno file
const SHARED = new URL('../../../../supabase/functions/_shared/fe-files/logic.ts', import.meta.url).pathname;
const { parseFeKey } = (await import(/* @vite-ignore */ SHARED)) as { parseFeKey: (k: string) => unknown };

const UID = '11111111-2222-4333-8444-555555555555';
const COPY = '99999999-8888-4777-8666-555555555555';
const sha = (c: string) => c.repeat(64).slice(0, 64);

let seq = 0;
const photo = (kind: IdPhotoRow['kind'], o: Partial<IdPhotoRow> = {}): IdPhotoRow => ({
  id: `p${++seq}`, kind, created_at: `2026-12-14T10:00:${String(seq).padStart(2, '0')}Z`, decision: null, reason: null, reviewed_at: null, ...o,
});
const agreement = (o: Partial<AgreementRow> = {}): AgreementRow => ({
  id: 'a1', version: 1, page_count: 6, page_code: 'A-7f3k-v1 · 1a2b3c4d', released_at: '2026-12-14T11:00:00Z', withdrawn_at: null,
  created_at: '2026-12-14T10:59:00Z', ...o,
});
const copy = (o: Partial<CopyRow> = {}): CopyRow => ({
  id: `c${++seq}`, agreement_id: 'a1', source: 'page_photos', created_at: `2026-12-14T12:00:${String(seq).padStart(2, '0')}Z`,
  finished_at: `2026-12-14T12:01:${String(seq).padStart(2, '0')}Z`, pdf_recorded_at: null, review_decision: null, reason: null, reviewed_at: null, ...o,
});
const data = (o: Partial<JoiningData> = {}): JoiningData => ({
  status: 'cards_needed', current_agreement_id: null, photos: [], agreements: [], copies: [], ...o,
});

// ------------------------------------------------------------------ slots

describe('card slots from photo rows', () => {
  it('nothing sent: three empty slots, all can send, the first is next', () => {
    const s = slotViews([]);
    expect(s.map((x) => [x.kind, x.state, x.canSend])).toEqual([
      ['aadhaar_front', 'empty', true], ['aadhaar_back', 'empty', true], ['pan', 'empty', true],
    ]);
    expect(nextSlot(s)?.kind).toBe('aadhaar_front');
  });

  it('some sent: "Sent" until all three are in, then "Checking"', () => {
    const one = slotViews([photo('aadhaar_front')]);
    expect(one[0]!.statusText).toBe('Sent');
    expect(nextSlot(one)?.kind).toBe('aadhaar_back');
    const all = slotViews([photo('aadhaar_front'), photo('aadhaar_back'), photo('pan')]);
    expect(all.map((x) => x.statusText)).toEqual(['Checking', 'Checking', 'Checking']);
    expect(nextSlot(all)).toBeNull();
  });

  it('accepted stays accepted; ask again shows the reason in the warning tone and comes first', () => {
    const rows = [
      photo('aadhaar_front', { decision: 'accepted', reviewed_at: 'x' }),
      photo('aadhaar_back', { decision: 'ask_again', reason: 'blurred', reviewed_at: 'x' }),
      photo('pan'),
    ];
    const s = slotViews(rows);
    expect(s[0]).toMatchObject({ state: 'accepted', statusText: 'Accepted', tone: 'done', canSend: false });
    expect(s[1]).toMatchObject({ state: 'send_again', statusText: 'Send again: blurred', tone: 'needs', canSend: true, reason: 'blurred' });
    expect(s[2]!.state).toBe('sent'); // back is not current, so not all three are in
    expect(nextSlot(s)?.kind).toBe('aadhaar_back');
  });

  it('a new photo after ask again is the current one (the old one is kept on the server)', () => {
    const rows = [photo('pan', { decision: 'ask_again', reason: 'cut off', reviewed_at: 'x' }), photo('pan')];
    const pan = slotViews(rows)[2]!;
    expect(pan.state).toBe('sent');
    expect(pan.photoId).toBe(rows[1]!.id);
  });
});

// ------------------------------------------------------------------ phase, case-list card, route

describe('status → phase, case-list card and screen', () => {
  it('cards_needed with nothing sent: "Add photos" to the cards screen', () => {
    const v = joiningView(data());
    expect(v.phase).toBe('cards');
    const c = joiningCard(v)!;
    expect(c).toMatchObject({ title: 'Complete your joining documents', action: 'Add photos', route: '/joining/cards', tone: 'plain' });
    expect(c.body).toBe('Photograph your Aadhaar (front and back) and your PAN card.');
  });

  it('names the cards still missing', () => {
    const c = joiningCard(joiningView(data({ photos: [photo('aadhaar_front')] })))!;
    expect(c.body).toBe('Photograph your Aadhaar back and PAN card.');
  });

  it('ask again: amber card with the reason', () => {
    const c = joiningCard(joiningView(data({
      photos: [photo('aadhaar_front'), photo('aadhaar_back', { decision: 'ask_again', reason: 'back side missing', reviewed_at: 'x' }), photo('pan')],
    })))!;
    expect(c).toMatchObject({ tone: 'needs', action: 'Send again', body: 'Send your Aadhaar back photo again: back side missing' });
  });

  it('cards_review and details_needed: no action, the office is working', () => {
    const review = joiningCard(joiningView(data({ status: 'cards_review', photos: [photo('aadhaar_front'), photo('aadhaar_back'), photo('pan')] })))!;
    expect(review.action).toBeNull();
    expect(review.body).toMatch(/checking your Aadhaar and PAN/);
    const details = joiningView(data({ status: 'details_needed' }));
    expect(details.phase).toBe('wait_details');
    expect(joiningCard(details)).toMatchObject({ action: null, route: '/joining/cards' });
  });

  it('awaiting_signed_copy: open the agreement', () => {
    const v = joiningView(data({ status: 'awaiting_signed_copy', agreements: [agreement()] }));
    expect(v.phase).toBe('sign');
    expect(joiningCard(v)).toMatchObject({ action: 'Open agreement', route: '/joining/agreement' });
  });

  it('signed_review: sent, waiting', () => {
    const v = joiningView(data({ status: 'signed_review', agreements: [agreement()], copies: [copy()] }));
    expect(v.phase).toBe('sent');
    expect(joiningCard(v)).toMatchObject({ action: null, route: '/joining/agreement' });
  });

  it('signed copy asked again: amber, send again with the reason', () => {
    const v = joiningView(data({ status: 'awaiting_signed_copy', agreements: [agreement()], copies: [copy({ review_decision: 'ask_again', reason: 'page 3 not signed', reviewed_at: 'x' })] }));
    expect(v.phase).toBe('send_again');
    expect(joiningCard(v)).toMatchObject({ tone: 'needs', action: 'Send again', body: 'Send the signed agreement again: page 3 not signed' });
  });

  it('an unfinished copy (interrupted send) does not count as sent', () => {
    const v = joiningView(data({ status: 'awaiting_signed_copy', agreements: [agreement()], copies: [copy({ finished_at: null })] }));
    expect(v.phase).toBe('sign');
  });

  it('active: no card, documents screen', () => {
    const v = joiningView(data({ status: 'active', agreements: [agreement()], copies: [copy({ review_decision: 'accepted', reviewed_at: '2026-12-15T05:00:00Z' })] }));
    expect(v.phase).toBe('done');
    expect(joiningCard(v)).toBeNull();
    expect(routeFor(v.phase)).toBe('/joining/documents');
    expect(v.signed?.copy.reviewed_at).toBe('2026-12-15T05:00:00Z');
  });

  it('active with a new released version: "Sign your new agreement"', () => {
    const v = joiningView(data({
      status: 'active',
      agreements: [agreement(), agreement({ id: 'a2', version: 2 })],
      copies: [copy({ review_decision: 'accepted', reviewed_at: 'x' })],
    }));
    expect(v.phase).toBe('sign');
    expect(v.agreement?.id).toBe('a2');
    expect(joiningCard(v)).toMatchObject({ title: 'Sign your new agreement', action: 'Open agreement' });
  });

  it('a withdrawn agreement is never offered; the office makes a new one', () => {
    const v = joiningView(data({ status: 'awaiting_signed_copy', agreements: [agreement({ withdrawn_at: 'x' })] }));
    expect(v.agreement).toBeNull();
    expect(v.phase).toBe('wait_details');
  });
});

describe('agreement screen step', () => {
  const a = agreement();
  it('first open: get the PDF; after a download on this phone: send', () => {
    const v = joiningView(data({ status: 'awaiting_signed_copy', agreements: [a] }));
    expect(agreementStep(v, new Set()).kind).toBe('get');
    expect(agreementStep(v, new Set(['a1'])).kind).toBe('send');
  });
  it('asked again: send, with the reason', () => {
    const v = joiningView(data({ agreements: [a], copies: [copy({ review_decision: 'ask_again', reason: 'blurred', reviewed_at: 'x' })] }));
    expect(agreementStep(v, new Set())).toMatchObject({ kind: 'send', again: 'blurred' });
  });
  it('sent: waiting, with the time', () => {
    const c = copy();
    const v = joiningView(data({ agreements: [a], copies: [c] }));
    expect(agreementStep(v, new Set())).toMatchObject({ kind: 'sent', sentAt: c.finished_at });
  });
  it('nothing to sign', () => {
    expect(agreementStep(joiningView(data()), new Set()).kind).toBe('none');
  });
  it('print instruction names the pages', () => {
    expect(printInstruction(6)).toBe('Print all 6 pages, sign at the bottom of every page, then send it back here.');
    expect(printInstruction(1)).toMatch(/^Print the page/);
  });
});

// ------------------------------------------------------------------ page mode

describe('page mode', () => {
  const ready = (m: PageMode<string>, key: string, file: string) => settle(m, key, { file }).mode;

  it('takes pages in order and labels the shutter', () => {
    let m = startPages<string>(3);
    expect(shutterLabel(m)).toBe('Page 1 of 3');
    m = shoot(m, 'k1').mode;
    m = ready(m, 'k1', 'f1');
    expect(shutterLabel(m)).toBe('Page 2 of 3');
    m = ready(shoot(m, 'k2').mode, 'k2', 'f2');
    m = ready(shoot(m, 'k3').mode, 'k3', 'f3');
    expect(shutterLabel(m)).toBe('All 3 pages taken');
    expect(canShoot(m)).toBe(false);
    expect(sendCheck(m)).toEqual({ kind: 'ready', files: ['f1', 'f2', 'f3'] });
    expect(sendLabel(m)).toBe('Send 3 pages');
  });

  it('retake replaces the page in place and returns the old one; then back to new pages', () => {
    let m = startPages<string>(3);
    m = ready(shoot(m, 'k1').mode, 'k1', 'f1');
    m = ready(shoot(m, 'k2').mode, 'k2', 'f2');
    m = retake(m, 0);
    expect(shutterLabel(m)).toBe('Retake page 1 of 3');
    const r = shoot(m, 'k1b');
    expect(r.replaced).toMatchObject({ key: 'k1', file: 'f1' });
    m = ready(r.mode, 'k1b', 'f1b');
    expect(m.pages.map((p) => p.key)).toEqual(['k1b', 'k2']);
    expect(shutterLabel(m)).toBe('Page 3 of 3');
  });

  it('tapping the page being retaken again cancels the retake', () => {
    let m = startPages<string>(2);
    m = ready(shoot(m, 'k1').mode, 'k1', 'f1');
    m = retake(retake(m, 0), 0);
    expect(m.current).toBe(1);
  });

  it('a result for a replaced page is dropped', () => {
    let m = startPages<string>(2);
    m = shoot(m, 'k1').mode;
    m = shoot(retake(m, 0), 'k1b').mode; // retaken before the first finished saving
    const r = settle(m, 'k1', { file: 'late' });
    expect(r.kept).toBe(false);
    expect(r.mode.pages.map((p) => p.key)).toEqual(['k1b']);
  });

  it('fewer pages: confirm "You took 5 of 6 pages. Send anyway?"', () => {
    let m = startPages<string>(6);
    for (let i = 1; i <= 5; i++) m = ready(shoot(m, `k${i}`).mode, `k${i}`, `f${i}`);
    const c = sendCheck(m);
    expect(c.kind).toBe('confirm');
    expect(c.kind === 'confirm' && c.title).toBe('You took 5 of 6 pages. Send anyway?');
  });

  it('waits for a page being saved; a failed page must be retaken; none taken = nothing to send', () => {
    expect(sendCheck(startPages<string>(2)).kind).toBe('none');
    let m = shoot(startPages<string>(2), 'k1').mode;
    expect(sendCheck(m).kind).toBe('wait');
    m = settle(m, 'k1', { message: 'Could not save.' }).mode;
    expect(sendCheck(m)).toMatchObject({ kind: 'retake', page: 1 });
  });

  it('drop last only (no gap), and a bad page count falls back to 1 / caps at 60', () => {
    let m = startPages<string>(3);
    m = ready(shoot(m, 'k1').mode, 'k1', 'f1');
    m = ready(shoot(m, 'k2').mode, 'k2', 'f2');
    const d = dropLast(m);
    expect(d.removed?.key).toBe('k2');
    expect(d.mode.pages).toHaveLength(1);
    expect(startPages(0).total).toBe(1);
    expect(startPages(99).total).toBe(60);
  });
});

// ------------------------------------------------------------------ keys and guards

describe('keys follow the fe-files layout', () => {
  it('card, page and scan keys parse with the server parser', () => {
    expect(parseFeKey(cardPhotoKey(UID, 'aadhaar_back', sha('a')))).toEqual({ area: 'id', userId: UID, kind: 'aadhaar_back', sha256: sha('a'), ext: 'jpg' });
    expect(parseFeKey(signedPageKey(UID, COPY, 12, sha('b')))).toEqual({ area: 'signed_page', userId: UID, copyId: COPY, pageNo: 12, sha256: sha('b'), ext: 'jpg' });
    expect(parseFeKey(signedPdfKey(UID, COPY, sha('c')))).toEqual({ area: 'signed_pdf', userId: UID, copyId: COPY, sha256: sha('c'), ext: 'pdf' });
  });
  it('refuses bad ids, hashes and page numbers', () => {
    expect(() => cardPhotoKey('x', 'pan', sha('a'))).toThrow();
    expect(() => cardPhotoKey(UID, 'pan', 'ABC')).toThrow();
    expect(() => signedPageKey(UID, COPY, 0, sha('a'))).toThrow();
    expect(() => signedPageKey(UID, COPY, 61, sha('a'))).toThrow();
    expect(() => signedPdfKey(UID, '../x', sha('a'))).toThrow();
  });
});

describe('size and type guards', () => {
  it('card photo: JPEG ≤ 20 MB, not empty', () => {
    expect(checkCardPhoto('image/jpeg', 2 * MB).ok).toBe(true);
    expect(checkCardPhoto('image/png', 2 * MB).ok).toBe(false);
    expect(checkCardPhoto('image/jpeg', 0).ok).toBe(false);
    expect(checkCardPhoto('image/jpeg', 21 * MB).ok).toBe(false);
  });
  it('page photo: JPEG ≤ 12 MB (compile job); all pages ≤ 23 MB together', () => {
    expect(checkPagePhoto('image/jpeg', 12 * MB).ok).toBe(true);
    expect(checkPagePhoto('image/jpeg', 12 * MB + 1).ok).toBe(false);
    expect(checkPagesTotal([10 * MB, 10 * MB]).ok).toBe(true);
    expect(checkPagesTotal([12 * MB, 12 * MB]).ok).toBe(false);
  });
  it('scanned PDF: PDF (or .pdf with no type) ≤ 25 MB', () => {
    expect(checkScannedPdf('application/pdf', 'x.pdf', 3 * MB).ok).toBe(true);
    expect(checkScannedPdf('application/octet-stream', 'Scan.PDF', 3 * MB).ok).toBe(true);
    expect(checkScannedPdf('image/jpeg', 'x.jpg', 3 * MB).ok).toBe(false);
    expect(checkScannedPdf('application/pdf', 'x.pdf', 26 * MB).ok).toBe(false);
    expect(checkScannedPdf('application/pdf', 'x.pdf', 0).ok).toBe(false);
  });
  it('page budget: a share of 23 MB, between 0.35 and 2 MB', () => {
    expect(pageBudgetBytes(6)).toBe(2 * MB);
    expect(pageBudgetBytes(60)).toBe(Math.floor((23 * MB) / 60));
    expect(pageBudgetBytes(0)).toBe(2 * MB);
    expect(pageBudgetBytes(60) * 60).toBeLessThanOrEqual(23 * MB);
  });
  it('JPEG plan: resize to the long edge (never enlarge), step down until it fits', () => {
    expect(resizeTo(4000, 3000, 2048)).toEqual({ width: 2048 });
    expect(resizeTo(3000, 4000, 2048)).toEqual({ height: 2048 });
    expect(resizeTo(1000, 800, 2048)).toBeNull();
    expect(nextJpegPass(PAGE_PASSES, 0, 3 * MB, 2 * MB)).toBe(1);
    expect(nextJpegPass(PAGE_PASSES, 0, MB, 2 * MB)).toBeNull();
    expect(nextJpegPass(PAGE_PASSES, PAGE_PASSES.length - 1, 3 * MB, 2 * MB)).toBeNull();
  });
});

describe('page code from device OCR', () => {
  it('finds the footer line, lowest first', () => {
    expect(readPageCode(['Joining agreement', 'Signature of the field executive', 'Toyam · Agreement A-7F3K-v1 · 1a2b3c4d · page 2 of 6']))
      .toBe('Toyam · Agreement A-7F3K-v1 · 1a2b3c4d · page 2 of 6');
    expect(readPageCode(['Toyam - Agreement A-7F3K-v1 - 1a2b3c4d - page 2 of 6\u0007'])).toBe('Toyam - Agreement A-7F3K-v1 - 1a2b3c4d - page 2 of 6');
  });
  it('null when the footer was not read', () => {
    expect(readPageCode(['The field executive agrees', 'Page 2'])).toBeNull();
    expect(readPageCode([])).toBeNull();
  });
});

// ------------------------------------------------------------------ errors

describe('error code → message', () => {
  it('fe_* HINT codes', () => {
    expect(fromRpcError({ code: '55000', hint: 'photo_not_needed', message: 'x' })).toMatchObject({ kind: 'refused', code: 'photo_not_needed' });
    expect(fromRpcError({ code: '55000', hint: 'copy_under_review' }).message).toBe('Your signed copy is already with the office.');
    expect(fromRpcError({ code: '55000', hint: 'agreement_withdrawn' }).message).toMatch(/replaced/);
    expect(fromRpcError({ code: '42501', hint: 'not_field' }).message).toBe('This app is for field operators only.');
  });
  it('no SQLSTATE = no signal (try again); timeouts too', () => {
    expect(fromRpcError({ message: 'TypeError: Network request failed' }).kind).toBe('transient');
    expect(fromRpcError({ code: '57014' }).kind).toBe('transient');
    expect(fromRpcError({ code: 'PGRST303' }).kind).toBe('auth');
  });
  it('fe-files replies', () => {
    expect(fromFunctionError(null, null).kind).toBe('transient');
    expect(fromFunctionError(401, { error: { code: 'unauthorized' } }).kind).toBe('auth');
    expect(fromFunctionError(409, { error: { code: 'conflict', message: 'same_photo' } })).toMatchObject({ kind: 'refused', code: 'same_photo', message: 'This photo was already sent. Take a new photo.' });
    expect(fromFunctionError(409, { error: { code: 'no_file' } }).kind).toBe('not_ready');
    expect(fromFunctionError(429, { error: { code: 'rate_limited' } }).kind).toBe('transient');
    expect(fromFunctionError(502, { error: { code: 'upstream_error' } }).kind).toBe('transient');
    expect(fromFunctionError(503, { error: { code: 'storage_not_configured' } }).kind).toBe('transient');
    expect(fromFunctionError(413, { error: { code: 'file_too_large' } }).kind).toBe('refused');
    expect(fromFunctionError(403, { error: { code: 'forbidden' } }).kind).toBe('refused');
  });
  it('signed copy view: 404 = not ready yet', () => {
    expect(forSignedCopyView(fromFunctionError(404, { error: { code: 'not_found' } })).kind).toBe('not_ready');
    expect(forSignedCopyView(fromFunctionError(401, null)).kind).toBe('auth');
  });
  it('retry delays: 2, 5, 10, 20, then 30 s', () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([2000, 5000, 10000, 20000, 30000, 30000]);
  });
});

// ------------------------------------------------------------------ flows

type Call = { fn: string; args?: Record<string, unknown> };
function fakeServer(failures: Record<string, number> = {}) {
  const calls: Call[] = [];
  const left = { ...failures };
  const maybeFail = (name: string) => {
    if ((left[name] ?? 0) > 0) {
      left[name]! -= 1;
      throw new JoiningError('transient', 'network', 'no signal');
    }
  };
  const server: JoiningServer = {
    async presign(key) {
      calls.push({ fn: 'presign', args: { key } });
      maybeFail('presign');
      return { url: `https://r2/${key}`, headers: { 'content-type': 'image/jpeg' } };
    },
    async put(url) {
      calls.push({ fn: 'put', args: { url } });
      maybeFail('put');
    },
    async rpc(fn, args) {
      calls.push({ fn, args });
      maybeFail(fn);
      if (fn === 'record_fe_id_photo') return 'photo-row';
      if (fn === 'start_fe_signed_copy') return args.p_client_copy_id;
      if (fn === 'record_fe_signed_page') return `page-${String(args.p_page_no)}`;
      return null;
    },
  };
  return { server, calls };
}
const jpeg = (c: string): PreparedPhoto => ({ uri: `file:///j/${c}.jpg`, sha256: sha(c), size: 400_000, mime: 'image/jpeg' });
const noWait = { isOpen: () => true, sleep: async () => {} };

describe('send flows', () => {
  it('card: presign, PUT, record (consent true, idempotent client id), then OCR', async () => {
    const { server, calls } = fakeServer();
    const job = newCardJob('pan', jpeg('a'), { text: 'INCOME TAX DEPARTMENT', blocks: [], sourceWidth: 2048 }, 'cid-1');
    expect(await sendCard(server, UID, job)).toBe('photo-row');
    expect(calls.map((c) => c.fn)).toEqual(['presign', 'put', 'record_fe_id_photo', 'record_fe_id_ocr']);
    expect(calls[2]!.args).toMatchObject({ p_kind: 'pan', p_client_photo_id: 'cid-1', p_consent: true, p_r2_key: cardPhotoKey(UID, 'pan', sha('a')) });
    expect(calls[3]!.args).toMatchObject({ p_photo_id: 'photo-row', p_source_width: 2048 });
  });

  it('card: a retry after a lost reply resumes without a second upload or a new client id', async () => {
    const { server, calls } = fakeServer({ record_fe_id_photo: 1 });
    const job = newCardJob('pan', jpeg('a'), null, 'cid-1');
    await runWithRetry(() => sendCard(server, UID, job), noWait);
    expect(calls.map((c) => c.fn)).toEqual(['presign', 'put', 'record_fe_id_photo', 'record_fe_id_photo']);
    expect(calls.filter((c) => c.fn === 'record_fe_id_photo').every((c) => c.args!.p_client_photo_id === 'cid-1')).toBe(true);
  });

  it('card: a refused OCR does not fail the photo', async () => {
    const server: JoiningServer = {
      ...fakeServer().server,
      async rpc(fn) {
        if (fn === 'record_fe_id_ocr') throw new JoiningError('refused', 'bad_ocr', 'x');
        return 'photo-row';
      },
    };
    const job = newCardJob('pan', jpeg('a'), { text: '', blocks: [], sourceWidth: null }, 'cid');
    await expect(sendCard(server, UID, job)).resolves.toBe('photo-row');
    expect(job.ocrDone).toBe(true);
  });

  it('pages: start, every page in order, finish; a dropped PUT resumes at that page', async () => {
    const { server, calls } = fakeServer({ put: 1 });
    const job = newPagesJob('a1', COPY, [{ photo: jpeg('a'), codeRead: 'page 1 of 2' }, { photo: jpeg('b'), codeRead: null }]);
    const progress: number[] = [];
    await runWithRetry(() => sendPages(server, UID, job, (d) => progress.push(d)), noWait);
    expect(calls.map((c) => c.fn)).toEqual([
      'start_fe_signed_copy', 'presign', 'put', // first PUT dropped
      'presign', 'put', 'record_fe_signed_page', 'presign', 'put', 'record_fe_signed_page', 'finish_fe_signed_copy',
    ]);
    expect(calls.filter((c) => c.fn === 'start_fe_signed_copy')).toHaveLength(1);
    const pages = calls.filter((c) => c.fn === 'record_fe_signed_page').map((c) => c.args!);
    expect(pages.map((p) => [p.p_page_no, p.p_code_read])).toEqual([[1, 'page 1 of 2'], [2, null]]);
    expect(pages[1]!.p_r2_key).toBe(signedPageKey(UID, COPY, 2, sha('b')));
    expect(calls[0]!.args).toEqual({ p_agreement_id: 'a1', p_source: 'page_photos', p_client_copy_id: COPY });
    expect(progress.at(-1)).toBe(2);
    expect(job.finished).toBe(true);
  });

  it('scan: start as scanned_pdf, upload, finish with the PDF', async () => {
    const { server, calls } = fakeServer();
    const job = newScanJob('a1', COPY, { uri: 'file:///j/s.pdf', sha256: sha('d'), size: 3_000_000 });
    await sendScan(server, UID, job);
    expect(calls.map((c) => c.fn)).toEqual(['start_fe_signed_copy', 'presign', 'put', 'finish_fe_signed_copy']);
    expect(calls[3]!.args).toEqual({ p_copy_id: COPY, p_pdf_r2_key: signedPdfKey(UID, COPY, sha('d')), p_pdf_sha256: sha('d'), p_pdf_size_bytes: 3_000_000 });
  });

  it('retry stops on a refusal and when the screen closes', async () => {
    let n = 0;
    await expect(runWithRetry(async () => { n++; throw new JoiningError('refused', 'same_photo', 'x'); }, noWait)).rejects.toMatchObject({ code: 'same_photo' });
    expect(n).toBe(1);
    let open = true;
    let tries = 0;
    const p = runWithRetry(async () => { tries++; throw new JoiningError('transient', 'network', 'x'); }, {
      isOpen: () => open, sleep: async () => { if (tries >= 3) open = false; },
    });
    await expect(p).rejects.toMatchObject({ kind: 'transient' });
    expect(tries).toBe(3);
  });

  it('unknown thrown errors count as no signal (tried again)', async () => {
    let n = 0;
    await runWithRetry(async () => { if (n++ === 0) throw new Error('boom'); return 1; }, noWait);
    expect(n).toBe(2);
  });
});
