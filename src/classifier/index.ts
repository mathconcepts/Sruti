import Anthropic from "@anthropic-ai/sdk";
import { CLASSIFY_SYSTEM } from "./prompts.js";
import { createChildLogger } from "../config/logger.js";

const log = createChildLogger("classifier");

export type Classification = "decision-shaped" | "ambiguous" | "not-decision";

export interface ClassificationResult {
  classification: Classification;
  confidence: number;
  decision_text: string | null;
  reasoning: string;
}

export class DecisionClassifier {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async classify(
    redactedMessage: string,
    context?: string,
  ): Promise<ClassificationResult> {
    const userPrompt = context
      ? `Context from recent conversation:\n${context}\n\nMessage to classify:\n${redactedMessage}`
      : redactedMessage;

    const response = await this.client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 256,
      system: CLASSIFY_SYSTEM,
      messages: [{ role: "user", content: userPrompt }],
    });

    const text =
      response.content[0].type === "text" ? response.content[0].text : "";

    try {
      // Extract JSON from response (may have markdown fences)
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON in response");
      const parsed = JSON.parse(jsonMatch[0]) as ClassificationResult;
      log.debug({ classification: parsed.classification, confidence: parsed.confidence }, "Classified message");
      return parsed;
    } catch (err) {
      log.warn({ err, text }, "Failed to parse classifier response");
      return {
        classification: "not-decision",
        confidence: 0,
        decision_text: null,
        reasoning: "parse error",
      };
    }
  }
}
