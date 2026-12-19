# MaxQ for JavaScript

Record agent trajectories, replay the exact tokens, and fork a run at any step.

Node.js 22+ · ESM · TypeScript declarations · zero dependencies

## Install

From your app directory, install from a sibling checkout of `maxq-js`.

```sh
npm install --ignore-scripts ../maxq-js
```

## Find failed runs

Create a read key in [Keys](https://app.maxquery.dev/keys). Replace `my-corpus` with its corpus. In Bash or Zsh, paste the key when the terminal waits for input, then press Enter.

```sh
export MAXQ_URL=https://api.maxquery.dev
export MAXQ_NAMESPACE=my-corpus
export MAXQ_API_KEY
read -rs MAXQ_API_KEY
```

Save as `runs.mjs` and run `node runs.mjs`.

```js
import { MaxQClient } from '@maxqdb/js';

const db = new MaxQClient();
const runs = await db.search({ status: 'Failed', limit: 5 });
console.log(runs.map(run => run.run_id));
```

`[]` means the query succeeded and no runs matched.

## Record, replay and fork

Run this separately with a write key scoped to a scratch corpus. The fork keeps the user prompt so you can try a different answer.

```js
import { MaxQClient, utf8Tokenizer } from '@maxqdb/js';
import { writeFile } from 'node:fs/promises';

const db = new MaxQClient();
const run = await db.createRun({
  model_id: 'example',
  tokenizer: utf8Tokenizer,
  steps: [
    { role: 'User', tokens: [...Buffer.from('2 + 2 = ')] },
    { role: 'Assistant', tokens: [...Buffer.from('4')] },
  ],
  status: 'Succeeded',
  total_reward: 1,
});

const tokens = await db.replay(run.run_id);
console.log(Buffer.from(tokens).toString()); // 2 + 2 = 4

const fork = await db.forkRun(run.run_id, { at_step: 0 });
console.log(fork.run_id);

const batch = await db.exportTrainingBatch([run.run_id]);
await writeFile(`${run.run_id}.mqtr`, batch, { flag: 'wx' });
```

The example uses one token per UTF-8 byte. For training, record the model’s original token IDs and matching tokenizer fingerprint.

## Reference

| Task | API |
| --- | --- |
| Inspect a run | `db.getRun(id)` returns metadata and steps |
| Append steps | `db.appendSteps(run, steps)` returns the revision for the next append |
| Replay a range | `db.replay(id, { start, end })` excludes `end` |
| Branch | `at_step` includes the zero-based step. `at_token` takes a prefix length |
| Search | Use `query_tokens` for an exact sequence or `query_vector` for similarity |

Keep run IDs and nanosecond timestamps as strings. Requests time out after 30 seconds by default. After a write timeout, check `MaxQError.runId` with `getRun` before retrying.

[Type definitions](./index.d.ts) · [Examples and tests](./test/client.test.js)
