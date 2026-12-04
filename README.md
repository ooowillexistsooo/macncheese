# macncheese

A personal helper bot for Slack. DM it (or @mention it in a channel) and it keeps
todos, notes and reminders for you.

It runs as an agent on [Hack Club AI](https://ai.hackclub.com): you talk in plain
English, the model picks the tools, and the tools write to your own JSON store.
The command grammar is still there underneath, so it keeps working with no key,
just less flexibly.

No database, no web server. Socket Mode means it runs from your laptop or a
small box without a public URL.

## What it does

Talk normally:

```
remind me tomorrow at 9am to submit the form
put oat milk on my list
what's on my list?
i finished the essay, mark it done
note that the spare key is with sam
what's queued?
it's 7pm in Berlin, set my timezone to that
```

Commands still work:

```
todo buy oat milk          add a todo
todos                      list open todos
done 2                     tick off todo #2
clear todos                close everything

note wifi is on the fridge save a note
notes                      show your notes

remind me in 20m to stretch
remind me at 5pm to call mom
reminders                  what is queued

timezone Europe/Berlin     set your timezone
help                       the short version
```

Agent tools: `add_todo`, `list_todos`, `complete_todo`, `clear_todos`,
`add_note`, `list_notes`, `set_reminder`, `list_reminders`, `set_timezone`,
`get_time`. Each one is bound to the Slack user who sent the message, so nobody
can read or edit someone else's list.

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

### The agent (Hack Club AI)

1. Sign in at https://ai.hackclub.com with your Hack Club account and create a
   key (`sk-hc-v1-...`).
2. Put it in `.env` as `HCAI_API_KEY`.
3. Optional: `HCAI_MODEL` (default `qwen/qwen3-32b`) and `HCAI_BASE_URL`
   (default `https://ai.hackclub.com/proxy/v1`).

Requests go to `{HCAI_BASE_URL}/chat/completions` with OpenAI-style function
tools, up to 6 rounds. With a key set, every message except `help` goes to the
agent first; if the key is missing or the very first call fails, the bot falls
back to the command grammar so nothing is lost. Replies land under an `on it…`
placeholder that gets edited in place once the model answers.

## Keeping it running

It has to stay running to deliver reminders. On a laptop that means leaving the
terminal open; on a server, run it under systemd, `tmux`, or a small always-on
host. The JSON store lives in `DATA_DIR` (default `./data`), so back that folder
up if the notes matter.

## Development

```bash
npm test          # parser, store, commands and agent tests, no credentials needed
npm run typecheck
npm run dev       # tsx watch, restarts on save
```

The agent tests stub `fetch`, so they exercise the tool loop without a key.

Layout:

| path | what |
| --- | --- |
| `src/index.ts` | Bolt app, DM + mention handlers, placeholder replies, startup |
| `src/agent.ts` | hc ai tool loop, tool schemas, tool executor |
| `src/parser.ts` | message → intent, including reminder times |
| `src/commands.ts` | agent-first routing and the deterministic command replies |
| `src/store.ts` | JSON store for todos, notes, reminders, prefs |
| `src/reminders.ts` | the 30s delivery loop |
| `src/time.ts` | timezone-safe wall clock math |

Known limits: the command grammar understands three reminder forms, not general
natural language (the agent covers that); a single process owns the data file,
so don't run two copies against the same `DATA_DIR`.
