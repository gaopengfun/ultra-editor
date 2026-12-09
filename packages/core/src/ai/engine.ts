import type { AIProvider, AIRequest, AIRunHandlers, AIStatus } from './types';

export class AIAbortError extends Error {
  constructor() {
    super('ai-aborted');
    this.name = 'AIAbortError';
  }
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof AIAbortError) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'ai-aborted');
}

/**
 * 调用宿主传入的 handler。
 *
 * handler 是调用方的代码，它抛错属于宿主的缺陷，与 provider 这次生成的结果
 * 无关。若异常穿出去，外层的 catch 会把它当成 provider 失败：一次成功生成
 * 的 done 变成 reject、onDone 抛错会再触发 onError、中断分支里 onAbort 抛错
 * 还会被 catch 重新走一遍并调用第二次。这里吞掉，保住 provider 的结果语义。
 */
function emit(handler: () => void): void {
  try {
    handler();
  } catch {
    // 没有上报渠道，也不能反噬生成流程——宿主的错误该由宿主自己修。
  }
}

export interface AIRun {
  /**
   * Resolves with the full text; rejects only on a real failure, never on abort.
   *
   * 只传 `handlers`、不读取 `done` 的调用方仍必须处理 rejection（`void done.catch(() => {})`）：
   * `onError` 只是上报渠道，并不会替 `done` 挂 handler。
   */
  readonly done: Promise<string>;
  /** Text accumulated so far. Safe to read mid-stream. */
  readonly text: string;
  readonly status: AIStatus;
  abort(): void;
}

/**
 * Drive one AI task to completion.
 *
 * Aborting is a first-class outcome, not an error: a user who hits stop keeps
 * whatever streamed in so far, so `done` resolves with the partial text instead
 * of rejecting. Only genuine failures reject.
 */
export function runAITask(
  provider: AIProvider,
  request: AIRequest,
  handlers: AIRunHandlers = {}
): AIRun {
  const controller = new AbortController();
  let text = '';
  let status: AIStatus = 'streaming';

  const done = (async () => {
    try {
      for await (const chunk of provider.stream(request, controller.signal)) {
        if (controller.signal.aborted) break;
        if (!chunk) continue;
        text += chunk;
        emit(() => handlers.onChunk?.(chunk, text));
      }

      if (controller.signal.aborted) {
        status = 'aborted';
        emit(() => handlers.onAbort?.(text));
        return text;
      }

      status = 'done';
      emit(() => handlers.onDone?.(text));
      return text;
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        status = 'aborted';
        emit(() => handlers.onAbort?.(text));
        return text;
      }
      status = 'error';
      const failure = error instanceof Error ? error : new Error(String(error));
      emit(() => handlers.onError?.(failure));
      throw failure;
    }
  })();

  return {
    done,
    get text() {
      return text;
    },
    get status() {
      return status;
    },
    abort: () => controller.abort()
  };
}

/** Collect a whole stream into a string. Used by tests and non-streaming callers. */
export async function collectAI(
  provider: AIProvider,
  request: AIRequest,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) return '';
  const controller = new AbortController();
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });

  let text = '';
  try {
    for await (const chunk of provider.stream(request, controller.signal)) {
      if (controller.signal.aborted) break;
      text += chunk;
    }
    return text;
  } catch (error) {
    // 与 runAITask 对齐：abort 是结果而不是失败，保留已经到达的文本。
    if (isAbortError(error) || controller.signal.aborted) return text;
    throw error;
  } finally {
    // A caller-owned signal outlives this call; without this it collects one
    // dead listener per invocation.
    signal?.removeEventListener('abort', forward);
  }
}
