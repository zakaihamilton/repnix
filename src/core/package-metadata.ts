import type { PackageJson } from "./types.js";

/** Whether a package manifest advertises TypeScript declarations to consumers. */
export function packageHasPublishedTypes(packageJson: PackageJson): boolean {
  if (typeof packageJson.types === "string" || typeof packageJson.typings === "string") return true;
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    return Object.entries(value as Record<string, unknown>).some(([key, child]) => key === "types" || visit(child));
  };
  return visit(packageJson.exports);
}
