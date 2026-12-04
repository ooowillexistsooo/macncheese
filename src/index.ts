import 'dotenv/config';
import { App } from '@slack/bolt';
import { handleMessage } from './commands';
import { startReminderLoop } from './reminders';
import { Store } from './store';
import { isValidTimezone } from './time';

const botToken = process.env.SLACK_BOT_TOKEN;
const appToken = process.env.SLACK_APP_TOKEN;

if (!botToken || !appToken) {
  console.error(
    [
      'missing slack credentials.',
      'set SLACK_BOT_TOKEN (xoxb-...) and SLACK_APP_TOKEN (xapp-...) in .env',
      'see README.md for the two minute setup.',
    ].join('\n'),
  );
  process.exit(1);
}

const store = new Store(process.env.DATA_DIR || './data');
const app = new App({ token: botToken, appToken, socketMode: true });

const FALLBACK_TZ = isValidTimezone(process.env.TZ || '') ? (process.env.TZ as string) : 'UTC';

/** Prefer a timezone the user set, then their Slack profile, then the env default. */
async function timezoneFor(userId: string): Promise<string> {
  const saved = store.getTimezone(userId);
  if (saved) return saved;

  try {
    const info = await app.client.users.info({ user: userId });
    const tz = info.user?.tz;
    if (tz && isValidTimezone(tz)) {
      store.setTimezone(userId, tz);
      return tz;
    }
  } catch (err) {
    console.warn('[tz] could not read profile timezone:', err);
  }

  return FALLBACK_TZ;
}

async function respond(text: string, userId: string, channelId: string, threadTs?: string): Promise<void> {
  const timezone = await timezoneFor(userId);

  let reply: string;
  try {
    reply = await handleMessage({ text, userId, channelId, timezone, store });
  } catch (err) {
    console.error('[handle] failed:', err);
    reply = 'something broke on my side, try that again?';
  }

  await app.client.chat.postMessage({
    channel: channelId,
    text: reply,
    thread_ts: threadTs,
    unfurl_links: false,
    unfurl_media: false,
  });
}

// direct messages
app.message(async ({ message }) => {
  const incoming = message as {
    text?: string;
    user?: string;
    channel: string;
    channel_type?: string;
    thread_ts?: string;
    ts: string;
    subtype?: string;
    bot_id?: string;
  };

  if (incoming.channel_type !== 'im' || incoming.bot_id || incoming.subtype) return;
  if (!incoming.text || !incoming.user) return;

  await respond(incoming.text.trim(), incoming.user, incoming.channel);
});

// @mentions in channels
app.event('app_mention', async ({ event }) => {
  if (!event.user || !event.text) return;
  const text = event.text.replace(/<@[A-Z0-9]+>/g, ' ').trim();
  if (!text) return;
  await respond(text, event.user, event.channel, event.thread_ts ?? event.ts);
});

app.error(async (error) => {
  console.error('[bolt]', error);
});

const stopReminders = startReminderLoop(store, app.client);

async function shutdown(signal: string): Promise<void> {
  console.log(`\n${signal} received, shutting down.`);
  stopReminders();
  await app.stop().catch(() => undefined);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

(async () => {
  await app.start();
  console.log('macncheese is running. dm it or @mention it in a channel.');
})();
