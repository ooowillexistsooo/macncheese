import type { WebClient } from '@slack/web-api';
import type { Store } from './store';

/**
 * Poll for due reminders and post them to the channel they were set in.
 * Returns a stop function.
 */
export function startReminderLoop(store: Store, client: WebClient, intervalMs = 30_000): () => void {
  let busy = false;

  const tick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      for (const reminder of store.dueReminders(Date.now())) {
        try {
          await client.chat.postMessage({
            channel: reminder.channelId,
            text: `:alarm_clock: reminder: *${reminder.text}*`,
          });
          store.markReminderSent(reminder.id);
        } catch (err) {
          console.error(`[reminders] could not deliver ${reminder.id}:`, err);
        }
      }
    } finally {
      busy = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
