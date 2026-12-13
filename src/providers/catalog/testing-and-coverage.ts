import type { RepositoryContext } from "../../core/types.js";
import { safeTestScript } from "../../repository/script-detection.js";
import { recommendC8, recommendFastCheck, recommendJazzer, recommendStryker } from "../recommend.js";
import type { ProviderModule } from "../sdk.js";

function packageManagerRun(context: RepositoryContext, script: string): string {
  if (!context.packageManager) return `run ${script}`;
  return context.packageManager === "yarn"
    ? `${context.packageManager} ${script}`
    : `${context.packageManager} run ${script}`;
}

/** Testing, coverage, and mutation testing providers. */
export const TESTING_AND_COVERAGE_PROVIDERS: ProviderModule[] = [
  {
    id: "jest",
    name: "Jest",
    category: "tests",
    packages: ["jest"],
    configPatterns: [/(^|\/)jest\.config\.[cm]?[jt]s(?:on)?$/],
    scriptPattern: /(^|\s|&&|\|)jest(?:\s|$)/,
    capabilities: { testing: true },
    zeroConfig: true,
    description: "Runs automated tests for your project.",
    documentationUrl: "https://jestjs.io/docs/getting-started",
  },
  {
    id: "vitest",
    name: "Vitest",
    category: "tests",
    packages: ["vitest"],
    configPatterns: [/(^|\/)vitest\.config\.[cm]?[jt]s$/],
    scriptPattern: /(^|\s|&&|\|)vitest(?:\s|$)/,
    capabilities: { testing: true },
    zeroConfig: true,
    description: "Runs automated tests for your project.",
    documentationUrl: "https://vitest.dev/guide/",
  },
  {
    id: "test-script",
    name: "Test script",
    category: "tests",
    packages: [],
    configPatterns: [],
    scriptPattern: /$^/,
    scriptNames: ["test", "test:run", "check:test"],
    capabilities: { testing: true },
    description: "Uses the project’s existing test command.",
  },
  {
    id: "c8",
    name: "c8",
    category: "coverage",
    packages: ["c8"],
    configPatterns: [/(^|\/)(?:\.c8rc(?:\.[^/]+)?|c8\.config\.[cm]?[jt]s)$/],
    scriptPattern: /(^|\s|&&|\|)c8(?:\s|$)/,
    scriptNames: ["health:coverage", "coverage", "test:coverage", "check:coverage"],
    scriptKind: "test",
    capabilities: { testCoverage: true },
    description: "Measures test coverage and can enforce coverage thresholds.",
    documentationUrl: "https://github.com/bcoe/c8",
    dependsOnCategory: "tests",
    recommendOrder: 110,
    recommend: recommendC8,
    setup: {
      packageName: "c8",
      scriptName: "health:coverage",
      scriptCommand: (context) =>
        `c8 --all --reporter=text ${packageManagerRun(context, safeTestScript(context.scripts) ?? "test")}`,
      checks: ["Test coverage reported for the repository's safe test command."],
    },
  },
  {
    id: "stryker",
    name: "Stryker",
    category: "coverage",
    packages: ["@stryker-mutator/core"],
    configPatterns: [/(^|\/)stryker\.config\.[cm]?[jt]s$/],
    scriptPattern: /(^|\s|&&|\|)stryker(?:\s|$)/,
    scriptNames: ["health:mutation", "mutation", "stryker"],
    capabilities: { mutationTesting: true },
    command: { binary: "stryker", args: ["run"] },
    requiresConfiguration: true,
    description: "Mutates code to measure whether tests catch behavioral changes.",
    documentationUrl: "https://stryker-mutator.io/docs/",
    recommendOrder: 120,
    recommend: recommendStryker,
  },
  {
    id: "fast-check",
    name: "fast-check",
    category: "property-testing",
    runnable: true,
    packages: ["fast-check"],
    configPatterns: [],
    scriptPattern: /(?:vitest|jest|mocha|node\s+--test)/,
    scriptNames: ["health:property-tests", "test:property", "property:test"],
    scriptKind: "test",
    capabilities: { propertyTesting: true },
    description: "Runs project-authored property tests with generated inputs.",
    documentationUrl: "https://fast-check.dev/docs/introduction/",
    nextStep: "Add fast-check properties to your tests and run them through a dedicated health:property-tests command.",
    recommendOrder: 125,
    recommend: recommendFastCheck,
  },
  {
    id: "jazzer-js",
    name: "Jazzer.js",
    category: "fuzzing",
    runnable: true,
    packages: ["@jazzer.js/core"],
    configPatterns: [/(^|\/)\.jazzerjsrc\.json$/],
    scriptPattern: /\bjazzer\b.*(?:--mode=regression|-runs=0)/,
    scriptNames: ["health:fuzz", "fuzz:regression"],
    scriptKind: "test",
    capabilities: { fuzzing: true },
    description: "Replays a bounded Jazzer.js regression corpus against project fuzz targets.",
    documentationUrl: "https://github.com/CodeIntelligenceTesting/jazzer.js/blob/main/docs/fuzz-targets.md",
    nextStep:
      "Write a fuzz target, save regression cases in a corpus, and configure a bounded regression-mode command.",
    recommendOrder: 126,
    recommend: recommendJazzer,
    detect: async (context) => {
      const scripts = Object.entries(context.scripts).filter(
        ([name, command]) =>
          ["health:fuzz", "fuzz:regression"].includes(name) &&
          /\bjazzer\b.*(?:--mode=regression|-runs=0)/.test(command),
      );
      const installed = context.installedPackages.has("@jazzer.js/core");
      const active = installed && scripts.length > 0;
      return {
        installed,
        configured: scripts.length > 0,
        configFiles: [...context.files].filter((file) => /(^|\/)\.jazzerjsrc\.json$/.test(file)),
        evidence: [...(installed ? ["@jazzer.js/core"] : []), ...scripts.map(([name]) => `script:${name}`)],
        availableCapabilities: installed ? { fuzzing: true } : {},
        activeCapabilities: active ? { fuzzing: true } : {},
      };
    },
  },
];
