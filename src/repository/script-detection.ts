const UNSAFE_CHECK_COMMAND = /--fix(?:\s|$)|--write(?:\s|$)|--update-snapshots(?:\s|$)|\bwatch\b|--watch/;
const TEST_PLACEHOLDER = /no test specified/i;
const TEST_SIGNAL =
  /(?:^|[\s;&|])(?:node\s+(?:--test|--test-reporter)(?:\s|$)|bun\s+test(?:\s|$)|deno\s+test(?:\s|$)|mocha(?:\s|$)|ava(?:\s|$)|tap(?:\s|$)|tape(?:\s|$)|uvu(?:\s|$)|playwright\s+test(?:\s|$)|cypress\s+run(?:\s|$)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test(?:[:_-][\w.-]+)?|["']?\/\^test))/;
const NON_TEST_QUALITY_SIGNAL =
  /(?:^|[\s;&|])(?:prettier|eslint|oxlint|biome|tsc|stylelint)(?:\s|$)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:format|prettier|lint|typecheck|styles)(?::[\w.-]+)?(?:\s|$)/;
const MUTATING_SCRIPT_SIGNAL =
  /(?:^|[;&|]|\s)(?:rm|mv|cp|mkdir|touch|chmod|chown|git|curl|wget)(?:\s|$)|(?:npm|pnpm|yarn|bun)\s+(?:install|ci|add|remove|uninstall|update|publish|exec\s+--\s+(?:npm|pnpm|yarn|bun))(?:\s|$)|\b(?:prepack|prepare|postinstall|deploy)\b/i;
const QUALITY_SCRIPT_SIGNAL =
  /(?:^|[\s;&|])(?:tsc|eslint|oxlint|biome|prettier|oxfmt|stylelint|knip|jscpd|depcruise|dependency-cruiser|publint|attw|api-extractor|size-limit|syncpack|markdownlint(?:-cli2)?|license-checker|actionlint|lhci|changeset|stryker|gitleaks|c8)(?:\s|$)|release-check\.mjs|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|check|format|prettier|lint|typecheck|type-check|test|size|bundle|coverage|licenses|docs|documentation|release|performance|styles|health)(?::[\w.-]+)?(?:\s|$)/i;

/** Returns command variants with package-manager wrappers removed. */
export function scriptCommandVariants(command: string): string[] {
  const variants = new Set([command]);
  for (const part of command.split(/&&|\|\||[;|]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    variants.add(trimmed);
    variants.add(trimmed.replace(/^(?:corepack\s+)?(?:npm|pnpm|yarn|bun)\s+(?:run|exec|x)(?:\s+--)?\s+/, ""));
    variants.add(trimmed.replace(/^(?:corepack\s+)?(?:npm|pnpm|yarn|bun)\s+/, ""));
  }
  return [...variants];
}

export function matchesScriptPattern(command: string, pattern: RegExp): boolean {
  return scriptCommandVariants(command).some((variant) => {
    pattern.lastIndex = 0;
    return pattern.test(variant);
  });
}

export function isNonMutatingTestCommand(command: string): boolean {
  if (UNSAFE_CHECK_COMMAND.test(command) || TEST_PLACEHOLDER.test(command) || MUTATING_SCRIPT_SIGNAL.test(command))
    return false;
  if (TEST_SIGNAL.test(command)) return true;
  if (NON_TEST_QUALITY_SIGNAL.test(command)) return false;
  return true;
}

const WATCH_MODE_VITEST = /^\s*(?:(?:pnpm|npm|yarn|bun)\s+(?:exec|run)\s+|npx\s+)?vitest\s*$/;

/** Returns the first conventional test script that setup can safely wrap in another check. */
export function safeTestScript(scripts: Record<string, string>): string | null {
  const nonWatchFallback = ["test:run", "check:test"].find(
    (name) => scripts[name] && isNonMutatingTestCommand(scripts[name]),
  );
  for (const name of ["test", "test:run", "check:test"]) {
    const command = scripts[name];
    if (!command || !isNonMutatingTestCommand(command)) continue;
    if (name === "test" && WATCH_MODE_VITEST.test(command) && nonWatchFallback) {
      return nonWatchFallback;
    }
    return name;
  }
  return null;
}

export function isNonMutatingQualityCommand(command: string): boolean {
  if (UNSAFE_CHECK_COMMAND.test(command) || MUTATING_SCRIPT_SIGNAL.test(command)) return false;
  return QUALITY_SCRIPT_SIGNAL.test(command);
}
