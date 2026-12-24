import { calculatorTool } from "./calculator.ts";
import { codeAnalyzerTool } from "./code_analyzer.ts";
import { fileReaderTool } from "./file_reader.ts";
import { webSearchTool } from "./search.ts";
import { loadConfig } from "../config.ts";
import type { ToolDefinition, ToolExecutionResult } from "../types.ts";

const ALL_TOOLS: Record<string, ToolDefinition> = {
  calculator: calculatorTool,
  web_search: webSearchTool,
  file_reader: fileReaderTool,
  code_analyzer: codeAnalyzerTool,
};

export function listRegisteredTools(): ToolDefinition[] {
  const cfg = loadConfig();
  return Object.values(ALL_TOOLS).filter((tool) => {
    const yamlEntry = cfg.toolsConfig.tools?.[tool.name];
    return yamlEntry ? yamlEntry.enabled !== false : true;
  });
}

export function getToolsByNames(names: string[]): ToolDefinition[] {
  const cfg = loadConfig();
  return names
    .map((n) => ALL_TOOLS[n])
    .filter((tool): tool is ToolDefinition => {
      if (!tool) return false;
      const yamlEntry = cfg.toolsConfig.tools?.[tool.name];
      return yamlEntry ? yamlEntry.enabled !== false : true;
    });
}

export async function executeTool(
  toolName: string,
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  const started = Date.now();
  const tool = ALL_TOOLS[toolName];
  if (!tool) {
    return {
      ok: false,
      output: null,
      error: `Tool '${toolName}' is not registered.`,
      duration_ms: Date.now() - started,
    };
  }

  try {
    const output = await tool.execute(args);
    return {
      ok: true,
      output,
      duration_ms: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      output: null,
      error: err instanceof Error ? err.message : String(err),
      duration_ms: Date.now() - started,
    };
  }
}
