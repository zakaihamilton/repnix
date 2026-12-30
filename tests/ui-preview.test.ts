import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { detectRepository } from "../src/repository/detect-repository.js";
import { buildInstallPlan } from "../src/setup/install-plan.js";
import { detectUiPreview, parseUiPreviewReport, planUiPreview, runUiPreview } from "../src/providers/ui-preview.js";
import type { ProviderHookContext } from "../src/providers/sdk.js";

describe("UI Preview provider", () => {
  it("requires a configured script and normalizes browser findings", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-preview-"));
    try {
      await mkdir(path.join(root, "src/app/ui-preview"), { recursive: true });
      await writeFile(path.join(root, "src/app/ui-preview/page.tsx"), "export default function Page() { return null }");
      await writeFile(
        path.join(root, "package.json"),
        JSON.stringify({
          name: "preview-test",
          dependencies: { "ui-preview-kit": "^0.2.0" },
          scripts: { "health:ui": "ui-preview check --format json" },
        }),
      );
      let context = await detectRepository(root);
      expect((await detectUiPreview(context)).configured).toBe(false);
      expect((await planUiPreview(context)).files.map((f) => f.path)).toContain("ui-preview.config.json");
      await writeFile(path.join(root, "ui-preview.config.json"), "{}");
      context = await detectRepository(root);
      expect((await detectUiPreview(context)).configured).toBe(true);
      const report = {
        schemaVersion: 1,
        results: [
          {
            screen: "overview",
            viewport: "mobile",
            screenshot: ".ui-preview/artifacts/a.png",
            findings: [
              {
                ruleId: "style-mismatch",
                severity: "error",
                selector: ".card",
                property: "padding-top",
                message: "Padding differs",
                expected: "16px",
                actual: "8px",
              },
            ],
          },
        ],
      };
      const runCommand = vi.fn().mockResolvedValue({
        stdout: `banner\n${JSON.stringify(report)}\n`,
        stderr: "",
        exitCode: 1,
        durationMs: 10,
      });
      const result = await runUiPreview({
        context,
        config: {},
        runtime: { runCommand },
      } as unknown as ProviderHookContext);
      expect(result.status).toBe("fail");
      expect(result.findings[0]).toMatchObject({
        category: "ui-design",
        ruleId: "style-mismatch",
        severity: "error",
        metadata: {
          screen: "overview",
          viewport: "mobile",
          screenshot: ".ui-preview/artifacts/a.png",
        },
      });
      expect(runCommand).toHaveBeenCalledOnce();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("plans the config and script without editing agent instructions", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-preview-plan-"));
    try {
      await mkdir(path.join(root, "src/app/ui-preview"), { recursive: true });
      await writeFile(path.join(root, "src/app/ui-preview/page.tsx"), "export default function Page() { return null }");
      await writeFile(
        path.join(root, "package.json"),
        JSON.stringify({
          name: "preview-test",
          packageManager: "pnpm@10.33.0",
          dependencies: { "ui-preview-kit": "^0.2.0" },
        }),
      );
      const context = await detectRepository(root);
      const plan = await buildInstallPlan(context, ["ui-preview"], false);
      expect(plan.conflicts).toEqual([]);
      expect(plan.files.filter((file) => file.path === "package.json")).toHaveLength(1);
      expect(plan.files.find((file) => file.path === "package.json")?.after).toContain(
        "ui-preview check --format json",
      );
      expect(plan.files.map((file) => file.path)).toContain("ui-preview.config.json");
      expect(plan.files.some((file) => /AGENTS\.md/i.test(file.path))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("runs configured workspaces and respects disabled scopes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "repnix-preview-workspaces-"));
    try {
      await writeFile(
        path.join(root, "package.json"),
        JSON.stringify({
          name: "workspace",
          private: true,
          packageManager: "pnpm@10.33.0",
          workspaces: ["packages/*"],
        }),
      );
      for (const name of ["a", "b"]) {
        const dir = path.join(root, "packages", name);
        await mkdir(dir, { recursive: true });
        await writeFile(
          path.join(dir, "package.json"),
          JSON.stringify({
            name,
            dependencies: { "ui-preview-kit": "^0.2.0" },
            scripts: { "health:ui": "ui-preview check --format json" },
          }),
        );
        await writeFile(path.join(dir, "ui-preview.config.json"), "{}");
      }
      const context = await detectRepository(root);
      const runCommand = vi.fn().mockResolvedValue({
        stdout: JSON.stringify({ schemaVersion: 1, results: [{ screen: "home", viewport: "desktop", findings: [] }] }),
        stderr: "",
        exitCode: 0,
        durationMs: 1,
      });
      const result = await runUiPreview({
        context,
        config: { scopes: { "packages/b": { categories: { "ui-design": { mode: "off" } } } } },
        runtime: { runCommand },
      } as unknown as ProviderHookContext);
      expect(result.status).toBe("pass");
      expect(runCommand).toHaveBeenCalledOnce();
      expect(runCommand.mock.calls[0]?.[2].cwd).toBe(path.join(root, "packages/a"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("rejects malformed reports", () => {
    expect(() => parseUiPreviewReport('{"schemaVersion":1,"results":[]}')).toThrow();
    expect(() => parseUiPreviewReport("not JSON")).toThrow();
  });
});
