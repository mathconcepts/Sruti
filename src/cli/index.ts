#!/usr/bin/env bun
import "dotenv/config";
import { Command } from "commander";
import { purgeCommand } from "./purge.js";
import { reindexCommand } from "./reindex.js";
import { seedCommand } from "./seed.js";

const program = new Command();

program
  .name("sruti")
  .description("Sruti decision ledger CLI")
  .version("0.1.0");

program.addCommand(purgeCommand());
program.addCommand(reindexCommand());
program.addCommand(seedCommand());

program.parse();
