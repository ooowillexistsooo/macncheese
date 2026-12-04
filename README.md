# macncheese

A personal helper bot for Slack. DM it (or @mention it in a channel) and it keeps
todos, notes and reminders for you. Optional: drop in an Anthropic key and
anything that is not a command gets answered by a model that can see your open
todos and notes.

No database, no web server. Socket Mode means it runs from your laptop or a
small box without a public URL.

## What it does

```
todo buy oat milk          add a todo
todos                      list open todos
done 2                     tick off todo #2
clear todos                close everything

note wifi is on the fridge save a note
notes                      show your notes

remind me in 20m to stretch
remind me at 5pm to call mom
remind me tomorrow at 9am to submit the form
reminders                  what is queued

timezone Europe/Berlin     set your timezone
help                       the short version
```

Reminders fire to the channel or DM where you set them, checked every 30s.
Your timezone comes from your Slack profile the first time you talk to it;
`timezone ...` overrides that. Everything is stored per Slack user, so one
deployment can serve a few people.

## Setup

1. Create the app: https://api.slack.com/apps → *Create New App* → *From an app
   manifest* → pick your workspace → paste `manifest.json`.
2. *Install App* → copy the **Bot User OAuth Token** (`xoxb-...`).
3. *Basic Information* → *App-Level Tokens* → generate one with the
   `connections:write` scope → copy it (`xapp-...`). This is what Socket Mode
   uses.
4. Run it:

```bash
git clone https://github.com/ooowillexistsooo/macncheese.git
cd macncheese
npm install
cp .env.example .env    # paste both tokens
npm run dev
```

DM the bot, or invite it to a channel and @mention it. `npm start` runs the
compiled build (`npm run build` first).

### Optional AI fallback

Set `ANTHROPIC_API_KEY` in `.env` (and `AI_MODEL` if you want a different model,
default `claude-sonnet-4-5`). Without a key, unknown messages get the help text
instead of a guess.

## Keeping it running

It has to stay running to deliver reminders. On a laptop that means leaving the
terminal open; on a server, run it under systemd, `tmux`, or a small always-on
host. The JSON store lives in `DATA_DIR` (default `./data`), so back that folder
up if the notes matter.

## Development

```bash
npm test          # parser + store tests, no Slack credentials needed
npm run typecheck
npm run dev       # tsx watch, restarts on save
```

Layout:

| path | what |
| --- | --- |
| `src/index.ts` | Bolt app, DM + mention handlers, startup |
| `src/parser.ts` | message → intent, including reminder times |
| `src/commands.ts` | every reply the bot sends |
| `src/store.ts` | JSON store for todos, notes, reminders, prefs |
| `src/reminders.ts` | the 30s delivery loop |
| `src/time.ts` | timezone-safe wall clock math |
| `src/ai.ts` | optional Anthropic fallback |

Known limits: reminder grammar is the three forms above, not general natural
language; a single process owns the data file, so don't run two copies against
the same `DATA_DIR`.
