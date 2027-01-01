/** The parts of MOSS's plugin API (1.1.0) telepathy's host half uses, in the shapes its SDK gives them. */

export type SessionKind = 'bot' | 'side-thread' | 'agent' | 'coding';

/** A session of this device that has the plugin: which one it is, and nothing said in it. */
export interface SessionName {
  id: string;
  kind: SessionKind;
  /** Its title, or its bot's name for a bot's conversation. */
  name?: string;
  state: 'working' | 'idle' | 'ended';
  /** When it last began or finished work, in milliseconds since 1970. A MOSS before this field leaves it out. */
  usedAt?: number;
  /** The bot's id, on its conversation and its side threads. A MOSS before this field leaves it out. */
  bot?: string;
}

export interface SessionNews {
  event: 'began' | 'ended';
  session: SessionName;
}

export interface OutsideRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface MossApi {
  readonly sessions: {
    names(): Promise<SessionName[]>;
    watchNames(listener: (news: SessionNews) => void): () => void;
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
  kind: SessionKind;
  bot?: string;
}

export interface Contact {
  address: string;
  name?: string;
  status?: string;
  about?: string;
}
