// @vitest-environment jsdom
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../../components/settings/SettingsView';

const pass = 'fixture-settings-password';
const payload = {
  success: true, source: 'environment', provider: 'openrouter', model: 'google/gemma-4-31b-it:free',
  state: 'ready', ready: true, costPolicy: 'free-only', persistence: 'memory', updatedAt: null,
  keys: { settings: false, byProvider: { gemini: 'missing', openai: 'missing', openrouter: 'env', deepseek: 'missing', tokenrouter: 'missing', 'opencode-go': 'env' } },
  providers: [
    { provider: 'gemini', keyEnv: 'GEMINI_API_KEY', defaultModel: 'gemini-2.0-flash' },
    { provider: 'openrouter', keyEnv: 'OPENROUTER_API_KEY', defaultModel: null },
    { provider: 'opencode-go', keyEnv: 'OPENCODE_API_KEY', defaultModel: 'muse-ember-1.1-free' },
  ],
  freePins: [{ id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B', vision: true }],
  openCodeGoPins: [{ id: 'muse-ember-1.1-free', label: 'Muse Ember 1.1 (OpenCode Go)', vision: true }],
};

function mockFetch(put: (body: unknown, headers: Record<string, string>) => unknown = () => payload, acceptPassword = pass) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v2/ai/unlock') {
      if ((init?.headers as Record<string, string>)?.['X-Stragy-AI-Access'] !== acceptPassword) {
        return new Response(JSON.stringify({ error: { message: 'Wrong password.' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }
      return Response.json({ success: true });
    }
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      return Response.json(put(body, init.headers as Record<string, string>));
    }
    if (init?.method === 'DELETE') return Response.json({ ...payload, source: 'environment' });
    return Response.json(payload);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function unlock() {
  fireEvent.change(screen.getByLabelText('Settings password'), { target: { value: pass } });
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  await screen.findByText('In effect right now');
}

describe('AI settings view', () => {
  it('keeps the settings screen locked until the password is entered', async () => {
    const fetch = mockFetch();
    render(<SettingsView />);
    expect(screen.getByText('Settings locked')).toBeTruthy();
    expect(screen.queryByText('In effect right now')).toBeNull();
    expect(fetch.mock.calls.filter(call => call[0] === '/api/v2/ai/settings')).toHaveLength(0);
    await unlock();
    expect(screen.getAllByText('OpenRouter').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/from the environment/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/fixture-key/)).toBeNull();
  });

  it('refuses a wrong password and never reveals settings', async () => {
    const fetch = mockFetch();
    render(<SettingsView />);
    fireEvent.change(screen.getByLabelText('Settings password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Wrong password');
    expect(screen.queryByText('In effect right now')).toBeNull();
    expect(fetch.mock.calls.filter(call => call[0] === '/api/v2/ai/settings')).toHaveLength(0);
  });

  it('sends the chosen provider and model and shows OpenCode Go free pins', async () => {
    let seen: { body?: unknown; headers?: Record<string, string> } = {};
    mockFetch((body, headers) => {
      seen = { body, headers };
      return { ...payload, source: 'settings', provider: 'opencode-go', model: 'muse-ember-1.1-free' };
    });
    render(<SettingsView />);
    await unlock();
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'opencode-go' } });
    expect(screen.getByText(/muse-ember-1\.1-free/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'muse-ember-1.1-free' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved/));
    expect(seen.body).toMatchObject({ provider: 'opencode-go', model: 'muse-ember-1.1-free' });
    expect(seen.headers?.['X-Stragy-AI-Access']).toBe(pass);
    expect(screen.getByText('this screen')).toBeTruthy();
  });

  it('shows the server refusal instead of pretending it saved', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v2/ai/unlock') return Response.json({ success: true });
      if (init?.method === 'PUT') {
        return new Response(JSON.stringify({ error: { code: 'MODEL_NOT_PINNED', message: 'Free-only policy: choose one of the approved free pins. Nothing was changed.' } }), { status: 422, headers: { 'Content-Type': 'application/json' } });
      }
      return Response.json(payload);
    }));
    render(<SettingsView />);
    await unlock();
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('approved free pins'));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
