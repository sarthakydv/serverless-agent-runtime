/**
 * The newline-delimited JSON the chat route streams back.
 *
 * Deliberately a flat, small vocabulary rather than pi's full `AgentEvent`
 * union: feat-007 replaces this transport with a WebSocket and feat-006 stores
 * these as rows in an `events` table, so the shape needs to survive both. One
 * JSON object per line, no framing beyond `\n`.
 */
export type WireEvent =
  | { type: "start"; model: string; thread: string }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_call"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_result";
      toolCallId: string;
      toolName: string;
      isError: boolean;
      result: unknown;
    }
  | { type: "done"; text: string; echoCalls: number; stopReason?: string }
  | { type: "error"; message: string };

export function encodeWireEvent(event: WireEvent): string {
  return JSON.stringify(event) + "\n";
}
