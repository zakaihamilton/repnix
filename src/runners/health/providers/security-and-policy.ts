import type { DiagnosticLogger } from "../../../cli/options.js";
import type { RepnixConfig } from "../../../config/repo-health-config.js";
import { createFinding } from "../../../core/finding.js";
import type { HealthFinding, HealthResult, RepositoryContext } from "../../../core/types.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeOsv } from "../../../providers/osv/normalizer.js";
import {
  missingLocalBinaryResult,
  type ProviderMeta,
  providerErrorResult,
  runJsonProviderCommand,
} from "../runner-helpers.js";
import { executableBinary, localBinary, outputExcerpt, resolveLogger, statusForFindings } from "../task-executor.js";
import { runCommand } from "../../command-runner.js";
import { normalizeCodeQL } from "../../../providers/security/normalizers.js";

const LICENSE_META: ProviderMeta = {
  provider: "license-checker",
  name: "license-checker",
  category: "licenses",
};

const OSV_META: ProviderMeta = {
  provider: "osv-scanner",
  name: "OSV-Scanner",
  category: "security",
};
const CODEQL_META: ProviderMeta = {
  provider: "codeql",
  name: "CodeQL",
  category: "code-security",
};

export async function runCodeQL(
  context: RepositoryContext,
  diagnostics: DiagnosticLogger | boolean,
  timeoutMs?: number,
): Promise<HealthResult> {
  const logger = resolveLogger(diagnostics);
  const binary = await executableBinary(context.root, "codeql", true);
  if (!binary) return providerErrorResult(CODEQL_META, "CodeQL is configured but its CLI is unavailable.");
  const temporary = await mkdtemp(path.join(os.tmpdir(), "repnix-codeql-"));
  const database = path.join(temporary, "database");
  const sarif = path.join(temporary, "results.sarif");
  let durationMs = 0;
  try {
    const created = await runCommand(
      binary,
      [
        "database",
        "create",
        "--language=javascript-typescript",
        "--build-mode=none",
        "--source-root",
        context.root,
        database,
      ],
      { cwd: context.root, logger, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
    );
    durationMs += created.durationMs;
    if (created.spawnError) return providerErrorResult(CODEQL_META, created.spawnError, durationMs);
    if (created.exitCode !== 0 || created.timedOut)
      return providerErrorResult(
        CODEQL_META,
        `CodeQL could not create its temporary source database. ${outputExcerpt(created)}`.trim(),
        durationMs,
      );

    const analyzed = await runCommand(
      binary,
      ["database", "analyze", "--format=sarifv2.1.0", `--output=${sarif}`, database],
      { cwd: context.root, logger, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
    );
    durationMs += analyzed.durationMs;
    if (analyzed.spawnError) return providerErrorResult(CODEQL_META, analyzed.spawnError, durationMs);
    if (analyzed.exitCode !== 0 || analyzed.timedOut)
      return providerErrorResult(
        CODEQL_META,
        `CodeQL could not analyze the source database. ${outputExcerpt(analyzed)}`.trim(),
        durationMs,
      );
    const findings: HealthFinding[] = normalizeCodeQL({ output: await readFile(sarif, "utf8"), root: context.root });
    return { ...CODEQL_META, status: statusForFindings(findings), findings, durationMs };
  } catch (error) {
    return providerErrorResult(
      CODEQL_META,
      `CodeQL could not complete its local scan: ${error instanceof Error ? error.message : String(error)}`,
      durationMs,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function runLicensePolicy(
  context: RepositoryContext,
  config: RepnixConfig,
  logger: DiagnosticLogger,
  timeoutMs?: number,
): Promise<HealthResult> {
  const binary = await localBinary(context.root, "license-checker");
  if (!binary) return missingLocalBinaryResult(LICENSE_META);
  return runJsonProviderCommand({
    meta: LICENSE_META,
    binary,
    args: ["--json"],
    context,
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    parseFindings: (report) => {
      const allow = new Set(config.policies?.licenses?.allow ?? []);
      const deny = new Set(config.policies?.licenses?.deny ?? []);
      const findings: HealthFinding[] = [];
      if (report && typeof report === "object") {
        for (const [dependency, value] of Object.entries(report as Record<string, unknown>)) {
          const license =
            value && typeof value === "object" && typeof (value as Record<string, unknown>).licenses === "string"
              ? ((value as Record<string, unknown>).licenses as string)
              : "UNKNOWN";
          if (deny.has(license) || (allow.size > 0 && !allow.has(license))) {
            findings.push(
              createFinding({
                provider: "license-checker",
                category: "licenses",
                type: "license-policy",
                severity: "error",
                message: `${dependency} uses license ${license}, which is outside the configured license policy.`,
                metadata: { dependency, license },
              }),
            );
          }
        }
      }
      return findings;
    },
  });
}

export async function runOsvScanner(
  context: RepositoryContext,
  diagnostics: DiagnosticLogger | boolean,
  timeoutMs?: number,
): Promise<HealthResult> {
  const logger = resolveLogger(diagnostics);
  const binary = await executableBinary(context.root, "osv-scanner", true);
  if (!binary) {
    return providerErrorResult(OSV_META, "OSV-Scanner is configured but its executable is unavailable.");
  }
  return runJsonProviderCommand({
    meta: OSV_META,
    binary,
    args: ["scan", "source", "--offline-vulnerabilities", "--format=json", "--recursive", "."],
    context,
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    nonZeroMessage: "OSV-Scanner could not complete its offline scan.",
    parseFindings: normalizeOsv,
  });
}
