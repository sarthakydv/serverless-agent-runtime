/**
 * feat-019's fairness artifact.
 *
 * The headline compares two tool surfaces. The obvious way to get a result you
 * like out of that comparison is to write one arm's prompt carefully and the
 * other's carelessly, and no amount of care taken while writing prevents it —
 * care is not observable after the fact. What *is* observable is whether the
 * two texts are the same text with the arm-specific clauses swapped, and that
 * is what this file checks.
 *
 * So these are not tests of behaviour. They are tests that the two arms differ
 * where they are supposed to differ and nowhere else, and they fail if a later
 * edit sharpens one arm without the other.
 *
 * The companion argument — that neither prompt encodes anything feat-018
 * learned by watching tasks fail — is checked here too, by asserting that
 * neither mentions the trailing newline that three of feat-018's four
 * non-perfect tasks died on.
 */

import { describe, expect, test } from "bun:test";
import { ARMS, DEFAULT_ARM, isArm, SYSTEM_PROMPTS, type Arm } from "../src/arm";
import { createThreadTools, describeTools, FILE_TOOL_NAMES } from "../src/tools";
import {
  CODE_PARAM_BODY,
  DESCRIPTION_CLOSE,
  DESCRIPTION_MIDDLE,
  DESCRIPTION_OPEN,
  INPUT_PARAM_DESCRIPTION,
} from "../src/tools/run-js";
import type { FileStore } from "../src/fs";

/**
 * The tool factories only close over these; none of them is called, because
 * every assertion below is about the *description* the model is shown.
 */
const registryFor = (arm: Arm) =>
  describeTools(
    createThreadTools(
      {} as FileStore,
      () => 0,
      async () => {
        throw new Error("not called");
      },
      arm,
    ),
  );

const runJsIn = (arm: Arm) => {
  const tool = registryFor(arm).tools.find((t) => t.name === "run_js");
  if (!tool) throw new Error(`no run_js in arm ${arm}`);
  return tool;
};

const codeParamDescription = (arm: Arm): string => {
  const schema = runJsIn(arm).parameters as {
    properties: { code: { description: string }; input: { description: string } };
  };
  return schema.properties.code.description;
};

const inputParamDescription = (arm: Arm): string => {
  const schema = runJsIn(arm).parameters as {
    properties: { input: { description: string } };
  };
  return schema.properties.input.description;
};

describe("the arm is a value, not a flag", () => {
  test("there are exactly two, and the default is the surface everything before feat-019 measured", () => {
    expect([...ARMS]).toEqual(["tools", "code"]);
    // Every measurement taken before feat-019 was taken without an arm on the
    // wire. If the default moved, those numbers would silently become numbers
    // about something else.
    expect(DEFAULT_ARM).toBe("tools");
  });

  test("an unrecognised arm is not an arm", () => {
    expect(isArm("tools")).toBe(true);
    expect(isArm("code")).toBe(true);
    for (const bad of ["tool", "codes", "", "TOOLS", null, undefined, 0, {}]) {
      expect(isArm(bad)).toBe(false);
    }
  });
});

describe("the two surfaces", () => {
  test("arm A is the nine tools every earlier measurement was taken against", () => {
    const registry = registryFor("tools");
    expect(registry.total).toBe(9);
    expect(registry.fileTools).toBe(7);
    expect(registry.other.sort()).toEqual(["echo", "run_js"]);
    for (const name of FILE_TOOL_NAMES) {
      expect(registry.tools.map((t) => t.name)).toContain(name);
    }
  });

  test("arm B is run_js and nothing else", () => {
    const registry = registryFor("code");
    expect(registry.total).toBe(1);
    expect(registry.fileTools).toBe(0);
    expect(registry.tools.map((t) => t.name)).toEqual(["run_js"]);
  });

  test("arm B has none of the file tools, by name", () => {
    const names = new Set(registryFor("code").tools.map((t) => t.name));
    for (const name of FILE_TOOL_NAMES) expect(names.has(name)).toBe(false);
    // `echo` too: arm B is `run_js` alone, and a diagnostic counter is still a
    // second tool.
    expect(names.has("echo")).toBe(false);
  });
});

describe("run_js is described with the same care in both arms", () => {
  test("the whole ctx contract is byte-identical", () => {
    // This is the paragraph that tells the model what `ctx.fs`, `ctx.http` and
    // `ctx.log` do and that every call must be awaited. It is the entirety of
    // what arm B knows about its filesystem, so if it were thinner than arm A's
    // copy the comparison would be measuring documentation.
    for (const arm of ARMS) {
      expect(codeParamDescription(arm)).toContain(CODE_PARAM_BODY);
    }
    expect(CODE_PARAM_BODY.length).toBeGreaterThan(500);
  });

  test("the `input` parameter is byte-identical", () => {
    expect(inputParamDescription("tools")).toBe(INPUT_PARAM_DESCRIPTION);
    expect(inputParamDescription("code")).toBe(INPUT_PARAM_DESCRIPTION);
  });

  test("the opening, the calling convention and the error advice are byte-identical", () => {
    for (const arm of ARMS) {
      const description = runJsIn(arm).description;
      expect(description).toContain(DESCRIPTION_OPEN);
      expect(description).toContain(DESCRIPTION_MIDDLE);
      expect(description).toContain(DESCRIPTION_CLOSE);
    }
  });

  test("the two descriptions are within a sentence of each other in length", () => {
    const tools = runJsIn("tools").description.length;
    const code = runJsIn("code").description.length;
    // Not an aesthetic bound. A materially longer description in one arm is a
    // materially larger hint budget in that arm.
    expect(Math.abs(tools - code)).toBeLessThan(120);
  });

  test("each arm's description is true of that arm and false of the other", () => {
    // Arm A may say "the same files the file tools see" because arm A has file
    // tools. Arm B may not, and says so instead.
    expect(runJsIn("tools").description).toContain("the file tools");
    expect(runJsIn("code").description).toContain("the only tool you have");
    expect(runJsIn("code").description).not.toContain("the same files the file tools");
    expect(codeParamDescription("code")).not.toContain("the file tools");
  });
});

describe("the two system prompts", () => {
  const sentences = (text: string): string[] =>
    text
      .split(/(?<=\.)\s+(?=[A-Z`])/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  test("same number of sentences, in the same order, doing the same six things", () => {
    const a = sentences(SYSTEM_PROMPTS.tools);
    const b = sentences(SYSTEM_PROMPTS.code);
    expect(a.length).toBe(b.length);
    // 1 where you are · 2 the filesystem · 3 reach it through this surface ·
    // 4 how to read a truncated result · 5 what else this surface has (or does
    // not) · 6 how long an answer to write.
    expect(a.length).toBe(6);
  });

  test("the sentences that are not about the surface are identical strings", () => {
    const a = sentences(SYSTEM_PROMPTS.tools);
    const b = sentences(SYSTEM_PROMPTS.code);
    // 1: where you are. 2: the filesystem. 6: how long an answer to write.
    // None has anything to do with which tools exist, so none may differ.
    expect(b[0]).toBe(a[0]);
    expect(b[1]).toBe(a[1]);
    expect(b[5]).toBe(a[5]);
  });

  test("the sentences that are about the surface differ, and name their own arm", () => {
    const a = sentences(SYSTEM_PROMPTS.tools);
    const b = sentences(SYSTEM_PROMPTS.code);
    expect(b[2]).not.toBe(a[2]);
    expect(a[2]).toContain("the file tools");
    expect(b[2]).toContain("`run_js`");
    // 5 is the surface-shape sentence: arm A names the extra tool it has, arm
    // B names the tools it does not.
    expect(b[4]).not.toBe(a[4]);
    // Each arm is told how to read *its own* truncation signal: `grep` and
    // `read_file` report skipped/stoppedBy, `run_js` reports
    // truncated/resultPreview. Telling arm B to read a field it never receives
    // would be a hint that costs it a task.
    expect(a[3]).toContain("skipped and stoppedBy");
    expect(b[3]).toContain("truncated and resultPreview");
  });

  test("neither prompt is materially longer than the other", () => {
    const difference = Math.abs(
      SYSTEM_PROMPTS.tools.length - SYSTEM_PROMPTS.code.length,
    );
    expect(difference).toBeLessThan(40);
  });

  test("arm B is never told about a tool it does not have", () => {
    for (const name of [...FILE_TOOL_NAMES, "echo"]) {
      expect(SYSTEM_PROMPTS.code).not.toContain(name);
    }
  });

  test("neither prompt encodes what feat-018 learned by watching tasks fail", () => {
    // Three of feat-018's four non-perfect tasks failed on one missing trailing
    // newline. Putting "end files with a newline" in a prompt now would be
    // tuning on the test set, and putting it in only one arm would decide the
    // comparison outright.
    for (const arm of ARMS) {
      const prompt = SYSTEM_PROMPTS[arm].toLowerCase();
      for (const leak of ["newline", "\\n", "trailing", "byte-exact", "exactly as"]) {
        expect(prompt).not.toContain(leak);
      }
    }
  });

  test("neither prompt names a model or a task", () => {
    for (const arm of ARMS) {
      const prompt = SYSTEM_PROMPTS[arm].toLowerCase();
      for (const leak of ["glm", "gpt", "claude", "eval", "task"]) {
        expect(prompt).not.toContain(leak);
      }
    }
  });
});
