/** The parts of MOSS's plugin API (1.1.0) telepathy's host half uses, in the shapes its SDK gives them. */

export interface BotView {
  id: string;
  name: string;
  state: 'idle' | 'thinking' | 'asleep' | 'paused';
  /** The device that runs its conversation. */
  computer?: string;
  mainSession: string;
}

export interface SessionView {
  id: string;
  kind: 'bot' | 'side-thread' | 'agent' | 'coding';
  bot?: string;
  computer: string;
  title?: string;
  status: 'starting' | 'ready' | 'prompting' | 'cancelling' | 'idle' | 'stopped' | 'failed';
  /** Milliseconds since the epoch. */
  updatedAt: number;
  /** `owner/name`, or the repository's folder. */
  repository?: string;
  archived?: boolean;
  /** Only listed on this device: it runs on another one. */
  listed?: true;
  needsYou?: { cards: number; questions: number };
}

export interface OutsideRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface MossApi {
  readonly plugin: { readonly computer: string };
  readonly bots: {
    list(): Promise<BotView[]>;
    get(bot: string): Promise<BotView>;
    watch(listener: (bot: BotView) => void, onRemoved?: (id: string) => void): () => void;
  };
  readonly sessions: {
    list(): Promise<SessionView[]>;
    get(session: string): Promise<SessionView>;
    watch(listener: (session: SessionView) => void): () => void;
  };
  readonly conversation: {
    send(session: string, text: string, about?: { sender?: string; id?: string }): Promise<void>;
  };
  readonly outside: {
    run(program: string, args?: readonly string[], opts?: { input?: string; timeoutMs?: number }): Promise<OutsideRun>;
  };
}

export interface ContactAsker {
  id: string;
  kind: SessionView['kind'];
  bot?: string;
}

export interface Contact {
  address: string;
  name?: string;
  status?: string;
  about?: string;
}
