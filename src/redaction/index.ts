import { createHash } from "crypto";
import { readFile } from "fs/promises";
import { join } from "path";
import yaml from "js-yaml";

interface RedactionConfig {
  adult_allowlist: string[];
  patterns: Array<{ name: string; regex: string }>;
}

export class RedactionLayer {
  private allowlist: Set<string>;
  private patterns: Array<{ name: string; regex: RegExp }>;

  constructor(config: { allowlist: string[]; patterns: Array<{ name: string; regex: string }> }) {
    this.allowlist = new Set(config.allowlist);
    this.patterns = config.patterns.map((p) => ({
      name: p.name,
      regex: new RegExp(p.regex, "gi"),
    }));
  }

  redact(text: string): string {
    let result = text;

    // Apply regex pattern replacements (phone, email, etc.)
    for (const { name, regex } of this.patterns) {
      result = result.replace(regex, `[${name.toUpperCase()}]`);
    }

    // Replace capitalised words not in allowlist with [NAME]
    // Heuristic: a word starting with an uppercase letter followed by lowercase letters,
    // not at the start of a sentence (preceded by a non-sentence-ending character or mid-text).
    result = result.replace(/\b([A-Z][a-z]+)\b/g, (match) => {
      if (this.allowlist.has(match)) {
        return match;
      }
      return "[NAME]";
    });

    return result;
  }

  hashRaw(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
  }
}

export async function loadRedactionLayer(
  schoolId: string,
  schoolsDir: string,
): Promise<RedactionLayer> {
  const redactionPath = join(schoolsDir, schoolId, "redaction.yaml");
  const raw = await readFile(redactionPath, "utf8");
  const config = yaml.load(raw) as RedactionConfig;

  return new RedactionLayer({
    allowlist: config.adult_allowlist ?? [],
    patterns: config.patterns ?? [],
  });
}
