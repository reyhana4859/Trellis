import { getGeminiClient } from "../llm/provider.ts";
import type { ToolDefinition } from "../types.ts";

export const webSearchTool: ToolDefinition = {
  name: "web_search",
  display_name: "Grounded Search",
  category: "research",
  description:
    "Searches live web knowledge using grounded search and returns concise factual findings with verifiable source URLs.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Focused search query to investigate.",
      },
    },
    required: ["query"],
  },
  execute: async (args) => {
    const query = String(args.query ?? "").trim();
    if (!query) {
      throw new Error("Search query must not be empty.");
    }

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: `Provide a concise, factual research brief (3-5 bullet points) answering: ${query}`,
      tools: [{ type: "google_search" }],
      generation_config: { thinking_level: "low" },
      store: false,
    });

    const sources: Array<{ url: string; title?: string }> = [];
    const seen = new Set<string>();
    for (const step of interaction.steps ?? []) {
      if (step.type === "model_output") {
        for (const block of step.content ?? []) {
          if (block.type === "text") {
            for (const ann of block.annotations ?? []) {
              if (ann.type === "url_citation" && ann.url && !seen.has(ann.url)) {
                seen.add(ann.url);
                sources.push({ url: ann.url, title: ann.title });
              }
            }
          }
        }
      }
    }

    return {
      query,
      summary: interaction.output_text?.trim() || "No summary returned.",
      sources: sources.slice(0, 6),
    };
  },
};
