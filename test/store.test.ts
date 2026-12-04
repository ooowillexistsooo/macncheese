import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/store';
import type { Store } from '../src/store';

function freshStore(): Store {
  return new MemoryStore();
}

describe('MemoryStore', () => {
  it('keeps todos per user and completes by visible index', async () => {
    const store = freshStore();
    await store.addTodo('U1', 'first');
    await store.addTodo('U1', 'second');
    await store.addTodo('U2', 'someone else');

    expect((await store.listTodos('U1')).map((t) => t.text)).toEqual(['first', 'second']);
    expect(await store.listTodos('U2')).toHaveLength(1);

    const completed = await store.completeTodo('U1', 1);
    expect(completed?.text).toBe('first');
    expect((await store.listTodos('U1')).map((t) => t.text)).toEqual(['second']);
    expect(await store.completeTodo('U1', 5)).toBeNull();
  });

  it('returns only due, unsent reminders', async () => {
    const store = freshStore();
    const early = await store.addReminder('U1', 'D1', 'early', Date.now() - 1000);
    await store.addReminder('U1', 'D1', 'later', Date.now() + 60_000);

    expect((await store.dueReminders(Date.now())).map((r) => r.text)).toEqual(['early']);
    await store.markReminderSent(early.id);
    expect(await store.dueReminders(Date.now())).toEqual([]);
    expect((await store.listReminders('U1')).map((r) => r.text)).toEqual(['later']);
  });
});
