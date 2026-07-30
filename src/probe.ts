/**
 * TEMPORARY — re-takes measurement (4) of the feat-005 token-streaming finding
 * on a deployed Worker.
 *
 * The finding: under local `wrangler dev`, z.ai's SSE body reached the Worker in
 * ~16 KB blocks (15506 / 15946 / 16074 bytes, ~7 s apart) even though the same
 * endpoint streams smoothly to `curl` on the host. If that reproduces on real
 * infrastructure then feat-007's incremental token rendering and feat-008's
 * resumable-stream demo are both built on a stream that does not actually
 * trickle, and their design has to change.
 *
 * It could not be tested before — feat-003's billing gate blocked deploying
 * this stack. It can now.
 *
 * This route spends model tokens, so it is protected by the shared secret like
 * everything else, and it is **removed once the measurement is recorded** rather
 * than left in the tree. The previous session's probe was removed the same way;
 * this file is the reconstruction, which is why it now lives in `src/` with a
 * recorded shape instead of being improvised again next time.
 *
 * Nothing else imports this. Deleting the file, its route, and its DO method is
 * the entire cleanup.
 */
import { ZAI_BASE_URL } from "./model";

/** One `reader.read()`: when it landed, and how many bytes it carried. */
export interface ChunkArrival {
  /** ms since the `fetch` was issued. */
  at: number;
  bytes: number;
}

/**
 * Consecutive chunks separated by less than `GAP_MS` from their predecessor.
 * A "block" in the sense the local finding used the word.
 */
export interface ArrivalBlock {
  at: number;
  endedAt: number;
  chunks: number;
  bytes: number;
}

export interface SseProbeResult {
  where: "worker" | "durable-object";
  model: string;
  status: number;
  /** Verbatim, when the provider rejected the request. */
  errorBody?: string;
  /** Response headers that would explain buffering if they were the cause. */
  responseHeaders: {
    contentEncoding: string | null;
    contentType: string | null;
    transferEncoding: string | null;
  };
  totals: {
    chunks: number;
    bytes: number;
    /** SSE `data:` lines, i.e. provider-side events. */
    sseDataLines: number;
    /** ms from `fetch` to the first chunk. */
    firstChunkAt: number;
    /** ms from `fetch` to the last chunk. */
    lastChunkAt: number;
  };
  /** Grouped arrivals — this is the shape the ~16 KB finding was read off. */
  blocks: ArrivalBlock[];
  /** Every chunk, so the grouping can be re-derived with another threshold. */
  chunks: ChunkArrival[];
  /** Whatever the provider reported, when `include_usage` was honoured. */
  usage?: unknown;
}

/**
 * The grouping threshold. 50 ms is the value the local measurement used; kept
 * identical so the two numbers are comparable. `chunks` is returned in full so
 * any other threshold can be applied after the fact without re-spending tokens.
 */
const GAP_MS = 50;

export interface SseProbeOptions {
  apiKey: string;
  model: string;
  prompt: string;
  maxTokens: number;
  where: "worker" | "durable-object";
  /** z.ai may not honour `stream_options`; this allows a retry without it. */
  includeUsage: boolean;
}

/**
 * Raw `fetch` against the provider's completions endpoint, recording when each
 * chunk of the SSE body arrives.
 *
 * Deliberately **not** routed through `streamFn` or the agent loop. The question
 * is where incrementality is lost, and the local measurements already cleared
 * every layer above this one — putting pi back in the path would only reintroduce
 * the variables that were ruled out.
 */
export async function probeSse(
  options: SseProbeOptions,
): Promise<SseProbeResult> {
  const body: Record<string, unknown> = {
    model: options.model,
    stream: true,
    max_tokens: options.maxTokens,
    messages: [{ role: "user", content: options.prompt }],
  };
  if (options.includeUsage) {
    body.stream_options = { include_usage: true };
  }

  const started = Date.now();
  const response = await fetch(`${ZAI_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.apiKey}`,
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify(body),
  });

  const responseHeaders = {
    contentEncoding: response.headers.get("content-encoding"),
    contentType: response.headers.get("content-type"),
    transferEncoding: response.headers.get("transfer-encoding"),
  };

  const base = {
    where: options.where,
    model: options.model,
    status: response.status,
    responseHeaders,
  };

  if (!response.ok || !response.body) {
    return {
      ...base,
      errorBody: (await response.text()).slice(0, 2000),
      totals: {
        chunks: 0,
        bytes: 0,
        sseDataLines: 0,
        firstChunkAt: -1,
        lastChunkAt: -1,
      },
      blocks: [],
      chunks: [],
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: ChunkArrival[] = [];
  let bytes = 0;
  let sseText = "";

  // `Date.now()` in workerd advances only across I/O, and every iteration of
  // this loop awaits one — so these offsets are real arrival times, not a
  // single frozen clock reading.
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push({ at: Date.now() - started, bytes: value.byteLength });
    bytes += value.byteLength;
    sseText += decoder.decode(value, { stream: true });
  }
  sseText += decoder.decode();

  const dataLines = sseText
    .split("\n")
    .filter((line) => line.startsWith("data:"));

  return {
    ...base,
    totals: {
      chunks: chunks.length,
      bytes,
      sseDataLines: dataLines.length,
      firstChunkAt: chunks[0]?.at ?? -1,
      lastChunkAt: chunks[chunks.length - 1]?.at ?? -1,
    },
    blocks: groupByGap(chunks, GAP_MS),
    chunks,
    usage: lastUsage(dataLines),
  };
}

/**
 * Start a new block whenever a chunk arrives more than `gapMs` after the
 * previous one. Gap-based rather than fixed-window, because the thing being
 * looked for is a burst followed by silence, and a fixed window would split a
 * single burst that happened to straddle a boundary.
 */
export function groupByGap(
  chunks: ChunkArrival[],
  gapMs: number,
): ArrivalBlock[] {
  const blocks: ArrivalBlock[] = [];

  for (const chunk of chunks) {
    const current = blocks[blocks.length - 1];
    if (current && chunk.at - current.endedAt <= gapMs) {
      current.endedAt = chunk.at;
      current.chunks += 1;
      current.bytes += chunk.bytes;
    } else {
      blocks.push({
        at: chunk.at,
        endedAt: chunk.at,
        chunks: 1,
        bytes: chunk.bytes,
      });
    }
  }

  return blocks;
}

/** The `usage` object from the last SSE event that carried one. */
function lastUsage(dataLines: string[]): unknown {
  for (let i = dataLines.length - 1; i >= 0; i--) {
    const payload = dataLines[i]!.slice("data:".length).trim();
    if (payload === "[DONE]" || payload.length === 0) continue;
    try {
      const parsed = JSON.parse(payload) as { usage?: unknown };
      if (parsed.usage) return parsed.usage;
    } catch {
      // Partial or non-JSON line; keep looking.
    }
  }
  return undefined;
}
