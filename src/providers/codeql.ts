import type { ProviderDetection, RepositoryContext } from "../core/types.js";
import { executableOnPath } from "../runners/health/task-executor.js";

/** CodeQL CLI is distributed separately from JavaScript package managers. */
export async function detectCodeQL(context: RepositoryContext): Promise<ProviderDetection> {
  const supportedSource = (context.productionSourceFiles ?? context.sourceFiles).some((file) =>
    /\.[cm]?[jt]sx?$/i.test(file),
  );
  const binary = supportedSource ? await executableOnPath("codeql") : null;
  return {
    installed: binary !== null,
    configured: binary !== null,
    configFiles: [],
    evidence: binary ? [binary, "JavaScript/TypeScript source files"] : [],
    availableCapabilities: binary ? { codeSecurity: true } : {},
    activeCapabilities: binary ? { codeSecurity: true } : {},
  };
}
