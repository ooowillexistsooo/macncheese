import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Todo {
  id: number;
  userId: string;
  text: string;
  done: boolean;
  createdAt: number;
}

export interface Note {
  id: number;
  userId: string;
  text: string;
  createdAt: number;
}

export interface Reminder {
  id: number;
  userId: string;
  channelId: string;
  text: string;
  dueAt: number;
  sent: boolean;
}

interface Data {
  todos: Todo[];
  notes: Note[];
  reminders: Reminder[];
  prefs: Record<string, { tz?: string }>;
  seq: number;
}

/** Small JSON-file store. One process owns the file, writes are atomic. */
export class Store {
  private readonly file: string;
  private data: Data;

  constructor(dir: string) {
    this.file = join(dir, 'store.json');
    mkdirSync(dirname(this.file), { recursive: true });

    const saved: Partial<Data> = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Data>)
      : {};

    this.data = {
      todos: saved.todos ?? [],
      notes: saved.notes ?? [],
      reminders: saved.reminders ?? [],
      prefs: saved.prefs ?? {},
      seq: saved.seq ?? 1,
    };
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }

  private nextId(): number {
    const id = this.data.seq;
    this.data.seq = id + 1;
    return id;
  }

  // --- prefs -------------------------------------------------------------

  getTimezone(userId: string): string | undefined {
    return this.data.prefs[userId]?.tz;
  }

  setTimezone(userId: string, tz: string): void {
    this.data.prefs[userId] = { ...this.data.prefs[userId], tz };
    this.save();
  }

  // --- todos -------------------------------------------------------------

  addTodo(userId: string, text: string): Todo {
    const todo: Todo = { id: this.nextId(), userId, text, done: false, createdAt: Date.now() };
    this.data.todos.push(todo);
    this.save();
    return todo;
  }

  listTodos(userId: string, includeDone = false): Todo[] {
    return this.data.todos.filter((t) => t.userId === userId && (includeDone || !t.done));
  }

  /** Complete the nth open todo for this user, 1-based, matching what they see. */
  completeTodo(userId: string, index: number): Todo | null {
    const open = this.listTodos(userId);
    const todo = open[index - 1];
    if (!todo) return null;
    todo.done = true;
    this.save();
    return todo;
  }

  clearTodos(userId: string): number {
    const open = this.listTodos(userId);
    for (const todo of open) todo.done = true;
    if (open.length) this.save();
    return open.length;
  }

  // --- notes -------------------------------------------------------------

  addNote(userId: string, text: string): Note {
    const note: Note = { id: this.nextId(), userId, text, createdAt: Date.now() };
    this.data.notes.push(note);
    this.save();
    return note;
  }

  listNotes(userId: string): Note[] {
    return this.data.notes.filter((n) => n.userId === userId);
  }

  // --- reminders ---------------------------------------------------------

  addReminder(userId: string, channelId: string, text: string, dueAt: number): Reminder {
    const reminder: Reminder = { id: this.nextId(), userId, channelId, text, dueAt, sent: false };
    this.data.reminders.push(reminder);
    this.save();
    return reminder;
  }

  listReminders(userId: string): Reminder[] {
    return this.data.reminders.filter((r) => r.userId === userId && !r.sent).sort((a, b) => a.dueAt - b.dueAt);
  }

  dueReminders(now: number): Reminder[] {
    return this.data.reminders.filter((r) => !r.sent && r.dueAt <= now);
  }

  markReminderSent(id: number): void {
    const reminder = this.data.reminders.find((r) => r.id === id);
    if (!reminder) return;
    reminder.sent = true;
    this.save();
  }

  // --- context for the AI fallback ---------------------------------------

  snapshot(userId: string): { todos: string[]; notes: string[] } {
    return {
      todos: this.listTodos(userId).map((t) => t.text),
      notes: this.listNotes(userId).map((n) => n.text),
    };
  }
}
