import { ORIGIN } from './protocol.ts';
import type { TutorCommand, TutorReply } from './protocol.ts';

export const TUTOR_MAX_QUESTION = 4_000;

export async function askTutor(
  command: TutorCommand,
  token: string | null,
  request: typeof fetch = fetch,
): Promise<TutorReply> {
  if (!token) return { status: 'unauthenticated' };
  try {
    const response = await request(ORIGIN + '/api/extension/tutor', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: command.question }],
        conversation_id: command.conversationId,
      }),
    });
    if (response.status === 401) return { status: 'unauthenticated' };
    if (response.status === 403) return { status: 'restricted' };
    if (response.status === 404) {
      return { status: command.conversationId ? 'conversation-missing' : 'unsupported' };
    }
    if (response.status === 429) return { status: 'limited' };
    if (!response.ok) return { status: 'unavailable' };
    const data = await response.json() as Record<string, unknown>;
    if (typeof data.reply !== 'string' || !data.reply.trim()) return { status: 'unavailable' };
    return {
      status: 'answered',
      reply: data.reply.slice(0, 32_000),
      conversationId: typeof data.conversation_id === 'number' && Number.isSafeInteger(data.conversation_id)
        && data.conversation_id > 0 ? data.conversation_id : undefined,
    };
  } catch {
    return { status: 'unavailable' };
  }
}
