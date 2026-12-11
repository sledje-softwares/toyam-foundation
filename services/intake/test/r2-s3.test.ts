// SigV4 Authorization-header signing and the R2 client (supabase/functions/_shared/r2/s3.ts, D86 recording cut job):
// AWS's documented S3 examples, a cross-check against @smithy/signature-v4 when it is installed, and every R2
// operation against a fake store.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  completeXml, copySource, createR2Client, EMPTY_SHA256, R2Error, signR2, signRequest, UNSIGNED_PAYLOAD,
} from '../../../supabase/functions/_shared/r2/s3.ts';
import type { R2Op } from '../../../supabase/functions/_shared/r2/s3.ts';

// AWS "Signature Calculations for the Authorization Header: Transferring Payload in a Single Chunk" examples
const AWS = {
  host: 'examplebucket.s3.amazonaws.com', region: 'us-east-1', service: 's3',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  date: new Date('2013-05-24T00:00:00Z'),
};
const sigOf = (h: Record<string, string>) => /Signature=([0-9a-f]{64})/.exec(h.authorization)?.[1];
const signedOf = (h: Record<string, string>) => /SignedHeaders=([^,]+)/.exec(h.authorization)?.[1];

describe('SigV4 Authorization header: AWS documented S3 examples', () => {
  it('GET Object with a Range header', async () => {
    const s = await signRequest({ ...AWS, method: 'GET', path: '/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: EMPTY_SHA256 });
    assert.equal(signedOf(s.headers), 'host;range;x-amz-content-sha256;x-amz-date');
    assert.equal(sigOf(s.headers), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    assert.equal(s.headers.authorization.split(' Signed')[0],
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,');
    assert.equal(s.url, 'https://examplebucket.s3.amazonaws.com/test.txt');
    assert.equal(s.headers.host, undefined, 'host is signed but left to the HTTP client');
    assert.equal(s.headers['x-amz-date'], '20130524T000000Z');
  });
  it('PUT Object (signed payload hash, special character in the key, extra headers)', async () => {
    const body = 'Welcome to Amazon S3.';
    const s = await signRequest({
      ...AWS, method: 'PUT', path: '/test$file.text',
      headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: createHash('sha256').update(body).digest('hex'),
    });
    assert.equal(s.headers['x-amz-content-sha256'], '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
    assert.equal(signedOf(s.headers), 'date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class');
    assert.equal(sigOf(s.headers), '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
    assert.equal(s.url, 'https://examplebucket.s3.amazonaws.com/test%24file.text');
  });
  it('GET Bucket lifecycle (a bare query flag)', async () => {
    const s = await signRequest({ ...AWS, method: 'GET', path: '/', query: { lifecycle: '' }, payloadHash: EMPTY_SHA256 });
    assert.equal(sigOf(s.headers), 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
    assert.equal(s.url, 'https://examplebucket.s3.amazonaws.com/?lifecycle=');
  });
  it('GET Bucket (list objects: sorted query parameters)', async () => {
    const s = await signRequest({ ...AWS, method: 'GET', path: '/', query: { prefix: 'J', 'max-keys': '2' }, payloadHash: EMPTY_SHA256 });
    assert.equal(sigOf(s.headers), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
    assert.equal(s.url, 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J');
  });
});

describe('SigV4 Authorization header: cross-check with @smithy/signature-v4', async () => {
  let SignatureV4: any = null;
  let Sha256: any = null;
  try {
    ({ SignatureV4 } = await import('@smithy/signature-v4' as string));
    ({ Sha256 } = await import('@aws-crypto/sha256-js' as string));
  } catch { /* not installed in this checkout */ }
  const R2 = { accountId: 'acct0123', bucket: 'toyam-evidence', accessKeyId: 'AKIDR2', secretAccessKey: 'r2-secret-value' };
  const at = new Date('2026-12-10T08:09:10Z');
  const cases: Array<{ name: string; op: R2Op }> = [
    { name: 'CreateMultipartUpload', op: { method: 'POST' as const, key: 'tmp/recording-cut/j/crop1.mp4', query: { uploads: '' }, headers: { 'content-type': 'video/mp4' } } },
    { name: 'UploadPart', op: { method: 'PUT' as const, key: 'tmp/recording-cut/j/crop1.mp4', query: { partNumber: '3', uploadId: 'a+b/c=d' }, body: new Uint8Array([1, 2, 3]) } },
    { name: 'CompleteMultipartUpload', op: { method: 'POST' as const, key: 'k.mp4', query: { uploadId: 'U1' }, body: completeXml([{ partNumber: 1, etag: '"e1"' }]), headers: { 'content-type': 'application/xml' } } },
    { name: 'CopyObject', op: { method: 'PUT' as const, key: 'cases/c/tasks/t/ab.mp4', headers: { 'x-amz-copy-source': copySource(R2, 'tmp/x y.mp4') } } },
    { name: 'DeleteObject', op: { method: 'DELETE' as const, key: 'derived/c/o/w512-x.jpg' } },
    { name: 'ranged GET', op: { method: 'GET' as const, key: 'cases/c/tasks/t/p1.mp4', headers: { range: 'bytes=0-65535' } } },
  ];
  for (const c of cases) {
    it(c.name, { skip: SignatureV4 ? false : '@smithy/signature-v4 not installed' }, async () => {
      const ours = await signR2(R2, c.op, at);
      const signer = new SignatureV4({ service: 's3', region: 'auto', sha256: Sha256, uriEscapePath: false, applyChecksum: false,
        credentials: { accessKeyId: R2.accessKeyId, secretAccessKey: R2.secretAccessKey } });
      const u = new URL(ours.url);
      const query: Record<string, string> = {};
      for (const [k, v] of u.searchParams) query[k] = v;
      const headers: Record<string, string> = { host: u.host };
      for (const [k, v] of Object.entries(ours.headers)) if (k !== 'authorization' && k !== 'x-amz-date') headers[k] = v;
      const req = await signer.sign({ method: c.op.method, protocol: 'https:', hostname: u.host, path: decodeURIComponent(u.pathname), query, headers,
        body: c.op.body }, { signingDate: at });
      assert.equal(sigOf(ours.headers), /Signature=([0-9a-f]{64})/.exec(req.headers.authorization)?.[1]);
    });
  }
});

describe('R2 operations: what is signed', () => {
  const R2 = { accountId: 'acct', bucket: 'bkt', accessKeyId: 'AKID', secretAccessKey: 'TOPSECRET' };
  const at = new Date('2026-12-10T00:00:00Z');
  it('byte bodies are UNSIGNED-PAYLOAD unless asked; strings and empty bodies are hashed', async () => {
    const part = await signR2(R2, { method: 'PUT', key: 'k', body: new Uint8Array(10) }, at);
    assert.equal(part.headers['x-amz-content-sha256'], UNSIGNED_PAYLOAD);
    const signed = await signR2(R2, { method: 'PUT', key: 'k', body: new Uint8Array(10), payload: 'sha256' }, at);
    assert.equal(signed.headers['x-amz-content-sha256'], createHash('sha256').update(new Uint8Array(10)).digest('hex'));
    const xml = completeXml([{ partNumber: 1, etag: '"x"' }]);
    const done = await signR2(R2, { method: 'POST', key: 'k', body: xml }, at);
    assert.equal(done.headers['x-amz-content-sha256'], createHash('sha256').update(xml).digest('hex'));
    const del = await signR2(R2, { method: 'DELETE', key: 'k' }, at);
    assert.equal(del.headers['x-amz-content-sha256'], EMPTY_SHA256);
  });
  it('path-style URL on the account host; the secret never appears', async () => {
    const s = await signR2(R2, { method: 'POST', key: 'cases/a b/x.mp4', query: { uploads: '' } }, at);
    assert.equal(s.url, 'https://acct.r2.cloudflarestorage.com/bkt/cases/a%20b/x.mp4?uploads=');
    assert.ok(!JSON.stringify(s).includes('TOPSECRET'));
  });
  it('copy source and the complete body are encoded', () => {
    assert.equal(copySource(R2, 'tmp/a b+c.mp4'), '/bkt/tmp/a%20b%2Bc.mp4');
    assert.equal(completeXml([{ partNumber: 1, etag: '"a&b"' }, { partNumber: 2, etag: '"c"' }]),
      '<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Part><PartNumber>1</PartNumber><ETag>"a&amp;b"</ETag></Part>'
      + '<Part><PartNumber>2</PartNumber><ETag>"c"</ETag></Part></CompleteMultipartUpload>');
  });
});

describe('R2 client against a fake store', () => {
  const R2 = { accountId: 'acct', bucket: 'bkt', accessKeyId: 'AKID', secretAccessKey: 'TOPSECRET' };
  function fake(opts: { status?: Record<string, number>; copyErrorBody?: boolean; ignoreRange?: boolean } = {}) {
    const objects = new Map<string, Uint8Array>();
    const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
    const calls: string[] = [];
    let n = 0;
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      const u = new URL(url);
      const key = decodeURIComponent(u.pathname.replace(/^\/bkt\//, ''));
      const h = init.headers as Record<string, string>;
      assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=AKID\//);
      const m = init.method as string;
      const tag = u.searchParams.has('uploads') ? 'create' : u.searchParams.has('partNumber') ? 'part'
        : u.searchParams.has('uploadId') ? (m === 'POST' ? 'complete' : 'abort') : h['x-amz-copy-source'] ? 'copy' : m.toLowerCase();
      calls.push(`${tag} ${key}`);
      const forced = opts.status?.[tag];
      if (forced) return new Response(`<Error><Code>Forced</Code></Error>`, { status: forced });
      if (tag === 'get') {
        const o = objects.get(key);
        if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
        const r = /bytes=(\d+)-(\d+)/.exec(h.range ?? '');
        if (!r || opts.ignoreRange) return new Response(o as BodyInit, { status: 200 });
        const a = Number(r[1]); const b = Math.min(Number(r[2]), o.length - 1);
        return new Response(o.slice(a, b + 1) as BodyInit, { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${o.length}` } });
      }
      if (tag === 'create') { const id = `up${++n}`; uploads.set(id, { key, parts: new Map() }); return new Response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`); }
      if (tag === 'part') {
        const up = uploads.get(u.searchParams.get('uploadId')!)!;
        up.parts.set(Number(u.searchParams.get('partNumber')), new Uint8Array(init.body as Uint8Array));
        return new Response(null, { status: 200, headers: { etag: `"p${u.searchParams.get('partNumber')}"` } });
      }
      if (tag === 'complete') {
        const up = uploads.get(u.searchParams.get('uploadId')!)!;
        const nums = [...String(init.body).matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((x) => Number(x[1]));
        const all = nums.map((i) => up.parts.get(i)!);
        const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
        let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
        objects.set(up.key, out); uploads.delete(u.searchParams.get('uploadId')!);
        return new Response('<CompleteMultipartUploadResult/>');
      }
      if (tag === 'abort') { uploads.delete(u.searchParams.get('uploadId')!); return new Response(null, { status: 204 }); }
      if (tag === 'copy') {
        if (opts.copyErrorBody) return new Response('<Error><Code>InternalError</Code></Error>', { status: 200 });
        const src = decodeURIComponent(h['x-amz-copy-source']).replace(/^\/bkt\//, '');
        const o = objects.get(src);
        if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
        objects.set(key, o); return new Response('<CopyObjectResult/>');
      }
      if (tag === 'delete') { objects.delete(key); return new Response(null, { status: 204 }); }
      return new Response(null, { status: 400 });
    };
    return { objects, uploads, calls, client: createR2Client(R2, { fetch, now: () => new Date('2026-12-10T00:00:00Z') }) };
  }

  it('ranged GET returns the bytes and the total size; a 200 without a range is cut to the range', async () => {
    const f = fake();
    f.objects.set('a', new Uint8Array(100).map((_, i) => i));
    const r = await f.client.getRange('a', 10, 19);
    assert.deepEqual([...r.bytes], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.equal(r.totalSize, 100);
    const tail = await f.client.getRange('a', 90, 200);
    assert.equal(tail.bytes.length, 10);
    const g = fake({ ignoreRange: true });
    g.objects.set('a', new Uint8Array(50).map((_, i) => i));
    const w = await g.client.getRange('a', 0, 65535);
    assert.equal(w.bytes.length, 50);
    assert.equal(w.totalSize, 50);
  });
  it('multipart upload: create, parts, complete; then copy and delete', async () => {
    const f = fake();
    const id = await f.client.createMultipartUpload('tmp/x.mp4', 'video/mp4');
    const e1 = await f.client.uploadPart('tmp/x.mp4', id, 1, new Uint8Array([1, 2]));
    const e2 = await f.client.uploadPart('tmp/x.mp4', id, 2, new Uint8Array([3]));
    await f.client.completeMultipartUpload('tmp/x.mp4', id, [{ partNumber: 1, etag: e1 }, { partNumber: 2, etag: e2 }]);
    assert.deepEqual([...f.objects.get('tmp/x.mp4')!], [1, 2, 3]);
    await f.client.copyObject('tmp/x.mp4', 'cases/c/tasks/t/s.mp4');
    await f.client.deleteObject('tmp/x.mp4');
    assert.deepEqual([...f.objects.keys()], ['cases/c/tasks/t/s.mp4']);
    await f.client.deleteObject('missing');                                      // 404-free delete
    assert.deepEqual(await f.client.getObject('cases/c/tasks/t/s.mp4', 10), new Uint8Array([1, 2, 3]));
  });
  it('abort removes the upload', async () => {
    const f = fake();
    const id = await f.client.createMultipartUpload('tmp/y.mp4', 'video/mp4');
    await f.client.abortMultipartUpload('tmp/y.mp4', id);
    assert.equal(f.uploads.size, 0);
  });
  it('errors carry op, status and S3 code; 5xx / 429 are retryable; a 200 copy with an error body fails', async () => {
    const f = fake({ status: { part: 503 } });
    const id = await f.client.createMultipartUpload('k', 'video/mp4');
    await assert.rejects(f.client.uploadPart('k', id, 1, new Uint8Array(1)), (e: unknown) =>
      e instanceof R2Error && e.message === 'r2_upload_part_http_503_Forced' && e.retryable);
    await assert.rejects(fake().client.getObject('nope', 10), (e: unknown) => e instanceof R2Error && e.status === 404 && !e.retryable && e.s3Code === 'NoSuchKey');
    const g = fake({ copyErrorBody: true });
    await assert.rejects(g.client.copyObject('a', 'b'), (e: unknown) => e instanceof R2Error && e.op === 'copy' && e.retryable);
    const h = fake();
    h.objects.set('big', new Uint8Array(20));
    await assert.rejects(h.client.getObject('big', 10), (e: unknown) => e instanceof R2Error && e.s3Code === 'TooLarge');
  });
});
