// A small POSIX/bash-style shell parser used by the command guard.
//
// It does not evaluate anything. It splits a command line into pipelines and
// simple commands, removes quoting the way the shell would, separates
// redirects from arguments, reads heredocs, and parses command and process
// substitutions into nested scripts so that every command the shell would
// run can be checked.

export type ShellWord = {
  /** The word after quote removal. Expansions such as $HOME or $(...) are kept as written. */
  value: string;
  /** The word exactly as written in the source. */
  raw: string;
  start: number;
  end: number;
  /** Command substitutions and process substitutions found inside the word. */
  substitutions: ShellScript[];
  /** For an unquoted word with one comma brace group (a{b,c}d), the words bash expands it into. */
  braceExpansion?: string[];
  /**
   * True when the shell would build the word at run time, so `value` is not
   * what the program receives: a parameter, command, arithmetic or process
   * substitution, or a brace expansion the parser does not expand.
   */
  dynamic?: boolean;
  /** True when an expansion sits outside double quotes, so the shell may split it into several words. */
  splits?: boolean;
  /** True when the word has an unquoted glob character (`*`, `?`, `[`). */
  glob?: boolean;
};

export type ShellRedirect = {
  op: string;
  target?: ShellWord;
  heredoc?: {
    body: string;
    start: number;
    end: number;
    quoted: boolean;
    substitutions: ShellScript[];
  };
};

export type ShellCommand = {
  words: ShellWord[];
  redirects: ShellRedirect[];
  /** Words of a `case` pattern (`a|b)`); they are matched, not run. */
  casePattern?: boolean;
  /** True for the redirects that follow a closing `)`: they apply to the subshell, not to an empty command. */
  groupRedirect?: boolean;
};
export type ShellPipeline = {
  commands: ShellCommand[];
  /** The `( ... )` subshells that enclose the pipeline, outermost first, each with a number unique within the script. */
  subshells: number[];
};
export type ShellScript = {
  pipelines: ShellPipeline[];
  /** Spans of comments, as [start, end) offsets. */
  comments: Array<[number, number]>;
};

export class ShellParseError extends Error {}

export const MAX_SHELL_NESTING = 12;

const WORD_BREAK = new Set([" ", "\t", "\n", ";", "&", "|", "<", ">", "(", ")"]);
const REDIRECT_OPS = ["<<<", "<<-", "&>>", "<<", "<>", "<&", ">>", ">|", ">&", "&>", "<", ">"];

/** Words that can come before `case` at the start of a command. */
const CASE_PREFIX_WORDS = new Set(["!", "{", "then", "do", "else", "elif", "if", "while", "until", "time", "-p"]);

const MAX_BRACE_WORDS = 64;

/** Expands comma brace groups (`a{b,c}d`, several groups) the way bash does, dropping empty results. */
function expandBraces(value: string): string[] {
  let words = [value];
  for (let round = 0; round < 8; round += 1) {
    const next: string[] = [];
    let changed = false;
    for (const word of words) {
      const group = /\{([^{}]*,[^{}]*)\}/.exec(word);
      if (!group) {
        next.push(word);
        continue;
      }
      changed = true;
      const before = word.slice(0, group.index);
      const after = word.slice(group.index + group[0].length);
      for (const item of group[1].split(",")) next.push(`${before}${item}${after}`);
    }
    words = next.slice(0, MAX_BRACE_WORDS);
    if (!changed) break;
  }
  return words.filter((word) => word !== "");
}

type PendingHeredoc = { delimiter: string; stripTabs: boolean; quoted: boolean; redirect: ShellRedirect };

class Parser {
  /** Set when readExpansion reads a real expansion; readWord resets it for each word. */
  private sawExpansion = false;
  private pos = 0;
  private parenDepth = 0;
  /** Paren depth at each open `case`, so `pattern)` is not read as a closing paren. */
  private readonly caseStack: number[] = [];
  /** Open `( ... )` groups, by number. */
  private readonly groups: number[] = [];
  private groupCount = 0;
  private pendingHeredocs: PendingHeredoc[] = [];
  private readonly pipelines: ShellPipeline[] = [];
  private readonly comments: Array<[number, number]> = [];
  private commands: ShellCommand[] = [];
  private words: ShellWord[] = [];
  private redirects: ShellRedirect[] = [];
  /** Set right after a `)` closes a subshell, until the next word or separator. */
  private afterParen = false;

  constructor(
    private readonly src: string,
    private readonly base: number,
    private readonly depth: number,
  ) {
    if (depth > MAX_SHELL_NESTING) throw new ShellParseError("nesting too deep");
  }

  /** Parse until end of input, or until an unmatched `)` when `untilParen` is set. Returns the script and the index after it. */
  parse(untilParen: boolean): { script: ShellScript; end: number } {
    const src = this.src;
    while (this.pos < src.length) {
      const c = src[this.pos];
      // Only space and tab are blanks; bash reads a carriage return as an ordinary character.
      if (c === " " || c === "\t") {
        this.pos += 1;
      } else if (this.startsWith("\\\n") || this.startsWith("\\\r\n")) {
        // Line continuation.
        this.pos += src[this.pos + 1] === "\r" ? 3 : 2;
      } else if (c === "\n") {
        this.endPipeline();
        this.pos += 1;
        this.readHeredocBodies();
      } else if (c === "#") {
        const start = this.pos;
        while (this.pos < src.length && src[this.pos] !== "\n") this.pos += 1;
        this.comments.push([this.base + start, this.base + this.pos]);
      } else if (c === ")") {
        this.pos += 1;
        if (this.caseStack.length && this.caseStack[this.caseStack.length - 1] === this.parenDepth) {
          // End of a case pattern such as `a)` or `a|b)`.
          this.endCommand();
          for (const patternCommand of this.commands) patternCommand.casePattern = true;
          this.endPipeline();
          continue;
        }
        if (this.parenDepth === 0 && untilParen) {
          this.endPipeline();
          return { script: this.finish(), end: this.pos };
        }
        // The commands before `)` belong to the subshell it closes.
        this.endPipeline();
        if (this.parenDepth > 0) {
          this.parenDepth -= 1;
          this.groups.pop();
        }
        this.afterParen = true;
      } else if (c === "(") {
        this.pos += 1;
        this.endPipeline();
        this.parenDepth += 1;
        this.groupCount += 1;
        this.groups.push(this.groupCount);
      } else if (this.tryRedirect()) {
        // handled
      } else if (this.startsWith("<(") || this.startsWith(">(")) {
        this.afterParen = false;
        this.words.push(this.readWord());
      } else if (this.startsWith("||") || this.startsWith("&&") || this.startsWith(";;") || this.startsWith(";&")) {
        this.pos += 2;
        this.endPipeline();
      } else if (this.startsWith("|&") || c === "|") {
        this.pos += c === "|" && src[this.pos + 1] === "&" ? 2 : 1;
        this.endCommand();
      } else if (c === ";" || c === "&") {
        this.pos += 1;
        this.endPipeline();
      } else {
        this.afterParen = false;
        const word = this.readWord();
        this.words.push(word);
        const leading = this.words.slice(0, -1);
        if (this.redirects.length === 0 && leading.every((w) => CASE_PREFIX_WORDS.has(w.raw))) this.trackCase(word);
      }
    }
    if (untilParen) throw new ShellParseError("unterminated substitution");
    if (this.pendingHeredocs.length) this.readHeredocBodies();
    this.endPipeline();
    return { script: this.finish(), end: this.pos };
  }

  private trackCase(word: ShellWord): void {
    const raw = word.raw;
    if (raw === "case") this.caseStack.push(this.parenDepth);
    else if (raw === "esac" && this.caseStack.length) this.caseStack.pop();
  }

  private finish(): ShellScript {
    return { pipelines: this.pipelines, comments: this.comments };
  }

  private startsWith(token: string): boolean {
    return this.src.startsWith(token, this.pos);
  }

  private endCommand(): void {
    if (this.words.length || this.redirects.length) {
      const groupRedirect = this.afterParen && !this.words.length;
      this.commands.push({ words: this.words, redirects: this.redirects, ...(groupRedirect ? { groupRedirect } : {}) });
    }
    this.afterParen = false;
    this.words = [];
    this.redirects = [];
  }

  private endPipeline(): void {
    this.endCommand();
    if (this.commands.length) this.pipelines.push({ commands: this.commands, subshells: [...this.groups] });
    this.commands = [];
  }

  private tryRedirect(): boolean {
    const src = this.src;
    let cursor = this.pos;
    while (cursor < src.length && /[0-9]/.test(src[cursor])) cursor += 1;
    if (src.startsWith("<(", cursor) || src.startsWith(">(", cursor)) return false;
    const op = REDIRECT_OPS.find((candidate) => src.startsWith(candidate, cursor));
    if (!op) return false;
    this.pos = cursor + op.length;
    this.skipBlanks();
    const redirect: ShellRedirect = { op };
    if (op === "<<" || op === "<<-") {
      const delimiterWord = this.readWord();
      const raw = src.slice(delimiterWord.start - this.base, delimiterWord.end - this.base);
      this.pendingHeredocs.push({
        delimiter: delimiterWord.value,
        stripTabs: op === "<<-",
        quoted: /['"\\]/.test(raw),
        redirect,
      });
    } else {
      const procSub = this.startsWith("<(") || this.startsWith(">(");
      if (this.pos >= src.length || (WORD_BREAK.has(src[this.pos]) && !procSub)) {
        throw new ShellParseError("redirect without target");
      }
      redirect.target = this.readWord();
    }
    this.redirects.push(redirect);
    return true;
  }

  private skipBlanks(): void {
    while (this.pos < this.src.length && (this.src[this.pos] === " " || this.src[this.pos] === "\t")) {
      this.pos += 1;
    }
  }

  private readHeredocBodies(): void {
    const src = this.src;
    for (const pending of this.pendingHeredocs) {
      const start = this.pos;
      let end = src.length;
      let next = src.length;
      while (this.pos < src.length) {
        const lineEnd = src.indexOf("\n", this.pos);
        const stop = lineEnd === -1 ? src.length : lineEnd;
        let line = src.slice(this.pos, stop);
        if (pending.stripTabs) line = line.replace(/^\t+/, "");
        if (line === pending.delimiter) {
          end = this.pos;
          next = lineEnd === -1 ? src.length : lineEnd + 1;
          break;
        }
        this.pos = lineEnd === -1 ? src.length : lineEnd + 1;
      }
      if (next === src.length && end === src.length) end = src.length;
      const body = src.slice(start, end);
      pending.redirect.heredoc = {
        body,
        start: this.base + start,
        end: this.base + end,
        quoted: pending.quoted,
        substitutions: pending.quoted ? [] : expansionsIn(body, this.base + start, this.depth),
      };
      this.pos = next;
    }
    this.pendingHeredocs = [];
  }

  private readWord(): ShellWord {
    const src = this.src;
    const start = this.pos;
    let value = "";
    let plain = true;
    let glob = false;
    let splits = false;
    let unquotedBrace = false;
    this.sawExpansion = false;
    const substitutions: ShellScript[] = [];
    while (this.pos < src.length) {
      const c = src[this.pos];
      if (c !== "\\" && c !== "'" && c !== "\"" && c !== "$" && c !== "`" && !WORD_BREAK.has(c)) {
        if (c === "*" || c === "?" || c === "[") glob = true;
        if (c === "{") unquotedBrace = true;
        value += c;
        this.pos += 1;
        continue;
      }
      if (!WORD_BREAK.has(c)) plain = false;
      if ((c === "<" || c === ">") && src[this.pos + 1] === "(") {
        plain = false;
        const inner = this.readNested(this.pos + 2);
        substitutions.push(inner.script);
        this.sawExpansion = true;
        value += src.slice(this.pos, inner.end);
        this.pos = inner.end;
        continue;
      }
      if (WORD_BREAK.has(c)) break;
      if (c === "\\") {
        const next = src[this.pos + 1];
        if (next === "\n") {
          this.pos += 2;
          continue;
        }
        if (next === "\r" && src[this.pos + 2] === "\n") {
          this.pos += 3;
          continue;
        }
        if (next !== undefined) value += next;
        this.pos += 2;
      } else if (c === "'") {
        const close = src.indexOf("'", this.pos + 1);
        if (close === -1) throw new ShellParseError("unterminated single quote");
        value += src.slice(this.pos + 1, close);
        this.pos = close + 1;
      } else if (c === "$" && src[this.pos + 1] === "'") {
        value += this.readAnsiC();
      } else if (c === "\"" || (c === "$" && src[this.pos + 1] === "\"")) {
        this.pos += c === "$" ? 2 : 1;
        value += this.readDoubleQuoted(substitutions);
      } else if (c === "$" || c === "`") {
        const before: boolean = this.sawExpansion;
        this.sawExpansion = false;
        value += this.readExpansion(substitutions);
        if (this.sawExpansion) splits = true;
        this.sawExpansion ||= before;
      } else {
        value += c;
        this.pos += 1;
      }
    }
    const word: ShellWord = {
      value,
      raw: src.slice(start, this.pos),
      start: this.base + start,
      end: this.base + this.pos,
      substitutions,
    };
    if (plain && /\{[^{}]*,[^{}]*\}/.test(value)) word.braceExpansion = expandBraces(value);
    const braceGroup = /\{[^{}]*(?:,|\.\.)[^{}]*\}/;
    // A brace list next to quotes or expansions, a sequence ({a..z}), or one left over after expansion.
    const unexpandedBrace =
      unquotedBrace && (word.braceExpansion ?? [value]).some((item) => braceGroup.test(item));
    if (this.sawExpansion || unexpandedBrace) word.dynamic = true;
    if (splits) word.splits = true;
    if (glob) word.glob = true;
    return word;
  }

  private readAnsiC(): string {
    const src = this.src;
    this.pos += 2;
    let out = "";
    while (this.pos < src.length && src[this.pos] !== "'") {
      const c = src[this.pos];
      if (c !== "\\") {
        out += c;
        this.pos += 1;
        continue;
      }
      const next = src[this.pos + 1] ?? "";
      const simple: Record<string, string> = {
        n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v",
        "\\": "\\", "'": "'", "\"": "\"", "?": "?",
      };
      if (next in simple) {
        out += simple[next];
        this.pos += 2;
      } else if (next === "x") {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(src.slice(this.pos + 2))?.[0] ?? "";
        out += hex ? String.fromCharCode(parseInt(hex, 16)) : "\\x";
        this.pos += 2 + hex.length;
      } else if (next === "u" || next === "U") {
        const hex = new RegExp(`^[0-9a-fA-F]{1,${next === "u" ? 4 : 8}}`).exec(src.slice(this.pos + 2))?.[0] ?? "";
        const codePoint = hex ? parseInt(hex, 16) : -1;
        out += codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : `\\${next}${hex}`;
        this.pos += 2 + hex.length;
      } else if (/[0-7]/.test(next)) {
        const oct = /^[0-7]{1,3}/.exec(src.slice(this.pos + 1))?.[0] ?? "";
        out += String.fromCharCode(parseInt(oct, 8));
        this.pos += 1 + oct.length;
      } else {
        out += `\\${next}`;
        this.pos += 2;
      }
    }
    if (this.pos >= src.length) throw new ShellParseError("unterminated quote");
    this.pos += 1;
    return out;
  }

  private readDoubleQuoted(substitutions: ShellScript[]): string {
    const src = this.src;
    let out = "";
    while (this.pos < src.length && src[this.pos] !== "\"") {
      const c = src[this.pos];
      if (c === "\\") {
        const next = src[this.pos + 1];
        if (next !== undefined && "$`\"\\\n".includes(next)) {
          out += next === "\n" ? "" : next;
        } else {
          out += `\\${next ?? ""}`;
        }
        this.pos += 2;
      } else if (c === "$" || c === "`") {
        out += this.readExpansion(substitutions);
      } else {
        out += c;
        this.pos += 1;
      }
    }
    if (this.pos >= src.length) throw new ShellParseError("unterminated double quote");
    this.pos += 1;
    return out;
  }

  /** Reads $..., ${...}, $(...), $((...)) or `...` starting at this.pos; returns its source text. */
  private readExpansion(substitutions: ShellScript[]): string {
    const src = this.src;
    const start = this.pos;
    // A `$` followed by anything but a name, digit, special parameter, `{`, `(` or `[` is a literal dollar sign.
    if (src[this.pos] === "`" || /[A-Za-z0-9_@*#?$!{(\[-]/.test(src[this.pos + 1] ?? "")) this.sawExpansion = true;
    if (src[this.pos] === "`") {
      let raw = "";
      let cursor = this.pos + 1;
      while (cursor < src.length && src[cursor] !== "`") {
        if (src[cursor] === "\\" && cursor + 1 < src.length && "$`\\".includes(src[cursor + 1])) {
          raw += src[cursor + 1];
          cursor += 2;
        } else {
          raw += src[cursor];
          cursor += 1;
        }
      }
      if (cursor >= src.length) throw new ShellParseError("unterminated backquote");
      substitutions.push(parseShell(raw, this.base + this.pos + 1, this.depth + 1));
      this.pos = cursor + 1;
      return src.slice(start, this.pos);
    }
    if (src.startsWith("$((", this.pos) && this.isArithmetic()) {
      let depth = 0;
      let cursor = this.pos + 1;
      for (; cursor < src.length; cursor += 1) {
        if (src[cursor] === "(") depth += 1;
        else if (src[cursor] === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      // Arithmetic can itself contain command substitutions.
      substitutions.push(...expansionsIn(src.slice(this.pos + 3, cursor - 1), this.base + this.pos + 3, this.depth));
      this.pos = cursor + 1;
      return src.slice(start, this.pos);
    }
    if (src.startsWith("$(", this.pos)) {
      const inner = this.readNested(this.pos + 2);
      substitutions.push(inner.script);
      this.pos = inner.end;
      return src.slice(start, this.pos);
    }
    if (src.startsWith("${", this.pos)) {
      this.pos += 2;
      let depth = 1;
      while (this.pos < src.length && depth > 0) {
        const c = src[this.pos];
        if (c === "}") {
          depth -= 1;
          this.pos += 1;
        } else if (c === "$" && src[this.pos + 1] === "{") {
          depth += 1;
          this.pos += 2;
        } else if (c === "$" || c === "`") {
          this.readExpansion(substitutions);
        } else if (c === "'") {
          const close = src.indexOf("'", this.pos + 1);
          if (close === -1) throw new ShellParseError("unterminated single quote");
          this.pos = close + 1;
        } else if (c === "\"") {
          this.pos += 1;
          this.readDoubleQuoted(substitutions);
        } else if (c === "\\") {
          this.pos += 2;
        } else {
          this.pos += 1;
        }
      }
      if (depth > 0) throw new ShellParseError("unterminated parameter expansion");
      return src.slice(start, this.pos);
    }
    this.pos += 1;
    return "$";
  }

  /**
   * `$((` starts arithmetic only when the matching close is `))`. Otherwise
   * it is a command substitution whose first command is a subshell.
   */
  private isArithmetic(): boolean {
    const src = this.src;
    let depth = 0;
    for (let cursor = this.pos + 1; cursor < src.length; cursor += 1) {
      if (src[cursor] === "(") depth += 1;
      else if (src[cursor] === ")") {
        depth -= 1;
        // The first time the depth falls back to 1 must be the first half of `))`.
        if (depth === 1) return src[cursor + 1] === ")";
      }
    }
    return false;
  }

  /** Scans the whole input as double-quote-like text and returns its substitutions. */
  collectExpansions(): ShellScript[] {
    const found: ShellScript[] = [];
    while (this.pos < this.src.length) {
      const c = this.src[this.pos];
      if (c === "\\") this.pos += 2;
      else if (c === "$" || c === "`") this.readExpansion(found);
      else this.pos += 1;
    }
    return found;
  }

  private readNested(innerStart: number): { script: ShellScript; end: number } {
    const nested = new Parser(this.src, this.base, this.depth + 1);
    nested.pos = innerStart;
    return nested.parse(true);
  }
}

/** Finds command substitutions in text that the shell expands like a double-quoted string (unquoted heredocs, arithmetic). */
function expansionsIn(text: string, base: number, depth: number): ShellScript[] {
  return new Parser(text, base, depth).collectExpansions();
}

/** Parses a shell command line. `offset` is added to every recorded position. */
export function parseShell(source: string, offset = 0, depth = 0): ShellScript {
  return new Parser(source, offset, depth).parse(false).script;
}
