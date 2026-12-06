// Minimal OpenRouter chat client: JSON-schema replies, a per-call timeout, a
// running cost meter and a hard spending cap.

import { execFileSync } from 'node:child_process';
import type { UsageSummary } from './types.ts';

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

export class BudgetError extends Error {}

/** OPENROUTER_API_KEY from the environment, else from the macOS login Keychain. */
export function loadApiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  try {
    const user = execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim();
    const key = execFileSync('/usr/bin/security',
      ['find-generic-password', '-a', user, '-s', 'OPENROUTER_API_KEY', '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (key) return key;
  } catch { /* fall through */ }
  throw new Error('No OpenRouter key: set OPENROUTER_API_KEY or add it to the login Keychain.');
}

export interface ChatRequest {
  model: string;
  system: string;
  user: string;
  schemaName: string;
  schema: object;
}

export interface ClientOptions {
  apiKey: string;
  maxCostUsd: number;
  timeoutMs?: number;
  maxTokens?: number;
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
}

export class OpenRouter {
  usage: UsageSummary = { calls: 0, costUsd: 0, byModel: {} };
  private opts: Required<ClientOptions>;
  /** Features a model rejected, so later calls skip them. */
  private unsupported = new Map<string, Set<'schema' | 'reasoning'>>();

  constructor(opts: ClientOptions) {
    this.opts = { timeoutMs: 60_000, maxTokens: 2500, reasoningEffort: 'low', ...opts };
  }

  get overBudget() { return this.usage.costUsd >= this.opts.maxCostUsd; }

  /** Returns the model's text reply. Throws on timeout, HTTP failure or budget. */
  async chat(req: ChatRequest): Promise<string> {
    if (this.overBudget) throw new BudgetError(`spending cap of $${this.opts.maxCostUsd} reached`);
    const deadline = Date.now() + this.opts.timeoutMs;
    let lastError = 'no attempt made';
    for (let attempt = 0; attempt < 3; attempt++) {
      const left = deadline - Date.now();
      if (left < 2000) break;
      const off = this.unsupported.get(req.model) ?? new Set();
      const body: Record<string, unknown> = {
        model: req.model,
        messages: [
          {
            role: 'system',
            // Anthropic needs an explicit cache breakpoint; the rules text is
            // identical on every call, so it is worth caching.
            content: req.model.startsWith('anthropic/')
              ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }]
              : req.system,
          },
          { role: 'user', content: req.user },
        ],
        max_tokens: this.opts.maxTokens,
        usage: { include: true },
      };
      if (!off.has('schema')) {
        body.response_format = { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } };
      }
      if (!off.has('reasoning')) body.reasoning = { effort: this.opts.reasoningEffort };

      let res: Response;
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'Content-Type': 'application/json' },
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
          const drop = !off.has('reasoning') && /reason|effort|thinking/i.test(apiError) ? 'reasoning'
            : !off.has('schema') ? 'schema'
            : !off.has('reasoning') ? 'reasoning' : null;
          if (!drop) break;
          this.unsupported.set(req.model, new Set([...off, drop]));
          continue;
        }
        if (res.status === 401 || res.status === 402 || res.status === 403) break;
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      this.record(req.model, json.usage);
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

  private record(model: string, usage: any) {
    // With bring-your-own-key accounts OpenRouter's own `cost` is 0 and the
    // provider's charge is reported separately; count both.
    const cost = (Number(usage?.cost) || 0) + (Number(usage?.cost_details?.upstream_inference_cost) || 0);
    const m = (this.usage.byModel[model] ??= { calls: 0, costUsd: 0, promptTokens: 0, completionTokens: 0 });
    m.calls++; m.costUsd += cost;
    m.promptTokens += usage?.prompt_tokens ?? 0;
    m.completionTokens += usage?.completion_tokens ?? 0;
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
