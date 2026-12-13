import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { visitorLibrary } from '../../client/visitorLibrary';
import { STRATEGY_LIBRARY_KEY } from '../../client/strategyLibrary';
import { parseStrategy } from '../../client/workspace';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { StrategyAST } from '../../shared/strategy/types';

const base = parseStrategy(STRATEGY_TEMPLATES[0].strategy);
const date = '2026-12-11T12:00:00.000Z';
const row = (id: string, name: string, revision: number, patch: Partial<StrategyAST> = {}) => ({
  revision, savedAt: date, strategy: { ...base, ...patch, id, name },
});
const entry = (id: string, revisions: ReturnType<typeof row>[], deletedAt: string | null = null) =>
  ({ id, createdAt: date, revisions, deletedAt });
const original = () => [
  entry('sand', [row('sand', 'Sandstone Early', 1, { costs: { ...base.costs, slippageBps: 9 } }), row('sand', 'Sandstone', 2)]),
  entry('hill', [row('hill', 'Hilltop', 1)]),
  entry('trash', [row('trash', 'Trashed', 1)], date),
];
const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() };
const fetch = vi.fn();
const answer = (text: string) => visitorLibrary(text)?.message;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', fetch);
  storage.getItem.mockReset().mockReturnValue(JSON.stringify({ version:1, entries:original() }));
});
afterEach(() => {
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('read-only visitor library commands', () => {
  it('lists active strategies with the latest revision, never trash', () => {
    const result = answer('List my saved strategies');
    expect(result).toContain('2 saved strategies in this browser');
    expect(result).toContain('“Hilltop” · latest revision 1');
    expect(result).toContain('“Sandstone” · latest revision 2');
    expect(result).not.toContain('Trashed');
    expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(STRATEGY_LIBRARY_KEY);
  });

  it('lists original revision names, distinguishes latest and historical inspection, and uses real stored values', () => {
    const listed = answer('List revisions for saved strategy "Sandstone"');
    expect(listed).toContain('r1 · “Sandstone Early” · saved 2026-12-11 UTC');
    expect(listed).toContain('r2 · “Sandstone”');
    const historical = answer('Inspect saved strategy "Sandstone" revision 1');
    expect(historical).toContain('Saved “Sandstone Early” · revision 1');
    expect(historical).toContain('9 bps slippage');
    expect(historical).toContain('Builder is unchanged.');
    expect(answer('Inspect saved revision 1 of “Sandstone Early”')).toBe(historical);
    expect(answer('Show saved strategy “sandstone”')).toContain('Saved “Sandstone” · revision 2');
    expect(answer('Inspect saved strategy “Sandstone” revision 9')).toContain('That revision does not exist');
  });

  it('does not guess between exact duplicate or historical name collisions or inspect trashed entries', () => {
    storage.getItem.mockReturnValue(JSON.stringify({version:1,entries:[
      ...original(), entry('second',[row('second','Sandstone Early',1),row('second','Lake',2)]),
    ]}));
    expect(answer('Inspect saved strategy "Sandstone Early" revision 1')).toContain('Multiple saved copies');
    expect(answer('Inspect saved strategy "Sandstone" revision 1')).toContain('revision 1');
    expect(answer('Inspect saved strategy "Trashed"')).toContain('No saved copy');
    expect(answer('Inspect saved strategy "Sand"')).toContain('No saved copy');
  });

  it('distinguishes an empty library, corrupt bytes and browser storage denial without repairing or replacing them', () => {
    storage.getItem.mockReturnValueOnce(null).mockReturnValueOnce('not-json').mockImplementationOnce(() => { throw Error('private native error'); });
    expect(answer('List saved strategies')).toBe('No saved strategies in this browser.');
    expect(answer('List saved strategies')).toContain('original library is unchanged');
    expect(answer('Inspect saved strategy "Sandstone"')).toBe('My Strategies could not be read in this browser. Nothing changed.');
  });

  it.each(['List strategy templates','Show me strategy templates','List backtest templates',
    'Show the templates','Show me the templates','Show me the strategy templates'])('does not mistake generic text for a category: %s', text => {
    const list=answer(text);
    expect(list).toContain(STRATEGY_TEMPLATES.length+' built-in templates:');
    for (const template of STRATEGY_TEMPLATES) expect(list).toContain(template.id);
    expect(storage.getItem).not.toHaveBeenCalled();
  });
  it('lists built-in categories, filters exact categories, and inspects template details without touching storage', () => {
    const list = answer('List template categories');
    expect(list).toContain('Mean Reversion');
    expect(list).toContain('Trend Following');
    expect(answer('List templates')).toContain(STRATEGY_TEMPLATES.length + ' built-in');
    const reversion = STRATEGY_TEMPLATES.find(item => item.category === 'Mean Reversion')!;
    const breakout = STRATEGY_TEMPLATES.find(item => item.category === 'Breakout')!;
    expect(answer('List templates in Mean Reversion')).toContain(reversion.id);
    expect(answer('Show the Mean Reversion templates')).toContain(reversion.id);
    expect(answer('List templates in Mean Reversion')).not.toContain(breakout.id);
    expect(answer('List templates in Mean')).toContain('not an exact template category');
    const detail = answer('Inspect template ' + reversion.id);
    expect(detail).toContain(reversion.description);
    expect(detail).toContain('Nothing was loaded or run.');
    expect(answer('Inspect template "' + reversion.name + '"')).toBe(detail);
    expect(answer('Inspect template ' + reversion.id.slice(0, 5))).toContain('No unique template matches');
    expect(storage.getItem).not.toHaveBeenCalled();
  });

  it('clicks one local blob download containing the exact selected validated revision and revokes it', async () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture-only');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchor = { href:'', download:'', click:vi.fn(), remove:vi.fn() };
    const append = vi.fn();
    vi.stubGlobal('document', { createElement:vi.fn(() => anchor), body:{ appendChild:append } });
    const response = answer('Download saved strategy "Sandstone" revision 1 as JSON');
    expect(response).toBe('Requested a local JSON download for “Sandstone Early” revision 1.');
    expect(anchor.download).toBe('Sandstone_Early-r1.json');
    expect(anchor.href).toBe('blob:fixture-only');
    expect(append).toHaveBeenCalledExactlyOnceWith(anchor);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    const blob = create.mock.calls[0][0];
    if (!(blob instanceof Blob)) throw new Error('Expected a local JSON Blob');
    const contents = await blob.text();
    expect(JSON.parse(contents)).toEqual(JSON.parse(JSON.stringify(parseStrategy(original()[0].revisions[0].strategy))));
    expect(blob.type).toBe('application/json');
    expect(revoke).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:fixture-only');
  });

  it('refuses to initiate a download for ambiguity, unsupported format, non-exact revision or a negative command', () => {
    storage.getItem.mockReturnValue(JSON.stringify({version:1,entries:[...original(), entry('new',[row('new', 'Sandstone',1)])]}));
    const objectURL = vi.spyOn(URL, 'createObjectURL');
    expect(answer('Download saved strategy “Sandstone” as JSON')).toContain('Multiple saved copies');
    expect(answer('Download saved strategy “Hilltop” revision 2 as JSON')).toContain('revision does not exist');
    expect(answer('Download saved strategy “Hilltop” as CSV')).toContain('exact quoted name');
    expect(answer('Don’t download saved strategy “Hilltop” as JSON')).toBe('No library action taken.');
    expect(objectURL).not.toHaveBeenCalled();
  });

  it.each([
    'List saved strategies and upload them', 'List saved strategies\nExport them',
    'Download saved strategy Sandstone as JSON', 'Download saved strategy "Sandstone” as JSON',
    'Download saved strategy "Sandstone" as JSON and email it', 'Inspect saved strategy “Sand\u200bstone”',
    'Inspect saved strategy “Sandstone” unless it is recent', 'List templates; load a template',
  ])('refuses to read, export or forward a compound or ambiguous command: %s', message => {
    expect(answer(message)).toBeTruthy();
    expect(storage.getItem).not.toHaveBeenCalled();
  });

  it.each([
    'Open my saved strategies', 'Load saved strategy "Sandstone" revision 1',
    'Delete saved strategy "Sandstone"', 'Restore saved strategy "Trashed"',
    'Download my strategy as JSON', 'How did TCS close?', 'What is a momentum template?',
  ])('does not intercept separate visitor routes or research: %s', message => {
    expect(visitorLibrary(message)).toBeNull();
    expect(storage.getItem).not.toHaveBeenCalled();
  });
});
