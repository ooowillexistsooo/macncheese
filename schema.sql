-- macncheese schema. Apply with:
--   npx wrangler d1 execute macncheese --remote --file=./schema.sql

create table if not exists todos (
  id integer primary key autoincrement,
  user_id text not null,
  text text not null,
  done integer not null default 0,
  created_at integer not null
);

create index if not exists todos_by_user on todos (user_id, done, id);

create table if not exists notes (
  id integer primary key autoincrement,
  user_id text not null,
  text text not null,
  created_at integer not null
);

create index if not exists notes_by_user on notes (user_id, id);

create table if not exists reminders (
  id integer primary key autoincrement,
  user_id text not null,
  channel_id text not null,
  text text not null,
  due_at integer not null,
  sent integer not null default 0
);

create index if not exists reminders_due on reminders (sent, due_at);

create table if not exists prefs (
  user_id text primary key,
  tz text not null
);

-- Durable facts the bot keeps about a user: preferences, people, deadlines.
create table if not exists memories (
  id integer primary key autoincrement,
  user_id text not null,
  text text not null,
  created_at integer not null
);

create index if not exists memories_by_user on memories (user_id, id);

-- Polls. Votes are number reactions on the poll message, so there is no votes table.
create table if not exists polls (
  id integer primary key autoincrement,
  user_id text not null,
  channel_id text not null,
  message_ts text not null,
  question text not null,
  options text not null,
  closed integer not null default 0,
  created_at integer not null
);

create index if not exists polls_by_channel on polls (channel_id, closed, id);
create index if not exists polls_by_user on polls (user_id, closed, id);
