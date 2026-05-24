import Anthropic from "@anthropic-ai/sdk";
import { CONTRADICTION_SYSTEM } from "../classifier/prompts.js";
import { createChildLogger } from "../config/logger.js";
import type { DecisionRow } from "../db/schema.js";

const log = createChildLogger("contradiction");

const COSINE_THRESHOLD = 0.78;

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA === 0 || normB === 0 ? 0 : dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface ContradictionResult {
  contradicts: boolean;
  candidateDecId: string;
  reason: string | null;
}

export class ContradictionDetector {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async check(
    newDecision: { dec_id: string; title: string; embedding?: Float32Array | null },
    existingDecisions: DecisionRow[],
    tags: string[],
  ): Promise<ContradictionResult[]> {
    // Step 1: filter candidates by tag overlap + embedding similarity
    const candidates = existingDecisions.filter((d) => {
      if (!d.embedding) return false;
      const dTags = JSON.parse(d.tags) as string[];
      const overlap = tags.some((t) => dTags.includes(t));
      if (!overlap) return false;
      const embBuf = Buffer.from(d.embedding as unknown as ArrayBuffer);
      const emb = new Float32Array(embBuf.buffer, embBuf.byteOffset, embBuf.byteLength / 4);
      const sim = newDecision.embedding
        ? cosineSimilarity(newDecision.embedding, emb)
        : 0;
      return sim >= COSINE_THRESHOLD;
    });

    if (candidates.length === 0) return [];

    // Step 2: LLM verification for each candidate (parallelised, capped at 5)
    const results = await Promise.all(
      candidates.slice(0, 5).map((c) => this.verify(newDecision, c))
    );

    return results.filter((r) => r.contradicts);
  }

  private async verify(
    newDec: { dec_id: string; title: string },
    existing: DecisionRow,
  ): Promise<ContradictionResult> {
    const prompt = `NEW: ${newDec.dec_id}: ${newDec.title}\n\nEXISTING: ${existing.dec_id}: ${existing.title}`;
    try {
      const response = await this.client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 128,
        system: CONTRADICTION_SYSTEM,
        messages: [{ role: "user", content: prompt }],
      });
      const text = response.content[0].type === "text" ? response.content[0].text : "{}";
      const match = text.match(/\{[\s\S]*\}/);
      const parsed = match ? JSON.parse(match[0]) : { contradicts: false, reason: null };
      return { contradicts: parsed.contradicts, candidateDecId: existing.dec_id, reason: parsed.reason };
    } catch (err) {
      log.warn({ err }, "Contradiction verification failed");
      return { contradicts: false, candidateDecId: existing.dec_id, reason: null };
    }
  }
}
