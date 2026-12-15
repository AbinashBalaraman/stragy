import { z } from 'zod';
import { StrategySchema, validateStrategy } from '../strategy/schema';

/**
 * Contracts for the persistent, tool-using Stragy research agent.
 *
 * The browser sends its current workspace snapshot with every request. The
 * server validates it, runs the agent loop and returns a persisted assistant
 * message plus typed actions. Actions are executed by the browser through the
 * same local/verified callbacks the UI uses; the model never writes browser
 * storage directly and completed runs remain immutable.
 */

const revision = z.union([z.string().max(200_000), z.number().finite(), z.null()]);

const strategyInput = z.unknown().transform((raw, ctx) => {
  const checked = validateStrategy(raw);
  if (!checked.success || !checked.data) {
    ctx.addIssue({ code: 'custom', message: (checked.errors ?? ['Invalid strategy']).slice(0, 4).join('; ') });
    return z.NEVER;
  }
  return checked.data;
});

export const AgentViewSchema = z.enum(['chat', 'builder', 'results', 'scanner', 'library', 'settings']);
export type AgentView = z.infer<typeof AgentViewSchema>;

export const AgentImageSchema = z.strictObject({
  mime: z.enum(['image/png', 'image/jpeg']),
  // 5 MiB decoded is at most 6,990,508 base64 characters; keep a small ceiling.
  dataBase64: z.string().min(16).max(7_000_000),
}).strict();
export type AgentImage = z.infer<typeof AgentImageSchema>;

const runSummary = z.strictObject({
  runId: z.string().min(1).max(130),
  ticker: z.string().min(1).max(64),
  asOf: z.string().max(20).optional(),
  closedTrades: z.number().int().nonnegative().optional(),
  totalReturnPercent: z.number().finite().optional(),
  finalEquity: z.number().finite().optional(),
});

const symbolSchema = z.strictObject({
  id: z.number().int().positive(),
  ticker: z.string().min(1).max(64),
  name: z.string().max(200),
  exchange: z.enum(['NSE', 'BSE']),
});

export const AgentWorkspaceStateSchema = z.strictObject({
  view: AgentViewSchema.default('chat'),
  dataMode: z.enum(['demo', 'real', 'unknown']),
  strategy: strategyInput,
  strategyRevision: revision.optional(),
  ticker: z.string().max(64).optional(),
  screen: z.strictObject({
    strategy: strategyInput,
    universe: z.string().max(40),
    asOf: z.string().max(20).optional(),
    mode: z.enum(['demo', 'real']).optional(),
  }).optional(),
  lastResult: runSummary.extend({
    strategy: strategyInput.optional(),
    metrics: z.record(z.string(), z.unknown()).optional(),
  }).optional(),
  recentRuns: z.array(runSummary).max(8).default([]),
  library: z.array(z.strictObject({
    name: z.string().min(1).max(120),
    revisions: z.number().int().positive(),
    deleted: z.boolean().optional(),
  })).max(60).default([]),
  symbols: z.array(symbolSchema).max(300).default([]),
}).strict();
export type AgentWorkspaceState = z.infer<typeof AgentWorkspaceStateSchema>;

export const AgentActionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('apply_strategy'),
    strategy: StrategySchema,
    summary: z.string().min(1).max(1000),
  }),
  z.strictObject({
    type: z.literal('show_run'),
    runId: z.string().min(1).max(130),
    ticker: z.string().max(64).optional(),
    asOf: z.string().max(20).optional(),
    summary: z.string().max(1000).optional(),
  }),
  z.strictObject({
    type: z.literal('navigate'),
    view: AgentViewSchema,
    resultTab: z.enum(['overview', 'compare', 'robustness', 'costs', 'trades']).optional(),
    section: z.string().max(40).optional(),
  }),
  z.strictObject({
    type: z.literal('save_strategy'),
    strategy: StrategySchema,
    name: z.string().trim().min(1).max(80).optional(),
  }),
  z.strictObject({
    type: z.literal('save_tested'),
    name: z.string().trim().min(1).max(80).optional(),
  }),
  z.strictObject({
    type: z.literal('library'),
    operation: z.enum(['load', 'duplicate', 'restore', 'rename', 'delete']),
    name: z.string().min(1).max(200),
    revision: z.number().int().positive().optional(),
    newName: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({ type: z.literal('load_template'), templateId: z.string().min(1).max(120) }),
  z.strictObject({ type: z.literal('undo') }),
  z.strictObject({
    type: z.literal('download'),
    file: z.enum(['strategy-json', 'last-run-json', 'trades-csv']),
  }),
  z.strictObject({ type: z.literal('compare_recent') }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

export const AgentToolTraceSchema = z.strictObject({
  name: z.string().min(1).max(64),
  status: z.enum(['ok', 'error']),
  summary: z.string().max(500),
});
export type AgentToolTrace = z.infer<typeof AgentToolTraceSchema>;

export const AgentDisplayMessageSchema = z.strictObject({
  id: z.string().min(1).max(128),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(20_000),
  createdAt: z.string().datetime(),
  hasImage: z.boolean().optional(),
  toolTrace: z.array(AgentToolTraceSchema).max(24).optional(),
  actions: z.array(AgentActionSchema).max(12).optional(),
  methodLabel: z.string().max(400).optional(),
  warnings: z.array(z.string().max(2000)).max(20).optional(),
});
export type AgentDisplayMessage = z.infer<typeof AgentDisplayMessageSchema>;

export const AgentThreadSummarySchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().min(1).max(160),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  messageCount: z.number().int().nonnegative(),
});
export type AgentThreadSummary = z.infer<typeof AgentThreadSummarySchema>;

export const AgentThreadSchema = AgentThreadSummarySchema.extend({
  messages: z.array(AgentDisplayMessageSchema).max(300),
});
export type AgentThread = z.infer<typeof AgentThreadSchema>;

export const AgentClientIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
export const AgentThreadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const AgentChatRequestSchema = z.strictObject({
  clientId: AgentClientIdSchema,
  threadId: AgentThreadIdSchema.optional(),
  message: z.string().trim().min(1).max(4000),
  image: AgentImageSchema.optional(),
  state: AgentWorkspaceStateSchema,
});
export type AgentChatRequest = z.input<typeof AgentChatRequestSchema>;

export const AgentChatResponseSchema = z.strictObject({
  threadId: AgentThreadIdSchema,
  userMessage: AgentDisplayMessageSchema,
  assistantMessage: AgentDisplayMessageSchema,
  thread: AgentThreadSummarySchema,
  provider: z.strictObject({
    name: z.string().min(1).max(120),
    model: z.string().max(160).nullable(),
    aiGenerated: z.boolean(),
  }),
  warnings: z.array(z.string().max(2000)).max(20),
});
export type AgentChatResponse = z.infer<typeof AgentChatResponseSchema>;

export const AgentThreadCreateSchema = z.strictObject({
  clientId: AgentClientIdSchema,
  title: z.string().trim().min(1).max(160).optional(),
});
