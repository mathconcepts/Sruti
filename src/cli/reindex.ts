import { Command } from "commander";
import path from "path";
import { openDb } from "../db/schema.js";
import { DecisionRepository } from "../db/decisions.js";
import { EdgeInferrer } from "../graph/edges.js";
import { logger } from "../config/logger.js";

export function reindexCommand(): Command {
  return new Command("reindex")
    .description("Recompute causal graph edges across all decisions (expensive — run after bulk seed)")
    .option("--data-dir <dir>", "Data directory", "./data")
    .option("--school-id <id>", "School identifier", "slmts")
    .action(async (opts) => {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) { logger.error("ANTHROPIC_API_KEY required"); process.exit(1); }

      const db = openDb(path.resolve(opts.dataDir));
      const repo = new DecisionRepository(db);
      const inferrer = new EdgeInferrer(apiKey);

      const allDecisions = repo.list(opts.schoolId, 500);
      logger.info({ count: allDecisions.length }, "Reindexing decisions");

      let processed = 0;
      for (const dec of allDecisions) {
        const others = allDecisions.filter((d) => d.id !== dec.id);
        const edges = await inferrer.infer(
          { dec_id: dec.dec_id, title: dec.title, why: dec.why },
          others,
        );

        repo.update(dec.id, {
          parent_dec_ids: edges.parent_dec_ids,
          sibling_dec_ids: edges.sibling_dec_ids,
        });

        // Persist normalised edges
        for (const parentDecId of edges.parent_dec_ids) {
          const parent = repo.getByDecId(parentDecId);
          if (parent) repo.upsertEdge(dec.id, parent.id, "parent");
        }
        for (const siblingDecId of edges.sibling_dec_ids) {
          const sibling = repo.getByDecId(siblingDecId);
          if (sibling) repo.upsertEdge(dec.id, sibling.id, "sibling");
        }

        processed++;
        if (processed % 5 === 0) {
          logger.info({ processed, total: allDecisions.length }, "Reindex progress");
        }

        // Rate-limit to avoid hammering the API
        await new Promise((r) => setTimeout(r, 500));
      }

      logger.info({ processed }, "Reindex complete");
      db.close();
    });
}
