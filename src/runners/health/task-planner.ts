import { existsSync } from "node:fs";
import path from "node:path";
import { categoryModeFor, type RepnixConfig } from "../../config/repo-health-config.js";
import type { HealthCategory } from "../../core/health-category.js";
import type { HealthResult } from "../../core/types.js";
import type { AuditModel } from "../../recommendations/recommendation-engine.js";
import type { DiagnosticLogger } from "../../cli/options.js";
import { BUILTIN_PROVIDERS } from "../../providers/registry.js";
import type { ProviderModule } from "../../providers/sdk.js";
import { affectedWorkspaceScopes } from "../../repository/changed-files.js";
import { basicCommands } from "./basic-commands.js";
import {
  runCustomCheck,
  runGenericProvider,
  runProviderModule,
  runRunnableCommand,
  type RunnableCommand,
} from "./task-executor.js";

export interface HealthTask {
  id: string;
  provider: string;
  name: string;
  category: HealthCategory;
  scope?: string;
  dependsOn?: string;
  run(completed: ReadonlyMap<string, HealthResult>): Promise<HealthResult>;
}

export interface TaskPlannerOptions {
  category?: HealthCategory;
  categories?: readonly HealthCategory[];
  changedFiles?: readonly string[];
  timeoutMs: number;
  logger: DiagnosticLogger;
}

const FILE_SCOPED_EXTENSIONS: Record<string, RegExp> = {
  biome: /\.(?:[cm]?[jt]sx?|jsonc?|css)$/i,
  "biome-format": /\.(?:[cm]?[jt]sx?|jsonc?|css)$/i,
  eslint: /\.[cm]?[jt]sx?$/i,
  oxlint: /\.[cm]?[jt]sx?$/i,
  prettier: /\.(?:[cm]?[jt]sx?|jsonc?|css|scss|less|md|mdx|ya?ml|html)$/i,
  oxfmt: /\.(?:[cm]?[jt]sx?|jsonc?|css|md|mdx|ya?ml|html)$/i,
  stylelint: /\.(?:css|pcss|postcss)$/i,
};

function matchingChangedFiles(provider: string, root: string, changedFiles: readonly string[]): string[] | undefined {
  const pattern = FILE_SCOPED_EXTENSIONS[provider];
  if (!pattern) return undefined;
  return changedFiles.filter((file) => pattern.test(file) && existsSync(path.join(root, file)));
}

function narrowRunnableCommand(
  command: RunnableCommand,
  root: string,
  changedFiles: readonly string[],
): RunnableCommand | null {
  const files = matchingChangedFiles(command.provider, root, changedFiles);
  if (files === undefined) return command;
  if (files.length === 0) return null;
  if (command.args.includes(".")) {
    return {
      ...command,
      args: [...command.args.filter((arg) => arg !== "."), ...files],
    };
  }
  return command;
}

export function categorySelected(
  category: HealthCategory,
  options: { category?: HealthCategory; categories?: readonly HealthCategory[] },
): boolean {
  if (options.categories !== undefined) return options.categories.includes(category);
  return options.category === undefined || options.category === category;
}

function enabledCategory(audit: AuditModel, config: RepnixConfig, category: HealthCategory, scope?: string): boolean {
  if (scope !== undefined) return categoryModeFor(config, category, scope) !== "off";
  return audit.coverage.find((entry) => entry.category === category)?.status !== "off";
}

function commandTask(command: RunnableCommand, audit: AuditModel, options: TaskPlannerOptions): HealthTask {
  return {
    id: command.provider,
    provider: command.provider,
    name: command.name,
    category: command.category,
    ...(command.scope ? { scope: command.scope } : {}),
    run: () => runRunnableCommand(command, audit.context, options.logger, command.normalize),
  };
}

function derivedProviderTask(
  provider: string,
  name: string,
  category: HealthCategory,
  lintTask: HealthTask | undefined,
): HealthTask {
  return {
    id: provider,
    provider,
    name,
    category,
    ...(lintTask ? { dependsOn: lintTask.id } : {}),
    async run(completed) {
      const lint = lintTask ? completed.get(lintTask.id) : undefined;
      return {
        provider,
        name,
        category,
        status: lint && ["pass", "warn", "error", "fail"].includes(lint.status) ? lint.status : "skipped",
        findings: [],
        durationMs: 0,
        ...(lint && lint.status !== "pass"
          ? {
              message:
                provider === "lhci-accessibility"
                  ? "Lighthouse accessibility assertions ran with the performance check; see the performance result."
                  : category === "architecture"
                    ? "Architecture rules ran through the existing lint command; see the lint result."
                    : "Accessibility rules ran through the existing lint command; see the lint result.",
            }
          : {}),
      };
    },
  };
}

function hasActiveCapabilities(audit: AuditModel, providerId: string): boolean {
  return Object.keys(audit.detections.get(providerId)?.activeCapabilities ?? {}).length > 0;
}

function scheduleProvider(
  descriptor: ProviderModule,
  audit: AuditModel,
  config: RepnixConfig,
  options: TaskPlannerOptions,
  tasks: HealthTask[],
  add: (task: HealthTask) => void,
): void {
  if (
    !categorySelected(descriptor.category, options) ||
    !enabledCategory(audit, config, descriptor.category) ||
    !hasActiveCapabilities(audit, descriptor.id)
  )
    return;
  const derivedCategory = descriptor.deriveFromCategory;
  const parent = derivedCategory
    ? tasks.find(
        (task) =>
          task.category === derivedCategory &&
          (descriptor.deriveFromProvider === undefined || task.provider === descriptor.deriveFromProvider),
      )
    : undefined;
  if (derivedCategory && parent) {
    add(derivedProviderTask(descriptor.id, descriptor.name, descriptor.category, parent));
    return;
  }
  const dependsOn = descriptor.dependsOnCategory
    ? tasks.find((task) => task.category === descriptor.dependsOnCategory && task.scope === undefined)?.id
    : undefined;
  if (descriptor.run) {
    add({
      id: descriptor.id,
      provider: descriptor.id,
      name: descriptor.name,
      category: descriptor.category,
      ...(dependsOn ? { dependsOn } : {}),
      run: () => runProviderModule(audit.context, descriptor, options.logger, options.timeoutMs, config),
    });
    return;
  }
  if (descriptor.command) {
    let argsOverride: string[] | undefined;
    if (options.changedFiles !== undefined && descriptor.id === "stylelint") {
      const files = matchingChangedFiles(descriptor.id, audit.context.root, options.changedFiles);
      if (files && files.length === 0) return;
      if (files) argsOverride = ["--formatter", "json", ...files];
    }
    add({
      id: descriptor.id,
      provider: descriptor.id,
      name: descriptor.name,
      category: descriptor.category,
      ...(dependsOn ? { dependsOn } : {}),
      run: () => runGenericProvider(audit.context, descriptor, options.logger, options.timeoutMs, argsOverride),
    });
    return;
  }
  if (derivedCategory) add(derivedProviderTask(descriptor.id, descriptor.name, descriptor.category, parent));
}

export async function planHealthTasks(
  audit: AuditModel,
  config: RepnixConfig,
  options: TaskPlannerOptions,
): Promise<HealthTask[]> {
  const { context, detections } = audit;
  const tasks: HealthTask[] = [];
  const scheduled = new Set<string>();
  const add = (task: HealthTask) => {
    if (scheduled.has(task.provider)) return;
    scheduled.add(task.provider);
    tasks.push(task);
  };
  const providers = audit.registry?.providers ?? BUILTIN_PROVIDERS;
  const affectedScopes =
    options.changedFiles !== undefined ? affectedWorkspaceScopes(options.changedFiles, context.scopes) : undefined;
  for (const command of await basicCommands(context, detections, options.timeoutMs, providers)) {
    if (
      !categorySelected(command.category, options) ||
      !enabledCategory(audit, config, command.category, command.scope ?? ".")
    ) {
      continue;
    }
    if (affectedScopes && command.scope && command.scope !== "." && !affectedScopes.has(command.scope)) {
      continue;
    }
    const narrowed =
      options.changedFiles !== undefined ? narrowRunnableCommand(command, context.root, options.changedFiles) : command;
    if (narrowed) add(commandTask(narrowed, audit, options));
  }
  for (const descriptor of providers) {
    scheduleProvider(descriptor, audit, config, options, tasks, add);
  }
  for (const check of config.customChecks ?? []) {
    if (
      !categorySelected(check.category, options) ||
      !enabledCategory(audit, config, check.category, check.scope ?? ".")
    )
      continue;
    if (affectedScopes && check.scope && check.scope !== "." && !affectedScopes.has(check.scope)) continue;
    add({
      id: `custom:${check.id}`,
      provider: `custom:${check.id}`,
      name: check.name,
      category: check.category,
      ...(check.scope ? { scope: check.scope } : {}),
      run: () => runCustomCheck(check, audit.context, options.logger, options.timeoutMs),
    });
  }
  return tasks;
}
