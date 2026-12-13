// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AppShell } from '../../components/layout/AppShell';
import { renderRuleInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';

afterEach(cleanup);

it('keeps every research view and settings directly available and labels the data source', () => {
  const navigate = vi.fn(), newChat = vi.fn();
  render(<AppShell activeView="builder" onNavigate={navigate} onNewChat={newChat} dataMode="demo">
    <h1>Strategy Builder</h1>
  </AppShell>);
  const primary = within(screen.getByRole('navigation', { name: 'Primary' }));
  const quick = within(screen.getByRole('navigation', { name: 'Quick navigation' }));
  expect(primary.getByRole('button', { name: 'Strategy builder' }).getAttribute('aria-current')).toBe('page');
  expect(quick.getByRole('button', { name: 'Build' }).getAttribute('aria-current')).toBe('page');
  for (const label of ['Conversation', 'Market scanner', 'Strategy builder', 'Backtest analytics', 'Saved strategies', 'Settings']) {
    fireEvent.click(primary.getByRole('button', { name: label }));
  }
  expect(navigate.mock.calls.flat()).toEqual(['chat', 'scanner', 'builder', 'results', 'library', 'settings']);
  expect(newChat).not.toHaveBeenCalled();
  expect(screen.getByText(/Generated prices and an illustrative stock list/)).toBeTruthy();
  fireEvent.click(quick.getByRole('button', { name: 'Chat' }));
  expect(navigate).toHaveBeenLastCalledWith('chat');
});

it('traps focus in the phone drawer and restores focus and scrolling after Escape and unmount', () => {
  const original = document.body.style.overflow;
  const { unmount } = render(<AppShell activeView="builder" onNavigate={vi.fn()} onNewChat={vi.fn()} dataMode="unknown">
    <p>Draft</p>
  </AppShell>);
  const open = screen.getByRole('button', { name: 'Open navigation' });
  fireEvent.click(open);
  const dialog = within(screen.getByRole('dialog', { name: 'Navigation menu' }));
  const first = dialog.getByRole('button', { name: 'Close navigation' });
  expect(document.activeElement).toBe(first);
  expect(document.body.style.overflow).toBe('hidden');
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  const last = dialog.getByRole('button', { name: 'Settings' });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(open);
  expect(document.body.style.overflow).toBe(original);
  fireEvent.click(open);
  unmount();
  expect(document.body.style.overflow).toBe(original);
});

it('focuses the chat prompt on bare slash without intercepting typing or modified shortcuts', () => {
  render(<AppShell activeView="chat" onNavigate={vi.fn()} onNewChat={vi.fn()} dataMode="real">
    <input aria-label="Notes" />
    <textarea aria-label="Research request" id="copilot-prompt" />
  </AppShell>);
  const notes = screen.getByLabelText('Notes');
  notes.focus();
  fireEvent.keyDown(notes, { key: '/' });
  expect(document.activeElement).toBe(notes);
  const focus = screen.getByRole('button', { name: 'Focus prompt' });
  focus.focus();
  fireEvent.keyDown(focus, { key: '/', ctrlKey: true });
  expect(document.activeElement).toBe(focus);
  fireEvent.keyDown(focus, { key: '/' });
  expect(document.activeElement).toBe(screen.getByLabelText('Research request'));
});

it.each([20, 35])('describes a %i-bar volume average using the actual period, not the internal ID', period => {
  const label = renderRuleInPlainLanguage(
    { leftIndicator: 'volume', operator: 'gt', rightIndicator: 'vol_sma_20' },
    [{ id: 'vol_sma_20', type: 'VOLUME_SMA', params: { period } }],
  );
  expect(label).toBe('Volume is greater than ' + period + '-bar average volume');
});
