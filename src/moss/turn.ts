import { agentLabel } from '../core/agents.ts';
import { formatAsUserTurn, formatForReading, type Message } from '../core/messages.ts';
import { escapeTelepathyTags } from '../core/tags.ts';

/** The plugin's id in MOSS. An address there is this, a colon and telepathy's own address. */
export const MOSS_PLUGIN_ID = 'telepathy';

/** MOSS takes at most 16,000 characters of a plugin's message. */
const TURN_MAX = 15_500;

const oneLine = (text: string, max: number) => text.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, max);

/** Who wrote it, as MOSS shows it beside the message. */
export const senderLine = (msg: Message) => oneLine(`${agentLabel(msg.from.agent)} session ${msg.from.address}`, 120);

const replyTo = (msg: Message) => `use SendMessage with to: "${MOSS_PLUGIN_ID}:${escapeTelepathyTags(msg.from.address)}"`;

/** A delivered message, read again. */
export const mossReading = (msg: Message) => formatForReading(msg, `to reply, ${replyTo(msg)}`);

/** The message as a bot or session in MOSS reads it: telepathy's usual wrapping, answered with MOSS's own SendMessage. */
export function mossTurn(msg: Message): string {
  const reply = `To reply, ${replyTo(msg)}.`;
  const whole = formatAsUserTurn(msg, reply);
  if (whole.length <= TURN_MAX) return whole;
  const more = `\n\n[The message goes on: ${msg.body.length} characters in all. Read it in full with telepathy's read_messages tool, id "${msg.id}".]`;
  // Escaping can lengthen the text, so what is cut is measured on the finished turn.
  let keep = msg.body.length;
  for (;;) {
    keep = Math.max(0, keep - Math.max(200, formatAsUserTurn({ ...msg, body: msg.body.slice(0, keep) + more }, reply).length - TURN_MAX));
    const cut = formatAsUserTurn({ ...msg, body: msg.body.slice(0, keep) + more }, reply);
    if (cut.length <= TURN_MAX || keep === 0) return cut;
  }
}
