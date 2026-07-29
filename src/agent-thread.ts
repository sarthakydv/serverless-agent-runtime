import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runSpike, type SpikeResult } from "./isolate";

/**
 * One Durable Object per conversation thread. Its SQLite database is the whole
 * persistence layer — there is no external database.
 *
 * `tenantId` is captured here, in the constructor, from the DO's own identity.
 * It is never a method parameter, never something the model can supply, and
 * never something sandbox code can name. Everything tenant-scoped that gets
 * built later (the file table, the capability stubs) reads it from this field.
 */
export class AgentThread extends DurableObject<Env> {
  readonly tenantId: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // `id.name` is present when the DO was addressed via idFromName, which is
    // how the router addresses it. The hex id is the fallback and is equally
    // stable.
    this.tenantId = ctx.id.name ?? ctx.id.toString();

    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key    TEXT PRIMARY KEY,
        value  INTEGER NOT NULL
      );
    `);
  }

  /** Increment the thread counter and return the new value. */
  bump(): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(
        `INSERT INTO meta (key, value) VALUES ('counter', 1)
         ON CONFLICT(key) DO UPDATE SET value = value + 1
         RETURNING value;`,
      )
      .one();
    return row.value;
  }

  /** Read the thread counter without touching it. */
  count(): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'counter';`)
      .toArray()[0];
    return row?.value ?? 0;
  }

  /** The tenant identity this instance is bound to. */
  tenant(): string {
    return this.tenantId;
  }

  /**
   * Load a dynamic worker from source and call it. The isolate is created from
   * inside the DO — the DO is the capability host, so this is where code mode
   * has to originate.
   */
  spike(): Promise<SpikeResult> {
    return runSpike(this.env.LOADER);
  }
}
