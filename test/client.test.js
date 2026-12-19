import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { MaxQ, MaxQClient, MaxQError, newRunId, utf8Tokenizer } from '@maxqdb/js';

const tokenizer = { name: 'bytes', vocab_size: 256, tokenizer_hash: 'ab'.repeat(32) };
const time = '1770000000123456789';
const step = { role: 'User', tokens: [65], timestamp_ns: time };

async function fixture(t, handler, timeoutMs = 5000, connect = options => new MaxQClient(options)) {
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const url = new URL(req.url, 'http://localhost');
    handler(req, res, url, text && JSON.parse(text), text);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return connect({ baseURL: 'http://127.0.0.1:' + server.address().port,
    apiKey: 'fixture', corpus: 'runs/a', timeoutMs });
}

test('create, append, replay, search, fork and export over HTTP', async t => {
  const run_id = newRunId();
  const child = newRunId();
  const batch = Buffer.from('MQTR fixture');
  const meta = { run_id, revision: 1, tokenizer: { ...tokenizer, tokenizer_hash: Array(32).fill(171) } };
  const db = await fixture(t, (req, res, url, body, text) => {
    assert.equal(req.headers.authorization, 'Bearer fixture');
    assert.equal(url.searchParams.get('prefix') ?? body.prefix ?? body.query.prefix, 'runs/a');
    switch (url.pathname) {
      case '/v1/s3/record':
        if (req.method === 'GET') {
          assert.equal(url.searchParams.get('run_id'), run_id);
          if (url.searchParams.has('start')) {
            assert.equal(url.searchParams.get('end'), '1');
            return res.end('{"tokens":[65]}');
          }
          return res.end(JSON.stringify({ run: meta, steps: [step] }));
        }
        assert.equal(req.headers['x-maxq-tokenizer-hash'], tokenizer.tokenizer_hash);
        assert.deepEqual(body.tokenizer.tokenizer_hash, meta.tokenizer.tokenizer_hash);
        assert.ok(text.includes('"timestamp_ns":' + time));
        if (body.create) assert.equal(body.revision, 0);
        else assert.equal(body.revision, 1);
        return res.end(JSON.stringify({ ...meta, revision: body.revision + 1, created_at_ns: JSON.rawJSON(time) }));
      case '/v1/s3/record/search':
        assert.ok(text.includes('"since_ns":' + time));
        return res.end(JSON.stringify({ hits: [meta] }));
      case '/v1/s3/record/fork':
        assert.equal(body.parent_run_id, run_id);
        assert.equal(body.at_step, 0);
        return res.end(JSON.stringify({ ...meta, run_id: body.run_id }));
      case '/v1/s3/record/training':
        assert.deepEqual(body.run_ids, [run_id]);
        assert.equal(req.headers['x-maxq-want-digest'], 'sha-256');
        res.setHeader('x-maxq-sha256', createHash('sha256').update(batch).digest('hex'));
        return res.end(batch);
      default: assert.fail(url.pathname);
    }
  });
  const run = await db.createRun({ run_id, model_id: 'example', tokenizer, steps: [step] });
  assert.equal(run.created_at_ns, time);
  assert.deepEqual(run.tokenizer, tokenizer);
  assert.equal((await db.appendSteps(run, [step])).revision, 2);
  assert.deepEqual((await db.getRun(run_id)).steps, [step]);
  assert.deepEqual(await db.replay(run_id, { end: 1 }), [65]);
  assert.equal((await db.search({ since_ns: time }))[0].run_id, run_id);
  assert.equal((await db.forkRun(run_id, { run_id: child, at_step: 0 })).run_id, child);
  assert.deepEqual(await db.exportTrainingBatch([run_id]), new Uint8Array(batch));
});

test('reject redirects, malformed replies and unverified training bytes', async t => {
  const db = await fixture(t, (_, res, url) => {
    if (url.pathname.endsWith('/training')) return res.end('MQTR');
    if (url.searchParams.get('run_id') === '1') res.writeHead(302, { location: '/elsewhere' });
    res.end('{}');
  });
  await assert.rejects(db.getRun('1'), { code: 'network' });
  await assert.rejects(db.getRun('2'), { code: 'invalid_response' });
  await assert.rejects(db.exportTrainingBatch(['2']), { code: 'integrity' });
});

test('preserve write identity on errors and avoid implicit retries', async t => {
  let calls = 0;
  const db = await fixture(t, (_, res) => {
    calls++;
    res.writeHead(409).end('{"code":"CONFLICT","message":"request contents"}');
  });
  await assert.rejects(db.forkRun('42'), error =>
    error instanceof MaxQError && error.status === 409 && error.code === 'CONFLICT' &&
    !error.message.includes('request contents') && typeof error.runId === 'string');
  assert.equal(calls, 1);
});

test('bound slow reads and reject unsafe inputs', async t => {
  const db = await fixture(t, (_, res) => res.write('{'), 50);
  await assert.rejects(db.getRun('1'), { code: 'timeout' });
  await assert.rejects(db.getRun(123), TypeError);
  await assert.rejects(db.forkRun('1', { at_step: 1, at_token: 2 }), TypeError);
  await assert.rejects(db.search({ since_ns: '18446744073709551616' }), TypeError);
  await assert.rejects(db.exportTrainingBatch([]), TypeError);
  assert.throws(() => new MaxQClient({ baseURL: 'http://example.org', apiKey: 'fixture', corpus: 'runs' }));
});

test('use one corpus for search, inspection, replay, branching, edits and export', async t => {
  const parent = newRunId();
  const child = newRunId();
  const meta = { run_id: parent, model_id: 'example', status: 'Failed', revision: 1, tokenizer };
  const branch = { ...meta, run_id: child, parent_run_id: parent, status: 'Running' };
  const bytes = Buffer.from('MQTR data');
  const db = await fixture(t, (req, res, url, body) => {
    assert.equal(req.headers.authorization, 'Bearer fixture');
    assert.equal(url.searchParams.get('prefix') ?? body.prefix ?? body.query.prefix, 'training');
    switch (url.pathname) {
      case '/v1/s3/record/search':
        assert.deepEqual(body, { prefix: 'training', status: 'Failed', limit: 5, offset: 0,
          role: 'User', model_id: 'example', query_tokens: [65] });
        return res.end(JSON.stringify({ hits: [meta] }));
      case '/v1/s3/record':
        if (req.method === 'GET') {
          assert.equal(url.searchParams.get('run_id'), parent);
          if (url.searchParams.has('start')) return res.end('{"tokens":[65]}');
          return res.end(JSON.stringify({ run: meta, steps: [step], embedding: null, atif: null }));
        }
        if (body.create) {
          assert.equal(body.run_id, parent);
          assert.equal(body.create.model_id, 'example');
          assert.equal(body.status, 'Failed');
          assert.equal(body.steps[0].role, 'User');
          assert.equal(req.headers['x-maxq-tokenizer-hash'], utf8Tokenizer.tokenizer_hash);
          return res.end(JSON.stringify(meta));
        }
        assert.equal(body.run_id, child);
        assert.equal(body.revision, 1);
        assert.equal(body.steps[0].role, 'Assistant');
        assert.equal(body.status, 'Succeeded');
        assert.equal(body.total_reward, 1);
        return res.end(JSON.stringify({ ...branch, revision: 2, status: body.status, total_reward: 1 }));
      case '/v1/s3/record/fork':
        assert.deepEqual(body, { parent_run_id: parent, run_id: child, at_step: 0, steps: [] });
        return res.end(JSON.stringify(branch));
      case '/v1/s3/record/training':
        assert.deepEqual(body.run_ids, [child]);
        res.setHeader('x-maxq-sha256', createHash('sha256').update(bytes).digest('hex'));
        return res.end(bytes);
      default: assert.fail(url.pathname);
    }
  }, 5000, options => new MaxQ(options));

  const corpus = db.corpus('training');
  const created = await corpus.create({ id: parent, model: 'example', tokenizer: utf8Tokenizer,
    steps: [{ role: 'user', tokens: [65] }], status: 'failed' });
  assert.equal(created.id, parent);
  const [hit] = await corpus.search({ status: 'failed', role: 'user', model: 'example', tokens: [65], limit: 5 });
  assert.equal(hit.id, parent);
  assert.equal(hit.status, 'failed');
  const run = await corpus.run(hit.id);
  assert.deepEqual(run.steps, [step]);
  assert.deepEqual(await run.replay(), [65]);
  const fork = await run.fork({ id: child, step: 0 });
  assert.equal(fork.parentId, parent);
  const updated = await fork.append([{ role: 'assistant', tokens: [66] }], { status: 'succeeded', reward: 1 });
  assert.equal(updated.revision, 2);
  assert.equal(updated.reward, 1);
  assert.equal(fork.revision, 1);
  assert.deepEqual(await updated.export(), new Uint8Array(bytes));
  assert.deepEqual(await corpus.export([child]), new Uint8Array(bytes));
  await assert.rejects(run.fork({ step: 0, token: 1 }), TypeError);
  await assert.rejects(run.fork({ step: NaN }), TypeError);
  await assert.rejects(run.fork({ at_step: 0 }), TypeError);
  await assert.rejects(run.fork({ token: 0 }), TypeError);
  await assert.rejects(corpus.search({ status: 'unknown' }), TypeError);
  assert.throws(() => db.corpus(), /Specify a corpus/);
  assert.throws(() => db.corpus(''), /Invalid corpus/);
});

test('classify transient reads separately from uncertain writes', async t => {
  let calls = 0;
  const db = await fixture(t, (_, res, url) => {
    calls++;
    res.writeHead(url.searchParams.get('run_id') === '1' ? 403 : 503).end();
  });
  await assert.rejects(db.getRun('1'), { retryable: false, hint: /scope/ });
  await assert.rejects(db.search(), { retryable: true, hint: /Wait/ });
  await assert.rejects(db.createRun({ run_id: '2', model_id: 'example', tokenizer }), {
    retryable: false, runId: '2', hint: /before retrying/,
  });
  assert.equal(calls, 3);
});
