export function warningHost(url: string | undefined, targets: string[]): string | null {
  if (!url) return null;

  try {
    const parsed = new URL(url);

    if (parsed.protocol !== "https:") return null;

    if (parsed.username || parsed.password) return null;

    if (parsed.port !== "" && parseInt(parsed.port) !== 443) return null;

    const hostname = parsed.hostname.replace(/\.$/, "").toLowerCase();

    const restrictedDomains = [
      "intelliplan.tech", "chrome.google.com", "chromewebstore.google.com",
      "accounts.google.com",
      "login.microsoftonline.com",
      "icloud.com",
      "apple.com",
      "instructure.com",
      "auth0.com",
    ];

    const restrictedLabels = ["login", "signin", "account", "accounts", "recovery", "auth", "sso"];

    const isRestricted = restrictedDomains.some((domain) => {
      const d = domain.toLowerCase();
      return hostname === d || hostname.endsWith("." + d);
    });

    if (isRestricted) return null;

    const parts = hostname.split(".");
    const hasRestrictedLabel = parts.some((part) => restrictedLabels.includes(part));
    if (hasRestrictedLabel) return null;

    const isTargetMatch = targets.some((target) => {
      const t = target.toLowerCase();
      return hostname === t || hostname.endsWith("." + t);
    });

    return isTargetMatch ? hostname : null;
  } catch {
    return null;
  }
}

export function validTargets(value: unknown): value is string[] {
  if (!Array.isArray(value) || !value.length || value.length > 60) return false;

  const unique = new Set();
  for (const item of value) {
    if (typeof item !== "string") return false;

    const host = item;

    if (host.length === 0 || host.length > 253) return false;

    if (host.includes(":") || host.includes("/") || host.includes("?") || host.includes("*")) return false;

    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return false;

    const parts = host.split(".");
    if (parts.length < 2) return false; // Must have at least a TLD

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];

      if (part.length < 1 || part.length > 63) return false;
      if (!/^[a-z0-9-]+$/.test(part)) return false;
      if (part.startsWith("-") || part.endsWith("-")) return false;
    }

    const tld = parts[parts.length - 1];
    if (tld.length < 2 || tld.length > 63) return false;
    if (!/^[a-z]+$/.test(tld)) return false;

    unique.add(host);
  }

  return unique.size === value.length;
}

export function pauseUntil(value: unknown, key: string, now: number): number {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 0;
  }

  const until = (value as Record<string, unknown>).until;
  const objKey = (value as Record<string, unknown>).key;

  if (
    typeof until === 'number' &&
    Number.isSafeInteger(until) &&
    until > now &&
    until <= now + 600000 &&
    objKey === key &&
    typeof key === 'string' && key.length > 0
  ) {
    return until;
  }

  return 0;
}

export type FocusTab = {
  id?: number;
  windowId?: number;
  url?: string;
  pendingUrl?: string;
  active?: boolean;
  pinned?: boolean;
  incognito?: boolean;
  audible?: boolean;
  status?: string;
  discarded?: boolean;
};

export function closeCandidate(tab: FocusTab, host: string): boolean {
  const isIdValid = typeof tab.id === 'number' && Number.isSafeInteger(tab.id) && tab.id >= 0;
  const isWindowIdValid = typeof tab.windowId === 'number' && Number.isSafeInteger(tab.windowId) && tab.windowId >= 0;

  if (
    !isIdValid ||
    !isWindowIdValid ||
    tab.active !== true ||
    tab.pinned !== false ||
    tab.incognito !== false ||
    tab.status !== 'complete' ||
    tab.audible !== false ||
    tab.discarded !== false ||
    Boolean(tab.pendingUrl)
  ) {
    return false;
  }

  const warning = warningHost(tab.url, [host]);
  return warning === host || warning === 'www.' + host;
}

export function verifiedCloseId(before: FocusTab, tabs: FocusTab[], host: string): number | null {
  if (!closeCandidate(before, host)) {
    return null;
  }

  const currentTab = tabs.find(t => t.id === before.id);
  if (!currentTab || !closeCandidate(currentTab, host)) {
    return null;
  }

  const hasIdenticalUrlAndWindow = currentTab.url === before.url && currentTab.windowId === before.windowId;
  if (!hasIdenticalUrlAndWindow) {
    return null;
  }

  const hasOtherValidTab = tabs.some(t =>
    t.windowId === before.windowId && t.id !== before.id &&
    typeof t.id === 'number' &&
    Number.isSafeInteger(t.id) && t.id >= 0 &&
    t.incognito === false
  );

  return hasOtherValidTab ? before.id ?? null : null;
}
