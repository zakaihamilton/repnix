import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { affectedWorkspaceScopes, detectChangedFiles } from "../src/repository/changed-files.js";
import type { RepositoryScope } from "../src/core/types.js";

const execFile = promisify(execFileCallback);
const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function git(cwd: string, args: string[]): Promise<void> {
  await execFile("git", args, { cwd });
}

describe("changed files detection", () => {
  it("detects uncommitted changes and branch changes against a baseRef", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-changed-"));
    temporary.push(root);
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.com"]);
    await git(root, ["config", "user.name", "RepNix Test"]);

    await writeFile(path.join(root, "a.ts"), "export const a = 1;\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "initial"]);

    expect(await detectChangedFiles(root)).toEqual([]);

    await git(root, ["checkout", "-b", "feature"]);
    await mkdir(path.join(root, "packages", "web"), { recursive: true });
    await writeFile(path.join(root, "packages", "web", "app.tsx"), "export const App = () => null;\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "add web app"]);

    // Working tree has no uncommitted changes relative to HEAD, but differs from main.
    expect(await detectChangedFiles(root)).toEqual([]);
    expect(await detectChangedFiles(root, "main")).toEqual(["packages/web/app.tsx"]);

    // Add an untracked file and verify both working-tree and baseRef modes see it.
    await writeFile(path.join(root, "untracked.md"), "# Note\n");
    expect(await detectChangedFiles(root)).toEqual(["untracked.md"]);
    expect(await detectChangedFiles(root, "main")).toEqual(["packages/web/app.tsx", "untracked.md"]);

    // Calling from a nested subdirectory returns paths relative to that subdirectory.
    expect(await detectChangedFiles(path.join(root, "packages", "web"), "main")).toEqual(["app.tsx"]);

    // Reject option-like baseRef values.
    await expect(detectChangedFiles(root, "--output=/tmp/pwn")).rejects.toThrow("Invalid base ref");
  });

  it("maps changed files to affected workspace scopes and falls back to all scopes on root config edits", () => {
    const scopes = [{ path: "." }, { path: "packages/a" }, { path: "packages/b" }] as unknown as RepositoryScope[];

    expect([...affectedWorkspaceScopes(["packages/a/src/index.ts"], scopes)]).toEqual([".", "packages/a"]);
    expect([...affectedWorkspaceScopes(["package.json"], scopes)]).toEqual([".", "packages/a", "packages/b"]);
  });
});
