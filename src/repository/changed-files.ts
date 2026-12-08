import { execFile as execFileCallback } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { RepositoryScope } from "../core/types.js";

const execFile = promisify(execFileCallback);

const ROOT_CONFIG_PATTERN =
  /^(?:package\.json|pnpm-workspace\.yaml|repnix\.config\.json|tsconfig(?:\.[^/]+)?\.json|biome\.jsonc?|\.eslintrc(?:\.[^/]+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(?:\.[^/]+)?|prettier\.config\.[cm]?[jt]s)$/;

function normalizeGitPath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

async function runGitLines(root: string, args: string[]): Promise<string[]> {
  const { stdout } = await execFile("git", ["-c", "core.quotepath=false", ...args], {
    cwd: root,
    timeout: 10_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(normalizeGitPath);
}

async function hasGitHead(root: string): Promise<boolean> {
  try {
    await execFile("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/** Detect uncommitted changes, or changes since `baseRef` plus working tree changes. */
export async function detectChangedFiles(root: string, baseRef?: string): Promise<string[]> {
  if (baseRef !== undefined && (baseRef.trim() === "" || baseRef.startsWith("-"))) {
    throw new Error(`Invalid base ref '${baseRef}' for --changed.`);
  }
  try {
    const { stdout } = await execFile("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: root,
      timeout: 5_000,
    });
    if (stdout.trim() !== "true") {
      throw new Error("not a git work tree");
    }
  } catch (error) {
    throw new Error("`--changed` requires a Git repository.", { cause: error });
  }

  const changed = new Set<string>();
  const addAll = (lines: string[]) => {
    for (const line of lines) changed.add(line);
  };

  if (baseRef) {
    try {
      addAll(
        await runGitLines(root, [
          "diff",
          "--relative",
          "--name-only",
          "--diff-filter=ACMRTUXB",
          `${baseRef}...HEAD`,
          "--",
        ]),
      );
    } catch {
      try {
        addAll(
          await runGitLines(root, [
            "diff",
            "--relative",
            "--name-only",
            "--diff-filter=ACMRTUXB",
            baseRef,
            "HEAD",
            "--",
          ]),
        );
      } catch (error) {
        throw new Error(`Invalid base ref '${baseRef}' for --changed.`, { cause: error });
      }
    }
    addAll(await runGitLines(root, ["diff", "--relative", "--name-only", "--diff-filter=ACMRTUXB", "--"]));
    addAll(await runGitLines(root, ["diff", "--relative", "--cached", "--name-only", "--diff-filter=ACMRTUXB", "--"]));
    addAll(await runGitLines(root, ["ls-files", "--others", "--exclude-standard"]));
  } else {
    if (await hasGitHead(root)) {
      addAll(await runGitLines(root, ["diff", "--relative", "--name-only", "--diff-filter=ACMRTUXB", "HEAD", "--"]));
    }
    addAll(await runGitLines(root, ["diff", "--relative", "--cached", "--name-only", "--diff-filter=ACMRTUXB", "--"]));
    addAll(await runGitLines(root, ["ls-files", "--others", "--exclude-standard"]));
  }

  return [...changed].sort((a, b) => a.localeCompare(b));
}

/** Determine which workspace scopes are affected by the given changed files. */
export function affectedWorkspaceScopes(
  changedFiles: readonly string[],
  scopes: readonly RepositoryScope[],
): Set<string> {
  if (changedFiles.some((file) => ROOT_CONFIG_PATTERN.test(path.posix.basename(file)) && !file.includes("/"))) {
    return new Set(scopes.map((scope) => scope.path));
  }
  const affected = new Set<string>(["."]);
  for (const scope of scopes) {
    if (scope.path === ".") continue;
    if (changedFiles.some((file) => file === scope.path || file.startsWith(`${scope.path}/`))) {
      affected.add(scope.path);
    }
  }
  return affected;
}
