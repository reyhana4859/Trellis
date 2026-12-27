import fs from "fs";
import path from "path";
import { load as parseYaml } from "js-yaml";
import { logger } from "./logger.ts";
import type {
  AgentConfig,
  AgentsYamlConfig,
  LLMProviderName,
  ToolsYamlConfig,
} from "./types.ts";

const WORKSPACE_ROOT = process.cwd();
const CONFIG_DIR = path.join(WORKSPACE_ROOT, "config");

export interface RuntimeConfig {
  port: number;
  logLevel: string;
  defaultProvider: LLMProviderName;
  providersAvailable: Record<LLMProviderName, boolean>;
  agentsConfig: AgentsYamlConfig;
  toolsConfig: ToolsYamlConfig;
  rawFiles: {
    agentsYaml: string;
    toolsYaml: string;
    dockerComposeYaml: string;
  };
  loadedAt: string;
}

let cachedConfig: RuntimeConfig | null = null;

function resolveProviderName(value?: string): LLMProviderName {
  if (value === "openai" || value === "anthropic" || value === "gemini") {
    return value;
  }
  return "gemini";
}

function readOptionalFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}

export function loadConfig(forceReload = false): RuntimeConfig {
  if (cachedConfig && !forceReload) {
    return cachedConfig;
  }

  const agentsPath = path.join(CONFIG_DIR, "agents.yaml");
  const toolsPath = path.join(CONFIG_DIR, "tools.yaml");
  const composePath = path.join(WORKSPACE_ROOT, "docker-compose.yml");

  const agentsYamlRaw = fs.readFileSync(agentsPath, "utf-8");
  const toolsYamlRaw = fs.readFileSync(toolsPath, "utf-8");
  const dockerComposeRaw = readOptionalFile(composePath);

  const parsedAgents = parseYaml(agentsYamlRaw) as AgentsYamlConfig;
  const parsedTools = parseYaml(toolsYamlRaw) as ToolsYamlConfig;

  const envDefaultProvider = resolveProviderName(
    process.env.DEFAULT_LLM_PROVIDER || parsedAgents?.defaults?.provider
  );

  const providersAvailable: Record<LLMProviderName, boolean> = {
    gemini: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY"),
    openai: Boolean(process.env.OPENAI_API_KEY),
    anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
  };

  // Normalize agents with defaults
  const normalizedAgents: Record<string, AgentConfig> = {};
  for (const [key, agent] of Object.entries(parsedAgents.agents ?? {})) {
    normalizedAgents[key] = {
      ...agent,
      name: agent.name || key,
      provider: resolveProviderName(agent.provider || envDefaultProvider),
      model: agent.model || parsedAgents.defaults.model || "gemini-helium",
      tools: Array.isArray(agent.tools) ? agent.tools : [],
    };
  }

  cachedConfig = {
    port: Number(process.env.DEFAULT_APP_PORT || 3000),
    logLevel: process.env.LOG_LEVEL || "info",
    defaultProvider: envDefaultProvider,
    providersAvailable,
    agentsConfig: {
      defaults: {
        provider: envDefaultProvider,
        model: parsedAgents?.defaults?.model || "gemini-helium",
        max_iterations: parsedAgents?.defaults?.max_iterations || 6,
      },
      agents: normalizedAgents,
    },
    toolsConfig: parsedTools,
    rawFiles: {
      agentsYaml: agentsYamlRaw,
      toolsYaml: toolsYamlRaw,
      dockerComposeYaml: dockerComposeRaw,
    },
    loadedAt: new Date().toISOString(),
  };

  logger.info("config", "Loaded YAML and environment configuration", {
    agentsCount: Object.keys(normalizedAgents).length,
    toolsCount: Object.keys(parsedTools.tools ?? {}).length,
    defaultProvider: envDefaultProvider,
  });

  return cachedConfig;
}

export function getAgentConfig(agentName: string): AgentConfig {
  const cfg = loadConfig();
  const found = cfg.agentsConfig.agents[agentName];
  if (!found) {
    throw new Error(`Unknown agent '${agentName}'. Check config/agents.yaml.`);
  }
  return found;
}
