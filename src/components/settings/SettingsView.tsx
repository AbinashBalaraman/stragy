import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react';
import { readJson, ApiError } from '../../client/api';

interface ProviderOption { provider: string; keyEnv: string; defaultModel: string | null }
interface FreePin { id: string; label: string; vision: boolean }
interface SettingsViewState {
  source: 'settings' | 'environment';
  provider: string; model: string | null; state: string; ready: boolean;
  costPolicy: string; persistence: 'postgres' | 'file' | 'memory'; updatedAt: string | null;
  keys: { settings: boolean; byProvider: Record<string, 'settings' | 'env' | 'missing'> };
  providers: ProviderOption[]; freePins: FreePin[];
}

const label = 'text-xs font-medium uppercase tracking-wide text-neutral-400';
const field = 'mt-1 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600';
const button = 'rounded-lg border border-neutral-700 px-3 py-2 text-sm text-neutral-100 disabled:opacity-40';

const stateTone = (ready: boolean) => ready ? 'text-emerald-300' : 'text-amber-300';

export function SettingsView() {
  const [data, setData] = useState<SettingsViewState | null>(null);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setError('');
    try {
      const response = await fetch('/api/v2/ai/settings', { headers: { Accept: 'application/json' } });
      const next = await readJson(response) as unknown as SettingsViewState;
      setData(next);
      setProvider(next.provider);
      setModel(next.model ?? '');
      setApiKey(''); setClearKey(false);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not read AI settings.');
    }
  };

  useEffect(() => { void load(); }, []);

  const pins = data?.freePins ?? [];
  const selectedProvider = useMemo(() => data?.providers.find(option => option.provider === provider), [data, provider]);
  const write = async (method: 'PUT' | 'DELETE') => {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/v2/ai/settings', {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Stragy-AI-Access': passphrase },
        body: method === 'PUT' ? JSON.stringify({ provider, model: model || null, apiKey: apiKey || undefined, clearKey }) : undefined,
      });
      const next = await readJson(response) as unknown as SettingsViewState;
      setData(next); setProvider(next.provider); setModel(next.model ?? '');
      setApiKey(''); setClearKey(false);
      setNotice(method === 'PUT' ? 'Saved. New requests use this provider and model.' : 'Cleared. Back to the deployed environment.');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not save AI settings.');
    } finally { setBusy(false); }
  };

  return <section aria-label="AI settings" className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6">
    <header className="flex items-start justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold text-neutral-100">AI settings</h1>
        <p className="mt-1 text-sm text-neutral-400">
          Choose the provider and model this app uses. Reads are public; changes need the Stragy passphrase set on the server.
        </p>
      </div>
      <button type="button" className={button} onClick={() => void load()} disabled={busy}>
        <RefreshCw size={14} className="mr-1 inline" aria-hidden="true" /> Reload
      </button>
    </header>

    {error && <p role="alert" className="rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-900 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200">{notice}</p>}

    <div className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-4">
      <h2 className="text-sm font-semibold text-neutral-200">In effect right now</h2>
      {!data ? <p className="mt-2 text-sm text-neutral-400">Reading…</p> : <>
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <dt className={label}>Provider</dt><dd className="text-neutral-100">{data.provider}</dd>
          <dt className={label}>Model</dt><dd className="text-neutral-100">{data.model ?? 'none'}</dd>
          <dt className={label}>State</dt><dd className={stateTone(data.ready)}>{data.state}{data.ready ? '' : ' · not usable yet'}</dd>
          <dt className={label}>Cost policy</dt><dd className="text-neutral-100">{data.costPolicy}</dd>
          <dt className={label}>Chosen by</dt><dd className="text-neutral-100">{data.source === 'settings' ? 'this screen' : 'deployed environment'}</dd>
          <dt className={label}>Saved in</dt><dd className="text-neutral-100">{data.persistence === 'postgres' ? 'the database — survives deploys and restarts' : data.persistence === 'file' ? 'a settings file on the server disk' : 'memory only — resets on restart and on the next deploy'}</dd>
        </dl>
        {!data.ready && <p className="mt-3 flex items-start gap-2 text-xs text-amber-200">
          <ShieldAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          Not usable yet means the app falls back to local heuristics instead of sending anything to a model. A missing key or a model the policy does not allow will do that.
        </p>}
      </>}
    </div>

    <form className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-4" onSubmit={event => { event.preventDefault(); void write('PUT'); }}>
      <h2 className="text-sm font-semibold text-neutral-200">Change it</h2>

      <label className="mt-3 block">
        <span className={label}>Provider</span>
        <select aria-label="Provider" className={field} value={provider} onChange={event => {
          const next = event.target.value;
          setProvider(next);
          const option = data?.providers.find(entry => entry.provider === next);
          setModel(option?.defaultModel ?? '');
        }}>
          <option value="none">none — local heuristics only</option>
          {(data?.providers ?? []).map(option => <option key={option.provider} value={option.provider}>{option.provider}</option>)}
        </select>
      </label>

      <label className="mt-3 block">
        <span className={label}>Model</span>
        <input aria-label="Model" className={field} value={model} onChange={event => setModel(event.target.value)}
          placeholder={selectedProvider?.defaultModel ?? 'exact model id'} list="ai-model-pins" autoComplete="off" />
        <datalist id="ai-model-pins">{pins.map(pin => <option key={pin.id} value={pin.id}>{pin.label}{pin.vision ? ' · reads charts' : ''}</option>)}</datalist>
      </label>

      {provider === 'openrouter' && pins.length > 0 && <p className="mt-2 text-xs text-neutral-400">
        Under the free-only policy only these pins are accepted: {pins.map(pin => pin.id).join(', ')}. Anything else is refused before a prompt is sent.
      </p>}

      <label className="mt-3 block">
        <span className={label}>API key for {selectedProvider?.keyEnv ?? 'this provider'}</span>
        <input aria-label="API key" className={field} type="password" value={apiKey} onChange={event => setApiKey(event.target.value)}
          placeholder={data && provider !== 'none' && data.keys.byProvider[provider] !== 'missing' ? 'already set — leave blank to keep' : 'paste the provider key'} autoComplete="off" spellCheck={false} />
        <span className="mt-1 block text-xs text-neutral-500">
          Keys entered here stay in memory for this process and are never written to disk. Set the environment variable when a key must survive a restart.
        </span>
      </label>

      {provider !== 'none' && <label className="mt-2 flex items-center gap-2 text-xs text-neutral-300">
        <input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)} />
        Remove the key saved in this process
      </label>}

      <label className="mt-4 block">
        <span className={label}><KeyRound size={12} className="mr-1 inline" aria-hidden="true" />Stragy passphrase</span>
        <input aria-label="Stragy passphrase" className={field} type="password" value={passphrase} onChange={event => setPassphrase(event.target.value)}
          placeholder="STRAGY_AI_ACCESS_TOKEN" autoComplete="off" spellCheck={false} />
        <span className="mt-1 block text-xs text-neutral-500">Required for changes. Without it the server refuses writes, even from this screen.</span>
      </label>

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={busy || !passphrase}>
          <CheckCircle2 size={14} className="mr-1 inline" aria-hidden="true" /> Save
        </button>
        <button type="button" className={button} disabled={busy || !passphrase}
          onClick={() => { if (confirm('Clear the saved choice and fall back to the deployed environment?')) void write('DELETE'); }}>
          Reset to environment
        </button>
      </div>
    </form>

    <div className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-4">
      <h2 className="text-sm font-semibold text-neutral-200">Keys this process can see</h2>
      <ul className="mt-2 space-y-1 text-sm text-neutral-300">
        {Object.entries(data?.keys.byProvider ?? {}).map(([name, source]) =>
          <li key={name}><span className="font-mono text-xs text-neutral-400">{name}</span> — {
            source === 'settings' ? 'set on this screen' : source === 'env' ? 'from the environment' : 'not set'
          }</li>)}
      </ul>
      <p className="mt-2 text-xs text-neutral-500">Values are never returned to the browser, only where they came from.</p>
    </div>
  </section>;
}
