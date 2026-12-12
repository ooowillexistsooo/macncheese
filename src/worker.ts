import { handleMessage } from './commands';
import type { HandleInput } from './commands';
import { D1Store } from './d1';
import type { D1Like } from './d1';
import type { PollSlack } from './polls';
import { deliverDueReminders } from './reminders';
import { toIncomingMessage, verifySlackSignature } from './slack';
import type { IncomingMessage, SlackEventPayload } from './slack';
import { isValidTimezone } from './time';

export interface Env {
  DB: D1Like;
  SLACK_BOT_TOKEN: string;
  SLACK_SIGNING_SECRET: string;
  HCAI_API_KEY?: string;
  HCAI_MODEL?: string;
  HCAI_BASE_URL?: string;
  /** Timezone for people whose Slack profile has none. */
  FALLBACK_TZ?: string;
}

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

const SLACK_API = 'https://slack.com/api';
const BROKE_REPLY = 'something broke on my side, try that again?';

async function callSlack(
  env: Env,
  method: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${SLACK_API}/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    console.error(`[slack] ${method} http ${response.status}`);
    return { ok: false };
  }

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (data.ok !== true) console.error(`[slack] ${method} failed: ${String(data.error ?? 'unknown')}`);
  return data;
}

/** Returns the message timestamp, or null when Slack refused. */
async function postMessage(
  env: Env,
  channel: string,
  text: string,
  threadTs?: string,
): Promise<string | null> {
  const data = await callSlack(env, 'chat.postMessage', {
    channel,
    text,
    unfurl_links: false,
    unfurl_media: false,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  });
  return data.ok === true ? String(data.ts) : null;
}

async function updateMessage(env: Env, channel: string, ts: string, text: string): Promise<void> {
  await callSlack(env, 'chat.update', { channel, ts, text });
}

/** `already_reacted` still means the vote option is tappable. */
async function addReaction(env: Env, channel: string, ts: string, emoji: string): Promise<boolean> {
  const data = await callSlack(env, 'reactions.add', { channel, timestamp: ts, name: emoji });
  return data.ok === true || data.error === 'already_reacted';
}

/** emoji name -> user ids, for one message. */
async function reactionsFor(env: Env, channel: string, ts: string): Promise<Record<string, string[]>> {
  const data = await callSlack(env, 'reactions.get', { channel, timestamp: ts, full: true });
  const message = data.message as { reactions?: { name?: string; users?: string[] }[] } | undefined;
  const votes: Record<string, string[]> = {};
  for (const reaction of message?.reactions ?? []) {
    if (reaction.name) votes[reaction.name] = reaction.users ?? [];
  }
  return votes;
}

let botUser: Promise<string | null> | null = null;

/** Cached for the isolate's life; the bot's own id never changes. */
function botUserId(env: Env): Promise<string | null> {
  if (!botUser) {
    botUser = callSlack(env, 'auth.test', {}).then((data) =>
      data.ok === true && typeof data.user_id === 'string' ? data.user_id : null,
    );
  }
  return botUser;
}

function slackPoll(env: Env): PollSlack {
  return {
    post: (channelId, text, threadTs) => postMessage(env, channelId, text, threadTs),
    update: (channelId, ts, text) => updateMessage(env, channelId, ts, text),
    react: (channelId, ts, emoji) => addReaction(env, channelId, ts, emoji),
    votes: (channelId, ts) => reactionsFor(env, channelId, ts),
    botUserId: () => botUserId(env),
  };
}

async function profileTimezone(env: Env, userId: string): Promise<string | null> {
  const data = await callSlack(env, 'users.info', { user: userId });
  const user = data.user as { tz?: string } | undefined;
  const tz = user?.tz;
  return tz && isValidTimezone(tz) ? tz : null;
}

async function timezoneFor(env: Env, store: D1Store, userId: string): Promise<string> {
  const saved = await store.getTimezone(userId);
  if (saved && isValidTimezone(saved)) return saved;

  const fromProfile = await profileTimezone(env, userId);
  if (fromProfile) {
    await store.setTimezone(userId, fromProfile);
    return fromProfile;
  }

  const fallback = env.FALLBACK_TZ;
  return fallback && isValidTimezone(fallback) ? fallback : 'UTC';
}

function buildInput(env: Env, store: D1Store, message: IncomingMessage, timezone: string): HandleInput {
  return {
    text: message.text,
    userId: message.userId,
    channelId: message.channelId,
    timezone,
    store,
    threadTs: message.threadTs,
    slack: slackPoll(env),
    ai: { apiKey: env.HCAI_API_KEY, model: env.HCAI_MODEL, baseUrl: env.HCAI_BASE_URL },
  };
}

async function safeHandle(input: HandleInput): Promise<string> {
  try {
    return await handleMessage(input);
  } catch (err) {
    console.error('[macncheese] handling failed', err);
    return BROKE_REPLY;
  }
}

async function respond(env: Env, message: IncomingMessage): Promise<void> {
  const store = new D1Store(env.DB);
  const timezone = await timezoneFor(env, store, message.userId);
  const input = buildInput(env, store, message, timezone);

  // Slack wants its 200 within 3s and this already ran after the ack, so for
  // slow model calls post a placeholder and edit it into the real answer.
  // Poll commands are fast and post their own message, so they skip it.
  const text = message.text.trim();
  const isPoll = /^(?:poll\b|polls$|(?:end|close)\s+poll$)/i.test(text);
  const showPlaceholder = Boolean(env.HCAI_API_KEY) && !/^help$/i.test(text) && !isPoll;
  const placeholder = showPlaceholder
    ? await postMessage(env, message.channelId, 'on it…', message.threadTs)
    : null;

  const reply = await safeHandle(input);

  if (placeholder) {
    await updateMessage(env, message.channelId, placeholder, reply);
    return;
  }

  await postMessage(env, message.channelId, reply, message.threadTs);
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== 'POST') return new Response('macncheese is running', { status: 200 });
    if (url.pathname !== '/slack/events') return new Response('not found', { status: 404 });

    const body = await request.text();
    const valid = await verifySlackSignature({
      signingSecret: env.SLACK_SIGNING_SECRET,
      timestamp: request.headers.get('x-slack-request-timestamp'),
      signature: request.headers.get('x-slack-signature'),
      body,
    });
    if (!valid) return new Response('bad signature', { status: 401 });

    let payload: SlackEventPayload;
    try {
      payload = JSON.parse(body) as SlackEventPayload;
    } catch {
      return new Response('bad json', { status: 400 });
    }

    if (payload.type === 'url_verification') {
      return Response.json({ challenge: payload.challenge ?? '' });
    }

    const message = toIncomingMessage(payload);
    if (message) {
      ctx.waitUntil(respond(env, message).catch((err) => console.error('[macncheese] respond failed', err)));
    }

    // Ack immediately: Slack retries anything slower than 3s.
    return new Response('', { status: 200 });
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    const store = new D1Store(env.DB);
    const delivered = await deliverDueReminders(store, async (channelId, text) => {
      const ts = await postMessage(env, channelId, text);
      return ts !== null;
    });
    if (delivered) console.log(`[reminders] delivered ${delivered}`);
  },
};
