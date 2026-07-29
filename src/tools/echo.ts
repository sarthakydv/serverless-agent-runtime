import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

const echoSchema = Type.Object({
  text: Type.String({ description: "The exact text to echo back." }),
});

export interface EchoDetails {
  echoed: string;
  /** How many times `echo` has run in this thread, counted in the DO's SQLite. */
  echoCallsInThisThread: number;
}

/**
 * The smallest tool that can prove a tool call round-trips: the model asks for
 * `echo`, the DO executes it, and the result comes back into the model's
 * context.
 *
 * `recordCall` is the proof that execution really happened inside the Durable
 * Object rather than being hallucinated by the model — it increments a row in
 * the DO's own SQLite and returns the new count, which is a number the model
 * cannot know and cannot invent. If the count in the final answer matches the
 * count in the database, the tool ran here.
 */
export function createEchoTool(
  recordCall: (text: string) => number,
): AgentTool<typeof echoSchema, EchoDetails> {
  return {
    name: "echo",
    label: "echo",
    description:
      "Echo text back. Returns JSON with the echoed text and " +
      "echoCallsInThisThread, a counter held by the server. Use it when the " +
      "user asks you to echo something, and repeat both values in your reply.",
    parameters: echoSchema,
    async execute(_toolCallId, { text }) {
      const echoCallsInThisThread = recordCall(text);
      const details: EchoDetails = { echoed: text, echoCallsInThisThread };
      return {
        content: [{ type: "text", text: JSON.stringify(details) }],
        details,
      };
    },
  };
}
