import { createHash, randomBytes } from 'node:crypto';

// Matches TokenizerSpec.standard('utf8-bytes', 256).
const fingerprint = 'd3554f298d9858434682714b17b5a147139f0eedb54b83b2be8e714dbfe87a3a';
export const utf8Tokenizer = Object.freeze({
  name: 'utf8-bytes',
  vocab_size: 256,
  tokenizer_hash: fingerprint,
});

function recovery(status, write, transient) {
  if (status === 401) return 'Check MAXQ_API_KEY and its expiration.';
  if (status === 403) return 'Check the key scope and permissions for this corpus.';
  if (status === 404) return 'Check the corpus and run ID.';
  if (status === 409) return 'Read the latest revision before changing this run.';
  if (status === 400 || status === 422) return 'Check the request fields and tokenizer.';
  if (write) return 'Check runId with corpus.run() before retrying the original write.';
  if (transient) return 'Wait briefly before retrying.';
  return 'Check the API origin and response format.';
}

export class MaxQError extends Error {
  constructor(code, message, status, runId) {
    super(message);
    this.name = 'MaxQError';
    this.code = code;
    this.status = status;
    this.runId = runId;
    const transient = status === undefined ? code === 'timeout' || code === 'network'
      : [408, 429, 500, 502, 503, 504].includes(status) || (status < 300 && code === 'timeout');
    this.retryable = runId === undefined && transient;
    this.hint = recovery(status, runId !== undefined, transient);
  }
}

export function newRunId() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = 0x70 | (bytes[6] & 15);
  bytes[8] = 0x80 | (bytes[8] & 63);
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function id(value) {
  if (typeof value !== 'string' || !/^(?:[0-9]{1,39}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value))
    throw new TypeError('Expected a run ID string.');
  return value;
}

function ns(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value) || BigInt(value) >= 2n ** 64n)
    throw new TypeError('Use an unsigned 64-bit decimal string for nanoseconds.');
  return JSON.rawJSON(value);
}

function hash(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value))
    throw new TypeError('Expected a 64-character hexadecimal hash.');
  return Array.from(Buffer.from(value, 'hex'));
}

function tokenizerBody({ name, vocab_size, tokenizer_hash, chat_template_hash }) {
  return { name, vocab_size, tokenizer_hash: hash(tokenizer_hash),
    chat_template_hash: chat_template_hash == null ? null : hash(chat_template_hash) };
}

function stepBody({ timestamp_ns = String(BigInt(Date.now()) * 1000000n), ...step }) {
  return { latency_us: 0, attributes: {}, tool_calls: [], encoding: {}, ...step, timestamp_ns: ns(timestamp_ns) };
}

function parse(text) {
  return JSON.parse(text, (key, value, context) => {
    if (typeof value === 'number' && (key.endsWith('_ns') || key.endsWith('run_id') ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))) return context.source;
    return value;
  });
}

function metadata(run) {
  id(run.run_id);
  const spec = run.tokenizer;
  for (const key of ['tokenizer_hash', 'chat_template_hash']) {
    if (Array.isArray(spec[key])) spec[key] = Buffer.from(spec[key]).toString('hex');
  }
  return run;
}

function encode(body) {
  return JSON.stringify(body, (_, value) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Expected a finite number.');
    return value;
  });
}

export class MaxQClient {
  #origin;
  #apiKey;
  #corpus;
  #timeout;

  constructor({ baseURL = process.env.MAXQ_URL, apiKey = process.env.MAXQ_API_KEY,
    corpus = process.env.MAXQ_NAMESPACE, timeoutMs = 30000 } = {}) {
    if (!URL.canParse(baseURL)) throw new TypeError('Set MAXQ_URL to the MaxQ API origin.');
    const url = new URL(baseURL);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.href !== url.origin + '/' || !(url.protocol === 'https:' || (local && url.protocol === 'http:')))
      throw new TypeError('Use an HTTPS origin or local HTTP origin.');
    if (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey)) throw new TypeError('Set MAXQ_API_KEY to a scoped API key.');
    if (typeof corpus !== 'string' || corpus.length > 128 || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(corpus) ||
        corpus.includes('..') || corpus.split('/').includes('.')) throw new TypeError('Invalid corpus.');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
      throw new TypeError('Expected a positive timeout in milliseconds up to 2147483647.');
    this.#origin = url.origin;
    this.#apiKey = apiKey;
    this.#corpus = corpus;
    this.#timeout = timeoutMs;
  }

  async #request(path, { query, body, binary, read }) {
    const url = new URL('/v1/s3/record' + path, this.#origin);
    if (query) url.search = new URLSearchParams({ ...query, prefix: this.#corpus });
    const headers = { authorization: 'Bearer ' + this.#apiKey,
      accept: binary ? 'application/octet-stream' : 'application/json' };
    if (body) headers['content-type'] = 'application/json';
    if (body?.tokenizer) headers['x-maxq-tokenizer-hash'] = Buffer.from(body.tokenizer.tokenizer_hash).toString('hex');
    if (binary) headers['x-maxq-want-digest'] = 'sha-256';
    const payload = encode(body);
    const signal = AbortSignal.timeout(this.#timeout);
    let response, data;
    try {
      response = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: payload, signal, redirect: 'error' });
      data = binary && response.ok ? new Uint8Array(await response.arrayBuffer()) : await response.text();
    } catch {
      const hint = body?.run_id ? ' Check the run before retrying.' : '';
      throw new MaxQError(signal.aborted ? 'timeout' : 'network',
        (signal.aborted ? 'MaxQ request timed out.' : 'MaxQ request failed.') + hint, response?.status, body?.run_id);
    }
    if (!response.ok) {
      let code;
      try { code = JSON.parse(data)?.code; } catch {}
      const status = response.status;
      throw new MaxQError(typeof code === 'string' ? code : 'http_' + status,
        'MaxQ returned HTTP ' + status + '.', status, body?.run_id);
    }
    if (binary) {
      const digest = response.headers.get('x-maxq-sha256');
      if (Buffer.from(data.subarray(0, 4)).toString('hex') !== '4d515452' ||
          !digest || digest !== createHash('sha256').update(data).digest('hex'))
        throw new MaxQError('integrity', 'Invalid training batch or missing SHA-256 digest.', response.status);
      return data;
    }
    try {
      return read(parse(data));
    } catch {
      throw new MaxQError('invalid_response', 'Invalid MaxQ response.', response.status, body?.run_id);
    }
  }

  async createRun({ model_id, tokenizer, run_id = newRunId(), steps = [], tags = {}, dataset = 'agent',
    status, total_reward, embedding }) {
    const body = { run_id: id(run_id), tokenizer: tokenizerBody(tokenizer), revision: 0,
      create: { model_id, dataset, tags }, steps: steps.map(stepBody), status, total_reward, embedding };
    return this.#request('', { query: {}, body, read: metadata });
  }

  async appendSteps(run, steps, { status, total_reward, embedding } = {}) {
    const body = { run_id: id(run.run_id), tokenizer: tokenizerBody(run.tokenizer), revision: run.revision,
      steps: steps.map(stepBody), status, total_reward, embedding };
    return this.#request('', { query: {}, body, read: metadata });
  }

  async getRun(runId) {
    return this.#request('', { query: { run_id: id(runId) }, read: data => {
      if (!Array.isArray(data.steps)) throw new TypeError();
      metadata(data.run);
      return data;
    } });
  }

  async replay(runId, { start = 0, end } = {}) {
    const query = { run_id: id(runId), start };
    if (end !== undefined) query.end = end;
    return this.#request('', { query, read: data => {
      if (!Array.isArray(data.tokens)) throw new TypeError();
      return data.tokens;
    } });
  }

  async search({ since_ns, until_ns, ...criteria } = {}) {
    const body = { limit: 10, offset: 0, ...criteria, prefix: this.#corpus };
    if (since_ns !== undefined) body.since_ns = ns(since_ns);
    if (until_ns !== undefined) body.until_ns = ns(until_ns);
    if (body.parent_run_id !== undefined) id(body.parent_run_id);
    return this.#request('/search', { body, read: data => data.hits.map(metadata) });
  }

  async forkRun(parentId, { run_id = newRunId(), at_step, at_token, tags, model_id, steps = [] } = {}) {
    if (at_step !== undefined && at_token !== undefined) throw new TypeError('Choose a step or token boundary.');
    const body = { parent_run_id: id(parentId), run_id: id(run_id), at_step, at_token, tags, model_id,
      steps: steps.map(stepBody) };
    return this.#request('/fork', { query: {}, body, read: metadata });
  }

  async exportTrainingBatch(runIds) {
    if (!Array.isArray(runIds) || !runIds.length) throw new TypeError('Select at least one run.');
    const body = { query: { prefix: this.#corpus }, run_ids: runIds.map(id),
      grpo_advantages: true, grpo_eps: 1e-8, detect_shared_prefixes: true };
    return this.#request('/training', { body, binary: true });
  }
}

const statuses = ['Running', 'Succeeded', 'Failed', 'Cancelled'];
const roles = ['System', 'Developer', 'User', 'Assistant', 'Thinking', 'ToolCall', 'ToolResult', 'Environment'];

function canonical(value, choices) {
  if (value === undefined) return;
  const match = choices.find(name => name === value || name.toLowerCase() === value);
  if (!match) throw new TypeError('Expected one of ' + choices.join(', ') + '.');
  return match;
}

function roleName(role) {
  return role && typeof role === 'object' ? role : canonical(role, roles);
}

function inputs(steps = []) {
  return steps.map(step => ({ ...step, role: roleName(step.role) }));
}

function changes({ status, reward, embedding }) {
  return { status: canonical(status, statuses), total_reward: reward, embedding };
}

class Run {
  #client;
  #receipt;

  constructor(client, receipt, record) {
    this.#client = client;
    this.#receipt = receipt;
    this.id = receipt.run_id;
    this.model = receipt.model_id;
    this.status = receipt.status.toLowerCase();
    this.reward = receipt.total_reward;
    this.parentId = receipt.parent_run_id;
    this.revision = receipt.revision;
    this.stepCount = receipt.step_count;
    this.tags = receipt.tags;
    this.score = receipt.score;
    if (record) {
      this.steps = record.steps;
      this.embedding = record.embedding;
      this.atif = record.atif;
    }
    Object.freeze(this);
  }

  replay(range) {
    return this.#client.replay(this.id, range);
  }

  async fork({ step, token, id, tags, model, steps, ...extra } = {}) {
    if (Object.keys(extra).length) throw new TypeError('Use step or token for the fork boundary.');
    if (step !== undefined && (!Number.isSafeInteger(step) || step < 0))
      throw new TypeError('Expected a zero-based step index.');
    if (token !== undefined && (!Number.isSafeInteger(token) || token < 1))
      throw new TypeError('Expected a positive token count.');
    const receipt = await this.#client.forkRun(this.id, {
      at_step: step, at_token: token, run_id: id, tags, model_id: model, steps: inputs(steps),
    });
    return new Run(this.#client, receipt);
  }

  async append(steps, options = {}) {
    const receipt = await this.#client.appendSteps(this.#receipt, inputs(steps), changes(options));
    return new Run(this.#client, receipt);
  }

  export() {
    return this.#client.exportTrainingBatch([this.id]);
  }
}

class Corpus {
  #client;

  constructor(client) {
    this.#client = client;
  }

  async search({ status, role, model, parentId, tool, minReward, maxReward, sinceNs, untilNs,
    tokens, vector, prefixTokens, tokenizerHash, ...options } = {}) {
    const matches = await this.#client.search({
      ...options, status: canonical(status, statuses), role: roleName(role), model_id: model,
      parent_run_id: parentId, tool_name: tool, min_reward: minReward, max_reward: maxReward,
      since_ns: sinceNs, until_ns: untilNs, query_tokens: tokens, query_vector: vector,
      prefix_tokens: prefixTokens, tokenizer_hash: tokenizerHash,
    });
    return matches.map(hit => new Run(this.#client, hit));
  }

  async run(runId) {
    const record = await this.#client.getRun(runId);
    return new Run(this.#client, record.run, record);
  }

  async create({ id, model, tokenizer, tags, dataset, steps, ...options }) {
    const receipt = await this.#client.createRun({
      run_id: id, model_id: model, tokenizer, tags, dataset, steps: inputs(steps), ...changes(options),
    });
    return new Run(this.#client, receipt);
  }

  export(runIds) {
    return this.#client.exportTrainingBatch(runIds);
  }
}

export class MaxQ {
  #options;

  constructor({ baseURL = process.env.MAXQ_URL ?? 'https://api.maxquery.dev',
    apiKey = process.env.MAXQ_API_KEY, timeoutMs } = {}) {
    this.#options = { baseURL, apiKey, timeoutMs };
  }

  corpus(name) {
    if (typeof name !== 'string') throw new TypeError('Specify a corpus name.');
    return new Corpus(new MaxQClient({ ...this.#options, corpus: name }));
  }
}
