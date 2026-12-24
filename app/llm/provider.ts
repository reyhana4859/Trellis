import { GoogleGenAI } from "@google/genai";
import { logger } from "../logger.ts";
import type { LLMProviderName, ToolDefinition } from "../types.ts";

// Shared Gemini SDK client initialized server-side with required User-Agent telemetry header
let geminiClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add it in Settings > Secrets to run live agents."
    );
  }
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return geminiClient;
}

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ProviderTurnResponse {
  interactionId?: string;
  text: string;
  thoughts: string[];
  functionCalls: ProviderToolCall[];
}

export interface ProviderToolTurnParams {
  provider: LLMProviderName;
  model: string;
  systemInstruction: string;
  input: string | Array<{ type: "function_result"; call_id: string; name: string; result: string }>;
  previousInteractionId?: string;
  tools: ToolDefinition[];
}

export interface ProviderJsonParams {
  provider: LLMProviderName;
  model: string;
  systemInstruction: string;
  prompt: string;
  schema: Record<string, unknown>;
}

/**
 * Swappable LLM provider interface (Blueprint Do-Not Rule #4: Never hard-code a single LLM provider).
 * Gemini via @google/genai Interactions API is the built-in default; OpenAI and Anthropic adapters
 * can be activated simply by setting OPENAI_API_KEY / ANTHROPIC_API_KEY and switching config/agents.yaml.
 */
export interface LLMProviderAdapter {
  readonly name: LLMProviderName;
  runToolTurn(params: ProviderToolTurnParams): Promise<ProviderTurnResponse>;
  generateStructuredJson<T>(params: ProviderJsonParams): Promise<T>;
  generateText(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
  }): Promise<string>;
}

function extractThoughts(steps: unknown[] | undefined): string[] {
  const thoughts: string[] = [];
  for (const rawStep of steps ?? []) {
    const step = rawStep as {
      type?: string;
      summary?: Array<{ type?: string; text?: string }>;
    };
    if (step.type === "thought" && Array.isArray(step.summary)) {
      const text = step.summary
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("")
        .trim();
      if (text) {
        thoughts.push(text);
      }
    }
  }
  return thoughts;
}

class GeminiProviderAdapter implements LLMProviderAdapter {
  public readonly name: LLMProviderName = "gemini";

  public async runToolTurn(params: ProviderToolTurnParams): Promise<ProviderTurnResponse> {
    const ai = getGeminiClient();
    const sdkTools = params.tools.map((t) => ({
      type: "function" as const,
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    const interaction = await ai.interactions.create({
      model: params.model || "gemini-helium",
      input: params.input,
      system_instruction: params.systemInstruction,
      generation_config: { thinking_level: "low" },
      ...(sdkTools.length > 0 ? { tools: sdkTools } : {}),
      ...(params.previousInteractionId
        ? { previous_interaction_id: params.previousInteractionId }
        : {}),
      stream: false,
    });

    const functionCalls: ProviderToolCall[] = [];
    for (const step of interaction.steps ?? []) {
      if (step.type === "function_call") {
        functionCalls.push({
          id: step.id,
          name: step.name,
          arguments: (step.arguments ?? {}) as Record<string, unknown>,
        });
      }
    }

    return {
      interactionId: interaction.id,
      text: interaction.output_text?.trim() ?? "",
      thoughts: extractThoughts(interaction.steps as unknown[] | undefined),
      functionCalls,
    };
  }

  public async generateStructuredJson<T>(params: ProviderJsonParams): Promise<T> {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: params.model || "gemini-helium",
      input: params.prompt,
      system_instruction: params.systemInstruction,
      generation_config: { thinking_level: "low" },
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: params.schema,
      },
    });

    const raw = interaction.output_text?.trim() ?? "{}";
    return JSON.parse(raw) as T;
  }

  public async generateText(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
  }): Promise<string> {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: params.model || "gemini-helium",
      input: params.prompt,
      system_instruction: params.systemInstruction,
      generation_config: { thinking_level: "low" },
      store: false,
    });
    return interaction.output_text?.trim() ?? "";
  }
}

class OpenAIProviderAdapter implements LLMProviderAdapter {
  public readonly name: LLMProviderName = "openai";

  private ensureKey(): string {
    const key = process.env.OPENAI_API_KEY;
    if (!key) {
      throw new Error(
        "OPENAI_API_KEY is not set. Set it in environment secrets or switch provider to 'gemini' in config/agents.yaml."
      );
    }
    return key;
  }

  public async runToolTurn(params: ProviderToolTurnParams): Promise<ProviderTurnResponse> {
    const key = this.ensureKey();
    const userText =
      typeof params.input === "string"
        ? params.input
        : JSON.stringify(params.input);

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          { role: "system", content: params.systemInstruction },
          { role: "user", content: userText },
        ],
        tools:
          params.tools.length > 0
            ? params.tools.map((t) => ({
                type: "function",
                function: {
                  name: t.name,
                  description: t.description,
                  parameters: t.parameters,
                },
              }))
            : undefined,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenAI API error (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;
    const functionCalls: ProviderToolCall[] = (msg?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>,
    }));

    return {
      text: msg?.content?.trim() ?? "",
      thoughts: [],
      functionCalls,
    };
  }

  public async generateStructuredJson<T>(params: ProviderJsonParams): Promise<T> {
    const key = this.ensureKey();
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: params.model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `${params.systemInstruction}\nReturn valid JSON matching this schema: ${JSON.stringify(params.schema)}` },
          { role: "user", content: params.prompt },
        ],
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenAI API error (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return JSON.parse(data.choices?.[0]?.message?.content?.trim() || "{}") as T;
  }

  public async generateText(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
  }): Promise<string> {
    const turn = await this.runToolTurn({
      provider: "openai",
      model: params.model,
      systemInstruction: params.systemInstruction,
      input: params.prompt,
      tools: [],
    });
    return turn.text;
  }
}

class AnthropicProviderAdapter implements LLMProviderAdapter {
  public readonly name: LLMProviderName = "anthropic";

  private ensureKey(): string {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Set it in environment secrets or switch provider to 'gemini' in config/agents.yaml."
      );
    }
    return key;
  }

  public async runToolTurn(params: ProviderToolTurnParams): Promise<ProviderTurnResponse> {
    const key = this.ensureKey();
    const userText =
      typeof params.input === "string"
        ? params.input
        : JSON.stringify(params.input);

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 2048,
        system: params.systemInstruction,
        messages: [{ role: "user", content: userText }],
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Anthropic API error (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const text = (data.content ?? [])
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text)
      .join("\n")
      .trim();

    return { text, thoughts: [], functionCalls: [] };
  }

  public async generateStructuredJson<T>(params: ProviderJsonParams): Promise<T> {
    const text = await this.generateText({
      model: params.model,
      systemInstruction: `${params.systemInstruction}\nReturn ONLY raw JSON matching: ${JSON.stringify(params.schema)}`,
      prompt: params.prompt,
    });
    const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    return JSON.parse(cleaned) as T;
  }

  public async generateText(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
  }): Promise<string> {
    const turn = await this.runToolTurn({
      provider: "anthropic",
      model: params.model,
      systemInstruction: params.systemInstruction,
      input: params.prompt,
      tools: [],
    });
    return turn.text;
  }
}

const adapters: Record<LLMProviderName, LLMProviderAdapter> = {
  gemini: new GeminiProviderAdapter(),
  openai: new OpenAIProviderAdapter(),
  anthropic: new AnthropicProviderAdapter(),
};

export function getLLMProvider(provider: LLMProviderName): LLMProviderAdapter {
  const adapter = adapters[provider];
  if (!adapter) {
    logger.warn("llm", `Unknown provider '${provider}', defaulting to gemini`);
    return adapters.gemini;
  }
  return adapter;
}
