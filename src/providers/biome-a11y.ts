import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { ProviderDetection, RepositoryContext } from "../core/types.js";
import { matchesScriptPattern } from "../repository/script-detection.js";

const ACTIVE_RULE_LEVELS = new Set(["error", "warn", "info"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExplicitA11yRule(a11y: unknown): boolean {
  if (!isRecord(a11y)) return false;
  return Object.entries(a11y).some(([key, value]) => {
    if (key === "recommended" || key === "preset") return false;
    if (typeof value === "string") return ACTIVE_RULE_LEVELS.has(value);
    if (isRecord(value) && typeof value.level === "string") return ACTIVE_RULE_LEVELS.has(value.level);
    return false;
  });
}

function biomeConfigEnablesA11y(raw: string): boolean {
  const errors: unknown[] = [];
  const parsed: unknown = parseJsonc(raw, errors as never);
  if (errors.length > 0 || !isRecord(parsed)) return false;
  const linter = isRecord(parsed.linter) ? parsed.linter : undefined;
  if (linter?.enabled === false) return false;
  const rules = linter && isRecord(linter.rules) ? linter.rules : undefined;
  const a11y = rules?.a11y;
  const rulesRecommended = rules?.recommended !== false && rules?.preset !== "none";
  const a11yRecommended = a11y !== "off" && (!isRecord(a11y) || (a11y.recommended !== false && a11y.preset !== "none"));
  return (rulesRecommended && a11yRecommended) || hasExplicitA11yRule(a11y);
}

/** Detect whether Biome is active in the repository with built-in accessibility rules enabled. */
export async function detectBiomeA11y(context: RepositoryContext): Promise<ProviderDetection> {
  const packageName = context.installedPackages.has("@biomejs/biome") ? "@biomejs/biome" : undefined;
  const configFiles = [...context.files].filter((file) => /(^|\/)biome\.jsonc?$/.test(file));
  const scriptEntries = Object.entries(context.scripts).filter(([, command]) =>
    matchesScriptPattern(command, /(^|\s|&&|\|)biome(?:\s|$)/),
  );
  const installed = Boolean(packageName);
  const installedAtRoot = packageName
    ? context.installedPackageOrigins.get(packageName)?.includes("package.json") === true
    : false;
  const configured = configFiles.length > 0 || scriptEntries.length > 0;
  const biomeActive = scriptEntries.length > 0 || (installedAtRoot && configFiles.length > 0);
  let a11yActive = false;
  if (biomeActive) {
    if (configFiles.length > 0) {
      const rootConfigs = configFiles.filter((file) => !file.includes("/"));
      const configsToCheck = rootConfigs.length > 0 ? rootConfigs : configFiles;
      for (const file of configsToCheck) {
        try {
          if (biomeConfigEnablesA11y(await readFile(path.join(context.root, file), "utf8"))) {
            a11yActive = true;
            break;
          }
        } catch {
          // Ignore unreadable config files; active status stays false unless another valid config enables a11y.
        }
      }
    } else {
      a11yActive = true;
    }
  }
  const evidence: string[] = [];
  if (packageName) evidence.push(`${packageName} ${context.installedPackages.get(packageName)}`);
  evidence.push(...configFiles);
  evidence.push(...scriptEntries.map(([name]) => `script:${name}`));
  return {
    installed,
    configured,
    configFiles,
    evidence,
    availableCapabilities: installed ? { accessibilityRules: true } : {},
    activeCapabilities: biomeActive && a11yActive ? { accessibilityRules: true } : {},
    ...(packageName ? { version: context.installedPackages.get(packageName)! } : {}),
  };
}
