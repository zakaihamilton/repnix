import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  baselineFromRun,
  enableBaselineConfig,
  migrateBaseline,
  pruneBaseline,
  readBaseline,
  writeBaseline,
} from "../src/config/baseline.js";
import type { HealthRun } from "../src/core/types.js";
import { applyJscpdMigration, isLegacyJscpdEntry, planJscpdMigration } from "../src/config/baseline-migration.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function healthRun(): HealthRun {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-27T00:00:00.000Z",
    repository: {
      root: "/tmp/repository",
      packageManager: "npm",
      kinds: ["node-application"],
      frameworks: [],
      languages: ["JavaScript"],
      scopes: [{ path: ".", roles: ["node-app"] }],
    },
    summary: {
      status: "findings",
      findings: 1,
      newFindings: 1,
      existingFindings: 0,
      resolvedFindings: 0,
      errors: 0,
      exitCode: 1,
    },
    results: [
      {
        provider: "test-script",
        name: "Tests",
        category: "tests",
        status: "fail",
        findings: [
          {
            id: "finding-id",
            fingerprint: "finding-fingerprint",
            type: "test-failure",
            provider: "test-script",
            category: "tests",
            severity: "error",
            message: "The test command failed.",
          },
        ],
        durationMs: 10,
      },
    ],
  };
}

describe("baseline file writes", () => {
  it("migrates only unambiguous legacy jscpd fingerprints and retains uncertain entries", async () => {
    const legacy = (file: string, line: number) => ({
      fingerprint: createHash("sha256")
        .update(["jscpd", "duplication", ".", file, line, "", "duplication", ""].join("\u0000"))
        .digest("hex")
        .slice(0, 24),
      provider: "jscpd",
      category: "duplication" as const,
      type: "duplication",
      file,
      line,
    });
    const existing = {
      schemaVersion: 1 as const,
      generatedAt: "old",
      entries: [legacy("a.ts", 1), legacy("b.ts", 2), legacy("c.ts", 3)],
    };
    const run = healthRun();
    const result = run.results[0]!;
    const finding = result.findings[0]!;
    result.findings = [
      {
        ...finding,
        provider: "jscpd",
        category: "duplication",
        type: "duplication",
        file: "a.ts",
        line: 1,
        fingerprint: "new-a",
      },
      {
        ...finding,
        provider: "jscpd",
        category: "duplication",
        type: "duplication",
        file: "b.ts",
        line: 2,
        fingerprint: "new-b1",
      },
      {
        ...finding,
        provider: "jscpd",
        category: "duplication",
        type: "duplication",
        file: "b.ts",
        line: 2,
        fingerprint: "new-b2",
      },
    ];
    const plan = planJscpdMigration(existing, run);
    expect(plan).toMatchObject({ ambiguous: 1, unmatched: 1 });
    expect(plan.mappings).toHaveLength(1);
    expect(plan.mappings[0]).toMatchObject({ fingerprint: "new-a", approved: false, scope: "." });
    expect(applyJscpdMigration(existing, run, plan).entries).toEqual(existing.entries);
    const review = { ...plan, mappings: plan.mappings.map((mapping) => ({ ...mapping, approved: true })) };
    const migrated = applyJscpdMigration(existing, run, review);
    expect(migrated.migrated).toBe(1);
    expect(migrated.entries[0]?.fingerprint).toBe("new-a");
    expect(migrated.entries.slice(1)).toEqual(existing.entries.slice(1));
    expect(isLegacyJscpdEntry(existing.entries[0]!)).toBe(true);
    expect(() =>
      applyJscpdMigration(existing, run, {
        ...review,
        mappings: review.mappings.map((mapping) => ({ ...mapping, scope: "other" })),
      }),
    ).toThrow("stale");
    expect(() =>
      applyJscpdMigration(existing, run, {
        ...review,
        mappings: [...review.mappings, ...review.mappings],
      }),
    ).toThrow("Duplicate");
    result.findings[0]!.scope = "packages/other";
    expect(planJscpdMigration(existing, run).mappings).toHaveLength(0);
    expect(() => applyJscpdMigration(existing, run, review)).toThrow("stale");
    delete result.findings[0]!.scope;

    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);
    const file = ".repnix-baseline.json";
    await writeFile(path.join(root, file), JSON.stringify(existing));
    const pruned = await pruneBaseline(root, file, existing, run);
    expect(pruned.removed).toBe(0);
    expect(await readBaseline(root, file)).toEqual(existing);
    expect(await migrateBaseline(root, file, existing, run, plan)).toEqual({ migrated: 0 });
    expect(await readBaseline(root, file)).toEqual(existing);
    expect(await migrateBaseline(root, file, existing, run, review)).toEqual({ migrated: 1 });
    expect((await readBaseline(root, file)).entries[0]?.fingerprint).toBe("new-a");
    run.summary.errors = 1;
    expect(() => planJscpdMigration(existing, run)).toThrow("providers failed");
  });

  it("records each fingerprint once across results, preserving the first entry", () => {
    const run = healthRun();
    const result = run.results[0];
    if (!result) throw new Error("Expected a provider result");
    const finding = result.findings[0];
    if (!finding) throw new Error("Expected a finding");
    result.findings.push({ ...finding, line: 42 });
    run.results.push({
      ...result,
      provider: "another-provider",
      findings: [
        { ...finding, provider: "another-provider" },
        { ...finding, fingerprint: "another-fingerprint" },
      ],
    });

    expect(baselineFromRun(run).entries).toEqual([
      {
        fingerprint: finding.fingerprint,
        provider: finding.provider,
        category: finding.category,
        type: finding.type,
      },
      {
        fingerprint: "another-fingerprint",
        provider: finding.provider,
        category: finding.category,
        type: finding.type,
      },
    ]);
    expect(result.findings).toHaveLength(2);
  });

  it("preserves tab indentation, CRLF endings, and existing trailing newlines", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);
    await writeFile(
      path.join(root, "repnix.config.json"),
      '{\r\n\t"schemaVersion": 1,\r\n\t"severityThreshold": "error"\r\n}\r\n',
    );
    await writeFile(
      path.join(root, ".repnix-baseline.json"),
      '{\r\n\t"schemaVersion": 1,\r\n\t"generatedAt": "old",\r\n\t"entries": []\r\n}\r\n\r\n',
    );

    await writeBaseline(root, ".repnix-baseline.json", healthRun());
    await enableBaselineConfig(root, ".repnix-baseline.json");

    const baseline = await readFile(path.join(root, ".repnix-baseline.json"), "utf8");
    const config = await readFile(path.join(root, "repnix.config.json"), "utf8");
    expect(baseline).toContain('\r\n\t"entries"');
    expect(baseline).not.toContain('\r\n  "entries"');
    expect(baseline.endsWith("\r\n\r\n")).toBe(true);
    expect(config).toContain('\r\n\t"baseline"');
    expect(config).not.toContain('\r\n  "baseline"');
    expect(config.endsWith("\r\n")).toBe(true);
    expect(JSON.parse(baseline)).toMatchObject({ schemaVersion: 1, entries: [{ fingerprint: "finding-fingerprint" }] });
    expect(JSON.parse(config)).toMatchObject({
      schemaVersion: 1,
      severityThreshold: "error",
      baseline: { path: ".repnix-baseline.json", failOn: "new" },
    });
  });

  it("preserves two-space indentation and the absence of a trailing newline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);
    await writeFile(path.join(root, "repnix.config.json"), '{\n  "severityThreshold": "error"\n}');
    await writeFile(
      path.join(root, ".repnix-baseline.json"),
      '{\n  "schemaVersion": 1,\n  "generatedAt": "old",\n  "entries": []\n}',
    );

    await writeBaseline(root, ".repnix-baseline.json", healthRun());
    await enableBaselineConfig(root, ".repnix-baseline.json");

    const baseline = await readFile(path.join(root, ".repnix-baseline.json"), "utf8");
    const config = await readFile(path.join(root, "repnix.config.json"), "utf8");
    expect(baseline).toContain('\n  "entries"');
    expect(baseline).not.toContain('\n\t"entries"');
    expect(baseline.endsWith("\n")).toBe(false);
    expect(config).toContain('\n  "baseline"');
    expect(config).not.toContain('\n\t"baseline"');
    expect(config.endsWith("\n")).toBe(false);
    expect(JSON.parse(config)).toMatchObject({ severityThreshold: "error", baseline: { failOn: "new" } });
  });

  it("uses two spaces and a final LF when both files are new", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);

    await writeBaseline(root, ".repnix-baseline.json", healthRun());
    await enableBaselineConfig(root, ".repnix-baseline.json");

    const baseline = await readFile(path.join(root, ".repnix-baseline.json"), "utf8");
    const config = await readFile(path.join(root, "repnix.config.json"), "utf8");
    expect(baseline).toContain('\n  "entries"');
    expect(baseline).not.toContain('\n\t"entries"');
    expect(baseline.endsWith("\n")).toBe(true);
    expect(config).toContain('\n  "baseline"');
    expect(config).not.toContain('\n\t"baseline"');
    expect(config.endsWith("\n")).toBe(true);
    expect(JSON.parse(config)).toMatchObject({ schemaVersion: 1, baseline: { failOn: "new" } });
  });

  it("prunes resolved baseline entries without absorbing new findings", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);
    const existing = {
      schemaVersion: 1 as const,
      generatedAt: "2026-08-27T00:00:00.000Z",
      entries: [
        {
          fingerprint: "finding-fingerprint",
          provider: "test-script",
          category: "tests" as const,
          type: "test-failure",
        },
        {
          fingerprint: "resolved-fingerprint",
          provider: "knip",
          category: "dead-code" as const,
          type: "unused-file",
        },
      ],
    };
    await writeFile(path.join(root, ".repnix-baseline.json"), `${JSON.stringify(existing, null, 2)}\n`);

    const run = healthRun();
    const beforeKnip = await pruneBaseline(root, ".repnix-baseline.json", existing, run);
    expect(beforeKnip.removed).toBe(0);
    const originalResult = run.results[0]!;
    run.results.push({
      ...originalResult,
      provider: "knip",
      name: "Knip",
      category: "dead-code",
      status: "fail",
      findings: [
        {
          ...originalResult.findings[0]!,
          provider: "Knip",
          category: "dead-code",
          type: "command-failure",
          fingerprint: "command-failure",
        },
      ],
    });
    expect((await pruneBaseline(root, ".repnix-baseline.json", existing, run)).removed).toBe(0);
    run.results[1]!.status = "warn";
    expect((await pruneBaseline(root, ".repnix-baseline.json", existing, run)).removed).toBe(0);
    run.results[1]!.status = "pass";
    run.results[1]!.findings = [];
    run.results[0]!.findings.push({
      id: "new-id",
      fingerprint: "new-fingerprint",
      type: "test-failure",
      provider: "test-script",
      category: "tests",
      severity: "error",
      message: "New failure",
    });

    const summary = await pruneBaseline(root, ".repnix-baseline.json", existing, run);
    expect(summary).toEqual({ removed: 1, remaining: 1 });
    const updated = await readBaseline(root, ".repnix-baseline.json");
    expect(updated.entries.map((entry) => entry.fingerprint)).toEqual(["finding-fingerprint"]);
  });

  it("preserves other categories when pruning a single category", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-baseline-"));
    temporary.push(root);
    const existing = {
      schemaVersion: 1 as const,
      generatedAt: "2026-08-27T00:00:00.000Z",
      entries: [
        {
          fingerprint: "dead-code-fp",
          provider: "knip",
          category: "dead-code" as const,
          type: "unused-file",
        },
        {
          fingerprint: "resolved-test-fp",
          provider: "test-script",
          category: "tests" as const,
          type: "test-failure",
        },
      ],
    };
    await writeFile(path.join(root, ".repnix-baseline.json"), `${JSON.stringify(existing, null, 2)}\n`);

    const cleanTestsRun = healthRun();
    cleanTestsRun.results = [
      { provider: "test-script", name: "Tests", category: "tests", status: "pass", findings: [], durationMs: 5 },
    ];
    cleanTestsRun.summary = { ...cleanTestsRun.summary, status: "healthy", findings: 0, newFindings: 0, exitCode: 0 };

    const summary = await pruneBaseline(root, ".repnix-baseline.json", existing, cleanTestsRun, "tests");
    expect(summary).toEqual({ removed: 1, remaining: 1 });
    const updated = await readBaseline(root, ".repnix-baseline.json");
    expect(updated.entries.map((entry) => entry.fingerprint)).toEqual(["dead-code-fp"]);
  });
});
