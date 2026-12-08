import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyFixture, projectRoot } from "./helpers.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function runCli(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(projectRoot, "dist", "cli.js"), ...args], {
      cwd: root,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function fakePackageManager(root: string, name: string): Promise<string> {
  const binDir = path.join(root, "fake-bin");
  await mkdir(binDir, { recursive: true });
  const file = path.join(binDir, name);
  await writeFile(
    file,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
if (args[0] === "install" || args[0] === "add") {
  const pkgPath = path.join(process.cwd(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  pkg.devDependencies = pkg.devDependencies || {};
  for (const spec of args.slice(1)) {
    const idx = spec.lastIndexOf("@");
    const pkgName = idx > 0 ? spec.slice(0, idx) : spec;
    pkg.devDependencies[pkgName] = "1.0.0";
  }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\\n");
}
process.exit(0);
`,
  );
  await chmod(file, 0o755);
  return `${binDir}${path.delimiter}${process.env.PATH ?? ""}`;
}

describe("non-interactive setup and sync", () => {
  it("requires --yes to apply a saved plan without a TTY and succeeds with --yes", { timeout: 15_000 }, async () => {
    const root = await copyFixture("minimal-js");
    temporary.push(root);
    const planRes = await runCli(root, ["setup", "--plan", "--format", "json"]);
    expect(planRes.code).toBe(0);
    const planFile = path.join(root, "saved-plan.json");
    await writeFile(planFile, planRes.stdout);

    const noYes = await runCli(root, ["setup", "--apply-plan", planFile]);
    expect(noYes.code).toBe(2);
    expect(noYes.stderr).toContain("--yes");

    const pathEnv = await fakePackageManager(root, "npm");
    const withYes = await runCli(root, ["setup", "--apply-plan", planFile, "--yes"], { PATH: pathEnv });
    expect(withYes.code).toBe(0);
    expect(withYes.stdout).toContain("Repository health setup complete.");
    const config = JSON.parse(await readFile(path.join(root, "repnix.config.json"), "utf8")) as {
      schemaVersion: number;
    };
    expect(config.schemaVersion).toBe(1);
  });

  it("refuses non-interactive --apply-plan --yes when conflicts exist", { timeout: 15_000 }, async () => {
    const root = await copyFixture("minimal-js");
    temporary.push(root);
    const manifestPath = path.join(root, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { scripts: Record<string, string> };
    manifest.scripts.health = "custom-health";
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const planRes = await runCli(root, ["setup", "--plan", "--format", "json"]);
    const planFile = path.join(root, "saved-plan.json");
    await writeFile(planFile, planRes.stdout);

    const applied = await runCli(root, ["setup", "--apply-plan", planFile, "--yes"]);
    expect(applied.code).toBe(2);
    expect(applied.stderr).toContain("conflicts");
  });

  it("supports repnix sync --dry-run, conflict exit code 2, apply, and in-sync", { timeout: 15_000 }, async () => {
    const root = await copyFixture("minimal-js");
    temporary.push(root);

    const dryRun = await runCli(root, ["sync", "--dry-run", "--format", "json"]);
    expect(dryRun.code).toBe(0);
    expect(JSON.parse(dryRun.stdout)).toMatchObject({ status: "dry-run" });

    const manifestPath = path.join(root, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { scripts: Record<string, string> };
    manifest.scripts.health = "custom-health";
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const conflicted = await runCli(root, ["sync"]);
    expect(conflicted.code).toBe(2);
    expect(conflicted.stderr).toContain("Sync stopped because of conflicts");

    delete manifest.scripts.health;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const pathEnv = await fakePackageManager(root, "npm");
    const synced = await runCli(root, ["sync", "--format", "json"], { PATH: pathEnv });
    expect(synced.code).toBe(0);
    expect(JSON.parse(synced.stdout)).toMatchObject({ status: "synced" });

    const inSync = await runCli(root, ["sync", "--format", "json"]);
    expect(inSync.code).toBe(0);
    expect(JSON.parse(inSync.stdout)).toMatchObject({ status: "in-sync" });
  });
});
