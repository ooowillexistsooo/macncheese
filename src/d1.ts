import { MEMORY_LIMIT } from './store';
import type { Memory, NewPoll, Note, Poll, Reminder, Store, Todo } from './store';

/** The slice of the D1 API this store needs. Keeps the package dependency-free. */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface D1Like {
  prepare(sql: string): D1Statement;
}

interface TodoRow {
  id: number;
  user_id: string;
  text: string;
  done: number;
  created_at: number;
}

interface NoteRow {
  id: number;
  user_id: string;
  text: string;
  created_at: number;
}

interface MemoryRow {
  id: number;
  user_id: string;
  text: string;
  created_at: number;
}

interface ReminderRow {
  id: number;
  user_id: string;
  channel_id: string;
  text: string;
  due_at: number;
  sent: number;
}

interface PollRow {
  id: number;
  user_id: string;
  channel_id: string;
  message_ts: string;
  question: string;
  options: string;
  closed: number;
  created_at: number;
}

/** Options are stored as a JSON array, so a poll is still one row. */
function parseOptions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((option): option is string => typeof option === 'string') : [];
  } catch {
    return [];
  }
}

const toTodo = (row: TodoRow): Todo => ({
  id: row.id,
  userId: row.user_id,
  text: row.text,
  done: row.done !== 0,
  createdAt: row.created_at,
});

const toNote = (row: NoteRow): Note => ({
  id: row.id,
  userId: row.user_id,
  text: row.text,
  createdAt: row.created_at,
});

const toMemory = (row: MemoryRow): Memory => ({
  id: row.id,
  userId: row.user_id,
  text: row.text,
  createdAt: row.created_at,
});

const toReminder = (row: ReminderRow): Reminder => ({
  id: row.id,
  userId: row.user_id,
  channelId: row.channel_id,
  text: row.text,
  dueAt: row.due_at,
  sent: row.sent !== 0,
});

const toPoll = (row: PollRow): Poll => ({
  id: row.id,
  userId: row.user_id,
  channelId: row.channel_id,
  messageTs: row.message_ts,
  question: row.question,
  options: parseOptions(row.options),
  closed: row.closed !== 0,
  createdAt: row.created_at,
});

/** D1-backed store. Schema lives in schema.sql. */
export class D1Store implements Store {
  constructor(private readonly db: D1Like) {}

  async getTimezone(userId: string): Promise<string | undefined> {
    const row = await this.db.prepare('select tz from prefs where user_id = ?').bind(userId).first<{ tz: string }>();
    return row?.tz ?? undefined;
  }

  async setTimezone(userId: string, timezone: string): Promise<void> {
    await this.db
      .prepare(
        'insert into prefs (user_id, tz) values (?, ?) on conflict(user_id) do update set tz = excluded.tz',
      )
      .bind(userId, timezone)
      .run();
  }

  async addTodo(userId: string, text: string): Promise<Todo> {
    const createdAt = Date.now();
    const { results } = await this.db
      .prepare('insert into todos (user_id, text, done, created_at) values (?, ?, 0, ?) returning *')
      .bind(userId, text, createdAt)
      .all<TodoRow>();
    const row = results?.[0];
    return row ? toTodo(row) : { id: 0, userId, text, done: false, createdAt };
  }

  async listTodos(userId: string, includeDone = false): Promise<Todo[]> {
    const sql = includeDone
      ? 'select * from todos where user_id = ? order by id'
      : 'select * from todos where user_id = ? and done = 0 order by id';
    const { results } = await this.db.prepare(sql).bind(userId).all<TodoRow>();
    return (results ?? []).map(toTodo);
  }

  async completeTodo(userId: string, index: number): Promise<Todo | null> {
    const open = await this.listTodos(userId);
    const todo = open[index - 1];
    if (!todo) return null;
    await this.db.prepare('update todos set done = 1 where id = ?').bind(todo.id).run();
    return { ...todo, done: true };
  }

  async clearTodos(userId: string): Promise<number> {
    const row = await this.db
      .prepare('select count(*) as n from todos where user_id = ? and done = 0')
      .bind(userId)
      .first<{ n: number }>();
    await this.db.prepare('update todos set done = 1 where user_id = ? and done = 0').bind(userId).run();
    return row?.n ?? 0;
  }

  async addNote(userId: string, text: string): Promise<Note> {
    const createdAt = Date.now();
    const { results } = await this.db
      .prepare('insert into notes (user_id, text, created_at) values (?, ?, ?) returning *')
      .bind(userId, text, createdAt)
      .all<NoteRow>();
    const row = results?.[0];
    return row ? toNote(row) : { id: 0, userId, text, createdAt };
  }

  async listNotes(userId: string): Promise<Note[]> {
    const { results } = await this.db
      .prepare('select * from notes where user_id = ? order by id')
      .bind(userId)
      .all<NoteRow>();
    return (results ?? []).map(toNote);
  }

  async addReminder(userId: string, channelId: string, text: string, dueAt: number): Promise<Reminder> {
    const { results } = await this.db
      .prepare(
        'insert into reminders (user_id, channel_id, text, due_at, sent) values (?, ?, ?, ?, 0) returning *',
      )
      .bind(userId, channelId, text, dueAt)
      .all<ReminderRow>();
    const row = results?.[0];
    return row ? toReminder(row) : { id: 0, userId, channelId, text, dueAt, sent: false };
  }

  async listReminders(userId: string): Promise<Reminder[]> {
    const { results } = await this.db
      .prepare('select * from reminders where user_id = ? and sent = 0 order by due_at, id')
      .bind(userId)
      .all<ReminderRow>();
    return (results ?? []).map(toReminder);
  }

  async dueReminders(now: number): Promise<Reminder[]> {
    const { results } = await this.db
      .prepare('select * from reminders where sent = 0 and due_at <= ? order by due_at, id')
      .bind(now)
      .all<ReminderRow>();
    return (results ?? []).map(toReminder);
  }

  async markReminderSent(id: number): Promise<void> {
    await this.db.prepare('update reminders set sent = 1 where id = ?').bind(id).run();
  }

  async snapshot(userId: string): Promise<{ todos: string[]; notes: string[]; memories: string[] }> {
    return {
      todos: (await this.listTodos(userId)).map((todo) => todo.text),
      notes: (await this.listNotes(userId)).slice(-20).map((note) => note.text),
      memories: (await this.listMemories(userId, MEMORY_LIMIT)).map((memory) => memory.text),
    };
  }

  async addMemory(userId: string, text: string): Promise<Memory> {
    const existing = await this.db
      .prepare('select * from memories where user_id = ? and lower(text) = lower(?) limit 1')
      .bind(userId, text)
      .first<MemoryRow>();
    if (existing) return toMemory(existing);

    const createdAt = Date.now();
    const { results } = await this.db
      .prepare('insert into memories (user_id, text, created_at) values (?, ?, ?) returning *')
      .bind(userId, text, createdAt)
      .all<MemoryRow>();
    const row = results?.[0];
    return row ? toMemory(row) : { id: 0, userId, text, createdAt };
  }

  async listMemories(userId: string, limit = MEMORY_LIMIT): Promise<Memory[]> {
    const { results } = await this.db
      .prepare('select * from memories where user_id = ? order by id desc limit ?')
      .bind(userId, limit)
      .all<MemoryRow>();
    return (results ?? []).map(toMemory);
  }

  async forgetMemory(userId: string, index: number): Promise<Memory | null> {
    const visible = await this.listMemories(userId);
    const target = visible[index - 1];
    if (!target) return null;
    await this.db.prepare('delete from memories where id = ?').bind(target.id).run();
    return target;
  }

  async clearMemories(userId: string): Promise<number> {
    const row = await this.db
      .prepare('select count(*) as n from memories where user_id = ?')
      .bind(userId)
      .first<{ n: number }>();
    await this.db.prepare('delete from memories where user_id = ?').bind(userId).run();
    return row?.n ?? 0;
  }

  async addPoll(input: NewPoll): Promise<Poll> {
    const createdAt = Date.now();
    const { results } = await this.db
      .prepare(
        'insert into polls (user_id, channel_id, message_ts, question, options, closed, created_at) values (?, ?, ?, ?, ?, 0, ?) returning *',
      )
      .bind(
        input.userId,
        input.channelId,
        input.messageTs,
        input.question,
        JSON.stringify(input.options),
        createdAt,
      )
      .all<PollRow>();
    const row = results?.[0];
    return row ? toPoll(row) : { id: 0, closed: false, createdAt, ...input };
  }

  async listPolls(userId: string, includeClosed = false): Promise<Poll[]> {
    const sql = includeClosed
      ? 'select * from polls where user_id = ? order by id desc'
      : 'select * from polls where user_id = ? and closed = 0 order by id desc';
    const { results } = await this.db.prepare(sql).bind(userId).all<PollRow>();
    return (results ?? []).map(toPoll);
  }

  async latestOpenPoll(channelId: string): Promise<Poll | null> {
    const row = await this.db
      .prepare('select * from polls where channel_id = ? and closed = 0 order by id desc limit 1')
      .bind(channelId)
      .first<PollRow>();
    return row ? toPoll(row) : null;
  }

  async closePoll(id: number): Promise<void> {
    await this.db.prepare('update polls set closed = 1 where id = ?').bind(id).run();
  }
}
