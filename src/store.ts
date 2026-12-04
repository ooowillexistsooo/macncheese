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

/**
 * Everything the bot needs to remember. Both the D1 store (production) and the
 * in-memory store (tests) implement this, so commands and the agent never know
 * which one they are talking to.
 */
export interface Store {
  getTimezone(userId: string): Promise<string | undefined>;
  setTimezone(userId: string, timezone: string): Promise<void>;

  addTodo(userId: string, text: string): Promise<Todo>;
  /** Open todos by default, oldest first. */
  listTodos(userId: string, includeDone?: boolean): Promise<Todo[]>;
  /** `index` is 1-based over the open todos, the way the user sees them. */
  completeTodo(userId: string, index: number): Promise<Todo | null>;
  clearTodos(userId: string): Promise<number>;

  addNote(userId: string, text: string): Promise<Note>;
  /** Oldest first. */
  listNotes(userId: string): Promise<Note[]>;

  addReminder(userId: string, channelId: string, text: string, dueAt: number): Promise<Reminder>;
  listReminders(userId: string): Promise<Reminder[]>;
  dueReminders(now: number): Promise<Reminder[]>;
  markReminderSent(id: number): Promise<void>;

  snapshot(userId: string): Promise<{ todos: string[]; notes: string[] }>;
}

/** In-memory implementation for tests and local experiments. */
export class MemoryStore implements Store {
  private todos: Todo[] = [];
  private notes: Note[] = [];
  private reminders: Reminder[] = [];
  private prefs = new Map<string, string>();
  private seq = 1;

  async getTimezone(userId: string): Promise<string | undefined> {
    return this.prefs.get(userId);
  }

  async setTimezone(userId: string, timezone: string): Promise<void> {
    this.prefs.set(userId, timezone);
  }

  async addTodo(userId: string, text: string): Promise<Todo> {
    const todo: Todo = { id: this.seq++, userId, text, done: false, createdAt: Date.now() };
    this.todos.push(todo);
    return todo;
  }

  async listTodos(userId: string, includeDone = false): Promise<Todo[]> {
    return this.todos.filter((todo) => todo.userId === userId && (includeDone || !todo.done));
  }

  async completeTodo(userId: string, index: number): Promise<Todo | null> {
    const open = this.todos.filter((todo) => todo.userId === userId && !todo.done);
    const todo = open[index - 1];
    if (!todo) return null;
    todo.done = true;
    return todo;
  }

  async clearTodos(userId: string): Promise<number> {
    const open = this.todos.filter((todo) => todo.userId === userId && !todo.done);
    for (const todo of open) todo.done = true;
    return open.length;
  }

  async addNote(userId: string, text: string): Promise<Note> {
    const note: Note = { id: this.seq++, userId, text, createdAt: Date.now() };
    this.notes.push(note);
    return note;
  }

  async listNotes(userId: string): Promise<Note[]> {
    return this.notes.filter((note) => note.userId === userId);
  }

  async addReminder(userId: string, channelId: string, text: string, dueAt: number): Promise<Reminder> {
    const reminder: Reminder = { id: this.seq++, userId, channelId, text, dueAt, sent: false };
    this.reminders.push(reminder);
    return reminder;
  }

  async listReminders(userId: string): Promise<Reminder[]> {
    return this.reminders
      .filter((reminder) => reminder.userId === userId && !reminder.sent)
      .sort((a, b) => a.dueAt - b.dueAt);
  }

  async dueReminders(now: number): Promise<Reminder[]> {
    return this.reminders
      .filter((reminder) => !reminder.sent && reminder.dueAt <= now)
      .sort((a, b) => a.dueAt - b.dueAt);
  }

  async markReminderSent(id: number): Promise<void> {
    const reminder = this.reminders.find((r) => r.id === id);
    if (reminder) reminder.sent = true;
  }

  async snapshot(userId: string): Promise<{ todos: string[]; notes: string[] }> {
    return {
      todos: (await this.listTodos(userId)).map((todo) => todo.text),
      notes: (await this.listNotes(userId)).slice(-20).map((note) => note.text),
    };
  }
}
