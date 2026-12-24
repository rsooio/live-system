/**
 * /app/agent.ts — 独立于自修改 agent 的对话 agent 循环（/api/chat 的后端）。
 *
 * 会话历史存在 globalThis.state.chat（跨模块 reload 保留）。
 * 导出：
 *   ask(input, { onEvent })  -> ChatTurn   派发 assistant / tool_call / tool_result / error 事件
 *   history()                -> ChatTurn[] 页面重放用的历史（user + assistant turn）
 *   reset()                                清空历史
 *
 * 注意：turn 里既有 role/content（页面按 turn 对象渲染），也有 steps 记录每一步的
 * assistant / tool 事件，供 /api/history 精确重放。
 */
import { tools, invoke } from '../agent/tools.ts';

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
  [key: string]: unknown;
}

export interface ChatEvent {
  type: 'assistant' | 'tool_call' | 'tool_result' | 'error';
  text?: string;
  name?: string;
  args?: string;
}

export type OnEvent = (ev: ChatEvent) => void;

export type ChatStep =
  | { type: 'assistant'; text: string }
  | { type: 'tool_call'; name: string; args: string }
  | { type: 'tool_result'; name: string; text: string }
  | { type: 'error'; text: string };

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  ts: number;
  steps?: ChatStep[];
}

const STATE_KEY = 'chat';

function bag(): { messages: ChatMessage[]; turns: ChatTurn[] } {
  const { state } = globalThis as any;
  state[STATE_KEY] ??= { messages: [], turns: [] };
  state[STATE_KEY].messages ??= [];
  state[STATE_KEY].turns ??= [];
  return state[STATE_KEY];
}

export function history(): ChatTurn[] {
  return bag().turns;
}

export function reset(): void {
  const { state } = globalThis as any;
  state[STATE_KEY] = { messages: [], turns: [] };
}

const SYSTEM: ChatMessage = {
  role: 'system',
  content:
    `你是 /app 里的对话助手，可以读取和修改工作区文件。\n` +
    `工作区路径用 /app/xxx 这样的形式直接传给文件工具。\n` +
    `回答简洁直接，先动手做完，再说明改了什么。`,
};

const MAX_STEPS = 16;

export async function ask(input: string, opts: { onEvent?: OnEvent } = {}): Promise<ChatTurn> {
  const { host } = globalThis as any;
  const store = bag();
  const onEvent: OnEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};

  const userTurn: ChatTurn = { role: 'user', content: input, ts: Date.now() };
  store.turns.push(userTurn);
  store.messages.push({ role: 'user', content: input });

  const turn: ChatTurn = { role: 'assistant', content: '', ts: Date.now(), steps: [] };
  const steps = turn.steps!;
  const emit = (ev: ChatEvent) => {
    steps.push(ev as unknown as ChatStep);
    try {
      onEvent(ev);
    } catch {
      /* 事件监听者的错误不能打断对话 */
    }
  };

  const messages: ChatMessage[] = [SYSTEM, ...store.messages];

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      let message: ChatMessage;
      try {
        message = await host.llm.complete(messages, tools);
      } catch (error) {
        emit({ type: 'error', text: String((error as Error)?.message ?? error) });
        break;
      }

      messages.push(message);
      store.messages.push(message);

      if (message.content) emit({ type: 'assistant', text: String(message.content) });

      if (!message.tool_calls?.length) break;

      for (const call of message.tool_calls) {
        const name = call?.function?.name ?? 'unknown';
        const args = String(call?.function?.arguments ?? '{}');
        emit({ type: 'tool_call', name, args });
        let result: string;
        try {
          result = String(await invoke(name, args));
        } catch (error) {
          result = `tool error: ${(error as Error)?.message ?? error}`;
        }
        emit({ type: 'tool_result', name, text: result });
        const toolMsg: ChatMessage = { role: 'tool', tool_call_id: call?.id, content: result };
        messages.push(toolMsg);
        store.messages.push(toolMsg);
      }
    }
  } finally {
    const text = steps
      .filter((s): s is { type: 'assistant'; text: string } => s.type === 'assistant')
      .map((s) => s.text)
      .join('\n\n');
    turn.content = text || '(无内容)';
    store.turns.push(turn);
  }

  return turn;
}
