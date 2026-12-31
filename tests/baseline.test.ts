import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  baselineFromRun,
  enableBaselineConfig,
  pruneBaseline,
  readBaseline,
  writeBaseline,
} from "../src/config/baseline.js";
import type { HealthRun } from "../src/core/types.js";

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
