import { createHash } from "node:crypto";
import { z } from "zod";
import type { BaselineFile, HealthRun } from "../core/types.js";

// The old normalizer fingerprinted location without scope or block content.
function legacyJscpdFingerprint(file?: string, line?: number): string {
  return createHash("sha256")
    .update(["jscpd", "duplication", ".", file ?? "", line ?? "", "", "duplication", ""].join("\u0000"))
    .digest("hex")
    .slice(0, 24);
}

export function isLegacyJscpdEntry(entry: BaselineFile["entries"][number]): boolean {
  return (
    entry.provider === "jscpd" &&
    entry.type === "duplication" &&
    entry.fingerprint === legacyJscpdFingerprint(entry.file, entry.line)
  );
}

const mappingSchema = z
  .object({
    legacyFingerprint: z.string().min(1),
    fingerprint: z.string().min(1),
    scope: z.string().min(1),
    file: z.string().min(1),
    line: z.number().int().positive(),
    message: z.string(),
    approved: z.boolean(),
  })
  .strict();

const reviewSchema = z
  .object({
    schemaVersion: z.literal(1),
    mappings: z.array(mappingSchema),
    ambiguous: z.number().int().nonnegative(),
    unmatched: z.number().int().nonnegative(),
  })
  .strict();

type Mapping = z.infer<typeof mappingSchema>;

function mappingKey(mapping: Mapping): string {
  return JSON.stringify([mapping.legacyFingerprint, mapping.fingerprint, mapping.scope, mapping.file, mapping.line]);
}

export function planJscpdMigration(existing: BaselineFile, run: HealthRun) {
  if (run.summary.errors > 0) throw new Error("Cannot migrate a baseline while providers failed to complete.");
  const candidates = new Map<string, Map<string, string>>();
  const targetScopes = new Map<string, Set<string>>();
  for (const finding of run.results.flatMap((result) => result.findings)) {
    if (finding.provider !== "jscpd" || finding.type !== "duplication" || !finding.file || !finding.line) continue;
    const scope = finding.scope ?? ".";
    const key = JSON.stringify([legacyJscpdFingerprint(finding.file, finding.line), scope]);
    const matches = candidates.get(key) ?? new Map<string, string>();
    matches.set(finding.fingerprint, finding.message);
    candidates.set(key, matches);
    const scopes = targetScopes.get(finding.fingerprint) ?? new Set<string>();
    scopes.add(scope);
    targetScopes.set(finding.fingerprint, scopes);
  }
  const existingFingerprints = new Set(existing.entries.map((entry) => entry.fingerprint));
  const mappings: Mapping[] = [];
  let ambiguous = 0;
  let unmatched = 0;
  for (const entry of existing.entries.filter(isLegacyJscpdEntry)) {
    const scope = entry.scope ?? ".";
    const matches = candidates.get(JSON.stringify([entry.fingerprint, scope]));
    if (!matches?.size || !entry.file || !entry.line) {
      unmatched++;
      continue;
    }
    const [fingerprint, message] = [...matches][0]!;
    if (matches.size !== 1 || existingFingerprints.has(fingerprint) || targetScopes.get(fingerprint)?.size !== 1) {
      ambiguous++;
      continue;
    }
    mappings.push({
      legacyFingerprint: entry.fingerprint,
      fingerprint,
      scope,
      file: entry.file,
      line: entry.line,
      message,
      approved: false,
    });
  }
  // A content fingerprint shared by multiple legacy entries cannot be migrated safely.
  const counts = new Map<string, number>();
  for (const mapping of mappings) counts.set(mapping.fingerprint, (counts.get(mapping.fingerprint) ?? 0) + 1);
  const unique = mappings.filter((mapping) => counts.get(mapping.fingerprint) === 1);
  ambiguous += mappings.length - unique.length;
  return { schemaVersion: 1 as const, mappings: unique, ambiguous, unmatched };
}

export function applyJscpdMigration(existing: BaselineFile, run: HealthRun, review: unknown) {
  const parsed = reviewSchema.parse(review);
  const current = planJscpdMigration(existing, run);
  const candidates = new Map(current.mappings.map((mapping) => [mappingKey(mapping), mapping]));
  const approved = parsed.mappings.filter((mapping) => mapping.approved);
  const replacements = new Map<string, string>();
  for (const mapping of approved) {
    if (!candidates.has(mappingKey(mapping))) throw new Error("Approved migration is stale or no longer unambiguous.");
    const key = JSON.stringify([mapping.legacyFingerprint, mapping.scope]);
    if (replacements.has(key)) throw new Error("Duplicate approved migration.");
    replacements.set(key, mapping.fingerprint);
  }
  const entries = existing.entries.map((entry) => {
    if (!isLegacyJscpdEntry(entry)) return entry;
    const fingerprint = replacements.get(JSON.stringify([entry.fingerprint, entry.scope ?? "."]));
    return fingerprint ? { ...entry, fingerprint } : entry;
  });
  return { entries, migrated: replacements.size };
}
