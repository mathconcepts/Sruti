import Anthropic from "@anthropic-ai/sdk";
import {
  COACH_ALTERNATIVES_SYSTEM,
  COACH_TRADEOFF_SYSTEM,
  COACH_AFFECTED_SYSTEM,
} from "../classifier/prompts.js";
import { createChildLogger } from "../config/logger.js";

const log = createChildLogger("coach");

export interface CoachDraft {
  alternatives: string[];
  tradeoff: string;
  affected: string[];
}

export class CoachFlow {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async draftAll(params: {
    decisionTitle: string;
    decisionWhy?: string;
    context?: string;
    priorDecisions?: string[];
  }): Promise<CoachDraft> {
    const [alternatives, tradeoff, affected] = await Promise.all([
      this.draftAlternatives(params),
      this.draftTradeoff(params),
      this.draftAffected(params),
    ]);
    return { alternatives, tradeoff, affected };
  }

  private async draftAlternatives(params: {
    decisionTitle: string;
    context?: string;
    priorDecisions?: string[];
  }): Promise<string[]> {
    const prompt = `Decision: ${params.decisionTitle}\n${params.context ? `Context: ${params.context}` : ""}\n${params.priorDecisions ? `Prior decisions:\n${params.priorDecisions.join("\n")}` : ""}`;
    const response = await this.client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 256,
      system: COACH_ALTERNATIVES_SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    const text = response.content[0].type === "text" ? response.content[0].text : "[]";
    try {
      const match = text.match(/\[[\s\S]*\]/);
      return match ? (JSON.parse(match[0]) as string[]) : [];
    } catch { return []; }
  }

  private async draftTradeoff(params: {
    decisionTitle: string;
    context?: string;
  }): Promise<string> {
    const prompt = `Decision: ${params.decisionTitle}\n${params.context ? `Context: ${params.context}` : ""}`;
    const response = await this.client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 128,
      system: COACH_TRADEOFF_SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    const text = response.content[0].type === "text" ? response.content[0].text : "{}";
    try {
      const match = text.match(/\{[\s\S]*\}/);
      return match ? (JSON.parse(match[0]) as { tradeoff: string }).tradeoff : "";
    } catch { return ""; }
  }

  private async draftAffected(params: {
    decisionTitle: string;
    context?: string;
  }): Promise<string[]> {
    const prompt = `Decision: ${params.decisionTitle}\n${params.context ? `Context: ${params.context}` : ""}`;
    const response = await this.client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 128,
      system: COACH_AFFECTED_SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    const text = response.content[0].type === "text" ? response.content[0].text : "[]";
    try {
      const match = text.match(/\[[\s\S]*\]/);
      return match ? (JSON.parse(match[0]) as string[]) : [];
    } catch { return []; }
  }

  /** Format the Coach DM message that gets sent to the proposer. */
  formatCoachMessage(decId: string, draft: CoachDraft): string {
    return [
      `🎯 *Looks like a decision was just made* — let me help structure it.`,
      ``,
      `*${decId}*`,
      ``,
      `*Alternatives I see:*`,
      ...draft.alternatives.map((a, i) => `  ${i + 1}. ${a}`),
      ``,
      `*Trade-off I infer:*`,
      `  ${draft.tradeoff}`,
      ``,
      `*Who's affected:*`,
      `  ${draft.affected.join(", ")}`,
      ``,
      `React 👍 to confirm all · Reply to edit any field · I'll commit as-is in 48h if no response.`,
    ].join("\n");
  }
}
