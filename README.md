# macncheese

A personal helper bot for Slack. It lives in your DMs (and answers @mentions), keeps your todos, notes and reminders, runs reaction polls, and talks like a person because it is an agent: [Hack Club AI](https://ai.hackclub.com) picks the tools, the Worker just runs them.

Runs entirely on Cloudflare Workers: HTTP events from Slack, one cron trigger for reminders, D1 for storage. No server, no long-lived socket.

```
you:  remind me tomorrow at 9am to submit the form
bot:  set. i'll ping you tomorrow at 9:00 AM.

you:  what's on my list?
bot:  2 open:
      • oat milk
      • renew the domain
```

## Try it

```
remind me in 20 minutes to stretch
remind me at 5pm to call mom
put oat milk on my list
what is on my list?
note that the spare key is with sam
what did i note about the key?
remember my essay is due friday
what do you remember about me?
poll lunch? | pizza | sushi | tacos
poll results
end poll
timezone Europe/Berlin
```

The command grammar still works when the model is unavailable, so the bot never goes fully dead:

```
todo buy oat milk     todos     done 2     clear todos
note ...              notes
remind me in 20m to stretch    reminders
poll <question> | option | option       poll results    end poll    polls
remember <thing>               memories      forget 2      clear memories
timezone Europe/Berlin         help
```

## Setup

You need a Cloudflare account (the free plan covers this) and a Slack workspace where you can install apps.

### 1. Install and log in

```bash
npm install
npx wrangler login
```

### 2. Deploy

```bash
npx wrangler deploy
```

There is no database to create and no id to paste: `wrangler.jsonc` binds D1 by name (`binding: DB`, `database_name: macncheese`) and wrangler creates it during this deploy. It prints the Worker URL, something like `https://macncheese.<your-subdomain>.workers.dev`. Slack checks the request URL the moment you save the app, so deploy before step 4.

Now load the schema into the database wrangler just made:

```bash
npx wrangler d1 execute macncheese --remote --file=./schema.sql
```

`if not exists` everywhere, so it is safe to re-run. If you deployed an earlier version of this bot, run it again: the `polls` table is new.

### 3. Set the secrets

```bash
npx wrangler secret put SLACK_BOT_TOKEN        # xoxb-... from your Slack app
npx wrangler secret put SLACK_SIGNING_SECRET   # Basic Information -> App Credentials
npx wrangler secret put HCAI_API_KEY           # sk-hc-v1-... from ai.hackclub.com
```

Optional vars (plain text, in `wrangler.jsonc` under `vars` or as secrets):

| name | default | what it does |
| --- | --- | --- |
| `HCAI_MODEL` | `qwen/qwen3-32b` | any model the HC AI proxy serves |
| `HCAI_BASE_URL` | `https://ai.hackclub.com/proxy/v1` | OpenAI-compatible endpoint |
| `FALLBACK_TZ` | `UTC` | timezone for people with none in their Slack profile |

Without `HCAI_API_KEY` the bot runs the command grammar only.

### 4. Create the Slack app

1. Go to https://api.slack.com/apps, **Create New App -> From an app manifest**, pick your workspace, and paste `manifest.json`.
2. Replace the `request_url` in the manifest with your Worker URL + `/slack/events` before you save.
3. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-...`) and the **Signing Secret**.
4. `npx wrangler secret put SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` with those values, then `npx wrangler deploy` again.

DM the bot, or invite it to a channel and @mention it.

### No terminal? (phone, Chromebook)

All of it is doable in a browser, no `wrangler` login on the device:

1. **Cloudflare dashboard -> Workers & Pages -> Create -> Workers -> Connect to Git**, pick this repo and branch. Build command `npm ci`, deploy command `npx wrangler deploy`. The cron and the D1 binding come from `wrangler.jsonc`.
2. **Storage & Databases -> D1**: open the `macncheese` database (created by that first deploy) and paste the statements from `schema.sql` into its console, or run them one by one.
3. **The Worker -> Settings -> Variables and Secrets**: add `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `HCAI_API_KEY` as secrets, then redeploy.
4. Create the Slack app from `manifest.json` the same way as step 4, using the Worker's `workers.dev` URL.

Every push to the branch redeploys, so editing files on github.com from a phone is enough to change the bot.

## How it works

| file | job |
| --- | --- |
| `src/worker.ts` | `fetch` for Slack events, `scheduled` for the reminder cron |
| `src/slack.ts` | signature check, event normalisation |
| `src/commands.ts` | help text, agent-first routing, command fallback |
| `src/agent.ts` | HC AI tool-calling loop (15 tools, max 6 rounds) |
| `src/polls.ts` | poll parsing, message rendering, reaction tallying |
| `src/parser.ts` | command + time grammar (`in 20m`, `tomorrow at 9am`, ISO) |
| `src/store.ts` | `Store` interface + `MemoryStore` for tests |
| `src/d1.ts` | `D1Store`, the SQL behind it |
| `schema.sql` | D1 tables and indexes (todos, notes, reminders, prefs, memories, polls) |
| `src/reminders.ts` | posts reminders that are due |

The agent's tools are all bound to the Slack user who wrote the message: `add_todo`, `list_todos`, `complete_todo`, `clear_todos`, `add_note`, `list_notes`, `set_reminder`, `list_reminders`, `set_timezone`, `get_time`, `remember`, `list_memories`, `forget_memory`, `create_poll`, `poll_results`. It sees the current local time and a snapshot of your list in its system prompt, so "push that to tomorrow" works without you re-explaining.

**Events.** Slack POSTs to `/slack/events`. Every request is checked against `X-Slack-Signature`, acked with a 200 inside Slack's 3 second window, and the real work runs after the ack via `ctx.waitUntil`. When the model will answer, the bot posts `on it…` first and edits that message into the reply, so a slow round trip never looks like silence.

**Reminders.** A cron trigger (`* * * * *` in `wrangler.jsonc`) runs `deliverDueReminders` once a minute: every unsent reminder whose time has passed gets posted back to the channel it came from, then marked sent. Cloudflare's smallest cron interval is one minute, so reminders land within about 60 seconds. Times are stored in UTC and shown in the user's timezone, taken from their Slack profile on first contact.

**Memory.** The bot is not amnesiac between conversations. When you tell it something durable (a preference, a person, a deadline, an ongoing project) it calls `remember` and stores one short sentence in the `memories` table. The newest 30 facts ride along in the system prompt on every message, so it opens with context instead of asking again. `memories` lists them, `forget 2` drops one, `clear memories` wipes them. Facts are per user id and nothing is shared across people.

**Polls.** `poll lunch? | pizza | sushi` posts one message with a numbered option per line and adds a number reaction to each, so voting is a tap. There is no votes table: Slack is the ballot box, and `poll results` reads `reactions.get` and tallies, skipping the bot's own seeding reactions. `end poll` edits the message into a closed state with final counts. Polls are capped at nine options (`:keycap_ten:` is odd) and a reaction poll cannot stop one person voting for two options. Polls need the channel, so start them with an @mention rather than in a DM, and the app needs the `reactions:read` and `reactions:write` bot scopes, which `manifest.json` now has: add them to an existing app and reinstall.

**Storage.** One D1 database, six tables: `todos`, `notes`, `reminders`, `prefs`, `memories`, `polls`. Reads see their own writes, so `todo x` followed by `todos` is always consistent.

## Local development

```bash
cp .dev.vars.example .dev.vars   # fill in the Slack + HC AI values
npx wrangler d1 execute macncheese --local --file=./schema.sql
npm run dev                      # http://localhost:8787/slack/events
```

To point real Slack traffic at your laptop, tunnel it (`cloudflared tunnel --url http://localhost:8787`, `ngrok http 8787`) and put the tunnel URL in the app's request URL. Slack only needs the URL to be public, not stable.

Checks:

```bash
npm test          # vitest, 68 tests
npm run typecheck # tsc on src and test
npm run build     # wrangler deploy --dry-run
```

`test/d1.test.ts` runs the real `D1Store` SQL through `node:sqlite` with a small D1-shaped adapter, so schema mistakes fail in CI instead of production. `test/worker.test.ts` drives `fetch` and `scheduled` the way Slack and cron would, with a stubbed Slack API.

## Limits

- Reminder precision is one minute, not one second.
- The Slack app uses HTTP events, so the Worker URL has to be public (workers.dev is fine, a custom domain also works).
- HC AI keys are rate limited per day, so this is comfortable for one person and not for a team.
- Every deploy keeps working on the free plan; D1 free tier is 5GB, which is a lot of todos.
