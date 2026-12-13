import { z } from 'zod';
import { StoredConversationSchema, type Conversation } from './researchMemory';

export const PINNED_KEY = 'stragy_named_chats_v1';
export const MAX_PINNED = 12;
const MAX_BYTES = 1024 * 1024;
const sensitive = /\bsk-[a-zA-Z0-9_-]{8,}|\bBearer\s+\S+|\b(?:password|passphrase|api[_ -]?key)\s*[:=]/i;
const savedSchema = z.object({
  id: z.uuid(), name: z.string().trim().min(1).max(80), savedAt: z.iso.datetime(),
  chat: StoredConversationSchema,
}).strict().refine(x => x.chat.messages.length > 0 && !sensitive.test(x.name) &&
  !sensitive.test(JSON.stringify(x.chat)));
const list = z.array(savedSchema).max(MAX_PINNED).refine(items =>
  new Set(items.map(x => x.id)).size === items.length);
export type PinnedChat = z.infer<typeof savedSchema>;
export type PinAction = {kind:'save'; name:string; conversation:Conversation} | {kind:'delete'; id:string};
type Lock = {request<T>(key:string, work:()=>T):Promise<T>};

/** Read only allowlisted text and validated screen context. Never infer a live action from chat text. */
export function readPinned(storage:Storage):PinnedChat[] {
  const raw = storage.getItem(PINNED_KEY);
  if (raw === null) return [];
  if (raw.length * 2 <= MAX_BYTES) {
    try { return list.parse(JSON.parse(raw)); } catch { /* nothing gets repaired on read */ }
  }
  throw new Error('Saved chats could not be read. The originals are untouched.');
}

export async function changePinned(storage:Storage, action:PinAction, locks:Lock|undefined = navigator.locks) {
  if (!locks) throw new Error('Saving requires a browser with cross-tab protection.');
  let pin:PinnedChat|undefined;
  if (action.kind === 'save') {
    const result = savedSchema.safeParse({
      id:crypto.randomUUID(), name:action.name, savedAt:new Date().toISOString(),
      chat:{version:3, messages:action.conversation.messages.slice(-40), context:action.conversation.context},
    });
    if (!result.success) throw new Error('Use a short name and valid messages without credentials.');
    pin = result.data;
  }
  return locks.request(PINNED_KEY, () => {
    const current = readPinned(storage);
    if (pin && current.length >= MAX_PINNED) throw new Error('All 12 slots are full. Remove a saved copy first.');
    if (action.kind === 'delete' && !current.some(x => x.id === action.id)) {
      throw new Error('That copy is no longer saved. Reopen Saved chats to refresh.');
    }
    const next = list.parse(action.kind === 'delete' ? current.filter(x => x.id !== action.id) : [pin,...current]);
    const raw = JSON.stringify(next);
    if (raw.length * 2 > MAX_BYTES) throw new Error('The 1 MiB limit was reached. No earlier chats were removed.');
    if (next.length) storage.setItem(PINNED_KEY,raw); else storage.removeItem(PINNED_KEY);
    return next;
  });
}
