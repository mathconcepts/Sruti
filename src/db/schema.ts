/**
 * Sruti — SQLite schema v1
 *
 * Core design principle: every decision is a node in a causal graph.
 * Edges are explicit rows in `decision_edges`.
 * The `decisions` table denormalises parent/sibling/contradicts arrays as
 * JSON for fast reads; `decision_edges` is the normalised truth.
 */

import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { logger } from "../config/logger.js";

export function openDb(dataDir: string): Database.Database {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "sruti.db");
  const db = new Database(dbPath);

  // Enable WAL mode for concurrent reads during HTTP serving
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  runMigrations(db);
  logger.info({ dbPath }, "Database opened");
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_versions (
      version    INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set(
    db
      .prepare("SELECT version FROM schema_versions")
      .all()
      .map((r: any) => r.version as number),
  );

  for (const [version, sql] of MIGRATIONS) {
    if (!applied.has(version)) {
      db.exec(sql);
      db.prepare("INSERT INTO schema_versions (version) VALUES (?)").run(
        version,
      );
      logger.info({ version }, "Applied migration");
    }
  }
}

// ---------------------------------------------------------------------------
// Migrations — never edit existing entries; add new ones at the end
// ---------------------------------------------------------------------------
const MIGRATIONS: [number, string][] = [
  [
    1,
    `
    -- Schools / tenants
    CREATE TABLE schools (
      id          TEXT PRIMARY KEY,                        -- e.g. "slmts", "rr"
      name        TEXT NOT NULL,
      config_path TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT INTO schools (id, name, config_path)
    VALUES ('slmts', 'SLMTS', 'schools/slmts');

    -- Channels (WhatsApp groups, Telegram chats, etc.)
    CREATE TABLE channels (
      id            TEXT PRIMARY KEY,
      school_id     TEXT NOT NULL REFERENCES schools(id),
      provider      TEXT NOT NULL,                        -- "whatsapp" | "telegram" | "signal"
      external_id   TEXT NOT NULL,                        -- provider-native group/chat ID
      display_name  TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(provider, external_id)
    );

    -- Raw messages (kept for purge traceability)
    CREATE TABLE messages (
      id            TEXT PRIMARY KEY,                     -- nanoid
      channel_id    TEXT NOT NULL REFERENCES channels(id),
      school_id     TEXT NOT NULL,
      provider_id   TEXT NOT NULL,                        -- provider-native message ID
      author_jid    TEXT NOT NULL,                        -- WhatsApp JID or equivalent
      body_redacted TEXT NOT NULL,                        -- body AFTER redaction
      body_raw_hash TEXT NOT NULL,                        -- SHA256 of original body (for audit, not stored raw)
      sent_at       TEXT NOT NULL,
      received_at   TEXT NOT NULL DEFAULT (datetime('now')),
      classification TEXT,                               -- "decision-shaped" | "not-decision" | "ambiguous"
      clf_confidence REAL,
      UNIQUE(channel_id, provider_id)
    );

    -- Decision ledger — the product
    CREATE TABLE decisions (
      id              TEXT PRIMARY KEY,                   -- nanoid
      school_id       TEXT NOT NULL REFERENCES schools(id),
      dec_id          TEXT NOT NULL UNIQUE,               -- DEC-YYYY-MM-DD-slug
      slug            TEXT NOT NULL UNIQUE,               -- unguessable 16-char random slug for URLs
      channel_id      TEXT REFERENCES channels(id),
      source_message_id TEXT REFERENCES messages(id),
      proposer_jid    TEXT,
      title           TEXT NOT NULL,                     -- one-sentence decision
      body            TEXT,                              -- extended description
      why             TEXT,                              -- parent constraint in natural language
      alternatives    TEXT,                              -- JSON array of strings
      tradeoff        TEXT,
      affected        TEXT,                              -- JSON array: epics/people/tracks affected
      tags            TEXT NOT NULL DEFAULT '[]',        -- JSON array: epic, scope, reversibility, school
      status          TEXT NOT NULL DEFAULT 'decided',   -- "decided" | "superseded" | "contradicted" | "draft"
      reversibility   TEXT NOT NULL DEFAULT 'hard',      -- "easy" | "medium" | "hard"
      -- Denormalised graph refs (JSON arrays of dec_ids)
      parent_dec_ids  TEXT NOT NULL DEFAULT '[]',
      sibling_dec_ids TEXT NOT NULL DEFAULT '[]',
      contradicts_dec_ids TEXT NOT NULL DEFAULT '[]',
      -- Coach workflow state
      coach_state     TEXT NOT NULL DEFAULT 'pending',   -- "pending" | "sent" | "confirmed" | "unconfirmed" | "skipped"
      coach_sent_at   TEXT,
      coach_confirmed_at TEXT,
      coach_unconfirmed INTEGER NOT NULL DEFAULT 0,      -- 1 = auto-committed after 48h timeout
      -- Embedding (stored as JSON float array; computed by embedding source)
      embedding       BLOB,
      -- Metadata
      seeded          INTEGER NOT NULL DEFAULT 0,        -- 1 = inserted by seed importer
      redacted        INTEGER NOT NULL DEFAULT 0,        -- 1 = purged via admin action
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX decisions_school_idx ON decisions(school_id);
    CREATE INDEX decisions_status_idx ON decisions(status);
    CREATE INDEX decisions_tags_idx   ON decisions(tags);
    CREATE INDEX decisions_created_idx ON decisions(created_at);

    -- Normalised graph edges
    CREATE TABLE decision_edges (
      id            TEXT PRIMARY KEY,
      from_dec_id   TEXT NOT NULL REFERENCES decisions(id),
      to_dec_id     TEXT NOT NULL REFERENCES decisions(id),
      edge_type     TEXT NOT NULL,                        -- "parent" | "sibling" | "contradicts"
      inferred      INTEGER NOT NULL DEFAULT 1,           -- 1 = LLM-inferred; 0 = human-confirmed
      confidence    REAL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(from_dec_id, to_dec_id, edge_type)
    );

    -- Coach interaction log
    CREATE TABLE coach_responses (
      id              TEXT PRIMARY KEY,
      decision_id     TEXT NOT NULL REFERENCES decisions(id),
      step            TEXT NOT NULL,                      -- "alternatives" | "tradeoff" | "affected"
      draft_text      TEXT NOT NULL,
      human_response  TEXT,
      accepted        INTEGER,                            -- 1=accepted, 0=edited, NULL=pending
      responded_at    TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Audit trail for decision edits
    CREATE TABLE decision_audit (
      id            TEXT PRIMARY KEY,
      decision_id   TEXT NOT NULL REFERENCES decisions(id),
      field         TEXT NOT NULL,
      old_value     TEXT,
      new_value     TEXT,
      changed_by    TEXT,
      changed_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- False positive log (🤫 shush reactions) — used to tune classifier
    CREATE TABLE classifier_feedback (
      id            TEXT PRIMARY KEY,
      message_id    TEXT REFERENCES messages(id),
      decision_id   TEXT REFERENCES decisions(id),
      feedback_type TEXT NOT NULL,                        -- "shush" | "false_negative"
      author_jid    TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `,
  ],
];

// ---------------------------------------------------------------------------
// Typed row helpers
// ---------------------------------------------------------------------------
export interface DecisionRow {
  id: string;
  school_id: string;
  dec_id: string;
  slug: string;
  channel_id: string | null;
  source_message_id: string | null;
  proposer_jid: string | null;
  title: string;
  body: string | null;
  why: string | null;
  alternatives: string; // JSON[]
  tradeoff: string | null;
  affected: string; // JSON[]
  tags: string; // JSON[]
  status: "decided" | "superseded" | "contradicted" | "draft";
  reversibility: "easy" | "medium" | "hard";
  parent_dec_ids: string; // JSON[]
  sibling_dec_ids: string; // JSON[]
  contradicts_dec_ids: string; // JSON[]
  coach_state: "pending" | "sent" | "confirmed" | "unconfirmed" | "skipped";
  coach_sent_at: string | null;
  coach_confirmed_at: string | null;
  coach_unconfirmed: number;
  seeded: number;
  redacted: number;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  channel_id: string;
  school_id: string;
  provider_id: string;
  author_jid: string;
  body_redacted: string;
  body_raw_hash: string;
  sent_at: string;
  received_at: string;
  classification: string | null;
  clf_confidence: number | null;
}
