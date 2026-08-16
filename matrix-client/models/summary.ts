import Anthropic from '@anthropic-ai/sdk';
import type { MatrixSummaryState } from '../types';
import { matrixRequest } from './api';
import { getMessages } from './messages';

// Custom state event type used to cache AI summaries — no Matrix native equivalent.
export const SUMMARY_EVENT_TYPE = 'com.example.summary';

// Only instantiated when ANTHROPIC_API_KEY is set.
export const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;

/**
 * MISSING FROM MAPPING / NO NATIVE EQUIVALENT — two custom endpoints:
 *
 *   GET /_matrix/client/v3/rooms/{roomId}/state/com.example.summary
 *   PUT /_matrix/client/v3/rooms/{roomId}/state/com.example.summary
 *
 * POST /threads/:threadId/summary has no Matrix equivalent (mapping #20).
 * This client stores summaries as a custom room state event. Matrix's
 * extensible state event model allows arbitrary event types, so this works
 * on compliant servers even though it is not part of the spec.
 *
 * Summary text is generated client-side via the Anthropic SDK when
 * ANTHROPIC_API_KEY is set. Without it the raw transcript is returned instead.
 */
export async function getCachedSummary(roomId: string): Promise<MatrixSummaryState | null> {
  try {
    return await matrixRequest<MatrixSummaryState>(
      'GET',
      `/rooms/${encodeURIComponent(roomId)}/state/${SUMMARY_EVENT_TYPE}`,
    );
  } catch {
    return null;
  }
}

export async function storeSummary(roomId: string, summary: string): Promise<void> {
  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/${SUMMARY_EVENT_TYPE}`,
    { summary, generated_at: new Date().toISOString() },
  );
}

export async function generateSummary(roomId: string): Promise<string> {
  const messages = await getMessages(roomId, 100);

  if (messages.length === 0) {
    return 'No messages in this thread yet.';
  }

  const transcript = messages
    .map((m) => {
      const body = (m.content as { body?: string }).body ?? '';
      const ts = new Date(m.origin_server_ts).toISOString();
      return `[${ts}] ${m.sender}: ${body}`;
    })
    .join('\n');

  if (!anthropic) {
    return `=== Message History (set ANTHROPIC_API_KEY for an AI summary) ===\n\n${transcript}`;
  }

  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 512,
      messages: [
        {
          role: 'user',
          content: `Summarise the following chat thread in a few concise sentences:\n\n${transcript}`,
        },
      ],
    });
    const block = response.content[0];
    return block.type === 'text' ? block.text : 'Summary generation produced no text.';
  } catch (err) {
    console.error('[summary] Anthropic API error:', err);
    return `=== Message History (AI summary unavailable) ===\n\n${transcript}`;
  }
}
