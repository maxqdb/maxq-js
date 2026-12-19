import { MaxQ, MaxQClient, utf8Tokenizer, MaxQError, newRunId, type Tokenizer } from '@maxqdb/js';

async function trajectory(db: MaxQClient, tokenizer: Tokenizer) {
  const run = await db.createRun({ model_id: 'example', tokenizer, run_id: newRunId() });
  const result = await db.appendSteps(run, [{ role: 'Assistant', tokens: [65] }], { status: 'Succeeded' });
  const tokens: number[] = await db.replay(result.run_id, { start: 0, end: 1 });
  const [hit] = await db.search({ query_tokens: tokens, since_ns: run.created_at_ns });
  const record = await db.getRun(hit.run_id);
  const child = await db.forkRun(record.run.run_id, { at_step: 0 });
  const bytes: Uint8Array = await db.exportTrainingBatch([child.run_id]);
  // @ts-expect-error A fork has one boundary.
  await db.forkRun(run.run_id, { at_step: 0, at_token: 1 });
  // @ts-expect-error Numeric IDs can lose precision.
  await db.getRun(1);
  return bytes;
}

function failure(error: unknown) {
  if (error instanceof MaxQError) return error.runId;
  throw error;
}

async function workflow() {
  const corpus = new MaxQ().corpus('training');
  const created = await corpus.create({ model: 'example', tokenizer: utf8Tokenizer,
    steps: [{ role: 'user', tokens: [65] }], status: 'failed' });
  const [hit] = await corpus.search({ model: created.model, status: 'failed' });
  const run = await corpus.run(hit.id);
  const tokens: number[] = await run.replay({ end: run.steps[0].tokens.length });
  const fork = await run.fork({ step: 0 });
  const updated = await fork.append([{ role: 'assistant', tokens }], { status: 'succeeded', reward: 1 });
  const bytes: Uint8Array = await updated.export();
  // @ts-expect-error A search hit has no step payload.
  hit.steps;
  // @ts-expect-error Choose one fork position.
  await run.fork({ step: 0, token: 1 });
  // @ts-expect-error Status names are checked.
  await corpus.search({ status: 'unknown' });
  return bytes;
}
