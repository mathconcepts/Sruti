import { Command } from "commander";
import path from "path";
import { openDb } from "../db/schema.js";
import { DecisionRepository } from "../db/decisions.js";
import { logger } from "../config/logger.js";

export function purgeCommand(): Command {
  return new Command("purge")
    .description("Purge a decision and all source messages traceable to it")
    .option("--message-id <id>", "Purge by source message DB id")
    .option("--dec-id <id>", "Purge by decision ID (DEC-YYYY-MM-DD-slug)")
    .option("--data-dir <dir>", "Data directory", "./data")
    .action(async (opts) => {
      const db = openDb(path.resolve(opts.dataDir));
      const repo = new DecisionRepository(db);

      if (opts.decId) {
        const dec = repo.getByDecId(opts.decId);
        if (!dec) {
          logger.error({ decId: opts.decId }, "Decision not found");
          process.exit(1);
        }
        repo.redact(dec.id);
        // Also purge the source message
        if (dec.source_message_id) {
          db.prepare("DELETE FROM messages WHERE id = ?").run(dec.source_message_id);
        }
        logger.info({ decId: opts.decId }, "Decision purged");

      } else if (opts.messageId) {
        // Find decisions sourced from this message
        const decisions = db
          .prepare("SELECT id FROM decisions WHERE source_message_id = ?")
          .all(opts.messageId) as { id: string }[];
        for (const d of decisions) {
          repo.redact(d.id);
        }
        db.prepare("DELETE FROM messages WHERE id = ?").run(opts.messageId);
        logger.info({ messageId: opts.messageId, decisionsRedacted: decisions.length }, "Message and decisions purged");

      } else {
        logger.error("Must provide --message-id or --dec-id");
        process.exit(1);
      }

      db.close();
    });
}
