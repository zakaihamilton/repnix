import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { BaselineFile, HealthRun } from "../core/types.js";
import { HEALTH_CATEGORIES, type HealthCategory } from "../core/health-category.js";
import { formatJson } from "./json-format.js";
import { applyJscpdMigration, isLegacyJscpdEntry } from "./baseline-migration.js";

const entrySchema = z
  .object({
    fingerprint: z.string().min(1),
    provider: z.string().min(1),
    category: z.enum(HEALTH_CATEGORIES),
    type: z.string().min(1),
    scope: z.string().optional(),
    file: z.string().optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();

const baselineSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.string(),
    entries: z.array(entrySchema),
  })
  .strict();

export async function readBaseline(root: string, file: string): Promise<BaselineFile> {
  const baselinePath = path.resolve(root, file);
  try {
    return baselineSchema.parse(JSON.parse(await readFile(baselinePath, "utf8"))) as BaselineFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `Configured RepNix baseline does not exist: ${file}. Run 'repnix check --write-baseline' after reviewing current findings.`,
        { cause: error },
      );
    }
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      throw new Error(
        `Invalid RepNix baseline at ${file}: ${error instanceof z.ZodError ? z.prettifyError(error) : error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

export function baselineFromRun(run: HealthRun): BaselineFile {
  const seen = new Set<string>();
  const entries: BaselineFile["entries"] = [];
  for (const result of run.results) {
    for (const finding of result.findings) {
      if (seen.has(finding.fingerprint)) continue;
      seen.add(finding.fingerprint);
      entries.push({
        fingerprint: finding.fingerprint,
        provider: finding.provider,
        category: finding.category,
        type: finding.type,
        ...(finding.scope ? { scope: finding.scope } : {}),
        ...(finding.file ? { file: finding.file } : {}),
        ...(finding.line ? { line: finding.line } : {}),
      });
    }
  }
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), entries };
}

function resolveBaselinePath(root: string, file: string): string {
  const baselinePath = path.resolve(root, file);
  const relative = path.relative(root, baselinePath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Baseline path must stay inside the repository.");
  }
  return baselinePath;
}

export async function writeBaseline(root: string, file: string, run: HealthRun): Promise<void> {
  if (run.summary.errors > 0)
    throw new Error("Cannot write a baseline while one or more providers failed to complete.");
  const baselinePath = resolveBaselinePath(root, file);
  let existingRaw: string | undefined;
  try {
    existingRaw = await readFile(baselinePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(baselinePath, formatJson(baselineFromRun(run), existingRaw), "utf8");
}

export async function enableBaselineConfig(root: string, file: string): Promise<void> {
  const configPath = path.join(root, "repnix.config.json");
  let config: Record<string, unknown> = {};
  let existingRaw: string | undefined;
  try {
    existingRaw = await readFile(configPath, "utf8");
    config = JSON.parse(existingRaw) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  config.schemaVersion = 1;
  config.baseline = { path: file, failOn: "new" };
  await writeFile(configPath, formatJson(config, existingRaw), "utf8");
}

export async function migrateBaseline(
  root: string,
  file: string,
  existing: BaselineFile,
  run: HealthRun,
  review: unknown,
) {
  const result = applyJscpdMigration(existing, run, review);
  if (result.migrated > 0) {
    const baselinePath = resolveBaselinePath(root, file);
    const raw = await readFile(baselinePath, "utf8");
    await writeFile(
      baselinePath,
      formatJson({ ...existing, generatedAt: new Date().toISOString(), entries: result.entries }, raw),
      "utf8",
    );
  }
  return { migrated: result.migrated };
}

export async function pruneBaseline(
  root: string,
  file: string,
  existing: BaselineFile,
  run: HealthRun,
  category?: HealthCategory,
): Promise<{ removed: number; remaining: number }> {
  if (run.summary.errors > 0)
    throw new Error("Cannot prune a baseline while one or more providers failed to complete.");
  const baselinePath = resolveBaselinePath(root, file);
  const currentFingerprints = new Set(
    run.results.flatMap((result) => result.findings.map((finding) => finding.fingerprint)),
  );
  const completedChecks = new Set(
    run.results
      .filter(
        (result) =>
          ["pass", "warn"].includes(result.status) &&
          !result.findings.some((finding) => finding.type === "command-failure"),
      )
      .flatMap((result) =>
        [result.provider, result.name].map((provider) => `${provider.toLowerCase()}\u0000${result.scope ?? "."}`),
      ),
  );
  const remainingEntries = existing.entries.filter((entry) => {
    if (category && entry.category !== category) return true;
    // Legacy location fingerprints cannot prove that a moved block was resolved.
    if (isLegacyJscpdEntry(entry)) return true;
    if (!completedChecks.has(`${entry.provider.toLowerCase()}\u0000${entry.scope ?? "."}`)) return true;
    return currentFingerprints.has(entry.fingerprint);
  });
  const removed = existing.entries.length - remainingEntries.length;
  if (removed > 0) {
    let existingRaw: string | undefined;
    try {
      existingRaw = await readFile(baselinePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const updated: BaselineFile = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      entries: remainingEntries,
    };
    await writeFile(baselinePath, formatJson(updated, existingRaw), "utf8");
  }
  return { removed, remaining: remainingEntries.length };
}
