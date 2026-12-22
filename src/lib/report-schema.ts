import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import path from "node:path";

// Independent check of every result.json against the shared report schema before it is
// stored (finalize.py validates too; this guards the database from a broken script).

type Validator = ((data: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null };
let validator: Validator | null = null;

function load(skillsDir: string): Validator {
  if (!validator) {
    const schema = JSON.parse(readFileSync(path.join(skillsDir, "shared", "report-schema.json"), "utf8"));
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    validator = ajv.compile(schema) as Validator;
  }
  return validator;
}

/** Returns a list of problems; empty means the report matches the schema and has no draft texts left. */
export function validateReport(report: unknown, skillsDir = process.env.SKILLS_DIR ?? path.resolve(process.cwd(), "skills")): string[] {
  const v = load(skillsDir);
  const errors = v(report) ? [] : (v.errors ?? []).slice(0, 20).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
  if (/"(impact|recommendation|headline)":\s*"DRAFT/i.test(JSON.stringify(report))) errors.push("draft text left in the report");
  return errors;
}
