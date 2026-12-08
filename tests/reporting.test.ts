import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import {
  appendGithubStepSummary,
  renderAudit,
  renderExplain,
  renderGithubActions,
  renderGithubStepSummary,
  renderHealth,
  renderHealthMarkdown,
  wrapTerminalText,
} from "../src/reporting/console-reporter.js";
import type { AuditModel } from "../src/recommendations/recommendation-engine.js";
import type { HealthResult, HealthRun } from "../src/core/types.js";

describe("console reporting", () => {
  it("wraps text at the terminal width with readable continuation indentation", () => {
    const wrapped = wrapTerminalText(
      "A long recommendation explanation stays readable in a narrow terminal.",
      24,
      "  ",
    );

    expect(wrapped).toEqual([
      "  A long recommendation",
      "  explanation stays",
      "  readable in a narrow",
      "  terminal.",
    ]);
    expect(wrapped.every((line) => line.length <= 24)).toBe(true);
  });

  it("wraps long audit details when stdout is a narrow TTY", () => {
    const isTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 60 });
    try {
      const model = {
        context: {
          kinds: [],
          frameworks: [],
          languages: [],
          packageManager: "npm",
          packageManagerEvidence: "package-manager-evidence-that-is-long-enough-to-wrap",
          hasCI: false,
          diagnostics: [],
          scopes: [{ path: ".", roles: ["node-app"], roleEvidence: [] }],
        },
        coverage: [
          {
            category: "security",
            status: "missing",
            providers: [],
            capabilities: [],
            missingCapabilities: [],
            reason: "A long coverage explanation remains readable instead of being split by the terminal.",
          },
        ],
        recommendations: [],
      } as unknown as AuditModel;

      const output = renderAudit(model);

      expect(output.split("\n").every((line) => stripVTControlCharacters(line).length <= 60)).toBe(true);
      expect(output).toMatch(/A long coverage explanation\s+remains readable/);
    } finally {
      if (isTTY) Object.defineProperty(process.stdout, "isTTY", isTTY);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
      if (columns) Object.defineProperty(process.stdout, "columns", columns);
      else delete (process.stdout as { columns?: number }).columns;
    }
  });

  it("explains audit statuses and recommendations for new developers", () => {
    const model = {
      context: {
        kinds: ["node-application"],
        frameworks: [],
        languages: ["TypeScript"],
        packageManager: "npm",
        packageManagerEvidence: "lockfile",
        hasCI: false,
        diagnostics: [],
        scopes: [{ path: ".", roles: ["node-app"], roleEvidence: [] }],
      },
      coverage: [
        {
          category: "dead-code",
          status: "missing",
          providers: [],
          capabilities: [],
          missingCapabilities: [],
        },
      ],
      recommendations: [
        {
          provider: "knip",
          name: "Knip",
          category: "dead-code",
          recommended: true,
          priority: "baseline",
          actionable: true,
          reason: "Nothing currently checks for unused files, exports, or dependencies.",
        },
      ],
    } as unknown as AuditModel;

    const output = renderAudit(model);

    expect(output).toContain("read-only");
    expect(output).toContain("partly covered");
    expect(output).toContain("What it checks: Finds unused files, exports, and dependencies.");
    expect(output).toContain("Recommended baseline — start here");
  });

  it("distinguishes passing checks, findings, and check errors", () => {
    const baseResult: HealthResult = {
      provider: "test-script",
      name: "Test script",
      category: "tests",
      status: "pass",
      findings: [],
      durationMs: 10,
    };
    const base: HealthRun = {
      schemaVersion: 1 as const,
      generatedAt: "2026-08-11T00:00:00.000Z",
      repository: {
        root: "/tmp/project",
        packageManager: "npm" as const,
        kinds: ["node-application" as const],
        frameworks: [],
        languages: [],
        scopes: [{ path: ".", roles: ["node-app"] }],
      },
      summary: {
        status: "healthy" as const,
        findings: 0,
        newFindings: 0,
        existingFindings: 0,
        resolvedFindings: 0,
        errors: 0,
        exitCode: 0 as const,
      },
      results: [baseResult],
    };
    expect(renderHealth(base)).toContain("All configured checks passed");
    expect(stripVTControlCharacters(renderHealth(base))).toContain("STATUS   CHECK");
    expect(stripVTControlCharacters(renderHealth(base))).toContain("PASS     Tests");

    const findingRun = {
      ...base,
      summary: {
        status: "findings" as const,
        findings: 1,
        newFindings: 1,
        existingFindings: 0,
        resolvedFindings: 0,
        errors: 0,
        exitCode: 1 as const,
      },
      results: [
        {
          ...baseResult,
          status: "fail" as const,
          findings: [
            {
              id: "test-failure",
              fingerprint: "test-failure",
              type: "command",
              provider: "Test script",
              category: "tests" as const,
              severity: "error" as const,
              message: "A test failed.",
            },
          ],
        },
      ],
    };
    expect(renderHealth(findingRun)).toContain("what each finding means");

    const belowThresholdRun = {
      ...base,
      summary: {
        status: "healthy" as const,
        findings: 1,
        newFindings: 1,
        existingFindings: 0,
        resolvedFindings: 0,
        errors: 0,
        exitCode: 0 as const,
      },
      results: [
        {
          ...baseResult,
          status: "fail" as const,
          findings: [
            {
              id: "test-info",
              fingerprint: "test-info",
              type: "command",
              provider: "Test script",
              category: "tests" as const,
              severity: "info" as const,
              message: "A test reported an informational note.",
            },
          ],
        },
      ],
    };
    expect(renderHealth(belowThresholdRun)).toContain("none meet the configured severity threshold");

    const emptyRun = { ...base, results: [] };
    expect(renderHealth(emptyRun)).toContain("No applicable health checks ran");

    const errorRun = {
      ...base,
      summary: {
        status: "error" as const,
        findings: 0,
        newFindings: 0,
        existingFindings: 0,
        resolvedFindings: 0,
        errors: 1,
        exitCode: 2 as const,
      },
      results: [{ ...baseResult, status: "error" as const, message: "The test command was not found." }],
    };
    expect(renderHealth(errorRun)).toContain("not necessarily a problem in your code");
  });

  it("adds severity, location, and provider guidance to findings", () => {
    const run = {
      schemaVersion: 1,
      generatedAt: "2026-08-11T00:00:00.000Z",
      repository: {
        root: "/tmp/project",
        packageManager: "npm",
        kinds: ["node-application"],
        frameworks: [],
        languages: [],
      },
      summary: { status: "findings", findings: 1, errors: 0, exitCode: 1 },
      results: [
        {
          provider: "knip",
          name: "Knip",
          category: "dead-code",
          status: "fail",
          durationMs: 10,
          findings: [
            {
              id: "unused-file",
              type: "unused-file",
              provider: "Knip",
              category: "dead-code",
              severity: "warning",
              message: "Unused file: src/old.ts",
              file: "src/old.ts",
              line: 1,
            },
          ],
        },
      ],
    } as unknown as HealthRun;

    const output = renderExplain(run);
    const plainOutput = stripVTControlCharacters(output);

    expect(plainOutput).toContain("What this means:");
    expect(plainOutput).toContain("Severity: warning — review soon");
    expect(plainOutput).toContain("Where to look: src/old.ts:1");
    expect(plainOutput).toContain("Reported by: Knip");
  });

  it("gives a useful explanation when no findings exist", () => {
    const run = {
      schemaVersion: 1,
      generatedAt: "2026-08-11T00:00:00.000Z",
      repository: { root: "/tmp/project", packageManager: "npm", kinds: [], frameworks: [], languages: [] },
      summary: { status: "healthy", findings: 0, errors: 0, exitCode: 0 },
      results: [],
    } as unknown as HealthRun;

    expect(renderExplain(run)).toContain("No health findings. All configured checks passed.");
  });

  it("shows redacted command failure output in detailed reports", () => {
    const run = {
      repository: { root: "/tmp/project", kinds: [], frameworks: [], languages: [] },
      summary: { findings: 1, errors: 0 },
      results: [
        {
          category: "tests",
          status: "fail",
          findings: [
            {
              type: "command-failure",
              provider: "script:test",
              category: "tests",
              severity: "error",
              message: "Tests exited with code 1.",
              metadata: { output: "FAIL regression.test.ts\nAPI_TOKEN=example-secret" },
            },
          ],
        },
      ],
    } as unknown as HealthRun;
    const output = renderExplain(run);
    expect(output).toContain("Command output:");
    expect(output).toContain("FAIL regression.test.ts");
    expect(output).toContain("API_TOKEN=[REDACTED]");
    expect(output).not.toContain("example-secret");

    const customRun = {
      ...run,
      results: [
        {
          category: "architecture",
          status: "fail",
          findings: [
            {
              type: "custom-check-failure",
              provider: "custom:arch",
              category: "architecture",
              severity: "error",
              message: "Custom check failed.",
              metadata: { output: "Forbidden import\nSECRET=top-secret" },
            },
          ],
        },
      ],
    } as unknown as HealthRun;
    const customOutput = renderExplain(customRun);
    expect(customOutput).toContain("Command output:");
    expect(customOutput).toContain("Forbidden import");
    expect(customOutput).toContain("SECRET=[REDACTED]");
    expect(customOutput).not.toContain("top-secret");
  });

  it("keeps repeated findings focused while preserving a path to every location", () => {
    const findings = Array.from({ length: 7 }, (_, index) => ({
      id: `duplicate-${index}`,
      fingerprint: `duplicate-${index}`,
      type: "duplicate-block",
      provider: "jscpd",
      category: "duplication" as const,
      severity: "warning" as const,
      message: `Duplicated block ${index}`,
      file: index < 6 ? "src/repeated.ts" : "src/other.ts",
    }));
    const run = {
      schemaVersion: 1,
      generatedAt: "2026-08-11T00:00:00.000Z",
      repository: {
        root: "/tmp/project",
        packageManager: "npm",
        kinds: ["node-application"],
        frameworks: [],
        languages: [],
      },
      summary: { status: "findings", findings: 7, errors: 0, exitCode: 1 },
      results: [
        { provider: "jscpd", name: "jscpd", category: "duplication", status: "warn", durationMs: 10, findings },
      ],
    } as unknown as HealthRun;

    const output = renderExplain(run);
    expect(output).toContain("2 additional findings are hidden");
    expect(output).toContain("src/repeated.ts (6)");
    expect(output).toContain("repnix check duplication --format json");
    expect(output).not.toContain("Duplicated block 6");
  });

  it("renders GitHub Actions workflow annotations, step summaries, and Markdown reports", async () => {
    const run = {
      schemaVersion: 1,
      generatedAt: "2026-10-09T00:00:00.000Z",
      repository: {
        root: "/tmp/project",
        packageManager: "pnpm",
        kinds: ["node-application"],
        frameworks: [],
        languages: ["TypeScript"],
        scopes: [{ path: ".", roles: ["node-app"] }],
      },
      summary: {
        status: "findings",
        findings: 2,
        newFindings: 1,
        existingFindings: 1,
        resolvedFindings: 0,
        errors: 1,
        exitCode: 2,
      },
      results: [
        {
          provider: "knip",
          name: "Knip",
          category: "dead-code",
          status: "warn",
          durationMs: 12,
          findings: [
            {
              id: "f1",
              fingerprint: "fp1",
              type: "unused-export",
              provider: "Knip",
              category: "dead-code",
              severity: "warning",
              baselineState: "new",
              message: "Unused: foo, bar\n100% certain",
              file: "src/a,b:c.ts",
              line: 10,
              column: 3,
            },
            {
              id: "f2",
              fingerprint: "fp2",
              type: "unused-file",
              provider: "Knip",
              category: "dead-code",
              severity: "error",
              baselineState: "existing",
              message: "Old issue",
            },
          ],
        },
        {
          provider: "stylelint",
          name: "Stylelint",
          category: "styles",
          status: "error",
          durationMs: 5,
          findings: [],
          message: "Missing config\nline 2",
        },
      ],
    } as unknown as HealthRun;

    const annotations = renderGithubActions(run);
    expect(annotations).toContain(
      "::warning file=src/a%2Cb%3Ac.ts,line=10,col=3,title=Knip (dead-code)::Unused: foo, bar%0A100%25 certain",
    );
    expect(annotations).toContain("::error title=Knip (dead-code)::Old issue");
    expect(annotations).toContain("::error title=Stylelint (styles)::Missing config%0Aline 2");

    const stepSummary = renderGithubStepSummary(run);
    expect(stepSummary).toContain("## RepNix Health Summary");
    expect(stepSummary).toContain("### Provider errors");
    expect(stepSummary).toContain("### New findings");
    expect(stepSummary).not.toContain("Old issue");

    const markdown = renderHealthMarkdown(run);
    expect(markdown).toContain("# RepNix health report");
    expect(markdown).toContain("Unused: foo, bar");

    const dir = await mkdtemp(path.join(os.tmpdir(), "repnix-gh-summary-"));
    try {
      const summaryFile = path.join(dir, "summary.md");
      await appendGithubStepSummary(run, summaryFile);
      expect(await readFile(summaryFile, "utf8")).toContain("## RepNix Health Summary");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
