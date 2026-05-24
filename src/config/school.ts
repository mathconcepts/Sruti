import { readFile } from "fs/promises";
import { join } from "path";
import yaml from "js-yaml";

export interface SchoolConfig {
  id: string;
  name: string;
  language: string;
  roles: string[];
  epics: Array<{ id: string; name: string }>;
  web: {
    auth: {
      enabled: boolean;
      user: string;
      pass: string;
    };
  };
}

export async function loadSchoolConfig(
  schoolId: string,
  schoolsDir: string,
): Promise<SchoolConfig> {
  const configPath = join(schoolsDir, schoolId, "config.yaml");
  const raw = await readFile(configPath, "utf8");
  return yaml.load(raw) as SchoolConfig;
}
