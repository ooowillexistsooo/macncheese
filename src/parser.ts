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

const RELATIVE_RE = /^in\s+(\d+)\s*([a-z]+)\b\s*(?:to\s+)?(.+)$/i;
// "at 5pm ...", "tomorrow 9am ...", "17:30 ..." all work; a bare number does not,
// so "remind me 2 things" is not read as a 2am reminder.
const ABSOLUTE_RE =
  /^(?:(today|tomorrow)\s+)?(?:(at)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to\s+)?(.+)$/i;

function to24Hour(hour: number, meridiem?: string): number {
  const lower = meridiem?.toLowerCase();
  if (lower === 'pm' && hour < 12) return hour + 12;
  if (lower === 'am' && hour === 12) return 0;
  return hour;
}

function resolveReminder(rest: string, nowMs: number, tz: string): { text: string; dueAt: number } | null {
  const relative = RELATIVE_RE.exec(rest);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = DURATION_UNITS[relative[2].toLowerCase()];
    if (unit && amount > 0) {
      return { text: relative[3].trim(), dueAt: nowMs + amount * unit };
    }
  }

  const absolute = ABSOLUTE_RE.exec(rest);
  if (absolute) {
    const hasExplicitTime = Boolean(absolute[2]) || absolute[4] !== undefined || Boolean(absolute[5]);
    if (!hasExplicitTime) return null;

    const dayWord = absolute[1]?.toLowerCase();
    const hour = Number(absolute[3]);
    const minute = absolute[4] ? Number(absolute[4]) : 0;
    const text = absolute[6].trim();
    if (hour > 23 || minute > 59) return null;
    if (hour > 12 && absolute[5]) return null;

    const now = partsInZone(new Date(nowMs), tz);
    const hour24 = to24Hour(hour, absolute[5]);
    const useTomorrow = dayWord === 'tomorrow';
    let base = useTomorrow ? addDays(now.year, now.month, now.day, 1) : { year: now.year, month: now.month, day: now.day };

    let dueAt = zonedToUtc(base.year, base.month, base.day, hour24, minute, tz);
    if (!dayWord && dueAt <= nowMs) {
      base = addDays(base.year, base.month, base.day, 1);
      dueAt = zonedToUtc(base.year, base.month, base.day, hour24, minute, tz);
    }
    if (!text) return null;
    return { text, dueAt };
  }

  return null;
}

/**
 * Turn a chat message into an intent. Freeform text falls through to `chat`
 * so the AI fallback (when configured) can answer it.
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

  const timezone = /^(?:timezone|tz)\s+(\S+)$/i.exec(text);
  if (timezone) return { kind: 'timezone', zone: timezone[1] };

  return { kind: 'chat', text };
}
