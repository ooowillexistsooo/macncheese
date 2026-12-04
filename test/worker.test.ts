import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Store } from '../src/d1';
import type { D1Like } from '../src/d1';
import worker from '../src/worker';
import type { Env } from '../src/worker';
import { createD1 } from './sqlite-d1';

const SECRET = 'shhh';
const NOW = Math.floor(Date.now() / 1000);

interface SlackCall {
  method: string;
  body: Record<string, unknown>;
}

let db: D1Like;
let env: Env;
let calls: SlackCall[];

/** Pretends to be the Slack Web API. */
function stubSlack(): void {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = String(url).split('/api/')[1] ?? '';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, body });

    const reply =
      method === 'chat.postMessage'
        ? { ok: true, ts: `msg-${calls.length}` }
        : method === 'users.info'
          ? { ok: true, user: { tz: 'America/New_York' } }
          : { ok: true };

    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

function signedRequest(payload: unknown, timestamp = NOW): Request {
  const body = JSON.stringify(payload);
  const signature = 'v0=' + createHmac('sha256', SECRET).update(`v0:${timestamp}:${body}`).digest('hex');
  return new Request('https://macncheese.example.workers.dev/slack/events', {
    method: 'POST',
    headers: {
      'x-slack-request-timestamp': String(timestamp),
      'x-slack-signature': signature,
      'content-type': 'application/json',
    },
    body,
  });
}

async function deliver(request: Request): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(request, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return response;
}

const dm = (text: string) => ({
  type: 'event_callback',
  event: { type: 'message', channel_type: 'im', text, user: 'U1', channel: 'D1' },
});

beforeEach(() => {
  db = createD1();
  env = { DB: db, SLACK_BOT_TOKEN: 'xoxb-test', SLACK_SIGNING_SECRET: SECRET };
  calls = [];
  stubSlack();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worker', () => {
  it('answers a health check', async () => {
    const response = await worker.fetch(
      new Request('https://macncheese.example.workers.dev/', { method: 'GET' }),
      env,
      { waitUntil: () => {} },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('macncheese');
  });

  it('only listens on /slack/events', async () => {
    const response = await worker.fetch(
      new Request('https://macncheese.example.workers.dev/nope', { method: 'POST', body: '{}' }),
      env,
      { waitUntil: () => {} },
    );
    expect(response.status).toBe(404);
  });

  it('rejects a request without a valid signature', async () => {
    const request = new Request('https://macncheese.example.workers.dev/slack/events', {
      method: 'POST',
      headers: { 'x-slack-request-timestamp': String(NOW), 'x-slack-signature': 'v0=deadbeef' },
      body: JSON.stringify(dm('todos')),
    });
    const response = await deliver(request);
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('echoes the url_verification challenge', async () => {
    const response = await deliver(signedRequest({ type: 'url_verification', challenge: 'abc123' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ challenge: 'abc123' });
  });

  it('runs a DM through the command grammar and posts the reply', async () => {
    await deliver(signedRequest(dm('todo buy oat milk')));

    const info = calls.find((c) => c.method === 'users.info');
    expect(info?.body.user).toBe('U1');

    const posted = calls.filter((c) => c.method === 'chat.postMessage');
    expect(posted).toHaveLength(1);
    expect(posted[0].body.channel).toBe('D1');
    expect(String(posted[0].body.text)).toContain('buy oat milk');

    // the timezone came from the Slack profile and stuck
    expect(await new D1Store(db).getTimezone('U1')).toBe('America/New_York');
  });

  it('keeps a memory across two DMs', async () => {
    await deliver(signedRequest(dm('remember my essay is due friday')));
    calls = [];
    await deliver(signedRequest(dm('memories')));

    const posted = calls.filter((c) => c.method === 'chat.postMessage');
    expect(posted).toHaveLength(1);
    expect(String(posted[0].body.text)).toContain('my essay is due friday');
    expect((await new D1Store(db).listMemories('U1')).map((m) => m.text)).toEqual(['my essay is due friday']);
  });

  it('replies inside the thread when mentioned in a channel', async () => {
    await deliver(
      signedRequest({
        type: 'event_callback',
        event: { type: 'app_mention', text: '<@U0BOT> help', user: 'U1', channel: 'C1', ts: '111.222' },
      }),
    );

    const posted = calls.find((c) => c.method === 'chat.postMessage');
    expect(posted?.body.thread_ts).toBe('111.222');
    expect(String(posted?.body.text)).toContain('macncheese');
  });

  it('delivers due reminders on the cron tick', async () => {
    const store = new D1Store(db);
    await store.addReminder('U1', 'C1', 'stretch', Date.now() - 5_000);
    await store.addReminder('U1', 'C1', 'later', Date.now() + 3_600_000);

    await worker.scheduled({}, env);

    const posted = calls.filter((c) => c.method === 'chat.postMessage');
    expect(posted).toHaveLength(1);
    expect(posted[0].body.channel).toBe('C1');
    expect(String(posted[0].body.text)).toContain('stretch');
    expect((await store.listReminders('U1')).map((r) => r.text)).toEqual(['later']);
  });
});
