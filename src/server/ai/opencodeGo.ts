/**
 * OpenCode Go provider metadata.
 *
 * Endpoint: https://opencode.ai/inference/go/openai/v1 (OpenAI-compatible).
 * Key: OPENCODE_API_KEY. Models verified against the authenticated
 * /models catalog: https://opencode.ai/inference/go/openai/v1/models
 *
 * Only models proven zero-priced (cost.text.input/output price === 0) and
 * working with tool-result conversation history are accepted under free-only.
 * subq-savant-1.4-free is zero-priced but OpenCode Go's upstream rejects
 * tool-result history with HTTP 400, so it is not exposed.
 * The paid catalog remains available when the operator explicitly chooses a
 * non-free-only policy.
 */
export interface OpenCodeGoFreePin {
  id: string;
  label: string;
  vision: boolean;
}

export const OPENCODE_GO_FREE_PINS: readonly OpenCodeGoFreePin[] = [
  { id: 'muse-ember-1.1-free', label: 'Muse Ember 1.1 (OpenCode Go)', vision: true },
];

export const OPENCODE_GO_DEFAULT_MODEL = 'muse-ember-1.1-free';

export function openCodeGoFreePin(model: unknown): OpenCodeGoFreePin | undefined {
  return typeof model === 'string' ? OPENCODE_GO_FREE_PINS.find(pin => pin.id === model) : undefined;
}

export const isOpenCodeGoFreeModel = (model: unknown): boolean => Boolean(openCodeGoFreePin(model));

export const openCodeGoVisionPins = (): OpenCodeGoFreePin[] => OPENCODE_GO_FREE_PINS.filter(pin => pin.vision);
