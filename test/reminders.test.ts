import { describe, expect, it } from 'vitest';
import { deliverDueReminders } from '../src/reminders';
import { MemoryStore } from '../src/store';

const NOW = Date.UTC(2026, 11, 4, 18, 0);

describe('deliverDueReminders', () => {
  it('posts due reminders once and leaves future ones queued', async () => {
    const store = new MemoryStore();
    await store.addReminder('U1', 'D1', 'stretch', NOW - 1000);
    await store.addReminder('U1', 'D1', 'later', NOW + 60_000);

    const posted: { channelId: string; text: string }[] = [];
    const post = async (channelId: string, text: string) => {
      posted.push({ channelId, text });
      return true;
    };

    expect(await deliverDueReminders(store, post, NOW)).toBe(1);
    expect(posted).toEqual([{ channelId: 'D1', text: ':alarm_clock: reminder: *stretch*' }]);
    expect(await deliverDueReminders(store, post, NOW)).toBe(0);
    expect((await store.listReminders('U1')).map((r) => r.text)).toEqual(['later']);
  });

  it('keeps reminders queued when slack refuses the post', async () => {
    const store = new MemoryStore();
    await store.addReminder('U1', 'D1', 'stretch', NOW - 1000);

    expect(await deliverDueReminders(store, async () => false, NOW)).toBe(0);
    expect(await store.listReminders('U1')).toHaveLength(1);
  });
});
