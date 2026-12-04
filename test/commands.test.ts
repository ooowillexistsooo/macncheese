import { beforeEach, describe, expect, it } from 'vitest';
import { handleMessage } from '../src/commands';
import { MemoryStore } from '../src/store';
import type { Store } from '../src/store';

let store: Store;
const base = { userId: 'U1', channelId: 'D1', timezone: 'UTC' };

beforeEach(() => {
  store = new MemoryStore();
});

// No `ai` config, so the agent returns null and the command grammar runs.
describe('handleMessage', () => {
  it('adds, lists and completes todos', async () => {
    expect(await handleMessage({ ...base, text: 'todo ship the bot', store })).toContain('ship the bot');
    expect(await handleMessage({ ...base, text: 'todo write the readme', store })).toContain('2 open');

    const list = await handleMessage({ ...base, text: 'todos', store });
    expect(list).toContain('1. ship the bot');
    expect(list).toContain('2. write the readme');

    expect(await handleMessage({ ...base, text: 'done 1', store })).toContain('1 left');
  });

  it('saves notes', async () => {
    await handleMessage({ ...base, text: 'note the spare key is with sam', store });
    expect(await handleMessage({ ...base, text: 'notes', store })).toContain('the spare key is with sam');
  });

  it('confirms reminders with the local time', async () => {
    const reply = await handleMessage({ ...base, text: 'remind me in 20m to stretch', store });
    expect(reply).toContain('stretch');
    expect(reply).toContain('(UTC)');
    expect(await store.listReminders('U1')).toHaveLength(1);
  });

  it('remembers, lists and forgets facts', async () => {
    await handleMessage({ ...base, text: 'remember my essay is due friday', store });
    await handleMessage({ ...base, text: 'remember i like oat milk', store });

    const listed = await handleMessage({ ...base, text: 'memories', store });
    expect(listed).toContain('my essay is due friday');
    expect(listed).toContain('i like oat milk');

    expect(await handleMessage({ ...base, text: 'forget 1', store })).toContain('i like oat milk');
    expect(await handleMessage({ ...base, text: 'memories', store })).not.toContain('i like oat milk');

    await handleMessage({ ...base, text: 'clear memories', store });
    expect(await store.listMemories('U1')).toEqual([]);
  });

  it('rejects a bad timezone', async () => {
    expect(await handleMessage({ ...base, text: 'timezone Mars/Olympus', store })).toContain('not a timezone');
    expect(await handleMessage({ ...base, text: 'timezone Europe/Berlin', store })).toContain('Europe/Berlin');
  });

  it('falls back to help text for unknown input without an ai key', async () => {
    const reply = await handleMessage({ ...base, text: 'what is the meaning of life', store });
    expect(reply).toContain('not a command i know');
  });
});
