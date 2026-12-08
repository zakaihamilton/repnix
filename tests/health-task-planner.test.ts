import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config/repo-health-config.js";
import { detectAllProviders } from "../src/providers/catalog.js";
import { createBuiltinRegistry, ProviderRegistry } from "../src/providers/registry.js";
import { defineProvider } from "../src/providers/sdk.js";
import { createDiagnosticLogger } from "../src/cli/options.js";
import { buildAuditModel } from "../src/recommendations/recommendation-engine.js";
import { detectRepository } from "../src/repository/detect-repository.js";
import { runHealth } from "../src/runners/health-runner.js";
import { planHealthTasks } from "../src/runners/health/task-planner.js";
import { copyFixture, fixturePath } from "./helpers.js";

describe("health task planner", () => {
  it("filters categories and emits each provider only once", async () => {
    const context = await detectRepository(fixturePath("minimal-js"));
    const { config } = await readConfig(context.root);
    const audit = buildAuditModel(context, await detectAllProviders(context), config);
    const tasks = await planHealthTasks(audit, config, {
      category: "tests",
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ provider: "script:test", category: "tests" });
    expect(new Set(tasks.map((task) => task.provider)).size).toBe(tasks.length);
  });

  it("filters to several categories when requested", async () => {
    const context = await detectRepository(fixturePath("minimal-js"));
    const { config } = await readConfig(context.root);
    const audit = buildAuditModel(context, await detectAllProviders(context), config);
    const tasks = await planHealthTasks(audit, config, {
      categories: ["tests", "format"],
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });

    expect(tasks.map((task) => task.category)).toEqual(["tests"]);
  });

  it("serializes root coverage after the test command it wraps", async () => {
    const root = await copyFixture("minimal-js");
    const manifestPath = `${root}/package.json`;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      devDependencies?: Record<string, string>;
      scripts: Record<string, string>;
    };
    manifest.devDependencies = { ...manifest.devDependencies, c8: "1.0.0" };
    manifest.scripts["health:coverage"] = "c8 --all npm run test";
    await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`);
    const context = await detectRepository(root);
    const { config } = await readConfig(context.root);
    const audit = buildAuditModel(context, await detectAllProviders(context), config);
    const tasks = await planHealthTasks(audit, config, {
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });

    expect(tasks.find((task) => task.provider === "c8")?.dependsOn).toBe("script:test");
  });

  it("schedules a registry provider that only declares a command", async () => {
    const context = await detectRepository(fixturePath("minimal-js"));
    const { config } = await readConfig(context.root);
    const builtin = createBuiltinRegistry();
    const provider = defineProvider({
      id: "synthetic-command",
      name: "Synthetic command",
      category: "documentation",
      packages: [],
      configPatterns: [],
      scriptPattern: /synthetic-command/,
      capabilities: { documentation: true },
      command: { binary: "true", args: [] },
      detect: async () => ({
        installed: true,
        configured: true,
        configFiles: [],
        evidence: ["test"],
        availableCapabilities: { documentation: true },
        activeCapabilities: { documentation: true },
      }),
    });
    const registry = new ProviderRegistry([...builtin.providers, provider], builtin.categories);
    const audit = buildAuditModel(context, await detectAllProviders(context, registry.providers), config, registry);
    const tasks = await planHealthTasks(audit, config, {
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });
    expect(tasks.map((task) => task.provider)).toContain("synthetic-command");
  });

  it("marks coverage and runs passing and failing declarative customChecks", async () => {
    const root = await copyFixture("minimal-js");
    await writeFile(
      `${root}/repnix.config.json`,
      JSON.stringify({
        schemaVersion: 1,
        categories: { architecture: { mode: "required" } },
        customChecks: [
          {
            id: "pass-check",
            name: "Custom architecture check",
            category: "architecture",
            command: `${JSON.stringify(process.execPath)} -e "process.exit(0)"`,
          },
          {
            id: "warn-check",
            name: "Custom docs warning",
            category: "documentation",
            command: `${JSON.stringify(process.execPath)} -e "process.stderr.write('missing section'); process.exit(1)"`,
            severity: "warning",
          },
        ],
      }),
    );
    const context = await detectRepository(root);
    const { config } = await readConfig(root);
    const audit = buildAuditModel(context, await detectAllProviders(context), config);
    expect(audit.coverage.find((entry) => entry.category === "architecture")).toMatchObject({
      status: "covered",
      providers: ["Custom architecture check"],
    });

    const run = await runHealth(audit, config, {
      logger: createDiagnosticLogger({ quiet: true }),
    });
    expect(run.results).toContainEqual(
      expect.objectContaining({ provider: "custom:pass-check", category: "architecture", status: "pass" }),
    );
    expect(run.results).toContainEqual(
      expect.objectContaining({
        provider: "custom:warn-check",
        category: "documentation",
        status: "warn",
        findings: [expect.objectContaining({ type: "custom-check-failure", severity: "warning" })],
      }),
    );
    expect(run.summary.exitCode).toBe(1);
  });

  it("narrows workspace and file-scoped tasks when changedFiles is provided and skips when empty", async () => {
    const monorepoRoot = await copyFixture("pnpm-monorepo");
    const manifestPath = `${monorepoRoot}/package.json`;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    manifest.devDependencies = { ...manifest.devDependencies, prettier: "^3.0.0" };
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    for (const pkg of ["packages/a", "packages/b"]) {
      const pkgManifestPath = `${monorepoRoot}/${pkg}/package.json`;
      const pkgManifest = JSON.parse(await readFile(pkgManifestPath, "utf8")) as { scripts?: Record<string, string> };
      pkgManifest.scripts = { ...(pkgManifest.scripts ?? {}), lint: "eslint ." };
      await writeFile(pkgManifestPath, `${JSON.stringify(pkgManifest, null, 2)}\n`);
    }

    const context = await detectRepository(monorepoRoot);
    const { config } = await readConfig(monorepoRoot);
    const audit = buildAuditModel(context, await detectAllProviders(context), config);

    const narrowedTasks = await planHealthTasks(audit, config, {
      changedFiles: ["packages/a/src/index.ts"],
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });
    expect(narrowedTasks.some((task) => task.scope === "packages/a")).toBe(true);
    expect(narrowedTasks.some((task) => task.scope === "packages/b")).toBe(false);

    const noMatches = await planHealthTasks(audit, config, {
      changedFiles: ["README.bin"],
      timeoutMs: 1_000,
      logger: createDiagnosticLogger({ quiet: true }),
    });
    expect(noMatches.some((task) => task.provider === "prettier")).toBe(false);

    const emptyRun = await runHealth(audit, config, {
      changedFiles: [],
      logger: createDiagnosticLogger({ quiet: true }),
    });
    expect(emptyRun.summary.exitCode).toBe(0);
    expect(emptyRun.results).toContainEqual(
      expect.objectContaining({ name: "Changed files", status: "pass", message: "No changed files detected." }),
    );
  });
});
