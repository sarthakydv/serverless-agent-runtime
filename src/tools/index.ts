import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Arm, DEFAULT_ARM } from "../arm";
import type { RunJsResult } from "../code-mode";
import type { FileStore } from "../fs";
import { createFileTools, FILE_TOOL_NAMES } from "./files";
import { createEchoTool } from "./echo";
import { createRunJsTool } from "./run-js";

/**
 * The tool registry (feat-013), and the honest count.
 *
 * T2.5 says: *"Expose the file tools to the model with schemas and descriptions.
 * Count them honestly and record the count."* The counting is the part worth
 * being careful about, because a tool count is a published claim and a number
 * in a document drifts away from the code that produced it.
 *
 * So nothing here states a count. {@link describeTools} reports the tools that
 * were actually constructed and handed to the agent, `/thread/:id/tools` serves
 * that report from inside the running Durable Object, and the number in
 * `docs/DECISIONS.md` is a paste of that route's output.
 *
 * ## What is in the surface, and what each thing is doing there
 *
 * - **Seven file tools** — {@link FILE_TOOL_NAMES}. This is the surface the eval
 *   suite's arm A will measure.
 * - **`echo`** — feat-005's, kept. It is a diagnostic, not a file tool: it
 *   increments a counter in the Durable Object's SQLite and returns a number the
 *   model cannot guess, which is how feat-005 and feat-006 proved a tool call
 *   really executed in the DO. Those routes still read `echoCalls`, so removing
 *   it would break earlier evidence to make a count rounder. It is counted
 *   separately for exactly that reason — see {@link ToolRegistry.fileTools}.
 * - **`run_js`** — feat-014's. Code mode: model-written source in a fresh V8
 *   isolate through the Worker Loader. Still counted in `other` rather than as a
 *   file tool, though feat-015 has weakened the distinction: `ctx.fs` now
 *   reaches the same {@link FileStore} the seven file tools do. It stays in
 *   `other` because the count is a count of *this surface*, and arm B of
 *   feat-019 is `run_js` alone — a tool that can do file work is not the same
 *   thing as a tool the file-surface arm is measuring.
 */

/** One tool as it was handed to the model. Schemas included, not summarised. */
export interface ToolDescription {
  name: string;
  label: string;
  description: string;
  /** The JSON Schema the model is shown, verbatim. */
  parameters: unknown;
  /** Parameter names, for a quick read. Derived from `parameters`. */
  parameterNames: string[];
  /** Which of those are required. */
  required: string[];
}

export interface ToolRegistry {
  /** Everything the model can call. */
  total: number;
  /** How many of those are the file surface. */
  fileTools: number;
  /** Tools that are not file tools, by name. `echo` today. */
  other: string[];
  tools: ToolDescription[];
}

/**
 * Every tool this thread gives the model.
 *
 * `recordEcho` and `runSandbox` are both the Durable Object's own methods,
 * passed in rather than reached for, so this module holds no state and the DO
 * stays the only thing that touches storage or a binding. feat-014 passed the
 * raw `WorkerLoader` here; feat-015 does not, because the isolate is now created
 * inside the DO where the capabilities are bound. **This module holds no
 * Cloudflare binding at all.**
 */
export function createThreadTools(
  fs: FileStore,
  recordEcho: (text: string) => number,
  runSandbox: (code: string, input?: string) => Promise<RunJsResult>,
  arm: Arm = DEFAULT_ARM,
): AgentTool<any>[] {
  // feat-019's arm B. Not a subset produced by filtering the array below: a
  // filter would keep working if a tool were added and would silently widen
  // the arm. The two surfaces are written out, so adding a tool to arm A is a
  // decision about arm A only.
  if (arm === "code") return [createRunJsTool(runSandbox, "code")];

  return [
    ...createFileTools(fs),
    createRunJsTool(runSandbox, "tools"),
    createEchoTool(recordEcho),
  ];
}

/**
 * Describe a constructed tool array. The evidence behind the count.
 *
 * Deliberately takes the array rather than rebuilding one: the point is to
 * report what the agent was given, not what this file thinks it would give.
 */
export function describeTools(tools: AgentTool<any>[]): ToolRegistry {
  const fileNames = new Set<string>(FILE_TOOL_NAMES);
  const described = tools.map((tool) => {
    const schema = tool.parameters as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    return {
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      parameterNames: Object.keys(schema.properties ?? {}),
      required: schema.required ?? [],
    };
  });

  return {
    total: described.length,
    fileTools: described.filter((tool) => fileNames.has(tool.name)).length,
    other: described
      .filter((tool) => !fileNames.has(tool.name))
      .map((tool) => tool.name),
    tools: described,
  };
}

export {
  createDeletePathTool,
  createEditFileTool,
  createFileTools,
  createGlobTool,
  createGrepTool,
  createListDirTool,
  createReadFileTool,
  createWriteFileTool,
  DEFAULT_GREP_MATCHES,
  FILE_TOOL_NAMES,
  INCOMPLETE_PREFIX,
  MAX_GLOB_RESULTS,
  MAX_LIST_ENTRIES,
  MAX_READ_CHARS,
  MAX_READ_LINES,
  MAX_REPORTED_EDIT_LINES,
  type DeletePathDetails,
  type DirEntry,
  type EditFileDetails,
  type GlobDetails,
  type GrepToolDetails,
  type GrepToolMatch,
  type ListDirDetails,
  type ReadFileDetails,
  type ReadTruncation,
  type WriteFileDetails,
} from "./files";
export { createEchoTool, type EchoDetails } from "./echo";
export {
  createRunJsTool,
  NO_OUTPUT_NOTE,
  SANDBOX_ERROR_PREFIX,
} from "./run-js";
