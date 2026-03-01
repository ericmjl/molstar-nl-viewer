import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPluginUI } from 'molstar/lib/mol-plugin-ui';
import { DefaultPluginUISpec } from 'molstar/lib/mol-plugin-ui/spec';
import type { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import 'molstar/build/viewer/molstar.css';
import { runCommands } from './executor';
import { nlToCommands, OPENROUTER_MODELS } from './llm';
import {
  getApiKeys,
  addApiKey,
  removeApiKey,
  migrateFromLegacy,
  type ApiKeyEntry,
  type ApiKeyProvider,
} from './api-keys';

const OPENROUTER_API_KEY = import.meta.env.VITE_OPENROUTER_API_KEY as string | undefined;
const OPENROUTER_MODEL_STORAGE_KEY = 'openrouter_model_id';

function usePlugin(target: HTMLDivElement | null) {
  const [plugin, setPlugin] = useState<PluginUIContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!target) return;
    let mounted = true;
    createPluginUI(target, DefaultPluginUISpec())
      .then((p) => {
        if (mounted) setPlugin(p);
      })
      .catch((e) => {
        if (mounted) setError(e?.message ?? String(e));
      });
    return () => {
      mounted = false;
      setPlugin((p) => {
        if (p) p.dispose();
        return null;
      });
    };
  }, [target]);
  return { plugin, error };
}

function SettingsModal({
  open,
  onClose,
  keys,
  onKeysChange,
}: {
  open: boolean;
  onClose: () => void;
  keys: ApiKeyEntry[];
  onKeysChange: () => void;
}) {
  const [newLabel, setNewLabel] = useState('');
  const [newProvider, setNewProvider] = useState<ApiKeyProvider>('openrouter');
  const [newValue, setNewValue] = useState('');

  const handleAdd = () => {
    const label = newLabel.trim() || (newProvider === 'openrouter' ? 'OpenRouter' : 'OpenAI');
    if (!newValue.trim()) return;
    addApiKey({ label, provider: newProvider, value: newValue.trim() });
    onKeysChange();
    setNewLabel('');
    setNewValue('');
  };

  if (!open) return null;

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>API keys</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="key-list">
            {keys.map((k) => (
              <div key={k.id} className="key-row">
                <span className="input-label">{k.label}</span>
                <span className="provider-badge">{k.provider}</span>
                <span className="key-value" style={{ flex: 1, opacity: 0.8 }}>••••••••</span>
                <button
                  type="button"
                  className="btn-remove"
                  onClick={() => {
                    removeApiKey(k.id);
                    onKeysChange();
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <div className="add-key-form">
            <div className="form-row">
              <label>Label</label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="e.g. OpenRouter (work)"
              />
            </div>
            <div className="form-row">
              <label>Provider</label>
              <select
                value={newProvider}
                onChange={(e) => setNewProvider(e.target.value as ApiKeyProvider)}
              >
                <option value="openrouter">OpenRouter</option>
                <option value="openai">OpenAI</option>
              </select>
            </div>
            <div className="form-row">
              <label>Key</label>
              <input
                type="password"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder="sk-… or sk-or-v1-…"
              />
            </div>
            <button type="button" className="btn-add" onClick={handleAdd}>
              Add API key
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [viewerContainer, setViewerContainer] = useState<HTMLDivElement | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const { plugin, error } = usePlugin(viewerContainer);
  const [running, setRunning] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keys, setKeys] = useState<ApiKeyEntry[]>(() => {
    const migrated = migrateFromLegacy(OPENROUTER_API_KEY);
    return migrated.length > 0 ? migrated : getApiKeys();
  });
  const [selectedProvider, setSelectedProvider] = useState<ApiKeyProvider>(() => {
    const list = getApiKeys();
    return list[0]?.provider ?? 'openrouter';
  });
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(() => {
    const list = getApiKeys();
    const openrouter = list.find((k) => k.provider === 'openrouter');
    const openai = list.find((k) => k.provider === 'openai');
    const k = openrouter ?? openai ?? list[0];
    return k?.id ?? null;
  });
  const [modelId, setModelId] = useState(() =>
    typeof localStorage !== 'undefined'
      ? localStorage.getItem(OPENROUTER_MODEL_STORAGE_KEY) ?? OPENROUTER_MODELS[0].id
      : OPENROUTER_MODELS[0].id
  );

  const refreshKeys = () => setKeys(getApiKeys());

  const openrouterKeys = keys.filter((k) => k.provider === 'openrouter');
  const openaiKeys = keys.filter((k) => k.provider === 'openai');
  const selectedKey = keys.find((k) => k.id === selectedKeyId);
  const keysForProvider =
    selectedProvider === 'openrouter' ? openrouterKeys : openaiKeys;

  useEffect(() => {
    if (keysForProvider.length > 0 && !keysForProvider.some((k) => k.id === selectedKeyId)) {
      setSelectedKeyId(keysForProvider[0].id);
    }
    if (keys.length > 0 && !keys.some((k) => k.provider === selectedProvider)) {
      setSelectedProvider(keys[0].provider);
      setSelectedKeyId(keys[0].id);
    }
  }, [keys, selectedProvider, selectedKeyId, keysForProvider]);

  const log = (msg: string, isError?: boolean) => {
    if (!logRef.current) return;
    const entry = document.createElement('div');
    entry.className = 'log-entry' + (isError ? ' error' : ' success');
    entry.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    logRef.current.appendChild(entry);
    logRef.current.scrollTop = logRef.current.scrollHeight;
  };

  const run = async () => {
    const input = document.getElementById('nl-input') as HTMLTextAreaElement;
    const text = input?.value?.trim();
    if (!text) return;
    if (!plugin) {
      log('Viewer not ready yet.', true);
      return;
    }
    if (!selectedKey) {
      log('Add at least one API key in Settings.', true);
      return;
    }
    setRunning(true);
    try {
      log(`You: ${text}`);
      const commands = await nlToCommands(text, selectedKey.value, {
        provider: selectedKey.provider,
        modelId: selectedKey.provider === 'openrouter' ? modelId : undefined,
      });
      log(`Running ${commands.length} command(s)...`);
      await runCommands(plugin, commands, log);
      log('Done.');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(msg, true);
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <div className="layout">
        <aside className="controls">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="hint">
              {keys.length === 0
                ? 'Add API keys in Settings to run.'
                : `Using ${selectedKey?.label ?? '—'}.`}
            </span>
            <button
              type="button"
              className="btn-settings"
              onClick={() => setSettingsOpen(true)}
            >
              Settings
            </button>
          </div>
          <div className="input-group">
            <label htmlFor="nl-input">Natural language</label>
            <textarea
              id="nl-input"
              rows={3}
              placeholder="e.g. Load 3PTB&#10;Color all alpha helices red&#10;Select cysteines and show as sticks in blue"
            />
            <div className="actions">
              <button type="button" onClick={run} disabled={running || !plugin}>
                {running ? 'Running…' : 'Run'}
              </button>
            </div>
          </div>
          {keys.length > 0 && (
            <>
              <div className="input-group">
                <label htmlFor="provider-select">Provider</label>
                <select
                  id="provider-select"
                  className="select-input"
                  value={selectedProvider}
                  onChange={(e) => {
                    const p = e.target.value as ApiKeyProvider;
                    setSelectedProvider(p);
                    const list = p === 'openrouter' ? openrouterKeys : openaiKeys;
                    setSelectedKeyId(list[0]?.id ?? null);
                  }}
                >
                  {openrouterKeys.length > 0 && <option value="openrouter">OpenRouter</option>}
                  {openaiKeys.length > 0 && <option value="openai">OpenAI</option>}
                </select>
              </div>
              <div className="input-group">
                <label htmlFor="key-select">API key</label>
                <select
                  id="key-select"
                  className="select-input"
                  value={selectedKeyId ?? ''}
                  onChange={(e) => setSelectedKeyId(e.target.value || null)}
                >
                  {keysForProvider.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </div>
              {selectedProvider === 'openrouter' && (
                <div className="input-group">
                  <label htmlFor="model-select">Model</label>
                  <select
                    id="model-select"
                    className="select-input"
                    value={modelId}
                    onChange={(e) => {
                      const v = e.target.value;
                      setModelId(v);
                      try {
                        localStorage.setItem(OPENROUTER_MODEL_STORAGE_KEY, v);
                      } catch (_) {}
                    }}
                  >
                    {OPENROUTER_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}
          <div ref={logRef} id="log" className="log" />
        </aside>
        <main className="viewer-container">
          {error && (
            <div style={{ padding: 16, color: '#ff6b6b' }}>
              Viewer error: {error}
            </div>
          )}
          <div ref={setViewerContainer} id="molstar-root" style={{ width: '100%', height: '100%' }} />
        </main>
      </div>
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        keys={keys}
        onKeysChange={refreshKeys}
      />
    </>
  );
}

const root = document.getElementById('app');
if (root) createRoot(root).render(<App />);
