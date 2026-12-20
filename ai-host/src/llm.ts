// Thin LLM layer. Provider choice follows Sub/Wave's controller/src/llm
// (Vercel AI SDK, Ollama for local models, OpenAI-compatible or Anthropic for
// cloud), cut down to the one call this service needs: system + prompt in,
// text out. Returns null when no provider is set or the call fails, so the
// caller can fall back to templates and the station never goes without IDs.

import { generateText, type LanguageModel } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOllama } from 'ai-sdk-ollama';
import type { Config } from './config.js';

/** The connection settings this layer needs (token limits live in TokenBudget). */
export type LlmSettings = Pick<Config['llm'], 'provider' | 'model' | 'baseUrl' | 'apiKey' | 'timeoutMs'>;
import { ASSUMED_REPLY_TOKENS, estimateTokens, type LlmPurpose, type TokenBudget } from './usage.js';

export type WriteOpts = {
  timeoutMs?: number;
  /** What the call is for, so the System page can show where tokens go. Default "clips". */
  purpose?: LlmPurpose;
};

export type Llm = {
  label: string;
  /** Token limits and usage; absent when no LLM is set. */
  budget?: TokenBudget;
  write(system: string, prompt: string, opts?: WriteOpts): Promise<string | null>;
};


const DEFAULT_MODELS: Record<string, string> = {
  ollama: 'llama3.2',
  // gpt-5-mini was shut down on 2026-12-11; OpenAI names this as its replacement.
  openai: 'gpt-6.1-terra',
  anthropic: 'claude-haiku-5-5',
};

function buildModel(cfg: LlmSettings): LanguageModel | null {
  const model = cfg.model || DEFAULT_MODELS[cfg.provider] || '';
  switch (cfg.provider) {
    case 'ollama':
      return createOllama({ baseURL: cfg.baseUrl || 'http://ollama:11434' })(model);
    case 'openai': {
      // Any OpenAI-compatible server (OpenAI, OpenRouter, LM Studio, vLLM...).
      const provider = createOpenAI({
        apiKey: cfg.apiKey || 'not-needed',
        ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
      });
      return cfg.baseUrl ? provider.chat(model) : provider(model);
    }
    case 'anthropic':
      return createAnthropic({
        apiKey: cfg.apiKey,
        ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
      })(model);
    default:
      return null;
  }
}

/** Why this config can't work as given, or null when it looks usable. */
export function llmConfigProblem(cfg: LlmSettings): string | null {
  if (cfg.provider === 'anthropic' && !cfg.apiKey) return 'LLM_PROVIDER=anthropic needs LLM_API_KEY';
  // A custom base URL may be a local server that takes no key.
  if (cfg.provider === 'openai' && !cfg.apiKey && !cfg.baseUrl) return 'LLM_PROVIDER=openai needs LLM_API_KEY (or LLM_BASE_URL for a local server)';
  return null;
}

export function createLlm(cfg: LlmSettings, budget?: TokenBudget): Llm {
  const problem = llmConfigProblem(cfg);
  if (problem) {
    console.warn(`[llm] ${problem}; using built-in templates instead`);
    return { label: `templates only (${problem})`, write: async () => null };
  }
  const model = buildModel(cfg);
  if (!model) {
    return { label: 'templates only', write: async () => null };
  }
  const label = `${cfg.provider}:${cfg.model || DEFAULT_MODELS[cfg.provider]}`;
  let hinted = false;
  let lastBlockLog = '';
  return {
    label,
    budget,
    async write(system, prompt, opts) {
      const purpose = opts?.purpose ?? 'clips';
      const maxOutputTokens = budget?.limits().maxOutputTokens || 0;
      const sent = estimateTokens(system) + estimateTokens(prompt);
      if (budget) {
        const blocked = budget.blockReason(sent + (maxOutputTokens || ASSUMED_REPLY_TOKENS));
        if (blocked) {
          budget.recordSkip(purpose);
          // Say so once per day rather than on every skipped clip.
          const key = `${budget.dayKey()}|${blocked.split(' ')[0]}`;
          if (key !== lastBlockLog) {
            lastBlockLog = key;
            console.warn(`[llm] ${blocked}; using built-in templates and rules until it resets. Change it on the System page.`);
          }
          return null;
        }
      }
      try {
        const { text, usage } = await generateText({
          model,
          system,
          prompt,
          ...(maxOutputTokens > 0 ? { maxOutputTokens } : {}),
          abortSignal: AbortSignal.timeout(opts?.timeoutMs ?? cfg.timeoutMs),
        });
        // Local servers don't always report usage; estimate from the text then.
        budget?.record(purpose, usage?.inputTokens ?? sent, usage?.outputTokens ?? estimateTokens(text));
        return stripThinking(text);
      } catch (err) {
        const msg = (err as Error).message;
        console.warn(`[llm] ${label} failed: ${msg}`);
        const hint = retiredModelHint(msg, 'LLM_MODEL', DEFAULT_MODELS[cfg.provider]);
        if (hint && !hinted) {
          hinted = true;
          console.warn(hint);
        }
        return null;
      }
    },
  };
}

/**
 * One short call with these settings, for the setup wizard's Test button.
 * Unlike write() it throws the provider's own error and skips the token
 * budget (a handful of tokens, only when someone presses Test).
 */
export async function testLlm(cfg: LlmSettings, prompt: string): Promise<{ label: string; reply: string; ms: number }> {
  const problem = llmConfigProblem(cfg);
  if (problem) throw new Error(problem);
  const model = buildModel(cfg);
  if (!model) throw new Error('No AI writer chosen');
  const started = Date.now();
  const { text } = await generateText({
    model,
    system: 'You write one short line of TV announcer copy. No quotes, no preamble.',
    prompt,
    abortSignal: AbortSignal.timeout(Math.max(cfg.timeoutMs, 30_000)),
  });
  return { label: `${cfg.provider}:${cfg.model || DEFAULT_MODELS[cfg.provider]}`, reply: stripThinking(text), ms: Date.now() - started };
}

/** The model used when none is set, per provider. */
export function defaultModel(provider: string): string {
  return DEFAULT_MODELS[provider] ?? '';
}

/** A clear next step when a provider says the model is retired or unknown. */
export function retiredModelHint(message: string, setting: string, fallback?: string): string | null {
  if (!/deprecat|retired|shut ?down|no longer (available|supported)|model_not_found|does not exist|unknown model/i.test(message)) return null;
  return (
    `[hint] The provider says this model is retired or unknown. Set ${setting} to a current model` +
    (fallback ? `, or leave it blank to use the default (${fallback})` : '') +
    '. OpenAI lists retired models and their replacements at https://developers.openai.com/api/docs/deprecations. ' +
    'Until then clips use the built-in templates and voice.'
  );
}

// Reasoning models sometimes leave <think> blocks in plain text output.
// Same idea as Sub/Wave's llm/sdk.ts stripThinking().
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}
