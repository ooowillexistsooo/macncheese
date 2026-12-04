import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { handleMessage } from '../src/commands';
import { Store } from '../src/store';

let store: Store;
const base = { userId: 'U1', channelId: 'D1', timezone: 'UTC' };

beforeAll(() => {
  store = new Store(mkdtempSync(join(tmpdir(), 'macncheese-cmd-')));
  delete process.env.ANTHROPIC_API_KEY;
});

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
    expect(store.listReminders('U1')).toHaveLength(1);
  });

  it('rejects a bad timezone', async () => {
    expect(await handleMessage({ ...base, text: 'timezone Mars/Olympus', store })).toContain("not a timezone");
    expect(await handleMessage({ ...base, text: 'timezone Europe/Berlin', store })).toContain('Europe/Berlin');
  });

  it('falls back to help text for unknown input without an ai key', async () => {
    const reply = await handleMessage({ ...base, text: 'what is the meaning of life', store });
    expect(reply).toContain('not a command i know');
  });
});
