import type { Store } from './store';

/** Posts one message. Returns false when Slack refused it. */
export type ReminderPoster = (channelId: string, text: string) => Promise<boolean>;

/**
 * Send every reminder that is due and mark the delivered ones. Called from the
 * Worker's `scheduled` handler, so it runs once a minute instead of every 30s.
 */
export async function deliverDueReminders(
  store: Store,
  post: ReminderPoster,
  now = Date.now(),
): Promise<number> {
  const due = await store.dueReminders(now);
  let delivered = 0;

  for (const reminder of due) {
    try {
      const ok = await post(reminder.channelId, `:alarm_clock: reminder: *${reminder.text}*`);
      if (!ok) {
        console.warn(`[reminders] slack refused reminder ${reminder.id}, retrying next tick`);
        continue;
      }
      await store.markReminderSent(reminder.id);
      delivered += 1;
    } catch (err) {
      console.error(`[reminders] reminder ${reminder.id} failed`, err);
    }
  }

  return delivered;
}
