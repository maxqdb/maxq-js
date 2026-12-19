<h1><img src="./wordmark.svg" width="94" alt="MaxQ" align="middle"> <samp>/ javascript</samp></h1>

Find a failed agent run, replay its tokens, and fork it at the step you want to change.

Node.js 22+ · TypeScript declarations · Zero dependencies · [API](#reference)

## install

Install from a sibling checkout of `maxq-js`.

```sh
npm install --ignore-scripts ../maxq-js
```

## find a failed run

Create a [read key](https://app.maxquery.dev/keys) for your corpus. Replace `training` with its name. The last line reads the key silently in Bash and Zsh.

```sh
export MAXQ_NAMESPACE=training
export MAXQ_API_KEY
read -rs MAXQ_API_KEY
```

Save as `runs.mjs` and run `node runs.mjs`.

```js
import { MaxQ } from '@maxqdb/js';

const corpus = new MaxQ().corpus(process.env.MAXQ_NAMESPACE);
const hits = await corpus.search({ status: 'failed', limit: 5 });
console.log(hits.map(hit => hit.id));

if (hits.length) {
  const run = await corpus.run(hits[0].id);
  console.log(run.steps.map(step => step.role));
}
```

You’ll see up to five run IDs and the roles in the first run. `[]` means no runs matched.

## record, replay and fork

Switch to a scratch corpus with read, write, fork and export access. This standalone example records two steps, forks after the user prompt, then exports the original run to `<run-id>.mqtr`.

```js
import { MaxQ, utf8Tokenizer } from '@maxqdb/js';
import { writeFile } from 'node:fs/promises';

const corpus = new MaxQ().corpus(process.env.MAXQ_NAMESPACE);
const run = await corpus.create({
  model: 'example',
  tokenizer: utf8Tokenizer,
  steps: [
    { role: 'user', tokens: [...Buffer.from('2 + 2 = ')] },
    { role: 'assistant', tokens: [...Buffer.from('4')] },
  ],
  status: 'succeeded',
  reward: 1,
});

const tokens = await run.replay();
console.log(Buffer.from(tokens).toString()); // 2 + 2 = 4

const fork = await run.fork({ step: 0 });
console.log(fork.id);

await writeFile(`${run.id}.mqtr`, await run.export(), { flag: 'wx' });
```

The example uses UTF-8 bytes. For training, keep the model’s original token IDs and matching tokenizer.

## reference

The default API origin is `https://api.maxquery.dev`. Set `MAXQ_URL` to override it.

| Task | API |
| --- | --- |
| Search | `corpus.search({ tokens })` for an exact sequence or `corpus.search({ vector })` for similarity |
| Inspect | `corpus.run(id)` loads the full record including steps |
| Append | `run.append(steps)` returns a new handle with the latest revision |
| Replay | `run.replay({ start, end })` excludes `end` |
| Fork | `run.fork({ step })` includes the zero-based step. Use `{ token }` for a prefix length |
| Export | `corpus.export([id, ...])` returns a verified MQTR batch for runs with a common tokenizer |

Keep run IDs and nanosecond timestamps as strings. For direct access to API fields and revisions, use `MaxQClient`.

## errors

Requests time out after 30 seconds by default. The SDK never retries automatically. Check `MaxQError.hint` for recovery steps. Only transient read failures can set `retryable` to true. After a write timeout, inspect `corpus.run(error.runId)` before retrying the original write.

[Type definitions](./index.d.ts) · [Examples and tests](./test/client.test.js)
