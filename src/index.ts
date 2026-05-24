/**
 * Sruti — main process
 *
 * Starts the WhatsApp adapter, listens for messages, runs the classifier,
 * and drives the Coach flow.
 */

import "dotenv/config";
import path from "path";
import { openDb } from "./db/schema.js";
import { DecisionRepository } from "./db/decisions.js";
import { loadSchoolConfig } from "./config/school.js";
import { loadRedactionLayer } from "./redaction/index.js";
import { DecisionClassifier } from "./classifier/index.js";
import { CoachFlow } from "./coach/index.js";
import { EdgeInferrer } from "./graph/edges.js";
import { ContradictionDetector } from "./contradiction/index.js";
import { WhatsAppAdapter } from "./adapters/whatsapp/index.js";
import { createChildLogger } from "./config/logger.js";
import { nanoid } from "nanoid";
import crypto from "crypto";

const log = createChildLogger("main");

async function main() {
  const schoolId = process.env.SCHOOL_ID ?? "slmts";
  const dataDir = path.resolve(process.env.DATA_DIR ?? "./data");
  const schoolsDir = path.resolve(process.env.SCHOOLS_DIR ?? "./schools");
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is required");

  log.info({ schoolId, dataDir }, "Sruti starting");

  // Bootstrap
  const db = openDb(dataDir);
  const repo = new DecisionRepository(db);
  const schoolConfig = await loadSchoolConfig(schoolId, schoolsDir);
  const redaction = await loadRedactionLayer(schoolId, schoolsDir);
  const classifier = new DecisionClassifier(apiKey);
  const coach = new CoachFlow(apiKey);
  const edgeInferrer = new EdgeInferrer(apiKey);
  const contradictionDetector = new ContradictionDetector(apiKey);

  // Map from provider message ID → decision db ID (for reaction routing)
  const pendingConfirm = new Map<string, string>(); // providerMsgId → dec.id

  const adapter = new WhatsAppAdapter(dataDir);

  await adapter.start({
    onMessage: async (msg) => {
      if (msg.isFromMe) return;

      // Redact + store message
      const redacted = redaction.redact(msg.body);
      const rawHash = redaction.hashRaw(msg.body);

      // Ensure channel exists in DB
      const channelId = nanoid();
      db.prepare(`
        INSERT OR IGNORE INTO channels (id, school_id, provider, external_id, display_name)
        VALUES (?, ?, ?, ?, ?)
      `).run(channelId, schoolId, msg.provider, msg.channelExternalId, msg.channelDisplayName ?? null);
      const channel = db.prepare("SELECT id FROM channels WHERE provider = ? AND external_id = ?")
        .get(msg.provider, msg.channelExternalId) as { id: string } | undefined;

      const msgId = nanoid();
      try {
        db.prepare(`
          INSERT OR IGNORE INTO messages
            (id, channel_id, school_id, provider_id, author_jid, body_redacted, body_raw_hash, sent_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(msgId, channel?.id ?? channelId, schoolId, msg.providerId, msg.authorJid, redacted, rawHash, msg.sentAt.toISOString());
      } catch {
        // duplicate — skip
        return;
      }

      // Classify
      const result = await classifier.classify(redacted);
      db.prepare("UPDATE messages SET classification = ?, clf_confidence = ? WHERE id = ?")
        .run(result.classification, result.confidence, msgId);

      if (result.classification !== "decision-shaped") return;

      log.info({ decisionText: result.decision_text, confidence: result.confidence }, "Decision-shaped message detected");

      // Generate DEC-ID
      const today = new Date().toISOString().slice(0, 10);
      const slugBody = (result.decision_text ?? "decision")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40);
      const decId = `DEC-${today}-${slugBody}`;
      const urlSlug = nanoid(16);

      // Create draft decision
      const dec = repo.create({
        school_id: schoolId,
        dec_id: decId,
        slug: urlSlug,
        channel_id: channel?.id,
        source_message_id: msgId,
        proposer_jid: msg.authorJid,
        title: result.decision_text ?? redacted.slice(0, 120),
        status: "draft",
        coach_state: "pending",
      });

      // In-thread reply with confirm prompt
      const confirmMsg = `🎯 Looks like a decision: *${decId}*\n_"${dec.title}"_\n\nReact 👍 to log it · ❌ to dismiss · 🤫 to shush this thread`;
      await adapter.send({ to: msg.channelExternalId, body: confirmMsg });

      // Track which message the reply was sent in (we'll get the message ID from the send)
      // For now, store by source message provider ID
      pendingConfirm.set(msg.providerId, dec.id);
    },

    onReaction: async (reaction) => {
      const decId = pendingConfirm.get(reaction.messageId);
      if (!decId) return;
      if (reaction.removed) return;

      const dec = repo.getById(decId);
      if (!dec || dec.proposer_jid !== reaction.authorJid) return; // only proposer counts

      if (reaction.emoji === "👍") {
        // Start coach flow
        pendingConfirm.delete(reaction.messageId);
        repo.update(decId, { coach_state: "sent", coach_sent_at: new Date().toISOString() });

        const priorDecisions = repo.list(dec.school_id, 20).map((d) => `${d.dec_id}: ${d.title}`);
        const draft = await coach.draftAll({
          decisionTitle: dec.title,
          priorDecisions,
        });

        const coachMsg = coach.formatCoachMessage(dec.dec_id, draft);
        await adapter.send({ to: reaction.authorJid, body: coachMsg });

        // Infer graph edges
        const existing = repo.list(dec.school_id, 50);
        const edges = await edgeInferrer.infer(
          { dec_id: dec.dec_id, title: dec.title, why: dec.why },
          existing.filter((d) => d.id !== decId),
        );

        repo.update(decId, {
          alternatives: draft.alternatives,
          tradeoff: draft.tradeoff,
          affected: draft.affected,
          parent_dec_ids: edges.parent_dec_ids,
          sibling_dec_ids: edges.sibling_dec_ids,
          status: "decided",
          coach_state: "confirmed",
          coach_confirmed_at: new Date().toISOString(),
        });

        // Persist edges
        for (const parentDecId of edges.parent_dec_ids) {
          const parent = repo.getByDecId(parentDecId);
          if (parent) repo.upsertEdge(dec.id, parent.id, "parent");
        }
        for (const siblingDecId of edges.sibling_dec_ids) {
          const sibling = repo.getByDecId(siblingDecId);
          if (sibling) repo.upsertEdge(dec.id, sibling.id, "sibling");
        }

        log.info({ decId: dec.dec_id }, "Decision committed to ledger");

      } else if (reaction.emoji === "❌") {
        pendingConfirm.delete(reaction.messageId);
        repo.redact(decId);
        log.info({ decId }, "Decision dismissed");

      } else if (reaction.emoji === "🤫") {
        pendingConfirm.delete(reaction.messageId);
        db.prepare("INSERT INTO classifier_feedback (id, message_id, decision_id, feedback_type, author_jid) VALUES (?, ?, ?, ?, ?)")
          .run(nanoid(), dec.source_message_id, decId, "shush", reaction.authorJid);
        repo.redact(decId);
        log.info({ decId }, "Decision shushed (false positive logged)");
      }
    },
  });

  // Graceful shutdown
  process.on("SIGINT", async () => {
    log.info("Shutting down");
    await adapter.stop();
    db.close();
    process.exit(0);
  });

  log.info("Sruti is running");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
