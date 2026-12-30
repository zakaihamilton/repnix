import path from "node:path";
import { createFinding } from "../core/finding.js";
import { categoryModeFor } from "../config/repo-health-config.js";
import { redactSensitiveText } from "../core/redaction.js";
import type { HealthFinding, HealthResult, InstallPlan, RepositoryContext, RepositoryScope } from "../core/types.js";
import { runScriptCommand } from "../package-manager/package-manager.js";
import { fileChange, readOptional } from "../setup/file-plan.js";
import type { ProviderHookContext } from "./sdk.js";

const id = "ui-preview";
const name = "UI Preview design audit";
const category = "ui-design" as const;
const script = "ui-preview check --format json";
const scopePath = (scope: RepositoryScope, file: string) => (scope.path === "." ? file : `${scope.path}/${file}`);
const hasKit = (scope: RepositoryScope) =>
  Boolean(scope.packageJson.dependencies?.["ui-preview-kit"] || scope.packageJson.devDependencies?.["ui-preview-kit"]);
const supportsAudit = (scope: RepositoryScope) => {
  const version =
    scope.packageJson.dependencies?.["ui-preview-kit"] ?? scope.packageJson.devDependencies?.["ui-preview-kit"];
  if (!version) return false;
  if (/^(?:link:|file:|workspace:)/.test(version)) return true;
  const match = /^[~^]?(\d+)\.(\d+)/.exec(version);
  return Boolean(match && (Number(match[1]) > 0 || Number(match[2]) >= 2));
};
const hasRoute = (context: RepositoryContext, scope: RepositoryScope) =>
  [
    "src/app/ui-preview/page.tsx",
    "app/ui-preview/page.tsx",
    "src/app/ui-preview/page.jsx",
    "app/ui-preview/page.jsx",
  ].some((file) => context.files.has(scopePath(scope, file)));
const configured = (context: RepositoryContext, scope: RepositoryScope) =>
  hasKit(scope) &&
  context.files.has(scopePath(scope, "ui-preview.config.json")) &&
  scope.packageJson.scripts?.["health:ui"]?.trim() === script;

export async function detectUiPreview(context: RepositoryContext) {
  const scopes = context.scopes.filter((scope) => hasKit(scope));
  const active = scopes.filter((scope) => configured(context, scope));
  return {
    installed: scopes.length > 0,
    configured: active.length > 0,
    configFiles: active.map((scope) => scopePath(scope, "ui-preview.config.json")),
    evidence: active.map((scope) => `${scope.path}: health:ui and ui-preview.config.json`),
    availableCapabilities: scopes.length ? { runtimeUiDesign: true } : {},
    activeCapabilities: active.length ? { runtimeUiDesign: true } : {},
  };
}
export function recommendUiPreview(context: RepositoryContext) {
  if (context.scopes.some((scope) => configured(context, scope))) return null;
  const eligible = context.scopes.filter((scope) => hasRoute(context, scope) || hasKit(scope));
  if (!eligible.length) return null;
  return {
    recommended: true,
    priority: "optional" as const,
    actionable: !context.isMonorepo && eligible.some((scope) => supportsAudit(scope) && hasRoute(context, scope)),
    reason:
      "Configure UI Preview design checks for the preview route. Install ui-preview-kit 0.2 or newer and Playwright, then run ui-preview setup if the project needs manual configuration.",
  };
}
export async function planUiPreview(context: RepositoryContext) {
  const plan: InstallPlan = {
    schemaVersion: 1,
    packages: [],
    files: [],
    commands: [],
    warnings: [],
    conflicts: [],
  };
  if (
    context.isMonorepo ||
    !context.scopes.some((scope) => scope.path === "." && hasKit(scope) && hasRoute(context, scope))
  ) {
    plan.conflicts.push("Configure UI Preview in the application workspace using ui-preview setup.");
    return plan;
  }
  if (!context.scopes.some((scope) => scope.path === "." && supportsAudit(scope))) {
    plan.conflicts.push("Upgrade ui-preview-kit to 0.2 or newer before configuring the audit.");
    return plan;
  }
  const existing = context.scripts["health:ui"];
  if (existing && existing !== script) {
    plan.conflicts.push("Existing health:ui script was preserved.");
    return plan;
  }
  const config = await readOptional(path.join(context.root, "ui-preview.config.json"));
  if (config === null) {
    const content = JSON.stringify(
      {
        baseURL: "http://127.0.0.1:3000",
        screens: [{ name: "preview", path: "/ui-preview" }],
        viewports: [
          { name: "desktop", width: 1440, height: 900 },
          { name: "mobile", width: 390, height: 844 },
        ],
        checks: { overflow: "error", contrast: "warning" },
        design: {
          selectors: [
            "main",
            "section",
            "article",
            "header",
            "h1",
            "h2",
            "h3",
            "p",
            "button",
            "input",
            "select",
            "textarea",
          ],
        },
        rules: [],
      },
      null,
      2,
    ).concat("\n");
    const change = fileChange("ui-preview.config.json", null, content, "Add UI Preview audit configuration");
    if (change) plan.files.push(change);
    plan.warnings.push("Start the preview server on port 3000 or configure server.command before running the audit.");
    plan.warnings.push("Run ui-preview record --write and review ui-preview.baseline.json before running health:ui.");
  }
  if (!context.installedPackages.has("@playwright/test") && !context.installedPackages.has("playwright")) {
    plan.packages.push({
      name: "@playwright/test",
      dev: true,
      reason: "Run browser-based UI Preview checks",
    });
    plan.warnings.push("Install Playwright Chromium with the project's Playwright CLI before running health:ui.");
  }
  return plan;
}

interface PreviewFinding {
  ruleId: string;
  severity: "error" | "warning";
  selector: string;
  message: string;
  property?: string;
  expected?: string;
  actual?: string;
}
interface PreviewResult {
  screen: string;
  viewport: string;
  findings: PreviewFinding[];
  error?: string;
  screenshot?: string;
}
export function parseUiPreviewReport(output: string): PreviewResult[] {
  // Package managers may print a banner before the one-line JSON report.
  for (const line of output.split(/\r?\n/).reverse()) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const report = JSON.parse(line);
      if (report.schemaVersion !== 1 || !Array.isArray(report.results) || !report.results.length) continue;
      if (
        report.results.every(
          (r: PreviewResult) =>
            r &&
            typeof r.screen === "string" &&
            typeof r.viewport === "string" &&
            Array.isArray(r.findings) &&
            r.findings.every(
              (f) =>
                f &&
                typeof f.ruleId === "string" &&
                typeof f.selector === "string" &&
                typeof f.message === "string" &&
                ["error", "warning"].includes(f.severity),
            ),
        )
      ) {
        return report.results;
      }
    } catch {}
  }
  throw new Error("UI Preview did not return a valid version 1 JSON report.");
}

export async function runUiPreview({ context, runtime, config }: ProviderHookContext): Promise<HealthResult> {
  const started = performance.now();
  const findings: HealthFinding[] = [];
  const errors: string[] = [];
  if (!context.packageManager)
    return {
      provider: id,
      name,
      category,
      status: "error",
      findings,
      durationMs: 0,
      message: "No package manager detected.",
    };
  for (const scope of context.scopes.filter(
    (entry) => configured(context, entry) && categoryModeFor(config, category, entry.path) !== "off",
  )) {
    const command = runScriptCommand(context.packageManager, "health:ui");
    const result = await runtime.runCommand(command.command, command.args, {
      cwd: path.resolve(context.root, scope.path),
      env: {
        COREPACK_ENABLE_NETWORK: "0",
        npm_config_offline: "true",
        PNPM_CONFIG_OFFLINE: "true",
      },
    });
    if (result.spawnError || result.timedOut || ![0, 1].includes(result.exitCode ?? -1)) {
      let detail = result.spawnError || result.stderr;
      try {
        detail ||= JSON.parse(result.stdout).error;
      } catch {}
      errors.push(`${scope.path}: ${redactSensitiveText(detail || "UI Preview failed to start.")}`);
      continue;
    }
    try {
      const sections = parseUiPreviewReport(result.stdout);
      for (const section of sections) {
        if (section.error)
          errors.push(`${scope.path} ${section.screen}/${section.viewport}: ${redactSensitiveText(section.error)}`);
        for (const finding of section.findings) {
          const detail =
            `${section.screen}/${section.viewport} ${finding.selector}: ${finding.message}` +
            (finding.expected !== undefined
              ? ` Expected ${finding.expected}, got ${finding.actual ?? "unknown"}.`
              : "");
          findings.push(
            createFinding({
              provider: id,
              category,
              type: "ui-design",
              ruleId: finding.ruleId,
              severity: finding.severity,
              title: finding.ruleId,
              message: redactSensitiveText(detail),
              scope: scope.path,
              remediation:
                "Inspect the preview and its configured design rule, correct the unintended style, and rerun health:ui.",
              metadata: {
                fingerprint: JSON.stringify([
                  section.screen,
                  section.viewport,
                  finding.selector,
                  finding.property ?? "",
                  finding.ruleId,
                ]),
                screen: section.screen,
                viewport: section.viewport,
                selector: finding.selector,
                ...(finding.property ? { property: finding.property } : {}),
                ...(section.screenshot ? { screenshot: scopePath(scope, section.screenshot) } : {}),
              },
            }),
          );
        }
      }
      if (
        result.exitCode === 1 &&
        !sections.some((section) => section.error || section.findings.some((f) => f.severity === "error"))
      )
        errors.push(`${scope.path}: UI Preview exited with a failure without an error finding.`);
    } catch (error) {
      errors.push(`${scope.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    provider: id,
    name,
    category,
    findings,
    status: errors.length
      ? "error"
      : findings.some((f) => f.severity === "error")
        ? "fail"
        : findings.length
          ? "warn"
          : "pass",
    durationMs: Math.round(performance.now() - started),
    ...(errors.length ? { message: errors.join("\n") } : {}),
  };
}
