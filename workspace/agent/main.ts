import { getSystemPrompt } from './prompt.ts';
import { tools, invoke } from './tools.ts';

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  [key: string]: unknown;
}

/** 事件类型：/api/chat 直接把它们逐行写进 NDJSON，页面按 type 渲染。 */
export interface ChatEvent {
  type: 'assistant' | 'tool_call' | 'tool_result' | 'error';
  text?: string;
  name?: string;
  args?: string;
}

export type OnEvent = (ev: ChatEvent) => void;

/** 一次 ask 的产物；同时是 /api/history 里的一轮对话。 */
export interface ChatTurn {
  role: 'assistant';
  content: string;
  ts: number;
  steps: ChatEvent[];
}

/**
 * 跑一轮对话。
 *
 * ask(input)                      -> string|null   （旧签名，仍可用）
 * ask(input, { onEvent })         -> ChatTurn      （/api/chat 用：边跑边推事件）
 * ask(input, { onEvent, turn })    -> 把事件也记进已有的 turn
 */
export async function ask(input: string, opts: { onEvent?: OnEvent; turn?: ChatTurn } = {}): Promise<any> {
  const { state, host } = globalThis as any;
  if (state.asking) {
    throw new Error('agent is busy: ask() is already running (nested/reentrant call rejected)');
  }

  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
  const turn: ChatTurn =
    opts.turn ?? { role: 'assistant', content: '', ts: Date.now(), steps: [] };
  turn.steps ??= [];

  const emit = (ev: ChatEvent) => {
    turn.steps.push(ev);
    if (!onEvent) return;
    try {
      onEvent(ev);
    } catch {
      /* 监听者出错不能打断对话 */
    }
  };

  state.asking = true;
  try {
    state.messages ??= [];

    const system: ChatMessage = { role: 'system', content: getSystemPrompt() };
    if (state.messages[0]?.role === 'system') state.messages[0] = system;
    else state.messages.unshift(system);

    state.messages.push({ role: 'user', content: input });

    for (;;) {
      let message: ChatMessage;
      try {
        message = await host.llm.complete(state.messages, tools);
      } catch (error) {
        const text = String((error as Error)?.message ?? error);
        emit({ type: 'error', text });
        console.error(`assistant> error: ${text}`);
        break;
      }

      state.messages.push(message);
      if (message.content) {
        console.log(`\nassistant> ${message.content}`);
        emit({ type: 'assistant', text: String(message.content) });
      }

      if (!message.tool_calls?.length) break;

      for (const call of message.tool_calls) {
        const name = call?.function?.name ?? 'unknown';
        const args = String(call?.function?.arguments ?? '{}');
        emit({ type: 'tool_call', name, args });
        console.log(`  -> ${name} ${args}`);

        let result: string;
        try {
          result = String(await invoke(name, args));
        } catch (error) {
          result = `tool error: ${(error as Error)?.message ?? error}`;
          console.error(`  <- ${result}`);
        }
        emit({ type: 'tool_result', name, text: result });
        state.messages.push({ role: 'tool', tool_call_id: call?.id, content: result });
      }
    }
  } finally {
    state.asking = false;
  }

  // 本轮 assistant 说过的所有话拼成 content（工具日志不进 content，在 steps 里）
  const text = turn.steps
    .filter((s) => s.type === 'assistant' && s.text)
    .map((s) => s.text as string)
    .join('\n\n');
  turn.content = text || '(无内容)';

  if (!opts.turn) return onEvent ? turn : turn.content;
  return turn;
}
