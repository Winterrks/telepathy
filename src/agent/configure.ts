/**
 * What `session/new` offers, and how a started agent gets its mode, model and effort. Agents describe these
 * as `configOptions` (`category` mode, model, thought_level) set with `session/set_config_option`; older ones
 * as `modes` and `models`, set with `session/set_mode` and `session/set_model`.
 */

export interface Choice {
  value: string;
  name?: string;
  description?: string;
}

interface ConfigOption {
  id: string;
  category?: string;
  current?: string;
  options: Choice[];
}

export interface Offer {
  mode?: { configId?: string; current?: string; choices: Choice[] };
  model?: { configId?: string; current?: string; choices: Choice[] };
  effort?: { configId: string; current?: string; choices: Choice[] };
}

function flatten(options: unknown): Choice[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((item) => {
    const entry = (item ?? {}) as { value?: unknown; name?: unknown; description?: unknown; options?: unknown };
    if (Array.isArray(entry.options)) return flatten(entry.options);
    return typeof entry.value === 'string'
      ? [{
          value: entry.value,
          name: typeof entry.name === 'string' ? entry.name : undefined,
          ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
        }]
      : [];
  });
}

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Which version a model id stands for, when the id has none: Claude Code's `opus` is named "Opus 5.6", and its
 * `default` says which model that is only in its description. Undefined for an id with a version of its own.
 */
export function modelName(choice: Choice): string | undefined {
  if (/\d/.test(choice.value)) return undefined;
  const isDefault = /^default\b/i.test(choice.name ?? choice.value);
  const name = (isDefault ? choice.description?.split(' · ')[0] : choice.name)?.replace(/\s+/g, ' ').trim();
  return name && name.length <= 60 && /\d/.test(name) ? name : undefined;
}

/** "Opus 5.6" and `claude-opus-5-6` are the same model. */
const nameKey = (text: string) => words(text).filter((word) => word !== 'claude').join(' ');

/** `opus (Opus 5.6)`, or the bare id when it says enough. */
export function modelLabel(choices: Choice[], value: string): string {
  const choice = choices.find((c) => c.value === value);
  const name = choice && modelName(choice);
  return name ? `${value} (${name})` : value;
}

export function readOffer(created: unknown): Offer {
  const root = (created ?? {}) as {
    configOptions?: unknown;
    modes?: { availableModes?: { id?: unknown; name?: unknown }[] };
    models?: { currentModelId?: unknown; availableModels?: { modelId?: unknown; name?: unknown }[] };
  };
  const options: ConfigOption[] = Array.isArray(root.configOptions)
    ? root.configOptions.flatMap((raw) => {
        const o = (raw ?? {}) as { id?: unknown; category?: unknown; currentValue?: unknown; options?: unknown };
        return typeof o.id === 'string' ? [{ id: o.id, current: typeof o.currentValue === 'string' ? o.currentValue : undefined, category: typeof o.category === 'string' ? o.category : undefined, options: flatten(o.options) }] : [];
      })
    : [];
  const byCategory = (category: string) => options.find((o) => o.category === category) ?? options.find((o) => o.id === category);
  const offer: Offer = {};
  const mode = byCategory('mode');
  if (mode) offer.mode = { configId: mode.id, current: mode.current, choices: mode.options };
  else if (root.modes?.availableModes?.length) {
    offer.mode = {
      choices: root.modes.availableModes.flatMap((m) => (typeof m.id === 'string' ? [{ value: m.id, name: typeof m.name === 'string' ? m.name : undefined }] : [])),
    };
  }
  const model = byCategory('model');
  if (model) offer.model = { configId: model.id, current: model.current, choices: model.options };
  else if (root.models?.availableModels?.length) {
    offer.model = {
      current: typeof root.models.currentModelId === 'string' ? root.models.currentModelId : undefined,
      choices: root.models.availableModels.flatMap((m) => (typeof m.modelId === 'string' ? [{ value: m.modelId, name: typeof m.name === 'string' ? m.name : undefined }] : [])),
    };
  }
  const effort = byCategory('thought_level') ?? options.find((o) => /^(?:reasoning[-_]?effort|effort|thinking[-_]?level)$/i.test(o.id));
  if (effort) offer.effort = { configId: effort.id, current: effort.current, choices: effort.options };
  return offer;
}

/** The last segment of an id like `https://…/session-modes#autopilot`, lowercased. */
const tail = (value: string) => value.toLowerCase().split(/[#/]/).pop() ?? '';

/**
 * The harness's auto mode: one named `auto`, then Copilot's `autopilot`, then Devin's `smart`. Never a
 * bypass or yolo mode: those approve everything, and auto is what was asked for.
 */
export function autoMode(choices: Choice[]): string | undefined {
  // Codex's "Auto review" is its `agent` mode; Cursor's `agent` asks about every command, so the name decides.
  for (const wanted of ['auto', 'autopilot', 'smart', 'auto review']) {
    const hit = choices.find((c) => tail(c.value) === wanted || c.name?.toLowerCase() === wanted);
    if (hit) return hit.value;
  }
  return undefined;
}

const base = (value: string) => value.toLowerCase().replace(/\[.*$/, '');

/**
 * The choice `wanted` names: the exact value, then a case-insensitive one, then its label or its name written as an
 * id (`claude-opus-5-6` for the `opus` named "Opus 5.6"), then one whose value or name starts with it, then one that
 * contains it. Cursor's variants (`claude-opus-5-5[effort=high,…]`) share a base, so
 * `effort` picks among them when given.
 */
export function pickModel(choices: Choice[], wanted: string, effort?: string): { value?: string; ambiguous?: string[] } {
  const q = wanted.trim().toLowerCase();
  const exact = choices.filter((c) => c.value === wanted);
  if (exact.length === 1) return { value: exact[0].value };
  const tiers = [
    choices.filter((c) => c.value.toLowerCase() === q || c.name?.toLowerCase() === q || base(c.value) === q),
    choices.filter((c) => modelLabel([c], c.value).toLowerCase() === q || (c.name && nameKey(c.name) === nameKey(wanted))),
    choices.filter((c) => base(c.value).startsWith(q) || c.name?.toLowerCase().startsWith(q)),
    choices.filter((c) => base(c.value).includes(q) || c.name?.toLowerCase().includes(q)),
  ];
  for (let matches of tiers) {
    if (!matches.length) continue;
    if (effort && matches.length > 1) {
      const e = effort.toLowerCase();
      const withEffort = matches.filter((c) => variantEffort(c.value)?.toLowerCase() === e);
      if (withEffort.length) matches = withEffort;
    }
    const bases = new Set(matches.map((c) => base(c.value)));
    if (matches.length === 1 || bases.size === 1) return { value: matches[0].value };
    return { ambiguous: matches.map((c) => c.value) };
  }
  return {};
}

const variantEffort = (id: string) => /[[,](?:effort|reasoning_effort|reasoning)=([^,\]]+)/i.exec(id)?.[1];

export function pickEffort(choices: Choice[], wanted: string): string | undefined {
  const q = wanted.trim().toLowerCase();
  return choices.find((c) => c.value.toLowerCase() === q || c.name?.toLowerCase() === q)?.value;
}

export interface Applied {
  settings: string[];
  notes: string[];
  /** The harness has an auto mode over ACP, and it is on. */
  auto: boolean;
}

type Request = (method: string, params: unknown) => Promise<unknown>;

export interface ModelChange {
  model?: string;
  effort?: string;
}

/** Model variants (Cursor) sometimes encode the effort in the id instead of a separate selector. */
function resolveModel(offer: Offer, wanted: ModelChange, strict: boolean): string | undefined {
  const choices = offer.model?.choices ?? [];
  const { model, effort } = wanted;
  let id: string | undefined;
  if (model) {
    if (!choices.length) throw new Error(`this harness does not offer a model choice over ACP, so model "${model}" cannot be set`);
    const picked = pickModel(choices, model, offer.effort ? undefined : effort);
    if (picked.ambiguous) throw new Error(`model "${model}" matches ${picked.ambiguous.length} models: ${picked.ambiguous.slice(0, 12).map((v) => modelLabel(choices, v)).join(', ')}`);
    if (!picked.value) throw new Error(`no model matches "${model}". Available: ${choices.slice(0, 40).map((c) => modelLabel(choices, c.value)).join(', ')}`);
    id = picked.value;
  }
  if (effort && !offer.effort) {
    const current = id ?? offer.model?.current;
    if (current && variantEffort(current)) {
      const match = choices.find((c) => variantEffort(c.value)?.toLowerCase() === effort.toLowerCase() &&
        withEffort(c.value, '') === withEffort(current, ''));
      if (!match) throw new Error(`effort "${effort}" is not available for ${base(current)}`);
      return match.value;
    }
    // A model change can make an effort selector appear. Check again after the model changes.
    if (!id && strict) throw new Error('This harness has no effort setting over ACP.');
  }
  if (effort && offer.effort && !id && !pickEffort(offer.effort.choices, effort)) {
    throw new Error(`effort "${effort}" is not one of ${offer.effort.choices.map((c) => c.value).join(', ')}`);
  }
  return id;
}

/**
 * The live session owns the offer. A model change can replace the effort selector, including its id.
 * Read back each response and asynchronous config_option_update before choosing the next value.
 */
export class SessionSettings {
  offer: Offer;
  private request: Request;
  private sessionId: string;
  constructor(request: Request, sessionId: string, created: unknown) {
    this.request = request;
    this.sessionId = sessionId;
    this.offer = readOffer(created);
  }

  /** The harness was started again on the same session, and `other` has been set up on it. */
  adopt(other: SessionSettings): void {
    this.offer = other.offer;
  }

  update(raw: unknown): boolean {
    if (!Array.isArray((raw as { configOptions?: unknown })?.configOptions)) return false;
    const updated = readOffer(raw);
    // A legacy models/modes list is separate from the replaceable config options.
    for (const key of ['mode', 'model'] as const) {
      if (!updated[key] && this.offer[key] && !this.offer[key]?.configId) updated[key] = this.offer[key];
    }
    this.offer = updated;
    return true;
  }

  validate(wanted: ModelChange): void {
    resolveModel(this.offer, wanted, true);
  }

  private async set(key: 'mode' | 'model' | 'effort', value: string) {
    const sessionId = this.sessionId;
    const selector = this.offer[key]!;
    const configId = selector.configId;
    const result = await (configId
      ? this.request('session/set_config_option', { sessionId, configId, value })
      : key === 'mode'
        ? this.request('session/set_mode', { sessionId, modeId: value })
        : this.request('session/set_model', { sessionId, modelId: value }));
    if (!this.update(result) && selector === this.offer[key]) selector.current = value;
    const actual = this.offer[key]?.current;
    if (actual && actual !== value) throw new Error(`The harness kept ${key} at ${actual} instead of ${value}.`);
  }

  /** Only startup selects the harness's auto mode. A live model change never changes permission modes. */
  async apply(wanted: ModelChange, startup = false): Promise<Applied> {
    const settings: string[] = [];
    const notes: string[] = [];
    const auto = startup && this.offer.mode && autoMode(this.offer.mode.choices);
    if (auto) {
      await this.set('mode', auto);
      settings.push(`mode ${tail(auto)}`);
    }
    const model = resolveModel(this.offer, wanted, !startup);
    if (model) {
      await this.set('model', model);
      settings.push(`model ${modelLabel(this.offer.model?.choices ?? [], model)}`);
    }
    if (wanted.effort) {
      if (this.offer.effort) {
        const value = pickEffort(this.offer.effort.choices, wanted.effort);
        if (!value) throw new Error(`effort "${wanted.effort}" is not one of ${this.offer.effort.choices.map((c) => c.value).join(', ')}`);
        await this.set('effort', value);
        settings.push(`effort ${value}`);
      } else if (!model || variantEffort(model)?.toLowerCase() !== wanted.effort.toLowerCase()) {
        const note = `This harness has no effort setting over ACP, so effort "${wanted.effort}" was not applied.`;
        if (!startup) throw new Error(note);
        notes.push(note);
      }
    }
    return { settings, notes, auto: !!auto };
  }
}

/** Names that say a model is a small, cheap one, cheapest first. */
const CHEAP = [/\bnano\b/, /flash[-_ ]?lite|\blite\b/, /\bmini\b|haiku|\bflash\b/, /\bsmall\b|\bfast\b|\bspark\b/];
const LARGE = /opus|\bpro\b|ultra|\bmax\b/;

/** The cheapest model the harness offers, judged by its name; undefined when no name says so. */
export function cheapestModel(choices: Choice[]): string | undefined {
  let best: { value: string; rank: number } | undefined;
  for (const choice of choices) {
    const text = `${base(choice.value)} ${choice.name ?? ''}`.toLowerCase();
    if (LARGE.test(text)) continue;
    const rank = CHEAP.findIndex((re) => re.test(text));
    if (rank >= 0 && (!best || rank < best.rank)) best = { value: choice.value, rank };
  }
  return best?.value;
}

/** A mode that reads but doesn't edit or run anything: Cursor's `ask`, others' `plan` or `read-only`. */
export function readOnlyMode(choices: Choice[]): string | undefined {
  for (const wanted of ['ask', 'read-only', 'readonly', 'plan', 'chat']) {
    const hit = choices.find((c) => tail(c.value) === wanted || c.name?.toLowerCase() === wanted);
    if (hit) return hit.value;
  }
  return undefined;
}

/** `gemini-3.8-flash[reasoning_effort=high]` at another effort: Cursor takes its parameters on the model id. */
const withEffort = (value: string, effort: string) => value.replace(/([[,](?:effort|reasoning_effort|reasoning)=)[^,\]]*/, `$1${effort}`);

/**
 * The reviewer's settings (src/agent/reviewer.ts): a read-only mode, then the model asked for or the cheapest one,
 * at medium effort. A setting the harness refuses is left at its default rather than failing the review.
 */
export async function applyReviewerSettings(request: Request, sessionId: string, created: unknown, wantedModel?: string): Promise<string[]> {
  const offer = readOffer(created);
  const settings: string[] = [];
  const setOption = (configId: string, value: string) => request('session/set_config_option', { sessionId, configId, value });
  const attempt = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
      settings.push(what);
      return true;
    } catch {
      return false;
    }
  };
  const mode = offer.mode ? readOnlyMode(offer.mode.choices) : undefined;
  if (mode && offer.mode) {
    const configId = offer.mode.configId;
    await attempt(`mode ${tail(mode)}`, () => (configId ? setOption(configId, mode) : request('session/set_mode', { sessionId, modeId: mode })));
  }
  const choices = offer.model?.choices ?? [];
  const model = wantedModel ? pickModel(choices, wantedModel, 'medium').value : cheapestModel(choices);
  if (model && offer.model) {
    const configId = offer.model.configId;
    const set = (value: string) => (configId ? setOption(configId, value) : request('session/set_model', { sessionId, modelId: value }));
    const medium = offer.effort ? model : withEffort(model, 'medium');
    if (!(medium !== model && (await attempt(`model ${medium}`, () => set(medium))))) await attempt(`model ${model}`, () => set(model));
  }
  if (offer.effort) {
    const effort = offer.effort;
    const value = pickEffort(effort.choices, 'medium');
    if (value) await attempt(`effort ${value}`, () => setOption(effort.configId, value));
  }
  return settings;
}
