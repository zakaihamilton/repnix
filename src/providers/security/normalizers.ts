import { createFinding } from "../../core/finding.js";
import type { FindingSeverity, HealthFinding } from "../../core/types.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

type RecordValue = Record<string, unknown>;

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Extracts one or more top-level JSON objects/arrays from CLI output that may
 * include non-JSON log/warning lines or concatenated JSON documents.
 */
function parseJsonValues(output: string): unknown[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed) as unknown];
  } catch {
    // Fall back to scanning for balanced top-level JSON objects/arrays.
  }

  const values: unknown[] = [];
  let index = 0;
  while (index < output.length) {
    const startChar = output[index];
    if (startChar !== "{" && startChar !== "[") {
      index += 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let cursor = index; cursor < output.length; cursor += 1) {
      const ch = output[cursor];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{" || ch === "[") {
        depth += 1;
      } else if (ch === "}" || ch === "]") {
        depth -= 1;
        if (depth === 0) {
          end = cursor + 1;
          break;
        }
      }
    }
    if (end === -1) break;
    const candidate = output.slice(index, end);
    try {
      values.push(JSON.parse(candidate) as unknown);
      index = end;
    } catch {
      index += 1;
    }
  }
  if (values.length === 0) throw new Error("Expected valid JSON output.");
  return values;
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
  const report = parseJsonValues(input.output)
    .map(object)
    .find((value) => Array.isArray(value?.results));
  if (!report || !Array.isArray(report.results)) throw new Error("Semgrep JSON report has an unsupported shape.");
  return list(report.results).map((value) => {
    const item = object(value) ?? {};
    const extra = object(item.extra) ?? {};
    return finding("Semgrep", { ...item, severity: extra.severity, message: extra.message });
  });
}

/** Convert CodeQL SARIF findings into stable, repository-relative health findings. */
export function normalizeCodeQL(input: { output: string; root: string }): HealthFinding[] {
  const report = object(JSON.parse(input.output));
  if (!report || !Array.isArray(report.runs)) throw new Error("CodeQL SARIF report has an unsupported shape.");
  const findings: HealthFinding[] = [];
  for (const runValue of report.runs) {
    const run = object(runValue) ?? {};
    const tool = object(run.tool) ?? {};
    const driver = object(tool.driver) ?? {};
    const rules = new Map(
      list(driver.rules).flatMap((value) => {
        const rule = object(value);
        const id = rule?.id;
        return typeof id === "string" ? [[id, rule] as const] : [];
      }),
    );
    for (const resultValue of list(run.results)) {
      const result = object(resultValue) ?? {};
      const ruleId = typeof result.ruleId === "string" ? result.ruleId : "codeql";
      const rule = rules.get(ruleId) ?? {};
      const properties = object(rule.properties) ?? {};
      const location = object(list(result.locations)[0]) ?? {};
      const physical = object(location.physicalLocation) ?? {};
      const artifact = object(physical.artifactLocation) ?? {};
      const region = object(physical.region) ?? {};
      const uri = typeof artifact.uri === "string" ? artifact.uri : undefined;
      const resolvedUri = uri?.startsWith("file://") ? fileURLToPath(uri) : uri;
      const file = resolvedUri
        ? path.isAbsolute(resolvedUri)
          ? path.relative(input.root, resolvedUri)
          : decodeURIComponent(resolvedUri)
        : undefined;
      const message = object(result.message) ?? {};
      const text = typeof message.text === "string" ? message.text : ruleId;
      const level = typeof result.level === "string" ? result.level.toLowerCase() : "warning";
      const securitySeverity = Number(properties["security-severity"]);
      const severity: FindingSeverity =
        level === "error" || securitySeverity >= 7
          ? "error"
          : level === "note" || (Number.isFinite(securitySeverity) && securitySeverity < 4)
            ? "info"
            : "warning";
      const title = typeof properties.name === "string" ? properties.name : ruleId;
      findings.push(
        createFinding({
          provider: "CodeQL",
          category: "code-security",
          type: "code-security-issue",
          ruleId,
          title,
          severity,
          message: text,
          ...(file ? { file } : {}),
          ...(typeof region.startLine === "number" ? { line: region.startLine } : {}),
          ...(typeof properties.helpUri === "string"
            ? { documentationUrl: properties.helpUri }
            : typeof rule.helpUri === "string"
              ? { documentationUrl: rule.helpUri }
              : {}),
          metadata: {
            rule: ruleId,
            ...(typeof properties.precision === "string" ? { precision: properties.precision } : {}),
            ...(Number.isFinite(securitySeverity) ? { securitySeverity } : {}),
          },
        }),
      );
    }
  }
  return findings;
}

export function normalizeCheckov(input: { output: string }): HealthFinding[] {
  const reports = parseJsonValues(input.output).flatMap((value) => (Array.isArray(value) ? value : [value]));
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
  const values = parseJsonValues(input.output);
  const parsed = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;
  const items = Array.isArray(parsed) ? parsed : [];
  const findings: HealthFinding[] = [];
  for (const value of items) {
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
