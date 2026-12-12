import { runAgent } from './agent';
import type { AgentInput } from './agent';
import { parseMessage } from './parser';
import type { Parsed } from './parser';
import { handlePollCommand, parsePollCommand } from './polls';
import type { Store } from './store';
import { formatInZone, isValidTimezone } from './time';

export const HELP = [
  '*macncheese* — your pocket helper. dm me or @mention me.',
  '',
  'talk to me like a person:',
  '`remind me tomorrow at 9am to submit the form`',
  '`put oat milk on my list` · `what is on my list?`',
  '`note that the spare key is with sam`',
  '`poll lunch? | pizza | sushi | tacos`',
  '`what do you remember about me?`',
  '',
  'commands still work when the model is asleep:',
  '`todo buy oat milk` · `todos` · `done 2` · `clear todos`',
  '`note ...` · `notes`',
  '`remind me in 20m to stretch` · `reminders`',
  '`poll <question> | option | option` · `poll results` · `end poll` · `polls`',
  '`remember my essay is due friday` · `memories` · `forget 2`',
  '`timezone Europe/Berlin` · `help`',
].join('\n');

export type HandleInput = AgentInput;

async function todoList(store: Store, userId: string): Promise<string> {
  const open = await store.listTodos(userId);
  if (!open.length) return 'no open todos. `todo <thing>` adds one.';
  const lines = open.map((todo, i) => `${i + 1}. ${todo.text}`);
  return [`*todos* (${open.length})`, ...lines, '', '`done <number>` to tick one off'].join('\n');
}

async function noteList(store: Store, userId: string): Promise<string> {
  const notes = await store.listNotes(userId);
  if (!notes.length) return 'no notes yet. `note <thing>` saves one.';
  const shown = notes.slice(-20).map((note, i) => `${i + 1}. ${note.text}`);
  const header = notes.length > 20 ? `newest 20 of ${notes.length} notes` : `*notes* (${notes.length})`;
  return [header, ...shown].join('\n');
}

async function reminderList(store: Store, userId: string, timezone: string): Promise<string> {
  const reminders = await store.listReminders(userId);
  if (!reminders.length) return 'nothing queued. `remind me in 20m to <thing>` sets one.';
  const lines = reminders.map((r, i) => `${i + 1}. ${r.text} — ${formatInZone(r.dueAt, timezone)}`);
  return ['*reminders*', ...lines].join('\n');
}

async function memoryList(store: Store, userId: string): Promise<string> {
  const memories = await store.listMemories(userId);
  if (!memories.length) return "i don't know anything about you yet. `remember <thing>` tells me.";
  const lines = memories.map((memory, i) => `${i + 1}. ${memory.text}`);
  return ['*memories* (newest first)', ...lines, '', '`forget <number>` drops one'].join('\n');
}

/** Deterministic path: used when there is no hc ai key, or its very first call fails. */
async function handleParsed(parsed: Parsed, input: HandleInput): Promise<string> {
  const { store, userId, timezone } = input;

  switch (parsed.kind) {
    case 'help':
      return HELP;

    case 'todo.add': {
      await store.addTodo(userId, parsed.text);
      const count = (await store.listTodos(userId)).length;
      return `added to your todos: *${parsed.text}* (${count} open)`;
    }

    case 'todo.list':
      return todoList(store, userId);

    case 'todo.done': {
      const todo = await store.completeTodo(userId, parsed.index);
      if (!todo) return `no todo #${parsed.index}. \`todos\` shows the list.`;
      const left = (await store.listTodos(userId)).length;
      return `done: ~${todo.text}~ · ${left} left`;
    }

    case 'todo.clear': {
      const cleared = await store.clearTodos(userId);
      return cleared ? `cleared ${cleared} todo${cleared === 1 ? '' : 's'}.` : 'nothing to clear.';
    }

    case 'note.add':
      await store.addNote(userId, parsed.text);
      return `noted: *${parsed.text}*`;

    case 'note.list':
      return noteList(store, userId);

    case 'remind.add': {
      await store.addReminder(userId, input.channelId, parsed.text, parsed.dueAt);
      return `:alarm_clock: i'll remind you to *${parsed.text}* on ${formatInZone(parsed.dueAt, timezone)} (${timezone})`;
    }

    case 'remind.list':
      return reminderList(store, userId, timezone);

    case 'memory.add': {
      const memory = await store.addMemory(userId, parsed.text);
      return `remembered: *${memory.text}*`;
    }

    case 'memory.list':
      return memoryList(store, userId);

    case 'memory.forget': {
      const memory = await store.forgetMemory(userId, parsed.index);
      if (!memory) return `no memory #${parsed.index}. \`memories\` shows them.`;
      return `forgot: ~${memory.text}~`;
    }

    case 'memory.clear': {
      const cleared = await store.clearMemories(userId);
      return cleared ? `forgot ${cleared} thing${cleared === 1 ? '' : 's'}.` : 'nothing to forget.';
    }

    case 'timezone': {
      if (!isValidTimezone(parsed.zone)) return "that's not a timezone i recognize. try an IANA name like `America/New_York`.";
      await store.setTimezone(userId, parsed.zone);
      return `timezone set to *${parsed.zone}*.`;
    }

    case 'chat':
      return [
        "that's not a command i know, and hc ai isn't answering right now.",
        'try `help`, or `todo <thing>` / `remind me in 20m to <thing>`.',
      ].join('\n');
  }
}

export async function handleMessage(input: HandleInput): Promise<string> {
  const parsed = parseMessage(input.text, Date.now(), input.timezone);
  if (parsed.kind === 'help') return HELP;

  // Poll commands are exact and cheap, so they never wait on the model.
  const pollCommand = parsePollCommand(input.text);
  if (pollCommand) {
    if (!input.slack) return 'polls need the slack side of me, and it is not wired up here.';
    return handlePollCommand(pollCommand, {
      store: input.store,
      slack: input.slack,
      userId: input.userId,
      channelId: input.channelId,
      threadTs: input.threadTs,
    });
  }

  const agentReply = await runAgent(input);
  if (agentReply) return agentReply;

  return handleParsed(parsed, input);
}
