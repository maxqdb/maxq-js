export type Status = 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';
export type Role = 'System' | 'Developer' | 'User' | 'Assistant' | 'Thinking' | 'ToolCall'
  | 'ToolResult' | 'Environment' | { Custom: number };
export type Tags = Record<string, string | number | boolean>;

export interface ClientOptions {
  baseURL?: string;
  apiKey?: string;
  corpus?: string;
  timeoutMs?: number;
}

export interface Tokenizer {
  name: string;
  vocab_size: number;
  /** 32 bytes as 64 hex digits. */
  tokenizer_hash: string;
  chat_template_hash?: string | null;
}

export declare const utf8Tokenizer: Readonly<Tokenizer>;

export interface ToolCall {
  name: string;
  token_start: number;
  token_len: number;
  call_id?: string | null;
  exit_code?: number | null;
}

export interface Step {
  role: Role;
  tokens: number[];
  timestamp_ns?: string;
  latency_us?: number;
  attributes?: Tags;
  tool_calls?: ToolCall[];
  reward?: number | null;
  logprobs?: number[] | null;
  loss_mask?: (0 | 1)[] | null;
  kv_cache_hash?: string | null;
}

export interface Update {
  status?: Status;
  total_reward?: number;
  embedding?: number[];
}

export interface CreateRun extends Update {
  model_id: string;
  tokenizer: Tokenizer;
  run_id?: string;
  dataset?: string;
  tags?: Tags;
  steps?: Step[];
}

export interface RunMeta {
  run_id: string;
  revision: number;
  model_id: string;
  tokenizer: Tokenizer;
  dataset: string;
  tags: Tags;
  created_at_ns: string;
  updated_at_ns: string;
  parent_run_id: string | null;
  fork_step_idx: number | null;
  fork_token_offset: number | null;
  status: Status;
  total_reward: number | null;
  step_count: number;
  total_tokens: number;
  legal_hold: boolean;
  score?: number | null;
}

export interface RunRecord {
  run: RunMeta;
  steps: Step[];
  embedding: number[] | null;
  atif: string | null;
}

export interface Search {
  model_id?: string;
  dataset?: string;
  status?: Status;
  tags?: Tags;
  role?: Role;
  tool_name?: string;
  tokenizer_hash?: string;
  parent_run_id?: string;
  min_reward?: number;
  max_reward?: number;
  since_ns?: string;
  until_ns?: string;
  query_tokens?: number[];
  query_vector?: number[];
  prefix_tokens?: number[];
  offset?: number;
  limit?: number;
}

export type Fork = {
  run_id?: string;
  model_id?: string;
  tags?: Tags;
  steps?: Step[];
} & ({ at_step?: number; at_token?: never } | { at_step?: never; at_token?: number });

export class MaxQError extends Error {
  constructor(code: string, message: string, status?: number, runId?: string);
  readonly code: string;
  readonly hint: string;
  readonly retryable: boolean;
  readonly status?: number;
  readonly runId?: string;
}

export function newRunId(): string;

export class MaxQClient {
  constructor(options?: ClientOptions);
  createRun(options: CreateRun): Promise<RunMeta>;
  appendSteps(run: RunMeta, steps: Step[], options?: Update): Promise<RunMeta>;
  getRun(runId: string): Promise<RunRecord>;
  replay(runId: string, range?: { start?: number; end?: number }): Promise<number[]>;
  search(criteria?: Search): Promise<RunMeta[]>;
  forkRun(parentId: string, options?: Fork): Promise<RunMeta>;
  exportTrainingBatch(runIds: string[]): Promise<Uint8Array>;
}

export type RunStatus = Lowercase<Status>;
export type StepRole = Role | Lowercase<Extract<Role, string>>;
export type StepInput = Omit<Step, 'role'> & { role: StepRole };

export interface RunUpdate {
  status?: RunStatus;
  reward?: number;
  embedding?: number[];
}

export interface RunInput extends RunUpdate {
  id?: string;
  model: string;
  tokenizer: Tokenizer;
  tags?: Tags;
  dataset?: string;
  steps?: StepInput[];
}

export interface SearchOptions {
  status?: RunStatus;
  model?: string;
  dataset?: string;
  tags?: Tags;
  role?: StepRole;
  tool?: string;
  tokenizerHash?: string;
  parentId?: string;
  minReward?: number;
  maxReward?: number;
  sinceNs?: string;
  untilNs?: string;
  tokens?: number[];
  vector?: number[];
  prefixTokens?: number[];
  offset?: number;
  limit?: number;
}

export type ForkOptions = Pick<RunInput, 'id' | 'tags' | 'steps'> & {
  model?: string;
} & ({ step?: number; token?: never } | { step?: never; token?: number });

export interface Run {
  readonly id: string;
  readonly model: string;
  readonly status: RunStatus;
  readonly reward: number | null;
  readonly parentId: string | null;
  readonly revision: number;
  readonly stepCount: number;
  readonly tags: Tags;
  readonly score?: number | null;
  replay(range?: { start?: number; end?: number }): Promise<number[]>;
  fork(options?: ForkOptions): Promise<Run>;
  append(steps: StepInput[], options?: RunUpdate): Promise<Run>;
  export(): Promise<Uint8Array>;
}

export interface LoadedRun extends Run, Omit<RunRecord, 'run'> {}

export interface Corpus {
  search(options?: SearchOptions): Promise<Run[]>;
  run(id: string): Promise<LoadedRun>;
  create(options: RunInput): Promise<Run>;
  export(runIds: string[]): Promise<Uint8Array>;
}

export class MaxQ {
  constructor(options?: Omit<ClientOptions, 'corpus'>);
  corpus(name: string): Corpus;
}
