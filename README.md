# MaxQ for JavaScript

Search, replay, fork and export agent trajectories from Node.js. Includes TypeScript declarations and has no runtime dependencies.

## First query

Use Node.js 22+ and an ES module. From your app directory, install the local checkout.

```sh
npm install --ignore-scripts /path/to/maxq-js
```

Set `MAXQ_URL=https://api.maxquery.dev` and `MAXQ_NAMESPACE` to your corpus name. Load `MAXQ_API_KEY` from your secret manager using a scoped read key from [Keys](https://app.maxquery.dev/keys). Keep it on the server.

Save as `runs.mjs` and run `node runs.mjs`.

```js
import { MaxQClient, utf8Tokenizer } from '@maxqdb/js';

const db = new MaxQClient();
const failed = await db.search({ status: 'Failed', limit: 5 });
console.log(failed.map(run => run.run_id));
```

An empty array means no matching runs. Append the next examples to the same file to try a full round trip in a scratch corpus with write access.

## Record and replay

This example writes a trajectory with one token per UTF-8 byte. For model outputs, use your model's token IDs, vocabulary size and matching tokenizer fingerprint.

```js
const run = await db.createRun({
  model_id: 'example',
  tokenizer: utf8Tokenizer,
  steps: [{ role: 'User', tokens: [...Buffer.from('2 + 2 = ')] }],
});
const result = await db.appendSteps(run, [
  { role: 'Assistant', tokens: [...Buffer.from('4')] },
], { status: 'Succeeded', total_reward: 1 });

const tokens = await db.replay(result.run_id);
console.log(Buffer.from(tokens).toString());
```

The output is `2 + 2 = 4`. Each write returns the latest revision. Pass that receipt to the next append. Run IDs and nanosecond timestamps are strings to preserve precision.

## Find and branch

```js
const hits = await db.search({ model_id: 'example', status: 'Succeeded', limit: 10 });
if (hits.length) {
  const { run, steps } = await db.getRun(hits[0].run_id);
  if (steps.length) {
    const child = await db.forkRun(run.run_id, { at_step: 0 });
    console.log(child.run_id);
  }
}
```

`at_step` includes the specified zero-based step. Use `at_token` instead for a prefix length. Forking copies trajectory steps. Use the Python SDK for ATIF session forks.

Use `offset` to page through search results, `query_tokens` for a contiguous sequence or `query_vector` for vector search. Replay accepts a zero-based `start` and exclusive `end`.

## Export

```js
import { writeFile } from 'node:fs/promises';

const batch = await db.exportTrainingBatch([result.run_id]);
await writeFile('batch.mqtr', batch, { flag: 'wx' });
```

Export returns a SHA-256 verified MQTR batch in memory. Select runs with the same tokenizer.

## Errors

Pass `{ baseURL, apiKey, corpus, timeoutMs }` to override the environment and the 30 second request timeout. Requests never retry automatically. A `MaxQError` includes `code`, HTTP `status` when available and `runId` for writes. After a timeout, read that run before retrying. Keep the original ID, revision and exact step timestamps for retries. Use `newRunId()` to allocate an ID in advance.

See [the declarations](./index.d.ts) for all options. Run `npm test` to exercise the client against a local HTTP fixture.
