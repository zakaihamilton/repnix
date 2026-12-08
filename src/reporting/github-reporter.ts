import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { HealthFinding, HealthRun } from "../core/types.js";
import { groupedCheckResults } from "../tui/check-results-model.js";
import { healthResultLabel } from "./health-reporter.js";

function escapeWorkflowData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeWorkflowProperty(value: string): string {
  return escapeWorkflowData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

function formatProperties(properties: Array<[string, string | number | undefined]>): string {
  const parts = properties
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${escapeWorkflowProperty(String(value))}`);
  return parts.length > 0 ? ` ${parts.join(",")}` : "";
}

function formatFindingAnnotation(finding: HealthFinding): string {
  const level = finding.severity === "error" ? "error" : "warning";
  const properties = formatProperties([
    ["file", finding.file],
    ["line", finding.line],
    ["col", finding.column],
    ["title", `${finding.provider} (${finding.category})`],
  ]);
  return `::${level}${properties}::${escapeWorkflowData(finding.message)}`;
}

/** Render GitHub Actions workflow annotation commands for check errors and findings. */
export function renderGithubActions(run: HealthRun): string {
  const lines: string[] = [];
  for (const result of run.results) {
    if (result.status === "error") {
      const properties = formatProperties([["title", `${result.name} (${result.category})`]]);
      lines.push(`::error${properties}::${escapeWorkflowData(result.message ?? `${result.name} could not complete.`)}`);
    }
    for (const finding of result.findings) {
      lines.push(formatFindingAnnotation(finding));
    }
  }
  return lines.join("\n");
}

function markdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function statusBadge(status: string): string {
  if (status === "pass") return "PASS";
  if (status === "error") return "ERROR";
  if (status === "skipped") return "SKIP";
  return "WARN";
}

/** Render a concise Markdown summary suitable for `$GITHUB_STEP_SUMMARY`. */
export function renderGithubStepSummary(run: HealthRun): string {
  const lines: string[] = [
    "## RepNix Health Summary",
    "",
    `- Status: **${run.summary.status}** (exit code ${run.summary.exitCode})`,
    `- Findings: ${run.summary.findings} total (${run.summary.newFindings} new, ${run.summary.existingFindings} existing, ${run.summary.resolvedFindings} resolved)`,
    `- Errors: ${run.summary.errors}`,
    "",
    "| Status | Check | Result | Provider |",
    "| --- | --- | --- | --- |",
  ];
  for (const group of groupedCheckResults(run)) {
    const providers = group.results.map((result) => result.name).join(", ");
    lines.push(
      `| ${statusBadge(group.status)} | ${markdownCell(group.label)} | ${markdownCell(healthResultLabel(group.status, group.findings))} | ${markdownCell(providers)} |`,
    );
  }
  const errors = run.results.filter((result) => result.status === "error");
  if (errors.length > 0) {
    lines.push("", "### Provider errors", "");
    for (const error of errors) {
      lines.push(
        `- **${markdownCell(error.name)}** (${error.category}): ${markdownCell(error.message ?? "Could not complete.")}`,
      );
    }
  }
  const allFindings = run.results.flatMap((result) => result.findings);
  const newFindings = allFindings.filter((finding) => finding.baselineState !== "existing");
  const highlighted = newFindings.length > 0 ? newFindings : allFindings;
  if (highlighted.length > 0) {
    lines.push("", newFindings.length > 0 ? "### New findings" : "### Findings", "");
    for (const finding of highlighted.slice(0, 50)) {
      const location = finding.file ? ` (\`${finding.file}${finding.line ? `:${finding.line}` : ""}\`)` : "";
      lines.push(
        `- **[${finding.severity}] ${markdownCell(finding.provider)}**${location}: ${markdownCell(finding.message)}`,
      );
    }
    if (highlighted.length > 50) {
      lines.push(`- ...and ${highlighted.length - 50} more.`);
    }
  }
  return lines.join("\n");
}

/** Append the Markdown step summary to `$GITHUB_STEP_SUMMARY` when configured. */
export async function appendGithubStepSummary(
  run: HealthRun,
  summaryPath: string | undefined = process.env.GITHUB_STEP_SUMMARY,
): Promise<void> {
  if (!summaryPath) return;
  await mkdir(path.dirname(summaryPath), { recursive: true });
  await appendFile(summaryPath, `${renderGithubStepSummary(run)}\n`, "utf8");
}
