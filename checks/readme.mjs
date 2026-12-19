// Run the documented examples in a clean consumer of the packed module.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const cwd = process.argv[2];
const docs = await readFile(join(cwd, 'node_modules/@maxqdb/js/README.md'), 'utf8');
const blocks = [...docs.matchAll(/^```js\n([\s\S]*?)^```/gm)];
assert.equal(blocks.length, 2);
const records = new Map();
const batch = Buffer.from('MQTR example');
const calls = new Set();
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer readme');
  const url = new URL(req.url, 'http://localhost');
  let text = '';
  for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : {};
  const query = url.searchParams;
  assert.equal(query.get('prefix') ?? body.prefix ?? body.query?.prefix, 'training');
  const route = url.pathname.split('/').pop();
  calls.add(route);
  const reply = value => res.end(JSON.stringify(value));
  if (route === 'search') {
    assert.equal(body.status, 'Failed');
    return reply({ hits: [] });
  }
  if (route === 'training') {
    assert.deepEqual(body.run_ids, [records.keys().next().value]);
    res.setHeader('x-maxq-sha256', createHash('sha256').update(batch).digest('hex'));
    return res.end(batch);
  }
  if (req.method === 'GET') {
    const record = records.get(query.get('run_id'));
    if (!query.has('start')) return reply(record);
    calls.add('replay');
    return reply({ tokens: record.steps.flatMap(s => s.tokens) });
  }
  const parent = records.get(body.parent_run_id);
  if (route === 'fork') {
    assert.ok(parent);
    assert.equal(body.at_step, 0);
  }
  const steps = parent ? parent.steps.slice(0, body.at_step + 1) : body.steps;
  const run = { ...body.create, run_id: body.run_id, tokenizer: body.tokenizer ?? parent?.run.tokenizer,
    revision: 1, status: body.status ?? 'Running', step_count: steps.length };
  records.set(run.run_id, { run, steps });
  reply(run);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const env = { MAXQ_URL: 'http://127.0.0.1:' + server.address().port,
    MAXQ_API_KEY: 'readme', MAXQ_NAMESPACE: 'training' };
  for (const [, code] of blocks) {
    await writeFile(join(cwd, 'example.mjs'), code);
    await promisify(execFile)(process.execPath, ['example.mjs'], { cwd, env, timeout: 10000 });
  }
  assert.deepEqual(calls, new Set(['search', 'record', 'fork', 'replay', 'training']));
  const files = (await readdir(cwd)).filter(file => file.endsWith('.mqtr'));
  assert.equal(files.length, 1);
  assert.deepEqual(await readFile(join(cwd, files[0])), batch);
} finally {
  server.close();
}
