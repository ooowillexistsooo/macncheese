export interface AssistantContext {
  todos: string[];
  notes: string[];
}

const SYSTEM = [
  'You are macncheese, a personal assistant living in a Slack DM.',
  'Answer briefly and concretely, under 120 words, plain text with no headings.',
  'Use Slack mrkdwn for lists and code, never markdown tables.',
  "If you don't know something, say so instead of guessing.",
].join(' ');

/**
 * Optional freeform fallback. Returns null when no key is set or the call
 * fails, so the caller can fall back to the help text.
 */
export async function maybeAnswer(question: string, context: AssistantContext): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  const contextLines: string[] = [];
  if (context.todos.length) contextLines.push(`Open todos: ${context.todos.join('; ')}`);
  if (context.notes.length) contextLines.push(`Notes: ${context.notes.slice(-20).join('; ')}`);
  const system = contextLines.length ? `${SYSTEM}\n\nWhat you know about the user right now:\n${contextLines.join('\n')}` : SYSTEM;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: process.env.AI_MODEL || 'claude-sonnet-4-5',
        max_tokens: 500,
        system,
        messages: [{ role: 'user', content: question }],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      console.error(`[ai] ${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`);
      return null;
    }

    const data = (await response.json()) as { content?: { type: string; text?: string }[] };
    const text = (data.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('\n')
      .trim();

    return text || null;
  } catch (err) {
    console.error('[ai] request failed:', err);
    return null;
  }
}
