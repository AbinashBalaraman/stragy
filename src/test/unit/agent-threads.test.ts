import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normaliseRecord, openAgentThreadStore, trimModelHistory, type AgentThreadRecord, type StoredModelMessage } from '../../server/ai/agentThreads';

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.map(dir => rm(dir, { recursive: true, force: true })));
  temporary.length = 0;
});

describe('agent thread storage', () => {
  it('persists threads to a file across store instances and scopes them by client', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stragy-agent-'));
    temporary.push(dir);
    const filePath = path.join(dir, 'threads.json');
    const first = await openAgentThreadStore({ filePath });
    const thread = await first.create('client-0001', 'Persistent thread');
    await first.save({
      ...thread,
      messages: [
        { id: 'u1', role: 'user', text: 'Change stop loss to 3%', createdAt: new Date().toISOString() },
        { id: 'a1', role: 'assistant', text: 'Done.', createdAt: new Date().toISOString() },
      ],
      modelHistory: [{ role: 'user', content: 'Change stop loss to 3%' }, { role: 'assistant', content: 'Done.' }],
    });
    await first.close();

    const reopened = await openAgentThreadStore({ filePath });
    const listed = await reopened.list('client-0001');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: thread.id, title: 'Persistent thread', messageCount: 2 });
    const loaded = await reopened.get('client-0001', thread.id);
    expect(loaded?.messages[1].text).toBe('Done.');
    expect(await reopened.get('client-0002', thread.id)).toBeNull();
    await reopened.delete('client-0001', thread.id);
    expect(await reopened.list('client-0001')).toEqual([]);
  });

  it('trims the oldest model history while keeping a valid tool-call block', () => {
    const messages: StoredModelMessage[] = Array.from({ length: 170 }, (_, index) => ({ role: 'user' as const, content: 'turn ' + index }));
    messages.push(
      { role: 'assistant' as const, content: '', tool_calls: [{ id: 'call-1', type: 'function' as const, function: { name: 'edit_strategy', arguments: '{}' } }] },
      { role: 'tool' as const, tool_call_id: 'call-1', name: 'edit_strategy', content: '{"ok":true}' },
    );
    const trimmed = trimModelHistory(messages);
    expect(trimmed.length).toBeLessThanOrEqual(160);
    expect(trimmed[0].role).toBe('user');
    expect(trimmed.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call-1' });
  });

  it('normalises oversized records without dropping schema-valid display messages', () => {
    const record: AgentThreadRecord = {
      id: 'thread-1', clientId: 'client-0001', title: 'x'.repeat(300),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      messages: [{ id: 'm1', role: 'assistant', text: 'reply', createdAt: new Date().toISOString() }],
      modelHistory: [],
    };
    expect(normaliseRecord(record).title).toHaveLength(160);
  });
});
