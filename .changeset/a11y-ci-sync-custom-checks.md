---
"repnix": minor
---

Add six repository health workflow improvements:

- Recognize Biome's built-in `a11y` rules for the `accessibility` category and suppress redundant `jsx-a11y` recommendations when covered.
- Add CI-native `repnix check` output options (`--format github` with workflow annotations and `$GITHUB_STEP_SUMMARY`, `--format markdown`, `--only-new`, and `--output <file>`).
- Add `--prune-baseline` to remove resolved baseline entries without absorbing new findings, and use move-tolerant `jscpd` fingerprints.
- Add non-interactive `repnix sync` and `repnix setup --apply-plan <file> --yes` for automated multi-repo rollouts.
- Support declarative `customChecks` in `repnix.config.json` so repository-specific scripts participate in coverage, reporting, baselines, and exit codes.
- Add `repnix check --changed [baseRef]` to scope file-level checks and workspace scripts to changed files.
