import { createHash, randomBytes } from 'node:crypto';

// Matches TokenizerSpec.standard('utf8-bytes', 256).
const fingerprint = 'd3554f298d9858434682714b17b5a147139f0eedb54b83b2be8e714dbfe87a3a';
export const utf8Tokenizer = Object.freeze({
  name: 'utf8-bytes',
  vocab_size: 256,
  tokenizer_hash: fingerprint,
});

export class MaxQError extends Error {
  constructor(code, message, status, runId) {
    super(message);
    this.name = 'MaxQError';
    this.code = code;
    this.status = status;
    this.runId = runId;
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
    if (!URL.canParse(baseURL)) throw new TypeError('Expected a MaxQ API origin.');
    const url = new URL(baseURL);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.href !== url.origin + '/' || !(url.protocol === 'https:' || (local && url.protocol === 'http:')))
      throw new TypeError('Use an HTTPS origin or local HTTP origin.');
    if (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey)) throw new TypeError('Expected an API key.');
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
