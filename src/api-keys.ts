/**
 * Multiple API keys stored in localStorage. Each key has a label and provider.
 */

export type ApiKeyProvider = 'openrouter' | 'openai';

export interface ApiKeyEntry {
  id: string;
  label: string;
  provider: ApiKeyProvider;
  value: string;
}

const STORAGE_KEY = 'nl_viewer_api_keys';

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function getApiKeys(): ApiKeyEntry[] {
  const raw = safeStorage()?.getItem(STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is ApiKeyEntry =>
        x != null &&
        typeof x.id === 'string' &&
        typeof x.label === 'string' &&
        (x.provider === 'openrouter' || x.provider === 'openai') &&
        typeof x.value === 'string'
    );
  } catch {
    return [];
  }
}

export function setApiKeys(keys: ApiKeyEntry[]): void {
  safeStorage()?.setItem(STORAGE_KEY, JSON.stringify(keys));
}

export function addApiKey(entry: Omit<ApiKeyEntry, 'id'>): ApiKeyEntry {
  const keys = getApiKeys();
  const id = `key-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const newEntry: ApiKeyEntry = { ...entry, id };
  setApiKeys([...keys, newEntry]);
  return newEntry;
}

export function updateApiKey(id: string, patch: Partial<Omit<ApiKeyEntry, 'id'>>): void {
  const keys = getApiKeys();
  const next = keys.map((k) => (k.id === id ? { ...k, ...patch } : k));
  setApiKeys(next);
}

export function removeApiKey(id: string): void {
  setApiKeys(getApiKeys().filter((k) => k.id !== id));
}

/** One-time migration: import legacy single OpenAI key and optional env OpenRouter key into multi-key storage. */
export function migrateFromLegacy(openRouterEnvKey?: string): ApiKeyEntry[] {
  const storage = safeStorage();
  const existing = getApiKeys();
  if (existing.length > 0) return existing;

  const migrated: ApiKeyEntry[] = [];
  const legacyOpenAI = storage?.getItem('openai_api_key');
  if (legacyOpenAI?.trim()) {
    migrated.push({
      id: `key-legacy-openai-${Date.now()}`,
      label: 'OpenAI (imported)',
      provider: 'openai',
      value: legacyOpenAI.trim(),
    });
  }
  if (openRouterEnvKey?.trim()) {
    migrated.push({
      id: `key-env-openrouter-${Date.now()}`,
      label: 'OpenRouter (from env)',
      provider: 'openrouter',
      value: openRouterEnvKey.trim(),
    });
  }
  if (migrated.length > 0) {
    setApiKeys(migrated);
    return migrated;
  }
  return [];
}
