// Chat client for the models: JSON-schema replies, a per-call timeout, a
// running cost meter and a hard spending cap. It speaks to OpenRouter and to
// any other OpenAI-compatible endpoint listed in config.ts (e.g. Agnes).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { ApiName } from './config.ts';
import { OPENAI_COMPATIBLE, OPENROUTER_KEYS } from './config.ts';
import type { UsageSummary } from './types.ts';

export class BudgetError extends Error {}

/** A key from the environment variable `name`, else from the file named by `name`_FILE,
 *  else from the macOS login Keychain item of the same name. */
export function loadKey(name: string): string {
  if (process.env[name]) return process.env[name]!;
  const file = process.env[`${name}_FILE`];
  if (file) {
    const key = readFileSync(file, 'utf8').trim();
    if (key) return key;
  }
  try {
    const user = execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim();
    const key = execFileSync('/usr/bin/security', ['find-generic-password', '-a', user, '-s', name, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (key) return key;
  } catch { /* fall through */ }
  throw new Error(`No API key: set ${name} (or ${name}_FILE, a path to a file holding it) in the environment, or add it to the login Keychain.`);
}

interface Endpoint {
  url: string;
  keyName: string;
  /** OpenRouter extras: cost accounting, the reasoning knob, Anthropic cache hints. */
  openrouter: boolean;
  /** USD per million [input, output] tokens, used when the API reports no cost. */
  price: [number, number];
  /** How many requests may be in flight at once. */
  concurrency: number;
}

const openrouter = (keyName: string): Endpoint =>
  ({ url: 'https://openrouter.ai/api/v1/chat/completions', keyName, openrouter: true, price: [0, 0], concurrency: 16 });

const ENDPOINTS: Record<ApiName, Endpoint> = {
  openrouter: openrouter(OPENROUTER_KEYS.openrouter),
  openrouter_deepseek: openrouter(OPENROUTER_KEYS.openrouter_deepseek),
  agnes: {
    url: `${OPENAI_COMPATIBLE.agnes.baseUrl}/chat/completions`, keyName: OPENAI_COMPATIBLE.agnes.keyName,
    openrouter: false, price: OPENAI_COMPATIBLE.agnes.pricePerMTok, concurrency: 2,
  },
};

export interface ChatRequest {
  api: ApiName;
  model: string;
  system: string;
  user: string;
  schemaName: string;
  schema: object;
  /** Hidden-reasoning effort for this call (OpenRouter models); defaults to the client's setting. */
  reasoning?: 'minimal' | 'low' | 'medium' | 'high';
}

export interface ClientOptions {
  maxCostUsd: number;
  timeoutMs?: number;
  maxTokens?: number;
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
}

export class LlmClient {
  usage: UsageSummary = { calls: 0, costUsd: 0, byModel: {} };
  private opts: Required<ClientOptions>;
  private keys = new Map<ApiName, string>();
  /** Features a model rejected, so later calls skip them. */
  private unsupported = new Map<string, Set<'schema' | 'reasoning'>>();
  private inFlight = new Map<ApiName, number>();
  private waiting = new Map<ApiName, (() => void)[]>();

  constructor(opts: ClientOptions) {
    this.opts = { timeoutMs: 60_000, maxTokens: 2500, reasoningEffort: 'low', ...opts };
  }

  get overBudget() { return this.usage.costUsd >= this.opts.maxCostUsd; }
  get maxCostUsd() { return this.opts.maxCostUsd; }
  /** Change the spending cap while a match is running. */
  setMaxCost(usd: number) { this.opts.maxCostUsd = usd; }

  /** Fails early, before any match time is spent, if a key is missing. */
  requireKey(api: ApiName) {
    if (!this.keys.has(api)) this.keys.set(api, loadKey(ENDPOINTS[api].keyName));
  }

  private async slot<T>(api: ApiName, run: () => Promise<T>): Promise<T> {
    const limit = ENDPOINTS[api].concurrency;
    while ((this.inFlight.get(api) ?? 0) >= limit) {
      await new Promise<void>(ok => this.waiting.set(api, [...(this.waiting.get(api) ?? []), ok]));
    }
    this.inFlight.set(api, (this.inFlight.get(api) ?? 0) + 1);
    try { return await run(); } finally {
      this.inFlight.set(api, (this.inFlight.get(api) ?? 1) - 1);
      this.waiting.get(api)?.shift()?.();
    }
  }

  /** Returns the model's text reply. Throws on timeout, HTTP failure, refusal or budget. */
  chat(req: ChatRequest): Promise<string> {
    return this.slot(req.api, () => this.send(req));
  }

  private async send(req: ChatRequest): Promise<string> {
    if (this.overBudget) throw new BudgetError(`spending cap of $${this.opts.maxCostUsd} reached`);
    const ep = ENDPOINTS[req.api];
    this.requireKey(req.api);
    const deadline = Date.now() + this.opts.timeoutMs;
    let lastError = 'no attempt made';
    for (let attempt = 0; attempt < 4; attempt++) {
      const left = deadline - Date.now();
      if (left < 2000) break;
      const off = this.unsupported.get(req.model) ?? new Set();
      const body: Record<string, unknown> = {
        model: req.model,
        messages: [
          {
            role: 'system',
            // Anthropic needs an explicit cache breakpoint, and Gemini honours one;
            // the rules text is identical on every call, so it is worth caching.
            content: ep.openrouter && /^(anthropic|google)\//.test(req.model)
              ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }]
              : req.system,
          },
          { role: 'user', content: req.user },
        ],
        max_tokens: this.opts.maxTokens,
      };
      if (ep.openrouter) body.usage = { include: true };
      if (!off.has('schema')) {
        body.response_format = { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } };
      }
      if (ep.openrouter && !off.has('reasoning')) body.reasoning = { effort: req.reasoning ?? this.opts.reasoningEffort };

      let res: Response;
      try {
        res = await fetch(ep.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.keys.get(req.api)}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(left),
        });
      } catch (e) {
        lastError = (e as Error).name === 'TimeoutError' ? `timed out after ${this.opts.timeoutMs} ms` : `network error: ${(e as Error).message}`;
        continue;
      }
      const text = await res.text().catch(() => '');
      let json: any = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      const apiError = json?.error?.message ?? (res.ok ? '' : text.slice(0, 300));
      if (!res.ok || json?.error) {
        lastError = `HTTP ${res.status}: ${apiError}`;
        // A 400 usually means the model rejected an optional feature: drop one and retry.
        if (res.status === 400 || res.status === 404 || res.status === 422) {
          const drop = !off.has('reasoning') && ep.openrouter && /reason|effort|thinking/i.test(apiError) ? 'reasoning'
            : !off.has('schema') ? 'schema'
            : !off.has('reasoning') && ep.openrouter ? 'reasoning' : null;
          if (!drop) break;
          this.unsupported.set(req.model, new Set([...off, drop]));
          continue;
        }
        if (res.status === 401 || res.status === 402 || res.status === 403) break;
        // Rate limits and server errors: one quick retry, then give up on this turn. Every other
        // agent's tick waits for the slowest call, so a long back-off would stall the whole match.
        if (attempt >= 1) break;
        await new Promise(r => setTimeout(r, res.status === 429 ? 1500 : 800));
        continue;
      }
      // A 200 with a body that is not JSON (an empty or cut-off reply): try again.
      if (!json) { lastError = `unreadable reply (${text.length} bytes)`; continue; }
      this.record(req.model, json.usage, ep);
      const choice = json.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content === 'string' && content.trim()) return content;
      // A provider refusal is a decision, not a glitch: report it, don't retry.
      if (choice?.native_finish_reason === 'refusal' || choice?.finish_reason === 'content_filter') {
        throw new Error(`refused by provider: ${String(choice?.message?.refusal ?? 'no reason given').slice(0, 200)}`);
      }
      lastError = `empty reply (finish_reason: ${choice?.finish_reason ?? 'unknown'})`;
    }
    throw new Error(lastError);
  }

  private record(model: string, usage: any, ep: Endpoint) {
    const inTok = usage?.prompt_tokens ?? 0, outTok = usage?.completion_tokens ?? 0;
    // With bring-your-own-key accounts OpenRouter's own `cost` is 0 and the
    // provider's charge is reported separately; count both. Other APIs report
    // no cost, so it is worked out from their list price.
    const cost = ep.openrouter
      ? (Number(usage?.cost) || 0) + (Number(usage?.cost_details?.upstream_inference_cost) || 0)
      : (inTok * ep.price[0] + outTok * ep.price[1]) / 1e6;
    const m = (this.usage.byModel[model] ??= { calls: 0, costUsd: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, reasoningTokens: 0 });
    m.calls++; m.costUsd += cost; m.promptTokens += inTok; m.completionTokens += outTok;
    m.cachedTokens = (m.cachedTokens ?? 0) + (usage?.prompt_tokens_details?.cached_tokens ?? 0);
    m.reasoningTokens = (m.reasoningTokens ?? 0) + (usage?.completion_tokens_details?.reasoning_tokens ?? 0);
    this.usage.calls++; this.usage.costUsd += cost;
  }
}

/** Pull the first JSON object out of a reply, tolerating code fences and chatter. */
export function parseJsonReply(text: string): any {
  try { return JSON.parse(text); } catch { /* try harder */ }
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
  throw new Error('reply was not JSON');
}
