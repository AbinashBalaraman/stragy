import { AsyncLocalStorage } from 'node:async_hooks';

// All HTTP requests in gated mode start local-only. Only an explicitly opted-in
// conversation request may unlock the external adapter, never a global switch.
export const openRouterConsent = new AsyncLocalStorage<'locked' | 'disabled' | 'allowed'>();
