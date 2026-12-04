import { runAgent } from './agent';
import { parseMessage } from './parser';
import type { Store } from './store';
import { formatInZone, isValidTimezone } from './time';
import type { Parsed } from './parser';

export const HELP = [
  '*macncheese* — your pocket helper. dm me or @mention me.',
  '',
  'talk to me like a person:',
  '`remind me tomorrow at 9am to submit the form`',
  '`put oat milk on my list` · `what is on my list?`',
  '`note that the spare key is with sam`',
  '',
  'commands still work when the model is asleep:',
  '`todo buy oat milk` · `todos` · `done 2` · `clear todos`',
  '`note ...` · `notes`',
  '`remind me in 20m to stretch` · `reminders`',
  '`timezone Europe/Berlin` · `help`',
].join('\n');

export interface HandleInput {
  text: string;
  userId: string;
  channelId: string;
  timezone: string;
  store: Store;
}

export function defaultTimezone(): string {
  const fromEnv = process.env.TZ;
  return fromEnv && isValidTimezone(fromEnv) ? fromEnv : 'UTC';
}

function todoList(store: Store, userId: string): string {
  const open = store.listTodos(userId);
  if (!open.length) return 'no open todos. `todo <thing>` adds one.';
  const lines = open.map((todo, i) => `${i + 1}. ${todo.text}`);
  return [`*todos* (${open.length})`, ...lines, '', '`done <number>` to tick one off'].join('\n');
}

function noteList(store: Store, userId: string): string {
  const notes = store.listNotes(userId);
  if (!notes.length) return 'no notes yet. `note <thing>` saves one.';
  const shown = notes.slice(-20).map((note, i) => `${i + 1}. ${note.text}`);
  const header = notes.length > 20 ? `newest 20 of ${notes.length} notes` : `*notes* (${notes.length})`;
  return [header, ...shown].join('\n');
}

function reminderList(store: Store, userId: string, timezone: string): string {
  const reminders = store.listReminders(userId);
  if (!reminders.length) return 'nothing queued. `remind me in 20m to <thing>` sets one.';
  const lines = reminders.map((r, i) => `${i + 1}. ${r.text} — ${formatInZone(r.dueAt, timezone)}`);
  return ['*reminders*', ...lines].join('\n');
}

/** Deterministic path: used when there is no hc ai key, or its very first call fails. */
function handleParsed(parsed: Parsed, input: HandleInput): string {
  const { store, userId, timezone } = input;

  switch (parsed.kind) {
    case 'help':
      return HELP;

    case 'todo.add': {
      store.addTodo(userId, parsed.text);
      const count = store.listTodos(userId).length;
      return `added to your todos: *${parsed.text}* (${count} open)`;
    }

    case 'todo.list':
      return todoList(store, userId);

    case 'todo.done': {
      const todo = store.completeTodo(userId, parsed.index);
      if (!todo) return `no todo #${parsed.index}. \`todos\` shows the list.`;
      const left = store.listTodos(userId).length;
      return `done: ~${todo.text}~ · ${left} left`;
    }

    case 'todo.clear': {
      const cleared = store.clearTodos(userId);
      return cleared ? `cleared ${cleared} todo${cleared === 1 ? '' : 's'}.` : 'nothing to clear.';
    }

    case 'note.add':
      store.addNote(userId, parsed.text);
      return `noted: *${parsed.text}*`;

    case 'note.list':
      return noteList(store, userId);

    case 'remind.add': {
      store.addReminder(userId, input.channelId, parsed.text, parsed.dueAt);
      return `:alarm_clock: i'll remind you to *${parsed.text}* on ${formatInZone(parsed.dueAt, timezone)} (${timezone})`;
    }

    case 'remind.list':
      return reminderList(store, userId, timezone);

    case 'timezone': {
      if (!isValidTimezone(parsed.zone)) return "that's not a timezone i recognize. try an IANA name like `America/New_York`.";
      store.setTimezone(userId, parsed.zone);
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

  const agentReply = await runAgent(input);
  if (agentReply) return agentReply;

  return handleParsed(parsed, input);
}
