/**
 * Model providers.
 *
 * The review layer does not care what is answering it, so both providers
 * expose one function: take a system+user prompt, return text and token
 * counts. That keeps the prompts, the grounding check and the scorer
 * identical across providers - which is the only way a comparison between
 * them means anything.
 *
 * Running locally is not just a fallback for having no API key. The eval
 * makes hundreds of calls per run, and "can a 14B model on this laptop do
 * the boring 90% of catalog QA" is a real operational question with a real
 * cost answer attached.
 */

const OLLAMA_DEFAULT_URL = 'http://localhost:11434';

/** Chosen explicitly, or inferred from what is actually available. */
export function resolveProvider() {
  const explicit = process.env.CATALOGGATE_PROVIDER;
  if (explicit) return explicit.toLowerCase();
  return process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'ollama';
}

export function defaultModel(provider) {
  if (process.env.CATALOGGATE_MODEL) return process.env.CATALOGGATE_MODEL;
  return provider === 'ollama' ? 'qwen2.5:14b' : 'claude-sonnet-5';
}

/**
 * Local models are far slower per call and Ollama serialises requests by
 * default, so piling on concurrency just fills a queue and risks timeouts.
 */
export function defaultConcurrency(provider) {
  const override = Number(process.env.CATALOGGATE_CONCURRENCY);
  if (Number.isFinite(override) && override > 0) return override;
  return provider === 'ollama' ? 2 : 6;
}

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

let anthropicClient = null;
async function getAnthropic() {
  if (!anthropicClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    anthropicClient = new Anthropic();
  }
  return anthropicClient;
}

async function completeAnthropic({ system, user, model, maxTokens }) {
  const client = await getAnthropic();
  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    temperature: 0,
    system,
    messages: [{ role: 'user', content: user }],
  });

  return {
    text: response.content.filter((b) => b.type === 'text').map((b) => b.text).join(''),
    usage: {
      input_tokens: response.usage?.input_tokens ?? 0,
      output_tokens: response.usage?.output_tokens ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Ollama
// ---------------------------------------------------------------------------

async function completeOllama({ system, user, model, maxTokens, timeoutMs = 180000 }) {
  const base = process.env.CATALOGGATE_BASE_URL ?? OLLAMA_DEFAULT_URL;

  // A local model can stall; without a deadline one bad product hangs the
  // whole eval run.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);

  try {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abort.signal,
      body: JSON.stringify({
        model,
        stream: false,
        // Constrained decoding. Small models are perfectly capable of the
        // judgement and hopeless at remembering to emit only JSON, so this
        // removes a failure mode that has nothing to do with the task.
        format: 'json',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        options: {
          temperature: 0,
          num_predict: maxTokens,
        },
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Ollama ${res.status}: ${detail.slice(0, 200)}`);
    }

    const data = await res.json();
    return {
      text: data?.message?.content ?? '',
      usage: {
        input_tokens: data?.prompt_eval_count ?? 0,
        output_tokens: data?.eval_count ?? 0,
      },
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Ollama timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Availability + dispatch
// ---------------------------------------------------------------------------

/** Can we actually run? Returns a reason when not, for a useful error. */
export async function checkProvider(provider, model) {
  if (provider === 'anthropic') {
    return process.env.ANTHROPIC_API_KEY
      ? { ok: true }
      : { ok: false, reason: 'ANTHROPIC_API_KEY is not set.' };
  }

  if (provider === 'ollama') {
    const base = process.env.CATALOGGATE_BASE_URL ?? OLLAMA_DEFAULT_URL;
    try {
      const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return { ok: false, reason: `Ollama responded ${res.status} at ${base}.` };

      const { models = [] } = await res.json();
      const names = models.map((m) => m.name);
      if (model && !names.includes(model)) {
        return {
          ok: false,
          reason: `Model "${model}" is not pulled. Available: ${names.join(', ') || 'none'}.\n`
            + `  Pull it with:  ollama pull ${model}`,
        };
      }
      return { ok: true, models: names };
    } catch {
      return {
        ok: false,
        reason: `No Ollama server at ${base}. Start one with:  ollama serve`,
      };
    }
  }

  return { ok: false, reason: `Unknown provider "${provider}".` };
}

export async function complete({ system, user, model, provider, maxTokens = 1024 }) {
  const chosen = provider ?? resolveProvider();
  const args = { system, user, model: model ?? defaultModel(chosen), maxTokens };

  switch (chosen) {
    case 'anthropic': return completeAnthropic(args);
    case 'ollama': return completeOllama(args);
    default: throw new Error(`Unknown provider "${chosen}"`);
  }
}
