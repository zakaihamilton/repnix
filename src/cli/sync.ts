import { applyInstallPlan } from "../setup/apply-plan.js";
import { buildInstallPlan, type SetupProviderId } from "../setup/install-plan.js";
import { auditRepository } from "./audit.js";
import { resolveDiagnosticLogger, type DiagnosticOptions } from "./options.js";
import { renderSetupPreview } from "./setup.js";

export interface SyncOptions extends DiagnosticOptions {
  ci?: boolean;
  dryRun?: boolean;
  format?: "text" | "json";
  allowConflicts?: boolean;
}

export async function syncCommand(options: SyncOptions = {}): Promise<number> {
  const format = options.format ?? "text";
  if (!["text", "json"].includes(format)) {
    throw new Error(`Unknown sync format '${format}'. Use text or json.`);
  }
  const logger = resolveDiagnosticLogger(options);
  const audit = await auditRepository(process.cwd(), { ...options, logger });
  const errors = audit.context.diagnostics.filter((item) => item.severity === "error");
  if (errors.length > 0) {
    if (format === "json") {
      process.stdout.write(`${JSON.stringify({ status: "error", diagnostics: audit.context.diagnostics }, null, 2)}\n`);
    } else {
      for (const diagnostic of errors) {
        process.stderr.write(`repnix sync: ${diagnostic.message}\n`);
      }
    }
    return 2;
  }
  const selected = audit.recommendations
    .filter((recommendation) => recommendation.actionable && recommendation.priority === "baseline")
    .map((recommendation) => recommendation.provider as SetupProviderId);
  const plan = await buildInstallPlan(audit.context, selected, Boolean(options.ci), audit.registry);
  if (!plan.commands.length && !plan.files.length && !plan.conflicts.length) {
    process.stdout.write(
      format === "json"
        ? `${JSON.stringify({ status: "in-sync", plan }, null, 2)}\n`
        : "Repository is already in sync.\n",
    );
    return 0;
  }
  if (options.dryRun) {
    process.stdout.write(
      format === "json"
        ? `${JSON.stringify({ status: "dry-run", plan }, null, 2)}\n`
        : `${renderSetupPreview(plan) || "Repository is already in sync."}\n`,
    );
    return 0;
  }
  if (plan.conflicts.length > 0 && !options.allowConflicts) {
    if (format === "json") {
      process.stdout.write(`${JSON.stringify({ status: "conflicts", plan }, null, 2)}\n`);
    } else {
      process.stderr.write(
        `Sync stopped because of conflicts:\n${plan.conflicts.map((conflict) => `- ${conflict}`).join("\n")}\n`,
      );
    }
    return 2;
  }
  await applyInstallPlan(
    audit.context,
    plan,
    logger,
    options.timeout === undefined ? undefined : options.timeout * 1000,
  );
  process.stdout.write(
    format === "json"
      ? `${JSON.stringify({ status: "synced", plan }, null, 2)}\n`
      : `Synced ${plan.files.length} file(s) and ${plan.commands.length} command(s).\n`,
  );
  return 0;
}
