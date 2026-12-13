import { z } from 'zod';
import { StrategySchema } from '../shared/strategy/schema';

// A chart or a model reply cannot supply a runnable plan. Only a validated
// typed scan, bound to the just-returned list, can feed the next review.
export const scanHandoff = z.object({
  kind:z.literal('scan'), jobId:z.string().min(1).max(160), strategy:StrategySchema,
  rows:z.array(z.object({
    ticker:z.string().min(1).max(64),symbolId:z.number().int().positive(),
    through:z.iso.date(),source:z.enum(['DETERMINISTIC_DEMO_V1','DETERMINISTIC_DEMO_V1_STAGED_OVERLAY']),
  })).max(100),
});
export type ScanHandoff = z.output<typeof scanHandoff>;
