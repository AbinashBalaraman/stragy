// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AnswerCard } from '../../frontend/components/AnswerCard';
import type { ViewMessage } from '../../frontend/opencode/sessionStore';

afterEach(cleanup);

const props = {
  sessionId: 'ses_1',
  resolvedApprovals: {},
  onApprovalResolved: vi.fn(),
  onSend: vi.fn(),
  onRegenerate: vi.fn(),
  busy: false,
  lang: 'en' as const,
};

/** The shape that produced the "empty message" report: a turn cut off after a tool. */
const toolOnly: ViewMessage = {
  id: 'm1',
  role: 'assistant',
  text: '',
  imageUris: [],
  tools: [{ id: 't1', name: 'get_quote', status: 'success', output: { price: 1103.4 } }],
  time: Date.now(),
};

const answered: ViewMessage = {
  id: 'm2',
  role: 'assistant',
  text: 'Infosys is at ₹1,103.40, up 0.49%.',
  imageUris: [],
  tools: [],
  time: Date.now(),
};

describe('AnswerCard — tool-only turn', () => {
  it('shows the step that ran and drops answer-only actions when there is no prose', () => {
    render(<AnswerCard message={toolOnly} time="18:57" {...props} />);
    expect(screen.getByTestId('research-details')).toBeTruthy();
    expect(screen.getByTestId('tool-row')).toBeTruthy();
    expect(screen.queryByTestId('copy-answer')).toBeNull();
    expect(screen.queryByTestId('regenerate-answer')).toBeNull();
    expect(screen.queryByTestId('followups')).toBeNull();
  });

  it('opens the research block so the turn is not a bare frame', () => {
    render(<AnswerCard message={toolOnly} time="18:57" {...props} />);
    const details = screen.getByTestId('research-details') as HTMLDetailsElement;
    expect(details.open).toBe(true);
  });

  it('keeps Copy, Regenerate and follow-ups for a real answer', () => {
    render(<AnswerCard message={answered} time="19:03" {...props} />);
    expect(screen.getByTestId('copy-answer')).toBeTruthy();
    expect(screen.getByTestId('regenerate-answer')).toBeTruthy();
    expect(screen.getByTestId('followups')).toBeTruthy();
  });

  it('puts the clock at the foot of the message, not in the STRAGY header', () => {
    render(<AnswerCard message={answered} time="19:03" {...props} />);
    expect(screen.getByTestId('answer-time').textContent).toBe('19:03');
    expect(document.querySelector('.amark .ts')).toBeNull();
  });

  it('still shows the clock for a tool-only turn', () => {
    render(<AnswerCard message={toolOnly} time="18:57" {...props} />);
    expect(screen.getByTestId('answer-time').textContent).toBe('18:57');
  });
});

describe('AnswerCard — streaming shape reserves the finished layout', () => {
  it('renders the clock, an empty foot and inert follow-ups so the swap is height-neutral', () => {
    render(<AnswerCard message={answered} time="19:03" streaming {...props} busy />);
    // The clock is present while streaming (not only after the turn settles).
    expect(screen.getByTestId('answer-time').textContent).toBe('19:03');
    // The foot and follow-up rows are reserved up front; the follow-ups are
    // hidden and inert until the turn settles, so nothing moves on handoff.
    const foot = document.querySelector('.answer-foot');
    expect(foot).toBeTruthy();
    expect(foot?.getAttribute('aria-hidden')).toBe('true');
    const followups = screen.getByTestId('followups');
    expect(followups.getAttribute('aria-hidden')).toBe('true');
    expect(followups.style.visibility).toBe('hidden');
    // No hover actions leak into the streaming row.
    expect(screen.queryByTestId('copy-answer')).toBeNull();
    expect(screen.queryByTestId('regenerate-answer')).toBeNull();
  });
});
