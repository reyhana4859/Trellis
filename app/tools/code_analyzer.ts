import type { ToolDefinition } from "../types.ts";

export const codeAnalyzerTool: ToolDefinition = {
  name: "code_analyzer",
  display_name: "Code & JSON Analyzer",
  category: "analysis",
  description:
    "Deterministically inspects a code snippet or JSON string: validates JSON syntax, computes line/character counts, extracts exported functions/classes, and flags common security hazards (eval, innerHTML, hardcoded keys).",
  parameters: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description: "The source code or JSON content to analyze.",
      },
      language: {
        type: "string",
        enum: ["typescript", "javascript", "python", "json", "yaml"],
        description: "Language of the snippet.",
      },
    },
    required: ["code"],
  },
  execute: async (args) => {
    const code = String(args.code ?? "");
    const language = String(args.language || "typescript").toLowerCase();
    const lines = code.split("\n");

    const securityFindings: Array<{ severity: string; rule: string; line: number }> = [];
    const symbols: string[] = [];

    lines.forEach((line, idx) => {
      const lineNum = idx + 1;
      if (/\beval\s*\(/.test(line) || /\bnew\s+Function\s*\(/.test(line)) {
        securityFindings.push({
          severity: "high",
          rule: "Avoid dynamic code evaluation (eval / new Function)",
          line: lineNum,
        });
      }
      if (/dangerouslySetInnerHTML|\.innerHTML\s*=/.test(line)) {
        securityFindings.push({
          severity: "medium",
          rule: "Potential XSS sink via raw HTML injection",
          line: lineNum,
        });
      }
      if (/(AIza[0-9A-Za-z\-_]{20,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,})/.test(line)) {
        securityFindings.push({
          severity: "critical",
          rule: "Possible hardcoded API key or token detected",
          line: lineNum,
        });
      }

      const fnMatch = line.match(
        /(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|def)\s+([A-Za-z_][A-Za-z0-9_]*)/
      );
      if (fnMatch) {
        symbols.push(fnMatch[1]);
      }
    });

    let jsonValid: boolean | null = null;
    let jsonError: string | undefined;
    if (language === "json") {
      try {
        JSON.parse(code);
        jsonValid = true;
      } catch (err) {
        jsonValid = false;
        jsonError = err instanceof Error ? err.message : "Invalid JSON";
      }
    }

    return {
      language,
      metrics: {
        lines: lines.length,
        non_empty_lines: lines.filter((l) => l.trim().length > 0).length,
        characters: code.length,
      },
      symbols: symbols.slice(0, 25),
      json_valid: jsonValid,
      ...(jsonError ? { json_error: jsonError } : {}),
      security_findings: securityFindings,
      passed_hygiene: securityFindings.length === 0 && jsonValid !== false,
    };
  },
};
