import { parseWhen } from './parser';
import type { PollSlack } from './polls';
import { MAX_OPTIONS, MIN_OPTIONS, handlePollCommand, startPoll } from './polls';
import { MEMORY_LIMIT } from './store';
import type { Store } from './store';
import { formatInZone, isValidTimezone } from './time';

export interface AgentConfig {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

export interface AgentInput {
  text: string;
  userId: string;
  channelId: string;
  timezone: string;
  store: Store;
  /** Thread to answer in, when the message came from a channel @mention. */
  threadTs?: string;
  /** The Slack side of polls. Absent in tests and when there is no bot token. */
  slack?: PollSlack;
  /** Injected by the runtime (Worker env vars, or tests). */
  ai?: AgentConfig;
}

export interface AgentOptions {
  fetchImpl?: typeof fetch;
  /** Fixed time, or a clock function. Handy for tests. */
  now?: number | (() => number);
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface Completion {
  choices?: {
    message?: { content?: string | null; tool_calls?: ToolCall[] };
    finish_reason?: string;
  }[];
  error?: { message?: string };
}

const MAX_ROUNDS = 6;
export const DEFAULT_BASE_URL = 'https://ai.hackclub.com/proxy/v1';
export const DEFAULT_MODEL = 'qwen/qwen3-32b';
const PARTIAL_REPLY =
  'i did the work, but hc ai dropped the reply. `todos` and `reminders` show where it landed.';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'add_todo',
      description: "Add an item to the user's todo list.",
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: "The task, in the user's words." } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_todos',
      description: "List the user's open todos, numbered the way they see them.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'complete_todo',
      description: "Tick off one of the user's open todos by its list number.",
      parameters: {
        type: 'object',
        properties: { number: { type: 'number', description: 'Number from list_todos, starting at 1.' } },
        required: ['number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_todos',
      description: "Close all of the user's open todos.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_note',
      description: 'Save a note for the user.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The note content.' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description: "List the user's most recent notes.",
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'How many, default 20.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_reminder',
      description:
        'Schedule a reminder. Use this for anything time based. Confirm the resolved local time back to the user.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to remind them about.' },
          when: {
            type: 'string',
            description:
              'When, as the user said it ("in 20 minutes", "at 5pm", "tomorrow at 9am") or an ISO timestamp.',
          },
        },
        required: ['text', 'when'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_reminders',
      description: "List the user's queued reminders with local times.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_timezone',
      description: 'Change the timezone used for this user. Takes an IANA name like Europe/Berlin.',
      parameters: {
        type: 'object',
        properties: { timezone: { type: 'string', description: 'IANA timezone name.' } },
        required: ['timezone'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_time',
      description: "Get the current date and time in the user's timezone.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description:
        'Save one durable fact about the user so you still know it weeks later. Use for preferences, people, deadlines, how they like to be reminded, ongoing projects. Not for small talk, and not for things already stored as a todo or note.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'One short sentence, in the third person, e.g. "prefers reminders in the morning".',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_memories',
      description: 'List the durable facts you remember about this user, newest first.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'How many, default 30.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forget_memory',
      description: 'Delete one remembered fact by its number from list_memories.',
      parameters: {
        type: 'object',
        properties: { number: { type: 'number', description: 'The number shown by list_memories.' } },
        required: ['number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_poll',
      description:
        'Post a reaction poll in this channel: one question and 2 to 9 short options, each voted on with a number reaction. Only when they asked for a poll.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question, in their words.' },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: `Between ${MIN_OPTIONS} and ${MAX_OPTIONS} short answer choices.`,
          },
        },
        required: ['question', 'options'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'poll_results',
      description: 'Tally the newest still-open poll in this channel and report the vote counts.',
      parameters: { type: 'object', properties: {} },
    },
  },
] as const;

function json(value: unknown): string {
  return JSON.stringify(value);
}

function textArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

async function executeTool(
  name: string,
  rawArgs: string,
  input: AgentInput,
  nowMs: number,
): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
  } catch {
    return json({ ok: false, error: 'arguments were not valid json' });
  }

  const { store, userId, channelId, timezone } = input;

  switch (name) {
    case 'add_todo': {
      const text = textArg(args, 'text');
      if (!text) return json({ ok: false, error: 'text is required' });
      await store.addTodo(userId, text);
      return json({ ok: true, openTodos: (await store.listTodos(userId)).length });
    }

    case 'list_todos': {
      const todos = (await store.listTodos(userId)).map((todo, i) => ({ number: i + 1, text: todo.text }));
      return json({ ok: true, todos });
    }

    case 'complete_todo': {
      const number = Number(args.number);
      if (!Number.isFinite(number)) return json({ ok: false, error: 'number is required' });
      const todo = await store.completeTodo(userId, number);
      if (!todo) return json({ ok: false, error: `no open todo at number ${number}` });
      return json({ ok: true, completed: todo.text, openTodos: (await store.listTodos(userId)).length });
    }

    case 'clear_todos':
      return json({ ok: true, cleared: await store.clearTodos(userId) });

    case 'add_note': {
      const text = textArg(args, 'text');
      if (!text) return json({ ok: false, error: 'text is required' });
      await store.addNote(userId, text);
      return json({ ok: true, notes: (await store.listNotes(userId)).length });
    }

    case 'list_notes': {
      const limit = Number(args.limit);
      const count = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 50) : 20;
      const notes = (await store.listNotes(userId)).slice(-count).map((note) => note.text);
      return json({ ok: true, notes });
    }

    case 'set_reminder': {
      const text = textArg(args, 'text');
      const when = textArg(args, 'when');
      if (!text || !when) return json({ ok: false, error: 'text and when are required' });
      const dueAt = parseWhen(when, nowMs, timezone);
      if (dueAt === null) {
        return json({
          ok: false,
          error: 'could not parse that time, ask the user for a clearer one (e.g. "in 20 minutes" or "tomorrow at 9am")',
        });
      }
      if (dueAt <= nowMs) return json({ ok: false, error: 'that time is already in the past' });
      await store.addReminder(userId, channelId, text, dueAt);
      return json({ ok: true, dueAt: new Date(dueAt).toISOString(), local: formatInZone(dueAt, timezone) });
    }

    case 'list_reminders': {
      const reminders = (await store.listReminders(userId)).map((reminder) => ({
        text: reminder.text,
        local: formatInZone(reminder.dueAt, timezone),
      }));
      return json({ ok: true, reminders });
    }

    case 'remember': {
      const text = textArg(args, 'text');
      if (!text) return json({ ok: false, error: 'text is required' });
      const memory = await store.addMemory(userId, text);
      return json({ ok: true, remembered: memory.text, total: (await store.listMemories(userId, 100)).length });
    }

    case 'list_memories': {
      const limit = Number(args.limit);
      const count = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : MEMORY_LIMIT;
      const memories = (await store.listMemories(userId, count)).map((memory, i) => ({
        number: i + 1,
        text: memory.text,
      }));
      return json({ ok: true, memories });
    }

    case 'forget_memory': {
      const number = Number(args.number);
      if (!Number.isFinite(number)) return json({ ok: false, error: 'number is required' });
      const memory = await store.forgetMemory(userId, number);
      if (!memory) return json({ ok: false, error: `no memory at number ${number}` });
      return json({ ok: true, forgot: memory.text });
    }

    case 'set_timezone': {
      const zone = textArg(args, 'timezone');
      if (!isValidTimezone(zone)) return json({ ok: false, error: 'not a valid IANA timezone' });
      await store.setTimezone(userId, zone);
      return json({ ok: true, timezone: zone });
    }

    case 'get_time':
      return json({
        ok: true,
        timezone,
        local: formatInZone(nowMs, timezone),
        iso: new Date(nowMs).toISOString(),
      });

    case 'create_poll': {
      const question = textArg(args, 'question');
      const raw = Array.isArray(args.options) ? args.options : [];
      const options = raw.map((option) => String(option).trim()).filter(Boolean);
      if (!question) return json({ ok: false, error: 'question is required' });
      if (options.length < MIN_OPTIONS) {
        return json({ ok: false, error: `at least ${MIN_OPTIONS} options are required` });
      }
      if (options.length > MAX_OPTIONS) {
        return json({ ok: false, error: `at most ${MAX_OPTIONS} options fit in one poll` });
      }
      if (!input.slack) return json({ ok: false, error: 'polls are not wired up in this runtime' });
      const posted = await startPoll(question, options, {
        store,
        slack: input.slack,
        userId,
        channelId,
        threadTs: input.threadTs,
      });
      return json({ ok: true, posted });
    }

    case 'poll_results': {
      if (!input.slack) return json({ ok: false, error: 'polls are not wired up in this runtime' });
      const results = await handlePollCommand(
        { kind: 'results' },
        { store, slack: input.slack, userId, channelId },
      );
      return json({ ok: true, results });
    }

    default:
      return json({ ok: false, error: `unknown tool ${name}` });
  }
}

async function systemPrompt(input: AgentInput, nowMs: number): Promise<string> {
  const snapshot = await input.store.snapshot(input.userId);
  const reminders = await input.store.listReminders(input.userId);
  const context: string[] = [];

  if (snapshot.memories.length) context.push(`Remembered about them: ${snapshot.memories.join(' | ')}`);
  if (snapshot.todos.length) context.push(`Open todos: ${snapshot.todos.join(' | ')}`);
  if (snapshot.notes.length) context.push(`Recent notes: ${snapshot.notes.slice(-15).join(' | ')}`);
  if (reminders.length) {
    context.push(
      `Queued reminders: ${reminders
        .map((reminder) => `${reminder.text} @ ${formatInZone(reminder.dueAt, input.timezone)}`)
        .join(' | ')}`,
    );
  }

  return [
    'You are macncheese, a personal assistant in a Slack DM.',
    'Be terse, warm and concrete. Reply in the language the user wrote in. Keep replies under 120 words, with Slack mrkdwn and no markdown headings or tables.',
    '',
    'You have tools for their todos, notes, reminders, timezone, polls, and a long-term memory about them.',
    '- Anything about their list, notes or reminders: call the read tool first. Never invent items.',
    '- Adding, completing or clearing: call the write tool, then confirm in one line.',
    '- Polls: only when they ask for one, call create_poll with their question and 2 to 9 short options. People vote by tapping a number reaction, so do not promise single-choice voting. poll_results tallies the newest open poll in this channel.',
    '- Time phrases: resolve them against the current time below, then pass the phrase through to set_reminder (it understands "in 20m", "at 5pm", "tomorrow at 9am" and ISO stamps).',
    '- If a time is ambiguous or in the past, ask one short question instead of guessing.',
    '- Never say you did something unless you called the tool.',
    '- When they mention something worth knowing weeks from now (a preference, a person, a deadline, an ongoing project), call remember with one short third-person sentence. Skip small talk and anything already sitting in a todo or note.',
    '- If they ask what you remember, call list_memories. If they say to forget something, call forget_memory.',
    '- If the message is just conversation, answer it normally.',
    '',
    `Timezone: ${input.timezone}. Current local time: ${formatInZone(nowMs, input.timezone)}.`,
    ...(context.length ? ['', 'What you know right now:', ...context] : []),
  ].join('\n');
}

/**
 * Run one message through Hack Club AI with tools over the user's own data.
 * Returns null when no key is set or the very first request fails, so the
 * caller can fall back to the command parser.
 */
export async function runAgent(input: AgentInput, options: AgentOptions = {}): Promise<string | null> {
  const apiKey = input.ai?.apiKey;
  if (!apiKey) return null;

  const baseUrl = (input.ai?.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
  const model = input.ai?.model || DEFAULT_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  const now = typeof options.now === 'number' ? () => options.now as number : (options.now ?? Date.now);
  const nowMs = now();

  const messages: ChatMessage[] = [
    { role: 'system', content: await systemPrompt(input, nowMs) },
    { role: 'user', content: input.text.slice(0, 4000) },
  ];

  let usedTools = 0;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          'http-referer': 'https://github.com/ooowillexistsooo/macncheese',
          'x-title': 'macncheese',
        },
        body: JSON.stringify({
          model,
          messages,
          tools: TOOLS,
          tool_choice: 'auto',
          max_tokens: 600,
          temperature: 0.3,
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      console.error('[agent] request failed:', err);
      return usedTools ? PARTIAL_REPLY : null;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.error(`[agent] ${response.status}: ${body.slice(0, 300)}`);
      return usedTools ? PARTIAL_REPLY : null;
    }

    const data = (await response.json()) as Completion;
    const message = data.choices?.[0]?.message;
    if (!message) {
      console.error('[agent] no message in response:', data.error?.message ?? 'unknown');
      return usedTools ? PARTIAL_REPLY : null;
    }

    const toolCalls = message.tool_calls ?? [];
    if (!toolCalls.length) {
      const content = (message.content ?? '').trim();
      if (content) return content;
      return usedTools ? 'done.' : null;
    }

    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: toolCalls });

    for (const call of toolCalls) {
      const result = await executeTool(call.function.name, call.function.arguments, input, now());
      usedTools++;
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
  }

  console.warn('[agent] hit the tool round limit');
  return usedTools ? PARTIAL_REPLY : null;
}
