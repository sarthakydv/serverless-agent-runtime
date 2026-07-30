import { FsError } from "./paths";

/**
 * A hand-written regular-expression engine (feat-012). No library, and — the
 * part that matters — **no backtracking**.
 *
 * ## Why not `RegExp`
 *
 * JavaScript's own `RegExp` is a backtracking engine. `(a+)+$` against forty
 * `a`s is exponential in it, and the pattern here is written by a *model*, on
 * input written by a *model*, running inside a Durable Object that has one
 * thread and a wall-clock limit. "The agent hung the object with a search"
 * is not an acceptable failure mode, and a timeout is a poor answer because it
 * turns a catastrophic pattern into a *partial* search result — precisely the
 * silent-wrong-answer this feature exists to avoid.
 *
 * So the guarantee is structural instead of defensive: the pattern compiles to
 * an NFA program, and matching is a Thompson/Pike simulation that advances every
 * live thread in lockstep, one input code point at a time, with at most one
 * thread per program counter. **Worst case is O(program × input), always.**
 * There is no input on which this engine takes exponential time, because there
 * is no construct in it that can backtrack.
 *
 * That guarantee is what dictates the feature list. Backreferences (`\1`) make
 * regex matching NP-hard and lookaround needs a second nested simulation; both
 * are **refused at compile time with a message naming them**, rather than
 * silently mis-parsed. That refusal is not a gap in the implementation, it is
 * the price of the bound, and it is documented as such in `docs/DECISIONS.md`.
 *
 * ## Semantics: leftmost-longest, not leftmost-first
 *
 * A backtracking engine returns the leftmost match that the *first* alternative
 * reaches (`/a|ab/` on `"ab"` gives `"a"`). A parallel simulation has no
 * alternative ordering to prefer, so this engine returns the **longest** match
 * at the leftmost starting position — POSIX semantics (`/a|ab/` on `"ab"` gives
 * `"ab"`). For grep, where the question is "which line, and where", the
 * difference shows up only in the reported length. It is written down because it
 * is observable, not because it is a problem.
 *
 * For the same reason there are no lazy quantifiers: `*?` and `+?` express a
 * preference between matches of different lengths, and this engine does not
 * choose by preference. `a*?` is refused rather than quietly treated as `a*`.
 *
 * ## The alphabet is Unicode code points
 *
 * `.`, `?`-style single-character constructs and character classes all consume
 * exactly one **code point**, matching the decision feat-011's glob made for `?`.
 * `é` (U+00E9) is one; `🙂` (a surrogate pair in UTF-16) is one; `e` + U+0301 is
 * two, because it is two. Nothing in this filesystem normalises Unicode, so a
 * matcher that pretended otherwise would be lying about what `write()` stored.
 */

/**
 * Longest pattern accepted, in code points.
 *
 * A design cap, not a measurement — nothing was benchmarked to pick it. It is
 * the same order as {@link MAX_PATH_BYTES} and far past any search a person or a
 * model writes on purpose. Its real job is to bound the parser's recursion
 * depth, which is bounded by nesting depth and therefore by pattern length.
 */
export const MAX_PATTERN_LENGTH = 1024;

/**
 * Most NFA instructions one pattern may compile to.
 *
 * Also a design cap. This is the one that matters for cost: counted repetition
 * is the only construct that multiplies program size, and `a{1000}{1000}` asks
 * for a million instructions from thirteen characters. The compile is refused
 * the instant it crosses this line, so the blow-up is never allocated.
 */
export const MAX_PROGRAM_SIZE = 4096;

/** Largest bound accepted in `{m,n}`. A design cap, for the same reason. */
export const MAX_REPEAT = 1000;

// ---------------------------------------------------------------------------
// Character predicates
// ---------------------------------------------------------------------------

/** A closed code-point range, inclusive at both ends. */
export type Range = readonly [number, number];

/**
 * One member of a character class: a set of ranges, optionally complemented.
 *
 * The nested complement exists so `\D` and `\S` can appear *inside* a class
 * (`[\D.]`) without the outer class needing a second representation.
 */
interface ClassItem {
  negate: boolean;
  ranges: Range[];
}

/** What one `char` instruction consumes. A code point matches, or it does not. */
interface Pred {
  negate: boolean;
  items: ClassItem[];
}

// `\d`, `\w` and `\s` are **ASCII**, deliberately. The Unicode definitions are
// property tables that change between Unicode versions; there is no library
// here to carry one and hand-copying a table would be inventing data. Written
// down in docs/DECISIONS.md so nobody discovers it by being surprised.
const DIGIT: Range[] = [[0x30, 0x39]];
const WORD: Range[] = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
];
const SPACE: Range[] = [
  [0x09, 0x0d], // tab, LF, VT, FF, CR
  [0x20, 0x20],
];

const NEWLINE: Range[] = [[0x0a, 0x0a]];

function literalPred(code: number): Pred {
  return { negate: false, items: [{ negate: false, ranges: [[code, code]] }] };
}

function rangesPred(ranges: Range[], negate: boolean): Pred {
  return { negate: false, items: [{ negate, ranges }] };
}

/** `.` — any code point except LF. Line-oriented callers never feed it one. */
function anyPred(): Pred {
  return { negate: true, items: [{ negate: false, ranges: NEWLINE }] };
}

function inRanges(ranges: Range[], code: number): boolean {
  for (const [low, high] of ranges) {
    if (code >= low && code <= high) return true;
  }
  return false;
}

function inItems(items: ClassItem[], code: number): boolean {
  for (const item of items) {
    const hit = inRanges(item.ranges, code);
    if (item.negate ? !hit : hit) return true;
  }
  return false;
}

/**
 * The other code points that count as the same character when folding.
 *
 * **Simple, per-code-point folding only.** A code point whose lowercase or
 * uppercase form is more than one code point is left alone — `ß` does not match
 * `SS`, and `İ` does not match `i`. Full Unicode case folding is length-changing
 * and locale-dependent, and a length-changing fold would make the byte offsets
 * this engine reports wrong. Being narrower is a documented limitation; being
 * wrong about a position is a bug.
 */
const foldCache = new Map<number, number[]>();

function foldVariants(code: number): number[] {
  const cached = foldCache.get(code);
  if (cached !== undefined) return cached;
  const char = String.fromCodePoint(code);
  const out: number[] = [];
  for (const variant of [char.toLowerCase(), char.toUpperCase()]) {
    const points = [...variant];
    if (points.length !== 1) continue; // length-changing fold: skip, see above
    const point = points[0]!.codePointAt(0)!;
    if (point !== code && !out.includes(point)) out.push(point);
  }
  foldCache.set(code, out);
  return out;
}

// ---------------------------------------------------------------------------
// Syntax tree
// ---------------------------------------------------------------------------

type AssertKind = "bol" | "eol" | "word-boundary" | "not-word-boundary";

type Node =
  | { t: "empty" }
  | { t: "pred"; pred: Pred }
  | { t: "assert"; kind: AssertKind }
  | { t: "cat"; parts: Node[] }
  | { t: "alt"; parts: Node[] }
  | { t: "rep"; node: Node; min: number; max: number };

const STAR = 0x2a;
const PLUS = 0x2b;
const QUESTION = 0x3f;
const PIPE = 0x7c;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const CARET = 0x5e;
const DOLLAR = 0x24;
const DOT = 0x2e;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const DASH = 0x2d;
const COLON = 0x3a;

function isDigit(code: number | undefined): boolean {
  return code !== undefined && code >= 0x30 && code <= 0x39;
}

/**
 * Recursive-descent parser for the supported syntax.
 *
 * Everything it refuses, it refuses **by name**: `\1` says backreferences,
 * `(?=` says lookaround, `a*?` says lazy quantifiers. A parser that silently
 * reinterpreted them would hand the caller a matcher that answers a question
 * they did not ask, which for a search tool is the worst available outcome.
 */
class Parser {
  private i = 0;

  constructor(private readonly cp: number[]) {}

  parse(): Node {
    const node = this.alternation();
    if (this.i < this.cp.length) {
      // The only way to get here is a `)` with no `(`.
      this.fail("unmatched `)`");
    }
    return node;
  }

  private fail(message: string): never {
    throw new FsError(`invalid pattern at position ${this.i}: ${message}`);
  }

  private peek(offset = 0): number | undefined {
    return this.cp[this.i + offset];
  }

  private alternation(): Node {
    const parts: Node[] = [this.concatenation()];
    while (this.peek() === PIPE) {
      this.i++;
      parts.push(this.concatenation());
    }
    return parts.length === 1 ? parts[0]! : { t: "alt", parts };
  }

  private concatenation(): Node {
    const parts: Node[] = [];
    for (;;) {
      const code = this.peek();
      if (code === undefined || code === PIPE || code === CLOSE_PAREN) break;
      parts.push(this.repetition());
    }
    if (parts.length === 0) return { t: "empty" };
    return parts.length === 1 ? parts[0]! : { t: "cat", parts };
  }

  private repetition(): Node {
    let node = this.atom();
    for (;;) {
      const code = this.peek();
      let min: number;
      let max: number;
      if (code === STAR) {
        [min, max] = [0, Infinity];
        this.i++;
      } else if (code === PLUS) {
        [min, max] = [1, Infinity];
        this.i++;
      } else if (code === QUESTION) {
        [min, max] = [0, 1];
        this.i++;
      } else if (code === OPEN_BRACE) {
        const bound = this.bound();
        if (bound === null) break; // a `{` that is not a bound is a literal
        [min, max] = bound;
      } else {
        break;
      }
      if (this.peek() === QUESTION) {
        this.fail(
          "lazy quantifiers (`*?`, `+?`, `??`, `{m,n}?`) are not supported: " +
            "this engine returns the leftmost-longest match and has no " +
            "preference between matches to express",
        );
      }
      node = { t: "rep", node, min, max };
    }
    return node;
  }

  /**
   * `{m}`, `{m,}` or `{m,n}` starting at the current `{`, or `null` if what
   * follows is not a bound at all.
   *
   * `null` rather than an error, because `{` is a perfectly ordinary character
   * in the text people search for — `/^\s*{$/` should compile, not throw.
   */
  private bound(): [number, number] | null {
    const start = this.i;
    let j = this.i + 1;
    const digits = (): number | null => {
      const from = j;
      while (isDigit(this.cp[j])) j++;
      if (j === from) return null;
      return Number(String.fromCodePoint(...this.cp.slice(from, j)));
    };
    const min = digits();
    if (min === null) return null;
    let max = min;
    if (this.cp[j] === COMMA) {
      j++;
      const upper = digits();
      max = upper === null ? Infinity : upper;
    }
    if (this.cp[j] !== CLOSE_BRACE) return null;
    this.i = j + 1;
    if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) {
      this.i = start;
      this.fail(`repetition bound is over the ${MAX_REPEAT} limit`);
    }
    if (max < min) {
      this.i = start;
      this.fail("repetition bounds are reversed");
    }
    return [min, max];
  }

  private atom(): Node {
    const code = this.peek();
    if (code === undefined) return { t: "empty" };

    if (code === STAR || code === PLUS || code === QUESTION) {
      this.fail("nothing to repeat");
    }
    if (code === CARET) {
      this.i++;
      return { t: "assert", kind: "bol" };
    }
    if (code === DOLLAR) {
      this.i++;
      return { t: "assert", kind: "eol" };
    }
    if (code === DOT) {
      this.i++;
      return { t: "pred", pred: anyPred() };
    }
    if (code === OPEN_PAREN) return this.group();
    if (code === OPEN_BRACKET) return this.characterClass();
    if (code === BACKSLASH) return this.escape();

    this.i++;
    return { t: "pred", pred: literalPred(code) };
  }

  /**
   * `(…)` and `(?:…)`. Both are pure grouping — **nothing captures**.
   *
   * There are no capture groups because there is nothing to report them to:
   * grep answers "which line, and where", not "what did group 2 hold". Leaving
   * them out is also what keeps the simulation to one bit per program counter.
   */
  private group(): Node {
    this.i++; // (
    if (this.peek() === QUESTION) {
      if (this.peek(1) === COLON) {
        this.i += 2;
      } else {
        this.fail(
          "`(?…)` groups are not supported: no lookahead, no lookbehind, no " +
            "named groups. Lookaround needs a nested search this engine " +
            "deliberately cannot do. Use `(?:…)` or `(…)` for grouping",
        );
      }
    }
    const node = this.alternation();
    if (this.peek() !== CLOSE_PAREN) this.fail("unmatched `(`");
    this.i++;
    return node;
  }

  /**
   * `[abc]`, `[a-z]`, `[^…]`, and `\d`/`\w`/`\s` inside a class.
   *
   * `]` first and `-` first-or-last are literals, per POSIX and exactly as
   * feat-011's glob parses them. A reversed range throws, also as glob does:
   * `[z-a]` can only be a mistake, and the alternative is a class that matches
   * nothing, forever, quietly.
   */
  private characterClass(): Node {
    const start = this.i;
    this.i++; // [
    let negate = false;
    if (this.peek() === CARET) {
      negate = true;
      this.i++;
    }
    const items: ClassItem[] = [];
    const ranges: Range[] = [];
    let first = true;
    for (;;) {
      const code = this.peek();
      if (code === undefined) {
        this.i = start;
        this.fail("unterminated character class: no closing `]`");
      }
      if (code === CLOSE_BRACKET && !first) {
        this.i++;
        if (ranges.length > 0) items.push({ negate: false, ranges });
        return { t: "pred", pred: { negate, items } };
      }
      first = false;

      if (code === BACKSLASH) {
        const named = this.classEscape();
        if (named.kind === "item") {
          items.push(named.item);
          continue;
        }
        if (this.peek() === DASH && this.peek(1) !== CLOSE_BRACKET) {
          ranges.push(this.rangeFrom(named.code));
          continue;
        }
        ranges.push([named.code, named.code]);
        continue;
      }

      this.i++;
      if (this.peek() === DASH && this.peek(1) !== CLOSE_BRACKET) {
        ranges.push(this.rangeFrom(code));
        continue;
      }
      ranges.push([code, code]);
    }
  }

  /** Consume `-x` after an already-consumed low endpoint. */
  private rangeFrom(low: number): Range {
    this.i++; // -
    const next = this.peek();
    if (next === undefined) this.fail("unterminated character class");
    let high: number;
    if (next === BACKSLASH) {
      const escaped = this.classEscape();
      if (escaped.kind === "item") {
        this.fail("a shorthand class cannot be the endpoint of a range");
      }
      high = escaped.code;
    } else {
      high = next;
      this.i++;
    }
    if (high < low) {
      this.fail(
        `character class range is reversed: [${String.fromCodePoint(low)}-` +
          `${String.fromCodePoint(high)}]`,
      );
    }
    return [low, high];
  }

  /** An escape inside a class: either a shorthand set, or one literal code. */
  private classEscape():
    | { kind: "item"; item: ClassItem }
    | { kind: "code"; code: number } {
    this.i++; // backslash
    const code = this.peek();
    if (code === undefined) this.fail("pattern ends with a trailing backslash");
    const shorthand = SHORTHAND.get(code);
    if (shorthand !== undefined) {
      this.i++;
      return { kind: "item", item: shorthand };
    }
    const control = CONTROL_ESCAPES.get(code);
    if (control !== undefined) {
      this.i++;
      return { kind: "code", code: control };
    }
    this.rejectUnsupportedEscape(code);
    this.i++;
    return { kind: "code", code };
  }

  private escape(): Node {
    this.i++; // backslash
    const code = this.peek();
    if (code === undefined) this.fail("pattern ends with a trailing backslash");

    if (code === 0x62) {
      this.i++;
      return { t: "assert", kind: "word-boundary" }; // \b
    }
    if (code === 0x42) {
      this.i++;
      return { t: "assert", kind: "not-word-boundary" }; // \B
    }
    const shorthand = SHORTHAND.get(code);
    if (shorthand !== undefined) {
      this.i++;
      return { t: "pred", pred: { negate: false, items: [shorthand] } };
    }
    const control = CONTROL_ESCAPES.get(code);
    if (control !== undefined) {
      this.i++;
      return { t: "pred", pred: literalPred(control) };
    }
    this.rejectUnsupportedEscape(code);
    this.i++;
    return { t: "pred", pred: literalPred(code) };
  }

  /**
   * Refuse, by name, the escapes this engine cannot honour.
   *
   * A backslash before an ordinary punctuation character stays an escape of that
   * character — `\.` is a dot, `\/` is a slash. A backslash before a *letter or
   * digit* that is not in the supported set is refused rather than silently
   * dropped, because `\1` and `\p{L}` mean something specific everywhere else
   * and answering a different question is worse than answering none.
   */
  private rejectUnsupportedEscape(code: number): void {
    if (code >= 0x31 && code <= 0x39) {
      this.fail(
        "backreferences (`\\1`) are not supported: they are what makes regex " +
          "matching exponential, and refusing them is what buys this engine " +
          "its linear-time guarantee",
      );
    }
    const isLetter =
      (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
    if (isLetter || code === 0x30) {
      this.fail(
        `\`\\${String.fromCodePoint(code)}\` is not a supported escape. ` +
          "Supported: \\d \\D \\w \\W \\s \\S \\b \\B \\n \\r \\t \\f \\v, and " +
          "a backslash before any punctuation character, which makes it literal",
      );
    }
  }
}

const SHORTHAND = new Map<number, ClassItem>([
  [0x64, { negate: false, ranges: DIGIT }], // \d
  [0x44, { negate: true, ranges: DIGIT }], // \D
  [0x77, { negate: false, ranges: WORD }], // \w
  [0x57, { negate: true, ranges: WORD }], // \W
  [0x73, { negate: false, ranges: SPACE }], // \s
  [0x53, { negate: true, ranges: SPACE }], // \S
]);

const CONTROL_ESCAPES = new Map<number, number>([
  [0x6e, 0x0a], // \n
  [0x72, 0x0d], // \r
  [0x74, 0x09], // \t
  [0x66, 0x0c], // \f
  [0x76, 0x0b], // \v
]);

// ---------------------------------------------------------------------------
// Compiling the tree to an NFA program
// ---------------------------------------------------------------------------

type Inst =
  | { op: "char"; pred: Pred }
  | { op: "split"; x: number; y: number }
  | { op: "jmp"; x: number }
  | { op: "assert"; kind: AssertKind }
  | { op: "match" };

class Program {
  readonly insts: Inst[] = [];

  push(inst: Inst): number {
    if (this.insts.length >= MAX_PROGRAM_SIZE) {
      throw new FsError(
        `pattern compiles to more than ${MAX_PROGRAM_SIZE} instructions; ` +
          "counted repetition (`{m,n}`) multiplies, so this is almost always a " +
          "nested bound like `a{500}{500}`",
      );
    }
    this.insts.push(inst);
    return this.insts.length - 1;
  }

  emit(node: Node): void {
    switch (node.t) {
      case "empty":
        return;
      case "pred":
        this.push({ op: "char", pred: node.pred });
        return;
      case "assert":
        this.push({ op: "assert", kind: node.kind });
        return;
      case "cat":
        for (const part of node.parts) this.emit(part);
        return;
      case "alt": {
        const jumps: { x: number }[] = [];
        for (let k = 0; k < node.parts.length; k++) {
          if (k === node.parts.length - 1) {
            this.emit(node.parts[k]!);
            break;
          }
          const split = { op: "split" as const, x: 0, y: 0 };
          this.push(split);
          split.x = this.insts.length;
          this.emit(node.parts[k]!);
          const jump = { op: "jmp" as const, x: 0 };
          this.push(jump);
          jumps.push(jump);
          split.y = this.insts.length;
        }
        for (const jump of jumps) jump.x = this.insts.length;
        return;
      }
      case "rep": {
        if (node.max === 0) return; // `a{0}` is the empty match
        for (let k = 0; k < node.min; k++) this.emit(node.node);
        if (node.max === Infinity) {
          // The loop. A nullable body cannot spin forever at run time: the
          // simulation admits each program counter at most once per input
          // position, so the epsilon cycle in `(a*)*` closes instead of hanging.
          const split = { op: "split" as const, x: 0, y: 0 };
          const at = this.push(split);
          split.x = this.insts.length;
          this.emit(node.node);
          this.push({ op: "jmp", x: at });
          split.y = this.insts.length;
          return;
        }
        const splits: { y: number }[] = [];
        for (let k = node.min; k < node.max; k++) {
          const split = { op: "split" as const, x: 0, y: 0 };
          this.push(split);
          splits.push(split);
          split.x = this.insts.length;
          this.emit(node.node);
        }
        for (const split of splits) split.y = this.insts.length;
        return;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The simulation
// ---------------------------------------------------------------------------

/**
 * The live threads at one input position: at most one per program counter.
 *
 * That cap is the whole performance argument. Two threads at the same program
 * counter and the same input position have identical futures, so keeping the
 * one that started earlier loses nothing and bounds the list by program size.
 */
class ThreadList {
  readonly pcs: Int32Array;
  readonly starts: Int32Array;
  size = 0;
  private readonly seen: Int32Array;
  private stamp = 1;

  constructor(size: number) {
    this.pcs = new Int32Array(size);
    this.starts = new Int32Array(size);
    this.seen = new Int32Array(size); // zeroed; stamp starts at 1
  }

  clear(): void {
    this.size = 0;
    this.stamp++;
  }

  has(pc: number): boolean {
    return this.seen[pc] === this.stamp;
  }

  mark(pc: number): void {
    this.seen[pc] = this.stamp;
  }

  add(pc: number, start: number): void {
    this.pcs[this.size] = pc;
    this.starts[this.size] = start;
    this.size++;
  }
}

/** Where a match starts and ends, as **code point** indices into the input. */
export interface RegexMatch {
  start: number;
  end: number;
}

export interface RegexOptions {
  /**
   * Treat the pattern as literal text rather than as a regular expression.
   *
   * Not a second matcher: the characters are compiled to the same program, so
   * case folding, the alphabet and the guarantees are identical.
   */
  fixed?: boolean;
  /** Fold case while matching. See {@link foldVariants} for how far it folds. */
  caseInsensitive?: boolean;
}

export class Regex {
  private readonly insts: Inst[];
  private readonly fold: boolean;
  private clist: ThreadList;
  private nlist: ThreadList;

  constructor(
    /** The pattern exactly as it was given. */
    readonly source: string,
    /** Instruction count. Exposed because it is the thing the cap bounds. */
    readonly programSize: number,
    insts: Inst[],
    fold: boolean,
  ) {
    this.insts = insts;
    this.fold = fold;
    this.clist = new ThreadList(insts.length);
    this.nlist = new ThreadList(insts.length);
  }

  /**
   * The leftmost-longest match in `input`, or `null`.
   *
   * `input` is code points, and `length` is how many of them are live — a
   * caller reusing a buffer passes the used prefix rather than reallocating.
   */
  exec(input: Int32Array, length = input.length): RegexMatch | null {
    const insts = this.insts;
    let clist = this.clist;
    let nlist = this.nlist;
    clist.clear();
    nlist.clear();

    let bestStart = -1;
    let bestEnd = -1;

    for (let i = 0; i <= length; i++) {
      // A new starting position joins the *end* of the list, after every thread
      // that started earlier. The list therefore stays sorted by start, which is
      // what makes "first thread to claim a program counter wins" mean "the
      // leftmost start wins".
      if (bestStart < 0) this.addThread(clist, 0, i, input, length, i);
      if (clist.size === 0 && bestStart >= 0) break; // nothing live, match in hand

      // An empty `clist` still falls through to the swap below rather than
      // skipping ahead. The swap is what retires this position's "already
      // admitted" marks, and a pattern that opens with an assertion (`^`, `\b`)
      // produces an empty closure at most positions — skipping the swap there
      // would leave those marks live and silently bar every later start.

      for (let t = 0; t < clist.size; t++) {
        const pc = clist.pcs[t]!;
        const start = clist.starts[t]!;
        const inst = insts[pc]!;
        if (inst.op === "match") {
          if (
            bestStart < 0 ||
            start < bestStart ||
            (start === bestStart && i > bestEnd)
          ) {
            bestStart = start;
            bestEnd = i;
          }
          continue;
        }
        // Only `char` and `match` survive the epsilon closure in addThread.
        if (
          inst.op === "char" &&
          i < length &&
          this.matches(inst.pred, input[i]!)
        ) {
          this.addThread(nlist, pc + 1, start, input, length, i + 1);
        }
      }

      const spent = clist;
      clist = nlist;
      nlist = spent;
      nlist.clear();
    }

    this.clist = clist;
    this.nlist = nlist;
    return bestStart < 0 ? null : { start: bestStart, end: bestEnd };
  }

  /** Compile-and-run convenience for a single string. Used heavily by tests. */
  search(text: string): RegexMatch | null {
    const points = codePointsOf(text);
    return this.exec(points, points.length);
  }

  test(text: string): boolean {
    return this.search(text) !== null;
  }

  /**
   * Follow every epsilon edge from `pc` and record the `char`/`match`
   * instructions reached, at most one per program counter.
   *
   * Iterative rather than recursive: the program can be thousands of
   * instructions long and a deep epsilon chain would otherwise be a stack
   * overflow inside a Durable Object.
   */
  private addThread(
    list: ThreadList,
    pc: number,
    start: number,
    input: Int32Array,
    length: number,
    pos: number,
  ): void {
    const stack = [pc];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (list.has(at)) continue;
      list.mark(at);
      const inst = this.insts[at]!;
      switch (inst.op) {
        case "jmp":
          stack.push(inst.x);
          break;
        case "split":
          stack.push(inst.y);
          stack.push(inst.x);
          break;
        case "assert":
          if (holds(inst.kind, input, length, pos)) stack.push(at + 1);
          break;
        default:
          list.add(at, start);
      }
    }
  }

  private matches(pred: Pred, code: number): boolean {
    let hit = inItems(pred.items, code);
    if (!hit && this.fold) {
      for (const variant of foldVariants(code)) {
        if (inItems(pred.items, variant)) {
          hit = true;
          break;
        }
      }
    }
    return pred.negate ? !hit : hit;
  }
}

function isWordCode(code: number | undefined): boolean {
  return code !== undefined && inRanges(WORD, code);
}

function holds(
  kind: AssertKind,
  input: Int32Array,
  length: number,
  pos: number,
): boolean {
  switch (kind) {
    case "bol":
      return pos === 0;
    case "eol":
      return pos === length;
    case "word-boundary":
    case "not-word-boundary": {
      const before = pos > 0 ? input[pos - 1] : undefined;
      const after = pos < length ? input[pos] : undefined;
      const boundary = isWordCode(before) !== isWordCode(after);
      return kind === "word-boundary" ? boundary : !boundary;
    }
  }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Compile `pattern`, or throw {@link FsError} saying exactly why it is not one.
 *
 * Everything that throws is a *decision*: an unsupported construct named in the
 * message, a malformed one, or a cap. Nothing throws at match time.
 */
export function compileRegex(
  pattern: string,
  options: RegexOptions = {},
): Regex {
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new FsError("pattern must be a non-empty string");
  }
  const points = [...pattern].map((char) => char.codePointAt(0)!);
  if (points.length > MAX_PATTERN_LENGTH) {
    throw new FsError(
      `pattern is ${points.length} code points, over the ` +
        `${MAX_PATTERN_LENGTH} limit`,
    );
  }

  const tree: Node = options.fixed
    ? { t: "cat", parts: points.map((code) => ({ t: "pred", pred: literalPred(code) })) }
    : new Parser(points).parse();

  const program = new Program();
  program.emit(tree);
  program.push({ op: "match" });

  return new Regex(
    pattern,
    program.insts.length,
    program.insts,
    options.caseInsensitive === true,
  );
}

/**
 * A string as its code points.
 *
 * `Int32Array` rather than `number[]` on purpose: this runs over every line of
 * every searched file inside a Durable Object with a fixed memory limit, and a
 * boxed array of a million elements is an order of magnitude more heap than the
 * four bytes per code point this costs.
 */
export function codePointsOf(text: string): Int32Array {
  const out = new Int32Array(text.length);
  let n = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.codePointAt(i)!;
    out[n++] = code;
    i += code > 0xffff ? 2 : 1;
  }
  return n === out.length ? out : out.subarray(0, n);
}

/** UTF-8 length of one code point. The bridge from code point index to byte. */
export function utf8Length(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}
