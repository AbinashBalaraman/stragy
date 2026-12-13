// @vitest-environment jsdom
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../../components/settings/SettingsView';

const payload = {
  success: true, source: 'environment', provider: 'openrouter', model: 'google/gemma-4-31b-it:free',
  state: 'ready', ready: true, costPolicy: 'free-only', persistence: 'memory', updatedAt: null,
  keys: { settings: false, byProvider: { gemini: 'missing', openai: 'missing', openrouter: 'env', deepseek: 'missing', tokenrouter: 'missing' } },
  providers: [
    { provider: 'gemini', keyEnv: 'GEMINI_API_KEY', defaultModel: 'gemini-2.0-flash' },
    { provider: 'openrouter', keyEnv: 'OPENROUTER_API_KEY', defaultModel: null },
  ],
  freePins: [{ id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B', vision: true }],
};

function mockFetch(put: (body: unknown, headers: Record<string, string>) => unknown = () => payload) {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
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

describe('AI settings view', () => {
  it('shows what is in effect and never a key value', async () => {
    mockFetch();
    render(<SettingsView />);
    expect(await screen.findByText('In effect right now')).toBeTruthy();
    expect(screen.getAllByText('openrouter').length).toBeGreaterThan(0);
    expect(screen.getByText(/from the environment/)).toBeTruthy();
    expect(screen.queryByText(/fixture-key/)).toBeNull();
  });

  it('refuses to submit without the Stragy passphrase', async () => {
    const fetch = mockFetch();
    render(<SettingsView />);
    await screen.findByText('In effect right now');
    const save = screen.getByRole('button', { name: /Save/ });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save);
    expect(fetch.mock.calls.filter(call => (call[1] as RequestInit)?.method === 'PUT')).toHaveLength(0);
  });

  it('sends the passphrase header and the chosen model, then shows the saved source', async () => {
    let seen: { body?: unknown; headers?: Record<string, string> } = {};
    const fetch = mockFetch((body, headers) => {
      seen = { body, headers };
      return { ...payload, source: 'settings', model: 'google/gemma-4-31b-it:free' };
    });
    render(<SettingsView />);
    await screen.findByText('In effect right now');
    fireEvent.change(screen.getByLabelText(/Stragy passphrase/i), { target: { value: 'a'.repeat(32) } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'google/gemma-4-31b-it:free' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved/));
    expect(seen.body).toMatchObject({ provider: 'openrouter', model: 'google/gemma-4-31b-it:free' });
    expect(seen.headers?.['X-Stragy-AI-Access']).toBe('a'.repeat(32));
    expect(screen.getByText('this screen')).toBeTruthy();
  });

  it('shows the server refusal instead of pretending it saved', async () => {
    mockFetch(() => { throw new Error('unused'); });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return new Response(JSON.stringify({ error: { code: 'MODEL_NOT_PINNED', message: 'Free-only policy: choose one of the approved free pins. Nothing was changed.' } }), { status: 422, headers: { 'Content-Type': 'application/json' } });
      }
      return Response.json(payload);
    }));
    render(<SettingsView />);
    await screen.findByText('In effect right now');
    fireEvent.change(screen.getByLabelText(/Stragy passphrase/i), { target: { value: 'a'.repeat(32) } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('approved free pins'));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
