/**
 * Decision repository — all DB operations for the decisions ledger.
 */

import Database from "better-sqlite3";
import { nanoid } from "nanoid";
import type { DecisionRow } from "./schema.js";

export interface CreateDecisionInput {
  school_id: string;
  dec_id: string;
  slug: string;
  channel_id?: string;
  source_message_id?: string;
  proposer_jid?: string;
  title: string;
  body?: string;
  why?: string;
  alternatives?: string[];
  tradeoff?: string;
  affected?: string[];
  tags?: string[];
  status?: DecisionRow["status"];
  reversibility?: DecisionRow["reversibility"];
  parent_dec_ids?: string[];
  sibling_dec_ids?: string[];
  contradicts_dec_ids?: string[];
  seeded?: boolean;
}

export interface UpdateDecisionInput {
  title?: string;
  body?: string;
  why?: string;
  alternatives?: string[];
  tradeoff?: string;
  affected?: string[];
  tags?: string[];
  status?: DecisionRow["status"];
  coach_state?: DecisionRow["coach_state"];
  coach_sent_at?: string;
  coach_confirmed_at?: string;
  coach_unconfirmed?: number;
  parent_dec_ids?: string[];
  sibling_dec_ids?: string[];
  contradicts_dec_ids?: string[];
}

export class DecisionRepository {
  constructor(private db: Database.Database) {}

  create(input: CreateDecisionInput): DecisionRow {
    const id = nanoid();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO decisions (
          id, school_id, dec_id, slug, channel_id, source_message_id,
          proposer_jid, title, body, why, alternatives, tradeoff, affected,
          tags, status, reversibility, parent_dec_ids, sibling_dec_ids,
          contradicts_dec_ids, seeded, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )`,
      )
      .run(
        id,
        input.school_id,
        input.dec_id,
        input.slug,
        input.channel_id ?? null,
        input.source_message_id ?? null,
        input.proposer_jid ?? null,
        input.title,
        input.body ?? null,
        input.why ?? null,
        JSON.stringify(input.alternatives ?? []),
        input.tradeoff ?? null,
        JSON.stringify(input.affected ?? []),
        JSON.stringify(input.tags ?? []),
        input.status ?? "decided",
        input.reversibility ?? "hard",
        JSON.stringify(input.parent_dec_ids ?? []),
        JSON.stringify(input.sibling_dec_ids ?? []),
        JSON.stringify(input.contradicts_dec_ids ?? []),
        input.seeded ? 1 : 0,
        now,
        now,
      );

    return this.getById(id)!;
  }

  update(id: string, input: UpdateDecisionInput, changedBy?: string): void {
    const existing = this.getById(id);
    if (!existing) throw new Error(`Decision ${id} not found`);

    const sets: string[] = [];
    const values: unknown[] = [];

    const scalar = (
      field: keyof UpdateDecisionInput,
      dbField?: string,
    ): void => {
      if (field in input && input[field] !== undefined) {
        sets.push(`${dbField ?? field} = ?`);
        values.push(input[field] as unknown);
        this.audit(id, dbField ?? field, (existing as any)[dbField ?? field], input[field] as unknown, changedBy);
      }
    };

    const json = (field: string, value?: string[]): void => {
      if (value !== undefined) {
        sets.push(`${field} = ?`);
        values.push(JSON.stringify(value));
        this.audit(id, field, (existing as any)[field], JSON.stringify(value), changedBy);
      }
    };

    scalar("title");
    scalar("body");
    scalar("why");
    scalar("tradeoff");
    scalar("status");
    scalar("coach_state");
    scalar("coach_sent_at");
    scalar("coach_confirmed_at");
    scalar("coach_unconfirmed");
    json("alternatives", input.alternatives);
    json("affected", input.affected);
    json("tags", input.tags);
    json("parent_dec_ids", input.parent_dec_ids);
    json("sibling_dec_ids", input.sibling_dec_ids);
    json("contradicts_dec_ids", input.contradicts_dec_ids);

    if (sets.length === 0) return;

    sets.push("updated_at = ?");
    values.push(new Date().toISOString());
    values.push(id);

    this.db
      .prepare(`UPDATE decisions SET ${sets.join(", ")} WHERE id = ?`)
      .run(...values);
  }

  private audit(
    decisionId: string,
    field: string,
    oldValue: unknown,
    newValue: unknown,
    changedBy?: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO decision_audit (id, decision_id, field, old_value, new_value, changed_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        nanoid(),
        decisionId,
        field,
        String(oldValue ?? ""),
        String(newValue ?? ""),
        changedBy ?? null,
      );
  }

  getById(id: string): DecisionRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM decisions WHERE id = ?")
        .get(id) as DecisionRow | undefined) ?? null
    );
  }

  getBySlug(slug: string): DecisionRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM decisions WHERE slug = ? AND redacted = 0")
        .get(slug) as DecisionRow | undefined) ?? null
    );
  }

  getByDecId(decId: string): DecisionRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM decisions WHERE dec_id = ?")
        .get(decId) as DecisionRow | undefined) ?? null
    );
  }

  list(schoolId: string, limit = 100, offset = 0): DecisionRow[] {
    return this.db
      .prepare(
        "SELECT * FROM decisions WHERE school_id = ? AND redacted = 0 ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
      .all(schoolId, limit, offset) as DecisionRow[];
  }

  /** Returns the full causal subgraph anchored at a decision (recursive CTE). */
  subgraph(decisionId: string, maxDepth = 5): DecisionRow[] {
    return this.db
      .prepare(
        `WITH RECURSIVE
          subgraph(id, depth) AS (
            SELECT id, 0 FROM decisions WHERE id = ?
            UNION ALL
            SELECT de.to_dec_id, sg.depth + 1
            FROM decision_edges de
            JOIN subgraph sg ON de.from_dec_id = sg.id
            WHERE sg.depth < ?
          )
         SELECT DISTINCT d.* FROM decisions d
         JOIN subgraph sg ON d.id = sg.id
         WHERE d.redacted = 0`,
      )
      .all(decisionId, maxDepth) as DecisionRow[];
  }

  /** Soft-delete / redact a decision and remove edges. */
  redact(id: string): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE decisions SET redacted = 1, updated_at = ? WHERE id = ?",
        )
        .run(now, id);
      this.db
        .prepare(
          "DELETE FROM decision_edges WHERE from_dec_id = ? OR to_dec_id = ?",
        )
        .run(id, id);
    })();
  }

  /** Upsert a graph edge. */
  upsertEdge(
    fromId: string,
    toId: string,
    edgeType: "parent" | "sibling" | "contradicts",
    confidence?: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO decision_edges (id, from_dec_id, to_dec_id, edge_type, confidence)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(from_dec_id, to_dec_id, edge_type) DO UPDATE
         SET confidence = excluded.confidence`,
      )
      .run(nanoid(), fromId, toId, edgeType, confidence ?? null);
  }

  /** Recent decisions with embeddings (for contradiction check). */
  withEmbeddings(schoolId: string, limit = 200): DecisionRow[] {
    return this.db
      .prepare(
        "SELECT * FROM decisions WHERE school_id = ? AND embedding IS NOT NULL AND redacted = 0 LIMIT ?",
      )
      .all(schoolId, limit) as DecisionRow[];
  }

  setEmbedding(id: string, embedding: Float32Array): void {
    this.db
      .prepare("UPDATE decisions SET embedding = ? WHERE id = ?")
      .run(Buffer.from(embedding.buffer), id);
  }
}
