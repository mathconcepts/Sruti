import Anthropic from "@anthropic-ai/sdk";
import { EDGE_INFERENCE_SYSTEM } from "../classifier/prompts.js";
import { createChildLogger } from "../config/logger.js";
import type { DecisionRow } from "../db/schema.js";

const log = createChildLogger("graph-edges");

export interface EdgeInferenceResult {
  parent_dec_ids: string[];   // dec_id strings (DEC-YYYY-MM-DD-slug), NOT db ids
  sibling_dec_ids: string[];
}

export class EdgeInferrer {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async infer(
    newDecision: { dec_id: string; title: string; why?: string | null },
    existingDecisions: DecisionRow[],
  ): Promise<EdgeInferenceResult> {
    if (existingDecisions.length === 0) {
      return { parent_dec_ids: [], sibling_dec_ids: [] };
    }

    const existingList = existingDecisions
      .slice(0, 40) // keep prompt small
      .map((d) => `${d.dec_id}: ${d.title}`)
      .join("\n");

    const prompt = `NEW DECISION:\n${newDecision.dec_id}: ${newDecision.title}${newDecision.why ? `\nWhy: ${newDecision.why}` : ""}\n\nEXISTING DECISIONS:\n${existingList}`;

    try {
      const response = await this.client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 256,
        system: EDGE_INFERENCE_SYSTEM,
        messages: [{ role: "user", content: prompt }],
      });
      const text = response.content[0].type === "text" ? response.content[0].text : "{}";
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) return { parent_dec_ids: [], sibling_dec_ids: [] };
      const result = JSON.parse(match[0]) as EdgeInferenceResult;
      log.debug({ parent_dec_ids: result.parent_dec_ids, sibling_dec_ids: result.sibling_dec_ids }, "Inferred edges");
      return result;
    } catch (err) {
      log.warn({ err }, "Edge inference failed");
      return { parent_dec_ids: [], sibling_dec_ids: [] };
    }
  }
}
