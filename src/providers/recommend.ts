import type { ProviderRecommendation, RepositoryContext } from "../core/types.js";
import { safeTestScript } from "../repository/script-detection.js";
import type { RecommendHelpers } from "./sdk.js";
import { hasStorybook, hasUiStyles, hasWebApp } from "./ui-guardrails.js";

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

export function hasPublishedTypes(context: RepositoryContext): boolean {
  if (typeof context.packageJson.types === "string" || typeof context.packageJson.typings === "string") return true;
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    return Object.entries(value as Record<string, unknown>).some(([key, child]) => key === "types" || visit(child));
  };
  return visit(context.packageJson.exports);
}

function coveredOrOff(helpers?: RecommendHelpers): boolean {
  return helpers?.coverageStatus === "covered" || helpers?.coverageStatus === "off";
}

export function recommendKnip(context: RepositoryContext, helpers?: RecommendHelpers): ProviderRecommendation | null {
  const sourceCount = context.productionSourceFiles?.length ?? context.sourceFiles.length;
  if (coveredOrOff(helpers) || sourceCount === 0 || helpers?.detections.get("knip")?.installed) return null;
  return {
    recommended: true,
    priority: "baseline",
    actionable: true,
    reason: `${sourceCount} production JavaScript/TypeScript source file${sourceCount === 1 ? "" : "s"} were found, but nothing currently checks for unused files, exports, or dependencies. This helps remove stale code and keeps dependencies intentional.`,
  };
}

export function recommendJscpd(context: RepositoryContext, helpers?: RecommendHelpers): ProviderRecommendation | null {
  const sourceCount = context.productionSourceFiles?.length ?? context.sourceFiles.length;
  if (coveredOrOff(helpers) || sourceCount < 2 || helpers?.detections.get("jscpd")?.installed) return null;
  return {
    recommended: true,
    priority: "baseline",
    actionable: true,
    reason: `${sourceCount} production source files can accumulate copy-and-paste drift, and no duplication check is active. This helps you find repeated code before the copies start behaving differently.`,
  };
}

export function recommendOsv(context: RepositoryContext, helpers?: RecommendHelpers): ProviderRecommendation | null {
  const lockfiles = LOCKFILES.filter((file) => context.files.has(file));
  if (
    coveredOrOff(helpers) ||
    lockfiles.length === 0 ||
    helpers?.detections.get("osv-scanner")?.activeCapabilities.vulnerabilities
  )
    return null;
  return {
    recommended: true,
    priority: "baseline",
    actionable: false,
    reason: `${lockfiles.join(", ")} lists the dependencies in this project, but none are being checked for known vulnerabilities. OSV-Scanner uses a local advisory database, so its binary and database must be prepared before checks can run.`,
  };
}

export function recommendCodeQL(context: RepositoryContext, helpers?: RecommendHelpers): ProviderRecommendation | null {
  const sourceFiles = context.productionSourceFiles ?? context.sourceFiles;
  const sourceCount = sourceFiles.filter((file) => /\.[cm]?[jt]sx?$/i.test(file)).length;
  if (sourceCount === 0 || helpers?.detections.get("codeql")?.activeCapabilities.codeSecurity) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason: `${sourceCount} JavaScript/TypeScript source files were found. CodeQL can add semantic source-code security analysis; install its CLI and use the local database scan when you are ready to run it.`,
  };
}

export function recommendFastCheck(context: RepositoryContext): ProviderRecommendation | null {
  const sourceCount = context.productionSourceFiles?.length ?? context.sourceFiles.length;
  const hasTests = context.scopes.some((scope) =>
    Object.keys(scope.packageJson.scripts ?? {}).some((name) => /^(test|test:run|check:test)/.test(name)),
  );
  if (sourceCount === 0 || !hasTests) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This project has source code and a test command. fast-check can exercise invariants across generated inputs, but properties and their test cases need to be written for this project.",
  };
}

export function recommendJazzer(context: RepositoryContext): ProviderRecommendation | null {
  const eligibleScope = context.scopes.find(
    (scope) =>
      scope.roles.some((role) => ["cli", "library", "node-app", "tooling"].includes(role)) &&
      (scope.productionSourceFiles ?? scope.sourceFiles).some((file) => /\.[cm]?[jt]sx?$/i.test(file)),
  );
  if (!eligibleScope) return null;
  return {
    recommended: true,
    priority: "advanced",
    actionable: false,
    reason:
      "Jazzer.js can fuzz Node.js code that parses or validates untrusted input. Add a project-specific fuzz target and bounded regression command before running it through RepNix.",
  };
}

export function recommendApiExtractor(context: RepositoryContext): ProviderRecommendation | null {
  const hasPublishedTypesInScope = context.scopes.some(
    (scope) =>
      scope.roles.includes("library") &&
      scope.languages.includes("TypeScript") &&
      (typeof scope.packageJson.types === "string" ||
        typeof scope.packageJson.typings === "string" ||
        JSON.stringify(scope.packageJson.exports ?? "").includes('"types"')),
  );
  if (!hasPublishedTypesInScope) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This package publishes TypeScript declarations. API Extractor can generate a reviewable API report to catch unintended public API changes; configure its entry point and report policy first.",
  };
}

function eligibleForArchitectureCheck(context: RepositoryContext, helpers?: RecommendHelpers): boolean {
  const sourceCount = context.productionSourceFiles?.length ?? context.sourceFiles.length;
  return !coveredOrOff(helpers) && sourceCount >= 2;
}

export function recommendEslintBoundaries(
  context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (!eligibleForArchitectureCheck(context, helpers)) return null;
  if (helpers?.detections.get("eslint")?.activeCapabilities.linting !== true) return null;
  if (helpers?.detections.get("eslint-boundaries")?.activeCapabilities.architectureRules) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "ESLint is already active, so eslint-plugin-boundaries can add dependency rules without introducing another lint command. You will need to define which folders or module types may depend on each other.",
  };
}

export function recommendDependencyCruiser(
  context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (!eligibleForArchitectureCheck(context, helpers)) return null;
  if (helpers?.detections.get("eslint")?.activeCapabilities.linting === true) return null;
  if (helpers?.detections.get("dependency-cruiser")?.activeCapabilities.architectureRules) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: true,
    reason:
      "No ESLint architecture rules are active. dependency-cruiser can find dependency cycles and stop production code from importing test code, without changing your existing lint setup.",
  };
}

export function recommendSizeLimit(
  _context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (coveredOrOff(helpers) || helpers?.coverageStatus === "not-applicable") return null;
  if (helpers?.detections.get("size-limit")?.activeCapabilities.bundleBudget) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This frontend or publishable package ships JavaScript that can grow over time. Size Limit is useful after you choose a real build artifact and an explicit size budget; RepNix will not guess that budget for you.",
  };
}

export function recommendPublint(
  _context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (helpers?.coverageStatus === "off" || helpers?.coverageStatus === "not-applicable") return null;
  if (helpers?.detections.get("publint")?.activeCapabilities.packagePublishing) return null;
  return {
    recommended: true,
    priority: "baseline",
    actionable: true,
    reason:
      "This repository is publishable to npm, but nothing currently checks whether the package metadata, entry points, and published files agree. Publint checks the package consumers will actually install.",
  };
}

export function recommendAttw(context: RepositoryContext, helpers?: RecommendHelpers): ProviderRecommendation | null {
  if (helpers?.coverageStatus === "off" || helpers?.coverageStatus === "not-applicable") return null;
  if (!hasPublishedTypes(context) || helpers?.detections.get("attw")?.activeCapabilities.typesCompatibility)
    return null;
  const evidence =
    typeof context.packageJson.types === "string"
      ? `package.json#types points to ${context.packageJson.types}`
      : typeof context.packageJson.typings === "string"
        ? `package.json#typings points to ${context.packageJson.typings}`
        : "package.json exports contains a types condition";
  return {
    recommended: true,
    priority: "baseline",
    actionable: true,
    reason: `${evidence}, but TypeScript consumer resolution is not actively checked. Are The Types Wrong? tests the locally packed package in the ways Node and bundlers resolve TypeScript types.`,
  };
}

export function recommendJsxA11y(
  context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (helpers?.coverageStatus === "covered") return null;
  const hasJsx = context.scopes.some(
    (scope) =>
      scope.roles.includes("web-app") &&
      (scope.productionSourceFiles ?? scope.sourceFiles).some((file) => /\.[jt]sx$/.test(file)),
  );
  if (!hasJsx) return { recommended: false, priority: "baseline", actionable: false, reason: "No JSX UI was found." };
  const legacyJsonConfig = context.editableLegacyEslintConfig === true;
  return {
    recommended: true,
    priority: "baseline",
    actionable: legacyJsonConfig,
    reason: legacyJsonConfig
      ? "This UI repository uses JSX, but no active accessibility rules were detected. RepNix can safely add jsx-a11y’s recommended rules to the root legacy JSON ESLint configuration."
      : "This UI repository uses JSX, but no active accessibility rules were detected. Enable jsx-a11y’s recommended rules in the existing ESLint configuration.",
  };
}

export function recommendStylelint(context: RepositoryContext): ProviderRecommendation | null {
  if (!hasUiStyles(context)) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: true,
    reason:
      "CSS files are present, but no Stylelint rules are active. A standard CSS ruleset can catch invalid declarations and keep style conventions consistent; configure project-specific token rules separately.",
  };
}

export function recommendLhciAccessibility(
  _context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (!helpers?.detections.get("lhci")?.activeCapabilities.performance) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "Lighthouse CI already runs for this application. Add its accessibility category assertion to the existing configuration so the same audit also guards accessibility.",
  };
}

export function recommendStorybookA11y(
  context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (!hasStorybook(context) || helpers?.detections.get("lhci")?.activeCapabilities.performance) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This repository uses Storybook, so its rendered component stories can be checked with the Storybook accessibility addon and included in the component test workflow.",
  };
}

export function recommendAxePlaywright(
  context: RepositoryContext,
  helpers?: RecommendHelpers,
): ProviderRecommendation | null {
  if (!hasWebApp(context) || hasStorybook(context) || helpers?.detections.get("lhci")?.activeCapabilities.performance)
    return null;
  return {
    recommended: true,
    priority: "baseline",
    actionable: false,
    reason:
      "This web application has no rendered-page accessibility audit. axe-core with Playwright can scan representative routes after the UI renders; RepNix needs your chosen routes and test setup.",
  };
}

export function recommendVisualRegression(context: RepositoryContext): ProviderRecommendation | null {
  if (!hasWebApp(context)) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This web application has no screenshot regression check. Playwright can compare reviewed screenshots, but the project needs to choose representative pages, viewports, and approve its initial baselines.",
  };
}

export function recommendUserEvent(context: RepositoryContext): ProviderRecommendation | null {
  if (!hasWebApp(context)) return null;
  const hasComponentTests = ["vitest", "jest", "@testing-library/react", "@testing-library/dom"].some((name) =>
    context.installedPackages.has(name),
  );
  if (!hasComponentTests) return null;
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This UI has a component test setup but no dedicated keyboard and pointer interaction checks. Testing Library's user-event can exercise these flows within the existing tests.",
  };
}

export function recommendSyncpack(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "baseline",
    actionable: true,
    reason:
      "This repository contains multiple workspaces, but dependency versions and package metadata are not being checked for consistency.",
  };
}

export function recommendC8(context: RepositoryContext): ProviderRecommendation {
  const testScript = safeTestScript(context.scripts);
  return {
    recommended: true,
    priority: "baseline",
    actionable: testScript !== null,
    reason: testScript
      ? "Tests are present, but no coverage command is active. RepNix can safely add a report-only c8 command around the existing non-watch test script; coverage thresholds remain an explicit project policy."
      : "Tests are present, but RepNix could not find a safe non-watch test script to wrap with c8. Add a project-specific coverage command and threshold rather than treating raw line counts as a universal quality score.",
  };
}

export function recommendStryker(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "advanced",
    actionable: false,
    reason:
      "Mutation testing measures whether tests catch behavior changes. It requires a test-specific configuration and can be expensive, so it is an advanced recommendation.",
  };
}

export function recommendGitleaks(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "baseline",
    actionable: false,
    reason:
      "No secret scanner is active. Gitleaks can detect credentials before they reach the repository or CI artifacts.",
  };
}

export function recommendLicenseChecker(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "optional",
    actionable: true,
    reason:
      "Dependencies are present, but no license report is active. Add an allow/deny policy before making license violations fail CI.",
  };
}

export function recommendMarkdownlint(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "optional",
    actionable: true,
    reason: "Markdown documentation is present, but no documentation style check is active.",
  };
}

export function recommendLhci(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "This repository ships frontend or package output, but no runtime performance budget is active. Configure Lighthouse CI against a real URL or build.",
  };
}

export function recommendChangesets(context: RepositoryContext): ProviderRecommendation {
  const hasDefaultBranch = Boolean(context.gitDefaultBranch);
  return {
    recommended: true,
    priority: "optional",
    actionable: hasDefaultBranch,
    reason: hasDefaultBranch
      ? "This repository appears publishable or multi-package, but release metadata is not being checked. RepNix can create standard Changesets configuration using the Git remote’s default branch."
      : "This repository appears publishable or multi-package, but release metadata is not being checked. Changesets needs the Git remote’s default branch, which RepNix could not resolve safely.",
  };
}

export function recommendActionlint(): ProviderRecommendation {
  return {
    recommended: true,
    priority: "optional",
    actionable: false,
    reason:
      "GitHub Actions workflows are present, but their syntax and common automation mistakes are not being checked.",
  };
}
