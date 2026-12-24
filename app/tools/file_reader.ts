import fs from "fs";
import path from "path";
import type { ToolDefinition } from "../types.ts";

const WORKSPACE_ROOT = path.resolve(process.cwd());

const ALLOWED_ROOT_FILES = new Set([
  "README.md",
  "package.json",
  "docker-compose.yml",
  "Dockerfile",
  ".env.example",
  "metadata.json",
]);

const ALLOWED_DIRS = ["config", "app"];

function isPathAllowed(relativePath: string): { allowed: boolean; resolved: string; normalizedRel: string } {
  const cleaned = relativePath.replace(/^\/+/, "").trim();
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);

  // Strict path confinement check with trailing path.sep
  if (
    resolved !== WORKSPACE_ROOT &&
    !resolved.startsWith(WORKSPACE_ROOT + path.sep)
  ) {
    return { allowed: false, resolved, normalizedRel: cleaned };
  }

  const normalizedRel = path.relative(WORKSPACE_ROOT, resolved);
  if (!normalizedRel || normalizedRel === ".") {
    return { allowed: true, resolved, normalizedRel: "." };
  }

  // Block hidden files (except .env.example) and node_modules
  const segments = normalizedRel.split(path.sep);
  if (
    segments.includes("node_modules") ||
    segments.includes(".git") ||
    segments.some((s) => s.startsWith(".") && s !== ".env.example")
  ) {
    return { allowed: false, resolved, normalizedRel };
  }

  if (ALLOWED_ROOT_FILES.has(normalizedRel)) {
    return { allowed: true, resolved, normalizedRel };
  }

  const topDir = segments[0];
  if (ALLOWED_DIRS.includes(topDir)) {
    return { allowed: true, resolved, normalizedRel };
  }

  return { allowed: false, resolved, normalizedRel };
}

function listAllowedFiles(): string[] {
  const results: string[] = [];

  for (const file of ALLOWED_ROOT_FILES) {
    if (fs.existsSync(path.join(WORKSPACE_ROOT, file))) {
      results.push(file);
    }
  }

  const walk = (dirRel: string) => {
    const abs = path.join(WORKSPACE_ROOT, dirRel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = path.join(dirRel, entry.name);
      if (entry.isDirectory()) {
        walk(childRel);
      } else {
        results.push(childRel);
      }
    }
  };

  for (const dir of ALLOWED_DIRS) {
    walk(dir);
  }

  return results.sort();
}

export const fileReaderTool: ToolDefinition = {
  name: "file_reader",
  display_name: "Workspace File Reader",
  category: "inspection",
  description:
    "Reads allowlisted project files (such as config/agents.yaml, config/tools.yaml, README.md, docker-compose.yml, package.json, or files under app/) or lists available files when action='list'.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["read", "list"],
        description: "Use 'list' to see readable project files, or 'read' to read a specific file.",
      },
      file_path: {
        type: "string",
        description: "Relative path to the file when action='read', e.g. 'config/agents.yaml' or 'README.md'.",
      },
    },
    required: ["action"],
  },
  execute: async (args) => {
    const action = String(args.action || "read").toLowerCase();

    if (action === "list") {
      const files = listAllowedFiles();
      return {
        action: "list",
        count: files.length,
        files,
      };
    }

    const filePath = String(args.file_path ?? "").trim();
    if (!filePath) {
      return {
        error: "file_path is required when action='read'.",
        available_files: listAllowedFiles(),
      };
    }

    const check = isPathAllowed(filePath);
    if (!check.allowed) {
      throw new Error(
        `Access denied for '${filePath}'. Only allowlisted project files (${Array.from(ALLOWED_ROOT_FILES).join(", ")}, config/*, app/*) may be read.`
      );
    }

    if (!fs.existsSync(check.resolved) || fs.statSync(check.resolved).isDirectory()) {
      throw new Error(`File not found: '${check.normalizedRel}'.`);
    }

    const raw = fs.readFileSync(check.resolved, "utf-8");
    const maxChars = 6000;
    const truncated = raw.length > maxChars;

    return {
      file_path: check.normalizedRel,
      bytes: Buffer.byteLength(raw, "utf-8"),
      lines: raw.split("\n").length,
      truncated,
      content: truncated ? `${raw.slice(0, maxChars)}\n... [truncated]` : raw,
    };
  },
};
