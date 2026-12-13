import { createFinding } from "../../core/finding.js";
import type { FindingSeverity, HealthFinding } from "../../core/types.js";

type RecordValue = Record<string, unknown>;

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function severity(value: unknown): FindingSeverity {
  const normalized = typeof value === "string" ? value.toLowerCase() : "";
  if (["critical", "high", "error"].includes(normalized)) return "error";
  if (["medium", "warning", "warn"].includes(normalized)) return "warning";
  return "info";
}

function finding(
  provider: string,
  item: RecordValue,
  defaults: {
    message?: string;
    pathKeys?: string[];
    ruleKeys?: string[];
    severityKeys?: string[];
    category?: "security" | "ci";
  } = {},
): HealthFinding {
  const extra = object(item.extra) ?? {};
  const pathValue = (defaults.pathKeys ?? ["path", "file", "filename"])
    .map((key) => item[key])
    .find((v) => typeof v === "string");
  const ruleValue = (defaults.ruleKeys ?? ["check_id", "id", "rule_id", "ruleId"])
    .map((key) => item[key])
    .find((v) => typeof v === "string");
  const severityValue =
    (defaults.severityKeys ?? ["severity", "level"]).map((key) => item[key]).find((v) => typeof v === "string") ??
    extra.severity;
  const messageValue = [item.message, item.description, extra.message, item.title].find((v) => typeof v === "string");
  const start = object(item.start) ?? {};
  const lineValue = [item.line, start.line, item.start_line].find((v) => typeof v === "number");
  return createFinding({
    provider,
    category: defaults.category ?? "security",
    type: "security-issue",
    severity: severity(severityValue),
    message:
      typeof messageValue === "string"
        ? messageValue
        : (defaults.message ?? `Security finding: ${String(ruleValue ?? "unspecified rule")}`),
    ...(typeof pathValue === "string" ? { file: pathValue } : {}),
    ...(typeof lineValue === "number" ? { line: lineValue } : {}),
    ...(typeof ruleValue === "string" ? { ruleId: ruleValue } : {}),
    metadata: { ...(typeof ruleValue === "string" ? { rule: ruleValue } : {}) },
  });
}

export function normalizeSemgrep(input: { output: string }): HealthFinding[] {
  const report = object(JSON.parse(input.output));
  if (!report || !Array.isArray(report.results)) throw new Error("Semgrep JSON report has an unsupported shape.");
  return list(report.results).map((value) => {
    const item = object(value) ?? {};
    const extra = object(item.extra) ?? {};
    return finding("Semgrep", { ...item, severity: extra.severity, message: extra.message });
  });
}

export function normalizeCheckov(input: { output: string }): HealthFinding[] {
  const parsed = JSON.parse(input.output) as unknown;
  const reports = Array.isArray(parsed) ? parsed : [parsed];
  const findings: HealthFinding[] = [];
  for (const reportValue of reports) {
    const report = object(reportValue);
    if (!report) continue;
    for (const value of list(object(report.results)?.failed_checks)) {
      const item = object(value) ?? {};
      findings.push(
        finding("Checkov", {
          ...item,
          message: item.check_name,
          path: item.file_path,
          line: list(item.file_line_range)[0],
          severity: item.severity ?? "HIGH",
        }),
      );
    }
  }
  return findings;
}

export function normalizeTrivy(input: { output: string }): HealthFinding[] {
  const report = object(JSON.parse(input.output));
  if (!report || !Array.isArray(report.Results)) throw new Error("Trivy JSON report has an unsupported shape.");
  const findings: HealthFinding[] = [];
  for (const resultValue of list(report.Results)) {
    const result = object(resultValue) ?? {};
    for (const value of list(result.Misconfigurations)) {
      const item = object(value) ?? {};
      findings.push(
        finding("Trivy", {
          ...item,
          path: result.Target,
          message: item.Message ?? item.Title,
          rule_id: item.ID,
          severity: item.Severity,
        }),
      );
    }
  }
  return findings;
}

export function normalizeZizmor(input: { output: string }): HealthFinding[] {
  const parsed = JSON.parse(input.output) as unknown;
  if (!Array.isArray(parsed)) throw new Error("zizmor JSON report has an unsupported shape.");
  const findings: HealthFinding[] = [];
  for (const value of parsed) {
    const item = object(value);
    if (!item) continue;
    const determinations = object(item.determinations) ?? {};
    const location = object(list(item.locations)[0]) ?? {};
    const symbolic = object(location.symbolic) ?? {};
    const symbolicKey = object(symbolic.key) ?? {};
    const localPath = object(symbolicKey.Local) ?? {};
    const concrete = object(location.concrete) ?? {};
    const concreteLocation = object(concrete.location) ?? {};
    const startPoint = object(concreteLocation.start_point) ?? {};
    const row = typeof startPoint.row === "number" ? startPoint.row + 1 : undefined;
    findings.push(
      finding(
        "zizmor",
        {
          ...item,
          path: localPath.verbatim_path,
          line: row,
          message: item.desc,
          rule_id: item.ident,
          severity: determinations.severity,
        },
        { category: "ci" },
      ),
    );
  }
  return findings;
}
