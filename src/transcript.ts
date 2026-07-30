import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { WireEvent } from "./wire";

/**
 * The dual transcript: `messages` is what the model sees on the next request,
 * `events` is what the browser renders. Both live in the Durable Object's own
 * SQLite — there is no external database.
 *
 * ## What is atomic, precisely
 *
 * Every write goes through {@link Transcript.append}, which opens exactly one
 * SQLite transaction. A message row and the events that complete it are never
 * split across two transactions.
 *
 * What is deliberately *not* atomic, and why: text deltas are committed as they
 * arrive, ahead of the assistant message row they will eventually belong to.
 * The resume cursor (feat-008) needs token-granular durability — a client that
 * reconnects mid-message has to be able to replay the partial text, and it can
 * only replay what is committed. The cost is a window: a crash between the last
 * delta and `message_end` leaves committed events whose message row never
 * lands. {@link loadMessages} repairs that on read rather than pretending it
 * cannot happen.
 */
export interface TranscriptSql {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Record<string, unknown>[] };
}

/**
 * The slice of `DurableObjectStorage` this needs. Narrowed to an interface so
 * the store can be exercised against a real SQLite engine in unit tests —
 * including the rollback behaviour, which is the whole point of the
 * transaction.
 */
export interface TranscriptStorage {
  readonly sql: TranscriptSql;
  transactionSync<T>(closure: () => T): T;
}

/** A row of the model-facing transcript. */
export interface StoredMessage {
  seq: number;
  role: string;
  /** The full `AgentMessage`, serialized. */
  message: AgentMessage;
  ts: number;
}

/** A row of the client-facing event log. */
export interface StoredEvent {
  seq: number;
  event: WireEvent;
  ts: number;
}

/** One atomic write. Either list may be empty; both empty is a no-op. */
export interface TranscriptWrite {
  messages?: AgentMessage[];
  events?: WireEvent[];
}

/** Sequence numbers the store assigned, in the order they were written. */
export interface AppendResult {
  messageSeqs: number[];
  eventSeqs: number[];
}

const MIGRATIONS = [
  // `content` holds the complete serialized AgentMessage, not just its text —
  // restoring context needs the tool-call ids, stop reasons and usage too.
  // `role` is denormalized out of it so the table can be read without parsing.
  `CREATE TABLE IF NOT EXISTS messages (
     seq      INTEGER PRIMARY KEY AUTOINCREMENT,
     role     TEXT NOT NULL,
     content  TEXT NOT NULL,
     ts       INTEGER NOT NULL
   );`,
  // `payload` holds the complete WireEvent. `seq` is the resume cursor: it is
  // server-authoritative and monotonic, which is what makes replay idempotent.
  `CREATE TABLE IF NOT EXISTS events (
     seq      INTEGER PRIMARY KEY AUTOINCREMENT,
     type     TEXT NOT NULL,
     payload  TEXT NOT NULL,
     ts       INTEGER NOT NULL
   );`,
];

export class Transcript {
  constructor(private readonly storage: TranscriptStorage) {
    for (const statement of MIGRATIONS) this.storage.sql.exec(statement);
  }

  /**
   * Write messages and events as one transaction. This is the only write path;
   * nothing else touches either table.
   */
  append(write: TranscriptWrite, now = Date.now()): AppendResult {
    const messages = write.messages ?? [];
    const events = write.events ?? [];
    if (messages.length === 0 && events.length === 0) {
      return { messageSeqs: [], eventSeqs: [] };
    }

    return this.storage.transactionSync(() => {
      const messageSeqs: number[] = [];
      const eventSeqs: number[] = [];

      for (const message of messages) {
        const row = this.storage.sql
          .exec(
            `INSERT INTO messages (role, content, ts) VALUES (?, ?, ?)
             RETURNING seq;`,
            roleOf(message),
            JSON.stringify(message),
            now,
          )
          .toArray()[0];
        messageSeqs.push(Number(row?.seq));
      }

      for (const event of events) {
        const row = this.storage.sql
          .exec(
            `INSERT INTO events (type, payload, ts) VALUES (?, ?, ?)
             RETURNING seq;`,
            event.type,
            JSON.stringify(event),
            now,
          )
          .toArray()[0];
        eventSeqs.push(Number(row?.seq));
      }

      return { messageSeqs, eventSeqs };
    });
  }

  /** Every stored message row, oldest first, unrepaired. */
  storedMessages(): StoredMessage[] {
    return this.storage.sql
      .exec(`SELECT seq, role, content, ts FROM messages ORDER BY seq;`)
      .toArray()
      .map((row) => ({
        seq: Number(row.seq),
        role: String(row.role),
        message: JSON.parse(String(row.content)) as AgentMessage,
        ts: Number(row.ts),
      }));
  }

  /**
   * The transcript to hand the model for the next turn: stored history with
   * torn turns repaired. See {@link repairTranscript}.
   */
  loadMessages(): AgentMessage[] {
    return repairTranscript(this.storedMessages().map((row) => row.message));
  }

  /** Events after `seq`, oldest first. The replay query feat-008 resumes from. */
  eventsSince(seq: number, limit = 10_000): StoredEvent[] {
    return this.storage.sql
      .exec(
        `SELECT seq, payload, ts FROM events WHERE seq > ? ORDER BY seq LIMIT ?;`,
        seq,
        limit,
      )
      .toArray()
      .map((row) => ({
        seq: Number(row.seq),
        event: JSON.parse(String(row.payload)) as WireEvent,
        ts: Number(row.ts),
      }));
  }

  /** Row counts and the highest event seq, for the history route. */
  summary(): { messages: number; events: number; lastEventSeq: number } {
    const messages = this.storage.sql
      .exec(`SELECT COUNT(*) AS n FROM messages;`)
      .toArray()[0];
    const events = this.storage.sql
      .exec(`SELECT COUNT(*) AS n, MAX(seq) AS last FROM events;`)
      .toArray()[0];
    return {
      messages: Number(messages?.n ?? 0),
      events: Number(events?.n ?? 0),
      lastEventSeq: Number(events?.last ?? 0),
    };
  }
}

function roleOf(message: AgentMessage): string {
  return "role" in message && typeof message.role === "string"
    ? message.role
    : "unknown";
}

function isAssistant(
  message: AgentMessage,
): message is Extract<AgentMessage, { role: "assistant" }> {
  return "role" in message && message.role === "assistant";
}

function isToolResult(
  message: AgentMessage,
): message is Extract<AgentMessage, { role: "toolResult" }> {
  return "role" in message && message.role === "toolResult";
}

/**
 * Make a stored transcript safe to resume from.
 *
 * Two things a crashed or aborted turn can leave behind, both of which the
 * provider rejects or the model is confused by:
 *
 * 1. An assistant message with no content — what a failed provider call
 *    produces. It carries nothing, so it is dropped wherever it appears.
 * 2. A trailing assistant message whose tool calls were never answered — the
 *    turn died between the request and the result. Dropped from the end only,
 *    so no tool result is ever orphaned by the repair itself.
 *
 * A trailing *user* message is left alone. It means the previous turn died
 * before the model replied, and consecutive user messages are legal; silently
 * discarding something the user typed would be worse.
 */
export function repairTranscript(messages: AgentMessage[]): AgentMessage[] {
  const kept = messages.filter(
    (message) => !(isAssistant(message) && message.content.length === 0),
  );

  const answered = new Set(
    kept.filter(isToolResult).map((message) => message.toolCallId),
  );

  let end = kept.length;
  while (end > 0) {
    const message = kept[end - 1]!;
    const hasUnanswered =
      isAssistant(message) &&
      message.content.some(
        (block) => block.type === "toolCall" && !answered.has(block.id),
      );
    if (!hasUnanswered) break;
    end--;
  }

  return kept.slice(0, end);
}
