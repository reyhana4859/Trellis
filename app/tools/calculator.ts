import type { ToolDefinition } from "../types.ts";

/**
 * Safe recursive-descent math expression evaluator.
 * Strictly avoids eval() and Function() to eliminate code-injection risk.
 */
type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "paren"; value: "(" | ")" }
  | { type: "comma" };

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sqrt: (x) => Math.sqrt(x),
  abs: (x) => Math.abs(x),
  round: (x, decimals = 0) => {
    const factor = Math.pow(10, decimals);
    return Math.round(x * factor) / factor;
  },
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  pow: (a, b) => Math.pow(a, b),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  log: (x) => Math.log10(x),
  ln: (x) => Math.log(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
};

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const cleaned = expr.replace(/,/g, (match, offset, full) => {
    // Keep commas inside function calls; strip thousands separators like 12,500
    const prev = full[offset - 1];
    const next = full[offset + 1];
    if (prev && next && /\d/.test(prev) && /\d/.test(next)) {
      return "";
    }
    return match;
  });

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(cleaned[i + 1] || ""))) {
      let numStr = "";
      while (i < cleaned.length && /[\d.]/.test(cleaned[i])) {
        numStr += cleaned[i++];
      }
      const parsed = Number(numStr);
      if (Number.isNaN(parsed)) {
        throw new Error(`Invalid number literal: ${numStr}`);
      }
      tokens.push({ type: "number", value: parsed });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = "";
      while (i < cleaned.length && /[a-zA-Z0-9_]/.test(cleaned[i])) {
        ident += cleaned[i++];
      }
      tokens.push({ type: "ident", value: ident.toLowerCase() });
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if ("+-*/^%".includes(ch)) {
      if (ch === "*" && cleaned[i + 1] === "*") {
        tokens.push({ type: "op", value: "^" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ch });
        i++;
      }
      continue;
    }
    throw new Error(`Unsupported character '${ch}' in expression.`);
  }

  return tokens;
}

export function evaluateSafeMath(expression: string): number {
  if (!expression || expression.length > 300) {
    throw new Error("Expression must be between 1 and 300 characters.");
  }

  const tokens = tokenize(expression);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseAddSub(): number {
    let left = parseMulDiv();
    while (peek()?.type === "op" && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { value: string }).value;
      const right = parseMulDiv();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv(): number {
    let left = parsePower();
    while (peek()?.type === "op" && (peek() as { value: string }).value.match(/^[*\/%]$/)) {
      const op = (consume() as { value: string }).value;
      const right = parsePower();
      if (op === "*") left *= right;
      else if (op === "/") {
        if (right === 0) throw new Error("Division by zero.");
        left /= right;
      } else {
        if (right === 0) throw new Error("Modulo by zero.");
        left %= right;
      }
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek()?.type === "op" && (peek() as { value: string }).value === "^") {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    const tok = peek();
    if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
      consume();
      const val = parseUnary();
      return tok.value === "-" ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) {
      throw new Error("Unexpected end of expression.");
    }

    if (tok.type === "number") {
      consume();
      return tok.value;
    }

    if (tok.type === "ident") {
      consume();
      if (peek()?.type === "paren" && (peek() as { value: string }).value === "(") {
        consume(); // '('
        const args: number[] = [];
        if (!(peek()?.type === "paren" && (peek() as { value: string }).value === ")")) {
          args.push(parseAddSub());
          while (peek()?.type === "comma") {
            consume();
            args.push(parseAddSub());
          }
        }
        const closing = consume();
        if (closing?.type !== "paren" || closing.value !== ")") {
          throw new Error(`Missing closing parenthesis for function '${tok.value}'.`);
        }
        const fn = FUNCTIONS[tok.value];
        if (!fn) {
          throw new Error(`Unknown math function '${tok.value}'.`);
        }
        return fn(...args);
      }

      if (tok.value in CONSTANTS) {
        return CONSTANTS[tok.value];
      }
      throw new Error(`Unknown constant or identifier '${tok.value}'.`);
    }

    if (tok.type === "paren" && tok.value === "(") {
      consume();
      const val = parseAddSub();
      const closing = consume();
      if (closing?.type !== "paren" || closing.value !== ")") {
        throw new Error("Mismatched parentheses.");
      }
      return val;
    }

    throw new Error("Unexpected token in expression.");
  }

  const result = parseAddSub();
  if (pos !== tokens.length) {
    throw new Error("Unexpected trailing tokens in expression.");
  }
  if (!Number.isFinite(result)) {
    throw new Error("Calculation produced a non-finite result.");
  }
  return result;
}

export const calculatorTool: ToolDefinition = {
  name: "calculator",
  display_name: "Safe Math Calculator",
  category: "computation",
  description:
    "Safely evaluates mathematical expressions (arithmetic, exponents, parentheses, sqrt, round, pow, log, min, max, pi, e). Always use this for exact numeric calculations.",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        description:
          "Mathematical expression to evaluate, e.g. '(48500 * 1.07^5) - 48500' or 'round(12500 * 30 * 0.00045, 2)'",
      },
      precision: {
        type: "integer",
        description: "Optional number of decimal places to round the output to (0-8).",
      },
    },
    required: ["expression"],
  },
  execute: async (args) => {
    const expr = String(args.expression ?? "").trim();
    const rawResult = evaluateSafeMath(expr);
    const precision =
      typeof args.precision === "number" && Number.isInteger(args.precision)
        ? Math.max(0, Math.min(8, args.precision))
        : undefined;
    const rounded =
      precision !== undefined
        ? Number(rawResult.toFixed(precision))
        : Number(rawResult.toPrecision(12));

    return {
      expression: expr,
      result: rounded,
      formatted: rounded.toLocaleString("en-US", {
        maximumFractionDigits: precision ?? 6,
      }),
    };
  },
};
