import { describe, expect, it } from 'vitest';
import { createAnthropicProvider } from './anthropic';
import type { AIRequest } from '../ai/types';

const encoder = new TextEncoder();
const request: AIRequest = { task: 'improve', text: 'hello' };
const signal = () => new AbortController().signal;

/** An ok Response whose body streams the given SSE text. */
function sseResponse(sse: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sse));
      controller.close();
    }
  });
  const headers = new Headers({ 'content-type': 'text/event-stream' });
  return { ok: true, body, headers } as unknown as Response;
}

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
}

function textDelta(text: string): string {
  return `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })}\n\n`;
}

const event = (type: string) => `data: ${JSON.stringify({ type })}\n\n`;
const STOP = event('message_stop');

describe('createAnthropicProvider', () => {
  it('yields text deltas and stops at message_stop', async () => {
    const fetch = () =>
      Promise.resolve(sseResponse(textDelta('Hel') + textDelta('lo') + STOP + textDelta('after')));
    const provider = createAnthropicProvider({ fetch, apiKey: 'k' });
    expect(await collect(provider.stream(request, signal()))).toEqual(['Hel', 'lo']);
  });

  it('ignores non-text events (message_start, ping, content_block_start…)', async () => {
    const fetch = () =>
      Promise.resolve(sseResponse(event('message_start') + textDelta('a') + event('ping') + STOP));
    const provider = createAnthropicProvider({ fetch });
    expect(await collect(provider.stream(request, signal()))).toEqual(['a']);
  });

  it('skips non-JSON data lines instead of dying', async () => {
    const fetch = () =>
      Promise.resolve(sseResponse(textDelta('a') + 'data: not-json\n\n' + textDelta('b') + STOP));
    const provider = createAnthropicProvider({ fetch });
    expect(await collect(provider.stream(request, signal()))).toEqual(['a', 'b']);
  });

  it.each([
    [{ message: 'overloaded' }, 'ai-stream-error: overloaded'],
    [undefined, 'ai-stream-error: unknown']
  ])('throws when Anthropic sends a stream error', async (error, expected) => {
    const fetch = () =>
      Promise.resolve(sseResponse(`data: ${JSON.stringify({ type: 'error', error })}\n\n`));
    const provider = createAnthropicProvider({ fetch });

    await expect(collect(provider.stream(request, signal()))).rejects.toThrow(expected);
  });

  it('sends key and version headers, opting into browser access only when asked', async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const fetch = ((url: string, init: RequestInit) => {
      captured = { url, init };
      return Promise.resolve(sseResponse(STOP));
    }) as unknown as typeof globalThis.fetch;

    const provider = createAnthropicProvider({
      fetch,
      apiKey: 'secret',
      baseURL: 'https://proxy.test/v1',
      allowBrowser: true,
      model: 'claude-x'
    });
    const controller = new AbortController();
    await collect(provider.stream(request, controller.signal));

    expect(captured?.url).toBe('https://proxy.test/v1/messages');
    expect(captured?.init.method).toBe('POST');
    expect(captured?.init.signal).toBe(controller.signal);
    const headers = captured?.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('secret');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    const body = JSON.parse(captured?.init.body as string);
    expect(body.model).toBe('claude-x');
    // Messages API 两者都必需；没有 `stream` 时服务器只返回一份 JSON 文档，
    // `readSSE` 什么都产不出来。
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(2048);
    expect(body.system).toContain('writing assistant');
    expect(body.messages[0].content).toContain('hello');
  });

  it('sends an explicitly configured max_tokens', async () => {
    let body: Record<string, unknown> = {};
    const fetch = ((_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      return Promise.resolve(sseResponse(STOP));
    }) as unknown as typeof globalThis.fetch;

    await collect(createAnthropicProvider({ fetch, maxTokens: 512 }).stream(request, signal()));

    expect(body.max_tokens).toBe(512);
  });

  it('omits the browser-access header by default', async () => {
    let headers: Record<string, string> = {};
    const fetch = ((_url: string, init: RequestInit) => {
      headers = init.headers as Record<string, string>;
      return Promise.resolve(sseResponse(STOP));
    }) as unknown as typeof globalThis.fetch;
    const provider = createAnthropicProvider({ fetch });
    await collect(provider.stream(request, signal()));
    expect(headers['anthropic-dangerous-direct-browser-access']).toBeUndefined();
  });

  it('omits temperature by default for models that reject sampling parameters', async () => {
    let body: Record<string, unknown> = {};
    const fetch = ((_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      return Promise.resolve(sseResponse(STOP));
    }) as unknown as typeof globalThis.fetch;
    const provider = createAnthropicProvider({ fetch });

    await collect(provider.stream(request, signal()));

    expect(body).not.toHaveProperty('temperature');
  });

  it('sends an explicitly configured temperature', async () => {
    let body: Record<string, unknown> = {};
    const fetch = ((_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      return Promise.resolve(sseResponse(STOP));
    }) as unknown as typeof globalThis.fetch;
    const provider = createAnthropicProvider({ fetch, temperature: 0.2 });

    await collect(provider.stream(request, signal()));

    expect(body.temperature).toBe(0.2);
  });

  it('200 非 SSE 响应报错而不是空成功', async () => {
    // 网关忽略 `stream: true` 时回一份整段 JSON；旧实现把它读成空流，
    // 用户只看到一次偷偷成功的空生成。
    const fetch = () =>
      Promise.resolve(
        new Response('{"type":"message","content":[{"type":"text","text":"hi"}]}', {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      );
    const provider = createAnthropicProvider({ fetch });

    await expect(collect(provider.stream(request, signal()))).rejects.toThrow(/non-streaming/i);
  });

  it('throws on a non-ok response', async () => {
    const fetch = () =>
      Promise.resolve({
        ok: false,
        status: 529,
        text: () => Promise.resolve('overloaded')
      } as unknown as Response);
    const provider = createAnthropicProvider({ fetch });
    await expect(collect(provider.stream(request, signal()))).rejects.toThrow(
      'ai-request-failed: 529'
    );
  });

  it('skips a text_delta that carries an empty string', async () => {
    // Anthropic opens a text block with an empty delta. Yielding it would push an
    // empty chunk at every consumer for no content.
    const fetch = () => Promise.resolve(sseResponse(textDelta('') + textDelta('Hello') + STOP));
    const provider = createAnthropicProvider({ fetch });

    expect(await collect(provider.stream(request, signal()))).toEqual(['Hello']);
  });
});
