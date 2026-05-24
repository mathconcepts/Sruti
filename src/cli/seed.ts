import { Command } from "commander";
import path from "path";
import fs from "fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { nanoid } from "nanoid";
import { openDb } from "../db/schema.js";
import { DecisionRepository } from "../db/decisions.js";
import { SEED_EXTRACT_SYSTEM } from "../classifier/prompts.js";
import { logger } from "../config/logger.js";

interface SeedDecision {
  dec_id: string;
  title: string;
  why: string;
  alternatives: string[];
  affected: string[];
  tags: string[];
  reversibility: "easy" | "medium" | "hard";
  status: "decided" | "superseded" | "contradicted";
}

export function seedCommand(): Command {
  return new Command("seed")
    .description("Extract and import decisions from existing documents")
    .argument("<files...>", "Document files to extract decisions from")
    .option("--data-dir <dir>", "Data directory", "./data")
    .option("--school-id <id>", "School identifier", "slmts")
    .option("--dry-run", "Print extracted decisions without writing to DB")
    .action(async (files: string[], opts) => {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) { logger.error("ANTHROPIC_API_KEY required"); process.exit(1); }

      const client = new Anthropic({ apiKey });
      const db = opts.dryRun ? null : openDb(path.resolve(opts.dataDir));
      const repo = db ? new DecisionRepository(db) : null;

      let totalImported = 0;

      for (const file of files) {
        const content = await fs.readFile(path.resolve(file), "utf-8");
        logger.info({ file, chars: content.length }, "Extracting decisions from document");

        // Split into chunks if document is large (>8000 chars)
        const chunks =
          content.length > 8000
            ? [content.slice(0, 8000), content.slice(8000, 16000)]
            : [content];

        for (const chunk of chunks) {
          try {
            const response = await client.messages.create({
              model: "claude-sonnet-4-6",
              max_tokens: 4096,
              system: SEED_EXTRACT_SYSTEM,
              messages: [{ role: "user", content: `Document (excerpt):\n\n${chunk}` }],
            });

            const text = response.content[0].type === "text" ? response.content[0].text : "[]";
            const match = text.match(/\[[\s\S]*\]/);
            if (!match) continue;

            const decisions = JSON.parse(match[0]) as SeedDecision[];
            logger.info({ file, extracted: decisions.length }, "Decisions extracted");

            for (const d of decisions) {
              if (opts.dryRun) {
                console.log(JSON.stringify(d, null, 2));
                continue;
              }

              if (!repo) continue;

              // Skip if dec_id already exists
              const existing = repo.getByDecId(d.dec_id);
              if (existing) {
                logger.debug({ dec_id: d.dec_id }, "Skipping duplicate");
                continue;
              }

              repo.create({
                school_id: opts.schoolId,
                dec_id: d.dec_id,
                slug: nanoid(16),
                title: d.title,
                why: d.why,
                alternatives: d.alternatives,
                affected: d.affected,
                tags: d.tags,
                reversibility: d.reversibility,
                status: d.status,
                seeded: true,
              });

              totalImported++;
              logger.debug({ dec_id: d.dec_id }, "Imported decision");
            }
          } catch (err) {
            logger.error({ err, file }, "Extraction failed for chunk");
          }
        }
      }

      logger.info({ totalImported }, "Seed import complete");
      db?.close();
    });
}
