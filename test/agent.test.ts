import { beforeEach, describe, expect, it } from 'vitest';
import { runAgent } from '../src/agent';
import type { AgentConfig } from '../src/agent';
import { MemoryStore } from '../src/store';
import type { Store } from '../src/store';

const NOW = Date.UTC(2026, 11, 4, 18, 0);
const base = { userId: 'U1', channelId: 'D1', timezone: 'UTC' };
const AI: AgentConfig = { apiKey: 'sk-hc-v1-test' };

let store: Store;

beforeEach(() => {
  store = new MemoryStore();
});

type Call = { messages: { role: string; content?: string; tool_call_id?: string }[] };

function toolCall(name: string, args: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function textReply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('runAgent', () => {
  it('returns null when no hc ai key is configured', async () => {
    const reply = await runAgent({ ...base, text: 'hi', store, ai: {} }, { now: NOW });
    expect(reply).toBeNull();
  });

  it('runs a tool, feeds the result back, and returns the final text', async () => {
    const calls: Call[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Call);
      return calls.length === 1 ? toolCall('add_todo', { text: 'buy oat milk' }) : textReply('added *buy oat milk*.');
    }) as unknown as typeof fetch;

    const reply = await runAgent(
      { ...base, text: 'put oat milk on my list', store, ai: AI },
      { now: NOW, fetchImpl },
    );

    expect(reply).toBe('added *buy oat milk*.');
    expect((await store.listTodos('U1')).map((t) => t.text)).toEqual(['buy oat milk']);
    expect(calls).toHaveLength(2);
    const toolMessage = calls[1].messages.find((m) => m.role === 'tool');
    expect(toolMessage?.tool_call_id).toBe('call_1');
    expect(toolMessage?.content).toContain('"ok":true');
  });

  it('remembers a durable fact through the remember tool', async () => {
    const calls: Call[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Call);
      return calls.length === 1
        ? toolCall('remember', { text: 'prefers morning reminders' })
        : textReply('noted, mornings it is.');
    }) as unknown as typeof fetch;

    const reply = await runAgent(
      { ...base, text: 'i like being reminded in the morning', store, ai: AI },
      { now: NOW, fetchImpl },
    );

    expect(reply).toBe('noted, mornings it is.');
    expect((await store.listMemories('U1')).map((m) => m.text)).toEqual(['prefers morning reminders']);
    const toolMessage = calls[1].messages.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('prefers morning reminders');
  });

  it('puts known memories in the system prompt', async () => {
    await store.addMemory('U1', 'essay is for history class');
    const calls: Call[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Call);
      return textReply('history class, right.');
    }) as unknown as typeof fetch;

    await runAgent({ ...base, text: 'when is my essay due?', store, ai: AI }, { now: NOW, fetchImpl });

    const system = calls[0].messages.find((m) => m.role === 'system');
    expect(system?.content).toContain('essay is for history class');
    expect(system?.content).toContain('Remembered about them');
  });

  it('resolves reminder times relative to now', async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Call;
      const hasToolResult = body.messages.some((m) => m.role === 'tool');
      return hasToolResult
        ? textReply('will do.')
        : toolCall('set_reminder', { text: 'stretch', when: 'in 20 minutes' });
    }) as unknown as typeof fetch;

    await runAgent({ ...base, text: 'remind me in 20 minutes to stretch', store, ai: AI }, { now: NOW, fetchImpl });

    const reminders = await store.listReminders('U1');
    expect(reminders).toHaveLength(1);
    expect(reminders[0].text).toBe('stretch');
    expect(reminders[0].dueAt).toBe(NOW + 20 * 60_000);
  });

  it('reports bad tool arguments instead of crashing', async () => {
    const calls: Call[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Call);
      if (calls.length === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [{ id: 'c', type: 'function', function: { name: 'add_todo', arguments: 'not json' } }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return textReply('could you say that again?');
    }) as unknown as typeof fetch;

    const reply = await runAgent({ ...base, text: 'todo???', store, ai: AI }, { now: NOW, fetchImpl });

    expect(reply).toBe('could you say that again?');
    expect(calls[1].messages.some((m) => m.content === '{"ok":false,"error":"arguments were not valid json"}')).toBe(
      true,
    );
    expect(await store.listTodos('U1')).toHaveLength(0);
  });
});
