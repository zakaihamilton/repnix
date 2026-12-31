import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readConfig } from "../config/repo-health-config.js";
import { planJscpdMigration } from "../config/baseline-migration.js";
import {
  enableBaselineConfig,
  migrateBaseline,
  pruneBaseline,
  readBaseline,
  writeBaseline,
} from "../config/baseline.js";
import { CATEGORY_LABELS, HEALTH_CATEGORIES, isHealthCategory } from "../core/health-category.js";
import type { HealthRun } from "../core/types.js";
import { detectChangedFiles } from "../repository/changed-files.js";
import {
  appendGithubStepSummary,
  renderGithubActions,
  renderHealth,
  renderHealthDetails,
  renderHealthMarkdown,
  renderSarif,
} from "../reporting/console-reporter.js";
import { runHealth } from "../runners/health-runner.js";
import { auditRepository } from "./audit.js";
import { assertValidCategory, resolveDiagnosticLogger, type DiagnosticOptions } from "./options.js";

export type CheckFormat = "summary" | "details" | "json" | "sarif" | "github" | "markdown";

export interface CheckOptions extends DiagnosticOptions {
  format?: CheckFormat;
  onlyNew?: boolean;
  output?: string;
  changed?: boolean | string;
  writeBaseline?: boolean | string;
  planBaselineMigration?: string;
  migrateBaseline?: string;
  pruneBaseline?: boolean;
  jobs?: number;
}

const VALID_CHECK_FORMATS: readonly CheckFormat[] = ["summary", "details", "json", "sarif", "github", "markdown"];

function filterRunForDisplay(run: HealthRun, onlyNew: boolean): HealthRun {
  if (!onlyNew) return run;
  const results = run.results.map((result) => {
    const findings = result.findings.filter((finding) => finding.baselineState === "new");
    const status =
      result.status === "error" || result.status === "skipped"
        ? result.status
        : findings.length === 0
          ? ("pass" as const)
          : findings.some((finding) => finding.severity === "error")
            ? ("fail" as const)
            : ("warn" as const);
    return { ...result, status, findings };
  });
  return {
    ...run,
    summary: {
      ...run.summary,
      findings: run.summary.newFindings,
      existingFindings: 0,
    },
    results,
  };
}

function formatCheckOutput(run: HealthRun, format: CheckFormat): string {
  switch (format) {
    case "json":
      return JSON.stringify(run, null, 2);
    case "sarif":
      return renderSarif(run);
    case "details":
      return renderHealthDetails(run);
    case "github":
      return renderGithubActions(run);
    case "markdown":
      return renderHealthMarkdown(run);
    case "summary":
      return renderHealth(run);
  }
}

export async function checkCommand(category: string | undefined, options: CheckOptions): Promise<number> {
  if (options.format && !VALID_CHECK_FORMATS.includes(options.format)) {
    throw new Error(`Unknown check format '${options.format}'. Use ${VALID_CHECK_FORMATS.join(", ")}.`);
  }
  if (
    [options.writeBaseline, options.pruneBaseline, options.planBaselineMigration, options.migrateBaseline].filter(
      Boolean,
    ).length > 1
  ) {
    throw new Error("Use only one baseline maintenance option at a time.");
  }
  if (options.pruneBaseline && options.changed)
    throw new Error("Cannot combine --prune-baseline with --changed. Run a full check to prune the baseline safely.");
  if ((options.migrateBaseline || options.planBaselineMigration) && options.changed)
    throw new Error("Cannot combine --migrate-baseline with --changed. Run a full check.");
  if ((options.migrateBaseline || options.planBaselineMigration) && category)
    throw new Error("Cannot combine --migrate-baseline with a category. Run a full check.");
  const logger = resolveDiagnosticLogger(options);
  const audit = await auditRepository(process.cwd(), { ...options, logger });
  const availableCategories = audit.registry?.categories.map((entry) => entry.id) ?? HEALTH_CATEGORIES;
  assertValidCategory(category, availableCategories, CATEGORY_LABELS);
  const { config } = await readConfig(audit.context.root);
  if ((options.pruneBaseline || options.migrateBaseline || options.planBaselineMigration) && !config.baseline) {
    throw new Error("No baseline is configured in repnix.config.json. Run 'repnix check --write-baseline' first.");
  }
  const changedFiles =
    options.changed !== undefined && options.changed !== false
      ? await detectChangedFiles(audit.context.root, typeof options.changed === "string" ? options.changed : undefined)
      : undefined;
  const baseline =
    config.baseline && !options.writeBaseline
      ? await readBaseline(audit.context.root, config.baseline.path)
      : undefined;
  const run = await runHealth(audit, config, {
    ...(category && isHealthCategory(category) ? { category } : {}),
    ...options,
    ...(changedFiles !== undefined ? { changedFiles } : {}),
    ...(baseline ? { baseline, baselineFailOn: config.baseline?.failOn ?? "new" } : {}),
    logger,
  });
  const format = options.format ?? "summary";
  const displayRun = filterRunForDisplay(run, Boolean(options.onlyNew));
  const output = formatCheckOutput(displayRun, format);
  if (options.output) {
    const resolvedOutput = path.resolve(options.output);
    await mkdir(path.dirname(resolvedOutput), { recursive: true });
    await writeFile(resolvedOutput, output ? (output.endsWith("\n") ? output : `${output}\n`) : "", "utf8");
    process.stdout.write(`${renderHealth(displayRun)}\n`);
  } else if (output.length > 0 || format !== "github") {
    process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
  }
  if (format === "github") {
    await appendGithubStepSummary(displayRun);
  }
  if (options.writeBaseline) {
    const baselinePath =
      typeof options.writeBaseline === "string"
        ? options.writeBaseline
        : (config.baseline?.path ?? ".repnix-baseline.json");
    await writeBaseline(audit.context.root, baselinePath, run);
    await enableBaselineConfig(audit.context.root, baselinePath);
    if (!options.output && !["json", "sarif", "github", "markdown"].includes(format))
      process.stdout.write(`\nBaseline written to ${baselinePath}. Future checks will fail only on new findings.\n`);
    return 0;
  }
  if (options.pruneBaseline && baseline && config.baseline) {
    const pruned = await pruneBaseline(
      audit.context.root,
      config.baseline.path,
      baseline,
      run,
      category && isHealthCategory(category) ? category : undefined,
    );
    if (!options.output && !["json", "sarif", "github", "markdown"].includes(format)) {
      process.stdout.write(
        `\nPruned ${pruned.removed} resolved baseline ${pruned.removed === 1 ? "entry" : "entries"} (${pruned.remaining} remaining).\n`,
      );
    }
    return run.summary.exitCode;
  }
  if (options.planBaselineMigration && baseline) {
    const plan = planJscpdMigration(baseline, run);
    await writeFile(path.resolve(options.planBaselineMigration), `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx" });
    process.stderr.write(
      `Migration review written to ${options.planBaselineMigration}. All mappings require approval.\n`,
    );
  }
  if (options.migrateBaseline && baseline && config.baseline) {
    const review = JSON.parse(await readFile(path.resolve(options.migrateBaseline), "utf8")) as unknown;
    const result = await migrateBaseline(audit.context.root, config.baseline.path, baseline, run, review);
    process.stderr.write(`Migrated ${result.migrated} approved jscpd entries.\n`);
  }
  return run.summary.exitCode;
}
