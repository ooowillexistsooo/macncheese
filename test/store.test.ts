import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/store';

function freshStore(): { dir: string; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), 'macncheese-'));
  return { dir, store: new Store(dir) };
}

describe('Store', () => {
  it('keeps todos per user and completes by visible index', () => {
    const { store } = freshStore();
    store.addTodo('U1', 'first');
    store.addTodo('U1', 'second');
    store.addTodo('U2', 'someone else');

    expect(store.listTodos('U1').map((t) => t.text)).toEqual(['first', 'second']);
    expect(store.listTodos('U2')).toHaveLength(1);

    const completed = store.completeTodo('U1', 1);
    expect(completed?.text).toBe('first');
    expect(store.listTodos('U1').map((t) => t.text)).toEqual(['second']);
    expect(store.completeTodo('U1', 5)).toBeNull();
  });

  it('persists to disk', () => {
    const { dir, store } = freshStore();
    store.addTodo('U1', 'survive a restart');
    store.addNote('U1', 'remember this');
    store.setTimezone('U1', 'Europe/Berlin');

    const reopened = new Store(dir);
    expect(reopened.listTodos('U1').map((t) => t.text)).toEqual(['survive a restart']);
    expect(reopened.listNotes('U1').map((n) => n.text)).toEqual(['remember this']);
    expect(reopened.getTimezone('U1')).toBe('Europe/Berlin');
  });

  it('returns only due, unsent reminders', () => {
    const { store } = freshStore();
    const early = store.addReminder('U1', 'D1', 'early', Date.now() - 1000);
    store.addReminder('U1', 'D1', 'later', Date.now() + 60_000);

    expect(store.dueReminders(Date.now()).map((r) => r.text)).toEqual(['early']);
    store.markReminderSent(early.id);
    expect(store.dueReminders(Date.now())).toEqual([]);
    expect(store.listReminders('U1').map((r) => r.text)).toEqual(['later']);
  });
});
