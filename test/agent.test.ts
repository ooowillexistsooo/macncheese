import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAgent } from '../src/agent';
import { Store } from '../src/store';

const NOW = Date.UTC(2026, 11, 4, 18, 0);
const base = { userId: 'U1', channelId: 'D1', timezone: 'UTC' };

let store: Store;

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), 'macncheese-agent-')));
  process.env.HCAI_API_KEY = 'sk-hc-v1-test';
});

afterEach(() => {
  delete process.env.HCAI_API_KEY;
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
  it('returns null when no hc ai key is set', async () => {
    delete process.env.HCAI_API_KEY;
    const reply = await runAgent({ ...base, text: 'hi', store }, { now: NOW });
    expect(reply).toBeNull();
  });

  it('runs a tool, feeds the result back, and returns the final text', async () => {
    const calls: Call[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Call);
      return calls.length === 1 ? toolCall('add_todo', { text: 'buy oat milk' }) : textReply('added *buy oat milk*.');
    }) as unknown as typeof fetch;

    const reply = await runAgent({ ...base, text: 'put oat milk on my list', store }, { now: NOW, fetchImpl });

    expect(reply).toBe('added *buy oat milk*.');
    expect(store.listTodos('U1').map((t) => t.text)).toEqual(['buy oat milk']);
    expect(calls).toHaveLength(2);
    const toolMessage = calls[1].messages.find((m) => m.role === 'tool');
    expect(toolMessage?.tool_call_id).toBe('call_1');
    expect(toolMessage?.content).toContain('"ok":true');
  });

  it('resolves reminder times relative to now', async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Call;
      const hasToolResult = body.messages.some((m) => m.role === 'tool');
      return hasToolResult
        ? textReply('will do.')
        : toolCall('set_reminder', { text: 'stretch', when: 'in 20 minutes' });
    }) as unknown as typeof fetch;

    await runAgent({ ...base, text: 'remind me in 20 minutes to stretch', store }, { now: NOW, fetchImpl });

    const reminders = store.listReminders('U1');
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

    const reply = await runAgent({ ...base, text: 'todo???', store }, { now: NOW, fetchImpl });

    expect(reply).toBe('could you say that again?');
    expect(calls[1].messages.some((m) => m.content === '{"ok":false,"error":"arguments were not valid json"}')).toBe(
      true,
    );
    expect(store.listTodos('U1')).toHaveLength(0);
  });
});
