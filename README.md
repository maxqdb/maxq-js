# MaxQ TypeScript API library

JavaScript and TypeScript SDK for agent trajectories. Node.js 22+, typed, and dependency-free.

```sh
# From an app beside the maxq-js checkout
npm install --ignore-scripts ../maxq-js
```

## Find a failed run

Create a [read key](https://app.maxquery.dev/keys) for your corpus. Replace `training` with its name and paste the key at the hidden prompt.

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

`[]` means no runs matched.

## Record, replay, and fork

Use a scratch corpus with read, write, fork, and export access. This forks after the prompt and saves the original run as `<run-id>.mqtr`.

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

The example uses UTF-8 bytes. For training, keep the model's original token IDs and matching tokenizer.

## Reference

| Task | API |
| --- | --- |
| Search | `corpus.search({ tokens })` for an exact sequence or `corpus.search({ vector })` for similarity |
| Inspect | `corpus.run(id)` loads the full record including steps |
| Append | `run.append(steps)` returns a new handle with the latest revision |
| Replay | `run.replay({ start, end })` excludes `end` |
| Fork | `run.fork({ step })` includes the zero-based step. Use `{ token }` for a prefix length |
| Export | `corpus.export([id, ...])` returns a verified MQTR batch for runs with a common tokenizer |

Keep run IDs and nanosecond timestamps as strings. For direct access to API fields and revisions, use `MaxQClient`.

Set `MAXQ_URL` to override `https://api.maxquery.dev`.

## Errors

Requests time out after 30 seconds by default. The SDK never retries automatically. Check `MaxQError.hint` for recovery steps. Only transient read failures can set `retryable` to true. After a write timeout, inspect `corpus.run(error.runId)` before retrying the original write.

## License

MIT. See [LICENSE](./LICENSE).

[Type definitions](./index.d.ts) · [Examples and tests](./test/client.test.js) · [Security](./SECURITY.md) · [Contributing](./CONTRIBUTING.md)
