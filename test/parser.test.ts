import { describe, expect, it } from 'vitest';
import { parseMessage } from '../src/parser';

const NOW = Date.UTC(2026, 11, 4, 18, 0); // Fri 4 Dec 2026, 18:00 UTC

describe('parseMessage', () => {
  it('reads todos', () => {
    expect(parseMessage('todo buy oat milk', NOW, 'UTC')).toEqual({ kind: 'todo.add', text: 'buy oat milk' });
    expect(parseMessage('TODO add ship the thing', NOW, 'UTC')).toEqual({ kind: 'todo.add', text: 'ship the thing' });
    expect(parseMessage('todos', NOW, 'UTC')).toEqual({ kind: 'todo.list' });
    expect(parseMessage('done 2', NOW, 'UTC')).toEqual({ kind: 'todo.done', index: 2 });
    expect(parseMessage('clear todos', NOW, 'UTC')).toEqual({ kind: 'todo.clear' });
  });

  it('reads notes', () => {
    expect(parseMessage('note wifi is on the fridge', NOW, 'UTC')).toEqual({
      kind: 'note.add',
      text: 'wifi is on the fridge',
    });
    expect(parseMessage('notes', NOW, 'UTC')).toEqual({ kind: 'note.list' });
  });

  it('parses relative reminders', () => {
    expect(parseMessage('remind me in 20m to stretch', NOW, 'UTC')).toEqual({
      kind: 'remind.add',
      text: 'stretch',
      dueAt: NOW + 20 * 60_000,
    });
    expect(parseMessage('remind me in 2 hours to eat', NOW, 'UTC')).toEqual({
      kind: 'remind.add',
      text: 'eat',
      dueAt: NOW + 2 * 3_600_000,
    });
  });

  it('parses wall-clock reminders', () => {
    // already past 5pm today, so it rolls to tomorrow
    expect(parseMessage('remind me at 5pm to call mom', NOW, 'UTC')).toEqual({
      kind: 'remind.add',
      text: 'call mom',
      dueAt: Date.UTC(2026, 11, 5, 17, 0),
    });
    expect(parseMessage('remind me tomorrow at 9am to submit the form', NOW, 'UTC')).toEqual({
      kind: 'remind.add',
      text: 'submit the form',
      dueAt: Date.UTC(2026, 11, 5, 9, 0),
    });
    expect(parseMessage('remind me at 17:30 to stand up', NOW, 'UTC')).toEqual({
      kind: 'remind.add',
      text: 'stand up',
      dueAt: Date.UTC(2026, 11, 5, 17, 30),
    });
  });

  it('respects the timezone for wall-clock times', () => {
    const parsed = parseMessage('remind me at 9am to coffee', NOW, 'America/Los_Angeles');
    expect(parsed.kind).toBe('remind.add');
    if (parsed.kind !== 'remind.add') return;
    // 9am in LA on 5 Dec 2026 is 17:00 UTC
    expect(new Date(parsed.dueAt).toISOString()).toBe('2026-12-05T17:00:00.000Z');
  });

  it('does not treat a bare number as a time', () => {
    expect(parseMessage('remind me 2 things to do', NOW, 'UTC')).toEqual({
      kind: 'chat',
      text: 'remind me 2 things to do',
    });
  });

  it('reads timezone changes', () => {
    expect(parseMessage('timezone Europe/Berlin', NOW, 'UTC')).toEqual({ kind: 'timezone', zone: 'Europe/Berlin' });
  });

  it('falls through to chat', () => {
    expect(parseMessage('what should i work on today?', NOW, 'UTC')).toEqual({
      kind: 'chat',
      text: 'what should i work on today?',
    });
  });
});
