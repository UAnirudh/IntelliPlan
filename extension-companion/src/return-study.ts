import { ACTIVE_STUDY_URL } from './protocol.ts';

export interface Tab {
  id?: number;
  url?: string;
  pendingUrl?: string;
  active: boolean;
  incognito: boolean;
}

export interface TabsInterface {
  query(filter: { url: string; lastFocusedWindow: true; windowType: 'normal' }): Promise<Tab[]>;
  update(id: number, updates: { active: true }): Promise<unknown>;
  create(data: { url: string }): Promise<unknown>;
}

export function createStudyReturn(tabs: TabsInterface) {
  let inFlight: Promise<void> | null = null;

  async function open() {
    try {
      const results = await tabs.query({
        url: ACTIVE_STUDY_URL,
        lastFocusedWindow: true,
        windowType: 'normal',
      });
      const eligible = results.filter((t): t is Tab & { id: number } =>
        !t.incognito && t.url === ACTIVE_STUDY_URL && (!t.pendingUrl || t.pendingUrl === ACTIVE_STUDY_URL) &&
        typeof t.id === 'number' && Number.isInteger(t.id) && t.id >= 0);
      if (eligible.some(tab => tab.active)) return;
      if (eligible.length) {
        await tabs.update(eligible[0].id, { active: true });
        return;
      }
    } catch {
      // The tab can disappear between query and activation.
    }
    await tabs.create({ url: ACTIVE_STUDY_URL });
  }

  return () => inFlight ??= open().finally(() => { inFlight = null; });
}
