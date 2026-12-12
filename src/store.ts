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

/** A durable fact the bot keeps about someone, so it isn't amnesiac between DMs. */
export interface Memory {
  id: number;
  userId: string;
  text: string;
  createdAt: number;
}

/** A poll message. Votes are number reactions on that one message, so no vote rows. */
export interface Poll {
  id: number;
  userId: string;
  channelId: string;
  messageTs: string;
  question: string;
  options: string[];
  closed: boolean;
  createdAt: number;
}

/** What a new poll needs. The message timestamp comes back from Slack, not the user. */
export interface NewPoll {
  userId: string;
  channelId: string;
  messageTs: string;
  question: string;
  options: string[];
}

/** How many facts go into the prompt. The rest stay in storage. */
export const MEMORY_LIMIT = 30;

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

  /** Saves a fact, returning the existing one if it is already known word for word. */
  addMemory(userId: string, text: string): Promise<Memory>;
  /** Newest first, so the freshest facts survive the prompt budget. */
  listMemories(userId: string, limit?: number): Promise<Memory[]>;
  /** `index` is 1-based over `listMemories`, the way the user sees them. */
  forgetMemory(userId: string, index: number): Promise<Memory | null>;
  clearMemories(userId: string): Promise<number>;

  addPoll(poll: NewPoll): Promise<Poll>;
  /** Newest first. */
  listPolls(userId: string, includeClosed?: boolean): Promise<Poll[]>;
  /** Newest still-open poll in a channel: the one `end poll` closes. */
  latestOpenPoll(channelId: string): Promise<Poll | null>;
  closePoll(id: number): Promise<void>;

  snapshot(userId: string): Promise<{ todos: string[]; notes: string[]; memories: string[] }>;
}

/** In-memory implementation for tests and local experiments. */
export class MemoryStore implements Store {
  private todos: Todo[] = [];
  private notes: Note[] = [];
  private reminders: Reminder[] = [];
  private memories: Memory[] = [];
  private polls: Poll[] = [];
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

  async snapshot(userId: string): Promise<{ todos: string[]; notes: string[]; memories: string[] }> {
    return {
      todos: (await this.listTodos(userId)).map((todo) => todo.text),
      notes: (await this.listNotes(userId)).slice(-20).map((note) => note.text),
      memories: (await this.listMemories(userId, MEMORY_LIMIT)).map((memory) => memory.text),
    };
  }

  async addMemory(userId: string, text: string): Promise<Memory> {
    const existing = this.memories.find(
      (memory) => memory.userId === userId && memory.text.toLowerCase() === text.toLowerCase(),
    );
    if (existing) return existing;
    const memory: Memory = { id: this.seq++, userId, text, createdAt: Date.now() };
    this.memories.push(memory);
    return memory;
  }

  async listMemories(userId: string, limit = MEMORY_LIMIT): Promise<Memory[]> {
    return this.memories
      .filter((memory) => memory.userId === userId)
      .slice(-limit)
      .reverse();
  }

  async forgetMemory(userId: string, index: number): Promise<Memory | null> {
    const visible = await this.listMemories(userId);
    const target = visible[index - 1];
    if (!target) return null;
    this.memories = this.memories.filter((memory) => memory.id !== target.id);
    return target;
  }

  async clearMemories(userId: string): Promise<number> {
    const mine = this.memories.filter((memory) => memory.userId === userId);
    this.memories = this.memories.filter((memory) => memory.userId !== userId);
    return mine.length;
  }

  async addPoll(input: NewPoll): Promise<Poll> {
    const poll: Poll = { id: this.seq++, closed: false, createdAt: Date.now(), ...input };
    this.polls.push(poll);
    return poll;
  }

  async listPolls(userId: string, includeClosed = false): Promise<Poll[]> {
    return this.polls
      .filter((poll) => poll.userId === userId && (includeClosed || !poll.closed))
      .sort((a, b) => b.id - a.id);
  }

  async latestOpenPoll(channelId: string): Promise<Poll | null> {
    const open = this.polls.filter((poll) => poll.channelId === channelId && !poll.closed);
    return open[open.length - 1] ?? null;
  }

  async closePoll(id: number): Promise<void> {
    const poll = this.polls.find((candidate) => candidate.id === id);
    if (poll) poll.closed = true;
  }
}
