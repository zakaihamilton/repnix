import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const packageVersion = `${packageJson.name}@${packageJson.version}`;
const changesetsOutput = process.env.CHANGESETS_OUTPUT;
const githubRepository = process.env.GITHUB_REPOSITORY;
const githubToken = process.env.GITHUB_TOKEN;
const isDirectExecution = process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

async function reportGitHubRelease() {
  if (!isDirectExecution || !changesetsOutput || !githubRepository || !githubToken) return;

  const tag = `v${packageJson.version}`;
  const response = await fetch(
    `https://api.github.com/repos/${githubRepository}/releases/tags/${encodeURIComponent(tag)}`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${githubToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    },
  );

  if (response.ok) return;
  if (response.status !== 404) {
    throw new Error(`Failed to check GitHub release ${tag}: HTTP ${response.status}`);
  }

  await appendFile(changesetsOutput, `${JSON.stringify({ type: "git-tag", tag, packageName: packageJson.name })}\n`);
}

function isPublishedVersion(stdout) {
  const output = stdout.trim();
  let parsed;

  try {
    parsed = JSON.parse(output);
  } catch (error) {
    if (output === packageJson.version) return true;
    throw error;
  }

  const versions = Array.isArray(parsed) ? parsed : [parsed];
  return versions.some(
    (version) =>
      version === packageJson.version ||
      (typeof version === "object" && version !== null && version.version === packageJson.version),
  );
}

let alreadyPublished = false;
try {
  const { stdout } = await execFileAsync("npm", ["view", packageVersion, "version", "--json"], {
    cwd: projectRoot,
    env: process.env,
  });
  alreadyPublished = isPublishedVersion(stdout);
} catch (error) {
  const output = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
  if (!/\b(?:E404|404|not found|is not in this registry)\b/i.test(output)) throw error;
}

if (alreadyPublished) {
  process.stdout.write(`${packageVersion} is already published.\n`);
} else {
  const { stdout, stderr } = await execFileAsync("npm", ["publish"], {
    cwd: projectRoot,
    env: process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

await reportGitHubRelease();
