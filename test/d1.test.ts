import { describe, expect, it } from 'vitest';
import { D1Store } from '../src/d1';
import { createD1 } from './sqlite-d1';

const freshStore = () => new D1Store(createD1());

let store: D1Store;

describe('D1Store', () => {
  it('adds todos and keeps them per user', async () => {
    store = freshStore();
    const first = await store.addTodo('U1', 'first');
    await store.addTodo('U1', 'second');
    await store.addTodo('U2', 'someone else');

    expect(first.id).toBeGreaterThan(0);
    expect((await store.listTodos('U1')).map((t) => t.text)).toEqual(['first', 'second']);
    expect((await store.listTodos('U2')).map((t) => t.text)).toEqual(['someone else']);
  });

  it('completes by the 1-based index the user sees', async () => {
    store = freshStore();
    await store.addTodo('U1', 'first');
    await store.addTodo('U1', 'second');

    const completed = await store.completeTodo('U1', 1);
    expect(completed?.text).toBe('first');
    expect((await store.listTodos('U1')).map((t) => t.text)).toEqual(['second']);
    expect((await store.listTodos('U1', true)).map((t) => t.done)).toEqual([true, false]);
    expect(await store.completeTodo('U1', 9)).toBeNull();
  });

  it('clears open todos and reports how many', async () => {
    store = freshStore();
    await store.addTodo('U1', 'a');
    await store.addTodo('U1', 'b');

    expect(await store.clearTodos('U1')).toBe(2);
    expect(await store.listTodos('U1')).toEqual([]);
    expect(await store.clearTodos('U1')).toBe(0);
  });

  it('stores notes newest last', async () => {
    store = freshStore();
    await store.addNote('U1', 'remember this');
    await store.addNote('U1', 'and this');
    await store.addNote('U2', 'not mine');

    expect((await store.listNotes('U1')).map((n) => n.text)).toEqual(['remember this', 'and this']);
    expect((await store.snapshot('U1')).notes).toEqual(['remember this', 'and this']);
  });

  it('upserts the timezone', async () => {
    store = freshStore();
    expect(await store.getTimezone('U1')).toBeUndefined();
    await store.setTimezone('U1', 'Europe/Berlin');
    await store.setTimezone('U1', 'America/New_York');
    expect(await store.getTimezone('U1')).toBe('America/New_York');
  });

  it('hands back only due, unsent reminders', async () => {
    store = freshStore();
    const now = Date.UTC(2026, 11, 4, 18, 0);
    const early = await store.addReminder('U1', 'D1', 'early', now - 1000);
    await store.addReminder('U1', 'D1', 'later', now + 60_000);

    expect((await store.dueReminders(now)).map((r) => r.text)).toEqual(['early']);
    await store.markReminderSent(early.id);
    expect(await store.dueReminders(now)).toEqual([]);
    expect((await store.listReminders('U1')).map((r) => r.text)).toEqual(['later']);
  });
});
