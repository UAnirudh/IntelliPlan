// The subset of the Chromium APIs used by the companion.
declare namespace chrome {
  namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    const onInstalled: { addListener(listener: () => void): void };
    const onStartup: { addListener(listener: () => void): void };
    const onMessage: {
      addListener(listener: (
        message: unknown,
        sender: { id?: string; url?: string },
        respond: (response: unknown) => void,
      ) => boolean | void): void;
    };
  }
  namespace storage {
    interface Area {
      get(key: string | string[]): Promise<Record<string, unknown>>;
      set(data: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
      setAccessLevel(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>;
    }
    const local: Area;
    const session: Area;
    const onChanged: {
      addListener(listener: (change: Record<string, { newValue?: unknown }>, area: string) => void): void;
      removeListener(listener: (change: Record<string, { newValue?: unknown }>, area: string) => void): void;
    };
  }
  namespace alarms {
    function create(name: string, info: { when: number }): Promise<void>;
    function get(name: string): Promise<{ name: string; scheduledTime: number } | undefined>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  }
  namespace action {
    function setBadgeText(options: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(options: { color: string }): Promise<void>;
  }
  namespace notifications {
    function create(id: string, info: {
      type: 'basic';
      iconUrl: string;
      title: string;
      message: string;
    }): Promise<string>;
    function clear(id: string): Promise<boolean>;
    const onClicked: { addListener(listener: (id: string) => void): void };
  }
  namespace identity {
    function getRedirectURL(path: string): string;
    function launchWebAuthFlow(options: { url: string; interactive: true }): Promise<string | undefined>;
  }
  namespace sidePanel {
    function open(options: { windowId: number }): Promise<void>;
  }
  namespace windows {
    function getLastFocused(options: { populate: true }): Promise<{
      focused: boolean; id?: number; type?: string; incognito: boolean;
      tabs?: import('./focus-warnings.ts').FocusTab[];
    }>;
    function getCurrent(): Promise<{ id?: number }>;
  }
  interface InvalidationEvent {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  }
  namespace permissions {
    const onRemoved: InvalidationEvent;
    function request(options: { origins: string[] }): Promise<boolean>;
    function contains(options: { origins: string[] }): Promise<boolean>;
    function remove(options: { origins: string[] }): Promise<boolean>;
  }
  namespace tabs {
    function query(options: { url: string; lastFocusedWindow: true; windowType: 'normal' }): Promise<import('./return-study.ts').Tab[]>;
    function update(id: number, options: { active: true }): Promise<unknown>;
    function query(options: { active: boolean; lastFocusedWindow: boolean }): Promise<import('./focus-warnings.ts').FocusTab[]>;
    function remove(tabId: number): Promise<void>;
    const onUpdated: InvalidationEvent;
    const onRemoved: InvalidationEvent;
    const onDetached: InvalidationEvent;
    function create(options: { url: string; active?: boolean }): Promise<unknown>;
  }
}
