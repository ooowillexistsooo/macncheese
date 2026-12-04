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

  it('keeps memories newest first, dedupes, and forgets by visible index', async () => {
    const store = freshStore();
    await store.addMemory('U1', 'prefers morning reminders');
    await store.addMemory('U1', 'essay is for history class');
    await store.addMemory('U2', 'someone else\'s fact');

    expect((await store.listMemories('U1')).map((m) => m.text)).toEqual([
      'essay is for history class',
      'prefers morning reminders',
    ]);

    const duplicate = await store.addMemory('U1', 'Prefers Morning Reminders');
    expect(duplicate.text).toBe('prefers morning reminders');
    expect(await store.listMemories('U1')).toHaveLength(2);

    const forgotten = await store.forgetMemory('U1', 1);
    expect(forgotten?.text).toBe('essay is for history class');
    expect((await store.listMemories('U1')).map((m) => m.text)).toEqual(['prefers morning reminders']);
    expect(await store.forgetMemory('U1', 9)).toBeNull();

    expect(await store.clearMemories('U1')).toBe(1);
    expect(await store.listMemories('U1')).toEqual([]);
    expect(await store.listMemories('U2')).toHaveLength(1);
  });

  it('caps memory in the prompt snapshot', async () => {
    const store = freshStore();
    for (let i = 1; i <= 40; i++) await store.addMemory('U1', `fact ${i}`);
    const snapshot = await store.snapshot('U1');
    expect(snapshot.memories).toHaveLength(30);
    expect(snapshot.memories[0]).toBe('fact 40');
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
