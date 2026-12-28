/**
 * How a harness says over ACP that a turn failed. telepathy passes its words on as they are.
 */

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const words = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** JSON-RPC's own names for an error, which say nothing about what went wrong. */
const GENERIC = /^(?:internal|server|unknown) error\.?$/i;

/**
 * The text of a JSON-RPC error. Codex answers a turn that hit a usage limit with "Internal error" and puts what
 * happened in `data.message`; other harnesses use `data` itself or `data.details`.
 */
export function rpcErrorText(error: { message?: unknown; data?: unknown }): string {
  const message = words(error.message);
  if (message && !GENERIC.test(message)) return message;
  const data = record(error.data);
  return words(error.data) ?? words(data.message) ?? words(data.details) ?? words(record(data.error).message) ?? message ?? 'request failed';
}

/**
 * codex-acp ends a turn that failed with `end_turn`, and says that it failed only to a client that declares this.
 * Without it, a lost connection reads as the agent's final message.
 */
export const CODEX_FAILURES = { _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } };

/** The failure in a prompt's answer or in a `session_info_update`, for a client that declared `CODEX_FAILURES`. */
export function sessionFailure(value: unknown): { severity: 'error' | 'warning'; text: string } | undefined {
  const failure = record(record(record(record(record(value)._meta).jetbrains).air).sessionFailure);
  const title = words(failure.title);
  if (!title) return undefined;
  const details = words(failure.details);
  return { severity: failure.severity === 'error' ? 'error' : 'warning', text: details ? `${title}\n${details}` : title };
}
