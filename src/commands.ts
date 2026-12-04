import { maybeAnswer } from './ai';
import { parseMessage } from './parser';
import type { Store } from './store';
import { formatInZone, isValidTimezone } from './time';

export const HELP = [
  '*macncheese* — your pocket helper. dm me or @mention me.',
  '',
  '*todos*',
  '`todo buy oat milk` · `todos` · `done 2` · `clear todos`',
  '',
  '*notes*',
  '`note wifi password is on the fridge` · `notes`',
  '',
  '*reminders*',
  '`remind me in 20m to stretch`',
  '`remind me at 5pm to call mom`',
  '`remind me tomorrow at 9am to submit the form`',
  '`reminders` to see what is queued',
  '',
  '*misc*',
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
  const lines = notes.slice(-20).map((note, i) => `${i + 1}. ${note.text}`);
  const prefix = notes.length > 20 ? [`newest 20 of ${notes.length} notes`, ...lines] : [`*notes* (${notes.length})`, ...lines];
  return prefix.join('\n');
}

function reminderList(store: Store, userId: string, timezone: string): string {
  const reminders = store.listReminders(userId);
  if (!reminders.length) return 'nothing queued. `remind me in 20m to <thing>` sets one.';
  const lines = reminders.map((r, i) => `${i + 1}. ${r.text} — ${formatInZone(r.dueAt, timezone)}`);
  return ['*reminders*', ...lines].join('\n');
}

export async function handleMessage(input: HandleInput): Promise<string> {
  const { text, userId, timezone, store } = input;
  const parsed = parseMessage(text, Date.now(), timezone);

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
      if (!isValidTimezone(parsed.zone)) return `that's not a timezone i recognize. try an IANA name like \`America/New_York\`.`;
      store.setTimezone(userId, parsed.zone);
      return `timezone set to *${parsed.zone}*.`;
    }

    case 'chat': {
      const context = store.snapshot(userId);
      const answer = await maybeAnswer(text, context);
      if (answer) return answer;
      return [
        "that's not a command i know, and no ai key is configured.",
        'try `help` for what i can do, or `todo <thing>` to start.',
      ].join('\n');
    }
  }
}
