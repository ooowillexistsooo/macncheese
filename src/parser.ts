import { addDays, partsInZone, zonedToUtc } from './time';

export type Parsed =
  | { kind: 'help' }
  | { kind: 'todo.add'; text: string }
  | { kind: 'todo.list' }
  | { kind: 'todo.done'; index: number }
  | { kind: 'todo.clear' }
  | { kind: 'note.add'; text: string }
  | { kind: 'note.list' }
  | { kind: 'remind.add'; text: string; dueAt: number }
  | { kind: 'remind.list' }
  | { kind: 'memory.add'; text: string }
  | { kind: 'memory.list' }
  | { kind: 'memory.forget'; index: number }
  | { kind: 'memory.clear' }
  | { kind: 'timezone'; zone: string }
  | { kind: 'chat'; text: string };

const DURATION_UNITS: Record<string, number> = {
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

const RELATIVE_RE = /^in\s+(\d+)\s*([a-z]+)\b\s*(?:to\s+)?(.*)$/i;
// "at 5pm ...", "tomorrow 9am ...", "17:30 ..." all work; a bare number does not,
// so "2 things" is not read as a 2am reminder.
const ABSOLUTE_RE =
  /^(?:(today|tomorrow)\s+)?(?:(at)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to\s+)?(.*)$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/;

interface TimeMatch {
  dueAt: number;
  rest: string;
}

function to24Hour(hour: number, meridiem?: string): number {
  const lower = meridiem?.toLowerCase();
  if (lower === 'pm' && hour < 12) return hour + 12;
  if (lower === 'am' && hour === 12) return 0;
  return hour;
}

function matchRelative(input: string, nowMs: number): TimeMatch | null {
  const match = RELATIVE_RE.exec(input);
  if (!match) return null;

  const amount = Number(match[1]);
  const unit = DURATION_UNITS[match[2].toLowerCase()];
  if (!unit || amount <= 0) return null;

  return { dueAt: nowMs + amount * unit, rest: match[3].trim() };
}

function matchAbsolute(input: string, nowMs: number, tz: string): TimeMatch | null {
  const match = ABSOLUTE_RE.exec(input);
  if (!match) return null;

  const hasExplicitTime = Boolean(match[2]) || match[4] !== undefined || Boolean(match[5]);
  if (!hasExplicitTime) return null;

  const dayWord = match[1]?.toLowerCase();
  const hour = Number(match[3]);
  const minute = match[4] ? Number(match[4]) : 0;
  if (hour > 23 || minute > 59) return null;
  if (hour > 12 && match[5]) return null;

  const now = partsInZone(new Date(nowMs), tz);
  const hour24 = to24Hour(hour, match[5]);
  let base =
    dayWord === 'tomorrow'
      ? addDays(now.year, now.month, now.day, 1)
      : { year: now.year, month: now.month, day: now.day };

  let dueAt = zonedToUtc(base.year, base.month, base.day, hour24, minute, tz);
  if (!dayWord && dueAt <= nowMs) {
    base = addDays(base.year, base.month, base.day, 1);
    dueAt = zonedToUtc(base.year, base.month, base.day, hour24, minute, tz);
  }

  return { dueAt, rest: match[6].trim() };
}

/**
 * Resolve a standalone time phrase to an epoch timestamp.
 * Accepts "in 20 minutes", "9am", "tomorrow at 9am", "17:30" and ISO dates.
 */
export function parseWhen(when: string, nowMs: number, tz: string): number | null {
  const input = when.trim();
  if (!input) return null;

  if (ISO_RE.test(input)) {
    const parsed = Date.parse(input);
    return Number.isNaN(parsed) ? null : parsed;
  }

  const relative = matchRelative(input, nowMs);
  if (relative) return relative.dueAt;

  const absolute = matchAbsolute(input, nowMs, tz);
  if (absolute) return absolute.dueAt;

  return null;
}

function resolveReminder(rest: string, nowMs: number, tz: string): { text: string; dueAt: number } | null {
  const match = matchRelative(rest, nowMs) ?? matchAbsolute(rest, nowMs, tz);
  if (!match || !match.rest) return null;
  return { text: match.rest, dueAt: match.dueAt };
}

/**
 * Turn a chat message into an intent. Freeform text falls through to `chat`
 * so the agent (or help text) can handle it.
 */
export function parseMessage(raw: string, nowMs: number, tz: string): Parsed {
  const text = raw.trim().replace(/\s+/g, ' ');
  if (!text) return { kind: 'help' };

  if (/^help$/i.test(text) || /^what can you do\??$/i.test(text)) return { kind: 'help' };

  if (/^(todos|todo list|list)$/i.test(text)) return { kind: 'todo.list' };
  if (/^(clear todos|todo clear|clear list)$/i.test(text)) return { kind: 'todo.clear' };

  const done = /^(?:todo\s+)?done\s+(\d+)$/i.exec(text);
  if (done) return { kind: 'todo.done', index: Number(done[1]) };

  const todo = /^todo(?:\s+add)?\s+(.+)$/i.exec(text);
  if (todo) return { kind: 'todo.add', text: todo[1].trim() };

  if (/^notes$/i.test(text)) return { kind: 'note.list' };
  const note = /^note(?:\s+add)?\s+(.+)$/i.exec(text);
  if (note) return { kind: 'note.add', text: note[1].trim() };

  if (/^(reminders|remind list)$/i.test(text)) return { kind: 'remind.list' };

  const remind = /^remind(?:\s+me)?\s+(.+)$/i.exec(text);
  if (remind) {
    const resolved = resolveReminder(remind[1].trim(), nowMs, tz);
    if (resolved) return { kind: 'remind.add', text: resolved.text, dueAt: resolved.dueAt };
    return { kind: 'chat', text };
  }

  if (/^(memories|memory|what do you remember\??)$/i.test(text)) return { kind: 'memory.list' };
  if (/^(clear memories|forget everything|forget all)$/i.test(text)) return { kind: 'memory.clear' };

  const forget = /^(?:forget|forget memory)\s+(\d+)$/i.exec(text);
  if (forget) return { kind: 'memory.forget', index: Number(forget[1]) };

  const remember = /^remember(?:\s+that)?\s+(.+)$/i.exec(text);
  if (remember) return { kind: 'memory.add', text: remember[1].trim() };

  const timezone = /^(?:timezone|tz)\s+(\S+)$/i.exec(text);
  if (timezone) return { kind: 'timezone', zone: timezone[1] };

  return { kind: 'chat', text };
}
