import { ORIGIN } from './protocol.ts';
import type { AccountState, Assignment } from './protocol.ts';

export const TOKEN_KEY = 'assignmentToken';
const GROUPS = ['today', 'overdue', 'upcoming'] as const;

export interface AccountStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function canvasAssignmentUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        !url.search && !url.hash && /^\/courses\/\d+\/assignments\/\d+$/.test(url.pathname)) {
      return url.href;
    }
  } catch {
    return;
  }
}

export function readAssignments(payload: unknown): Assignment[] {
  const data = object(payload);
  if (!GROUPS.every((group) => Array.isArray(data[group]))) {
    throw new Error('Unexpected assignments response.');
  }
  return GROUPS.flatMap((group) => {
    const rows = data[group] as unknown[];
    // Keep session matching independent of the six visible Up next rows.
    return rows.slice(0, 100).flatMap((row, i) => {
      const { id, title, course, due_date: dueDate, source, assignment_url: url } = object(row);
      if (typeof title !== 'string' || !title.trim()) return [];
      return [{
        id: [group, typeof id === 'string' || typeof id === 'number' ? id : '', i].join('-'),
        title: title.trim().slice(0, 512),
        course: typeof course === 'string' ? course.slice(0, 256) : '',
        dueDate: typeof dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : '',
        group,
        taskId: (typeof id === 'string' && id.length <= 128) || Number.isSafeInteger(id) ? String(id) : undefined,
        url: source === 'canvas' ? canvasAssignmentUrl(url) : undefined,
      }];
    });
  });
}

export function createAccountService(storage: AccountStorage, request: typeof fetch) {
  async function fetchEndpoint(path: string, options?: RequestInit): Promise<Response> {
    return request(ORIGIN + path, {
      ...options,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: options?.signal ?? AbortSignal.timeout(15_000),
    });
  }

  async function getToken(): Promise<string | null> {
    const { [TOKEN_KEY]: token } = await storage.get(TOKEN_KEY);
    return typeof token === 'string' && token ? token : null;
  }

  async function read(): Promise<AccountState> {
    const token = await getToken();
    if (!token) return { status: 'disconnected' };
    try {
      const response = await fetchEndpoint('/extension/tasks', { headers: { 'X-Extension-Token': token } });
      if (response.status === 401 || response.status === 403) {
        await storage.remove(TOKEN_KEY);
        return { status: 'restricted' };
      }
      if (!response.ok) return { status: 'unavailable', linked: true };
      return { status: 'connected', assignments: readAssignments(await response.json()) };
    } catch {
      return { status: 'unavailable', linked: true };
    }
  }

  async function connect(email: string, password: string): Promise<AccountState> {
    let response: Response;
    try {
      response = await fetchEndpoint('/extension/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    } catch {
      return { status: 'unavailable', linked: false };
    }
    if (response.status === 400 || response.status === 401) return { status: 'sign-in' };
    if (response.status === 403) return { status: 'restricted' };
    if (!response.ok) return { status: 'unavailable', linked: false };
    return acceptToken(response);
  }

  async function acceptToken(response: Response): Promise<AccountState> {
    const data = object(await response.json().catch(() => null));
    if (data.status !== 'ok' || typeof data.token !== 'string' || !data.token) {
      return { status: 'unavailable', linked: false };
    }
    await storage.set({ [TOKEN_KEY]: data.token });
    return read();
  }

  async function exchangePairing(extensionId: string, code: string, verifier: string): Promise<AccountState> {
    try {
      const response = await fetchEndpoint('/api/extension/pair/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extension_id: extensionId, code, verifier }),
      });
      if (response.status === 404 || response.status === 403) return { status: 'pair-unavailable' };
      if (!response.ok) return { status: 'pair-incomplete' };
      return acceptToken(response);
    } catch {
      return { status: 'pair-unavailable' };
    }
  }

  async function disconnect(): Promise<AccountState> {
    const token = (await storage.get(TOKEN_KEY))[TOKEN_KEY];
    await storage.remove(TOKEN_KEY);
    if (typeof token === 'string' && token) {
      // Removal from this browser succeeds even if the server is unreachable.
      await fetchEndpoint('/extension/logout', {
        method: 'POST',
        headers: { 'X-Extension-Token': token },
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
    }
    return { status: 'disconnected' };
  }

  return { getToken, read, connect, exchangePairing, disconnect };
}

export function sessionAssignment(
  session: { taskId?: string; course?: string } | null,
  assignments: Assignment[]
): Assignment | undefined {
  if (!session) return undefined;

  const sessionTaskId = session.taskId;
  const sessionCourse = session.course?.trim().toLowerCase();

  if (!sessionTaskId?.trim()) return;
  const matches = assignments.filter(item => item.taskId === sessionTaskId &&
    (!sessionCourse || item.course.trim().toLowerCase() === sessionCourse));
  if (matches.length !== 1) return;
  const match = matches[0];
  if (match.url && canvasAssignmentUrl(match.url) === match.url) return match;
}
