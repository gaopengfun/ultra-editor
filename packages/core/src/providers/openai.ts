import type { AIProvider, AIRequest } from '../ai/types';
import { promptFor, type Prompt } from '../ai/prompts';
import { assertEventStream, assertOk, readSSE } from '../ai/sse';

export interface OpenAIProviderOptions {
  /**
   * API key. Leave this out and point `baseURL` at your own backend — shipping a
   * real key to the browser hands it to anyone who opens devtools.
   */
  apiKey?: string;
  /** Defaults to OpenAI. Any OpenAI-compatible endpoint works: DeepSeek, Kimi, Ollama, vLLM. */
  baseURL?: string;
  model?: string;
  /** 不设置时不发送该字段（交给服务端默认）；需要固定温度请显式传入。 */
  temperature?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  /** Swap in your own prompt wording without forking the provider. */
  promptFor?: (request: AIRequest) => Prompt;
  /** Injectable for tests and for hosts with a custom fetch (retries, tracing…). */
  fetch?: typeof fetch;
}

interface ChatChunk {
  choices?: Array<{ delta?: { content?: string | null } }>;
  error?: { message?: string };
}

/**
 * OpenAI-compatible chat completions provider.
 *
 * Works against anything that speaks the `/chat/completions` SSE shape, which
 * in practice is most of the ecosystem — including a thin proxy of your own
 * that keeps the API key on the server where it belongs.
 */
export function createOpenAIProvider(options: OpenAIProviderOptions = {}): AIProvider {
  const {
    apiKey,
    baseURL = 'https://api.openai.com/v1',
    model = 'gpt-4o-mini',
    temperature,
    maxTokens,
    headers = {},
    promptFor: buildPrompt = promptFor,
    fetch: fetchImpl = globalThis.fetch
  } = options;

  return {
    async *stream(request, signal) {
      const prompt = buildPrompt(request);

      const response = await fetchImpl(`${baseURL.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          ...headers
        },
        body: JSON.stringify({
          model,
          stream: true,
          // 未配置时整键省略，交给服务端默认——显式 `temperature: undefined`
          // 同样不发。写死一个默认值会覆盖掉模型自带的最佳取值。
          ...(temperature !== undefined ? { temperature } : {}),
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user }
          ]
        })
      });

      await assertOk(response, signal);
      await assertEventStream(response, signal);

      for await (const payload of readSSE(response, signal)) {
        if (payload === '[DONE]') return;
        let chunk: ChatChunk;
        try {
          chunk = JSON.parse(payload) as ChatChunk;
        } catch {
          // Keep-alive comments and vendor-specific noise — skip rather than die.
          continue;
        }
        if (chunk.error) throw new Error(`ai-stream-error: ${chunk.error.message ?? 'unknown'}`);
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      }
    }
  };
}
