# Health categories

RepNix separates repository health into categories so each capability has a clear home. The category name is also the value you can pass to `repnix check <category>`.

| Category                                        | What it protects                                                               | Typical tools                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `types` — Type safety                           | Catches mismatched values before runtime.                                      | TypeScript                                              |
| `lint` — Linting                                | Finds suspicious or inconsistent code patterns.                                | ESLint, Oxlint, Biome                                   |
| `format` — Formatting                           | Keeps code style consistent.                                                   | Prettier, Oxfmt, Biome                                  |
| `tests` — Tests                                 | Protects existing behavior from regressions.                                   | Jest, Vitest, safe test scripts                         |
| `coverage` — Test coverage                      | Measures test reach and optional coverage thresholds.                          | c8, Stryker                                             |
| `dead-code` — Dead code                         | Finds unused files, exports, and dependencies.                                 | Knip                                                    |
| `duplication` — Duplication                     | Finds repeated code that can drift apart.                                      | jscpd                                                   |
| `security` — Dependency security                | Finds known vulnerabilities in third-party dependencies.                       | OSV-Scanner                                             |
| `code-security` — Source code security          | Finds security vulnerabilities in application source code.                     | CodeQL                                                  |
| `property-testing` — Property-based testing     | Checks invariants across generated input values.                               | fast-check                                              |
| `fuzzing` — Fuzz testing                        | Searches for crashes with generated inputs and regression corpora.             | Jazzer.js                                               |
| `api-compatibility` — Public API compatibility  | Tracks changes to a published TypeScript API.                                  | API Extractor                                           |
| `architecture` — Architecture boundaries        | Protects allowed relationships between modules.                                | dependency-cruiser, `eslint-plugin-boundaries`          |
| `bundle` — Bundle regression                    | Protects shipped JavaScript size.                                              | Size Limit                                              |
| `accessibility` — Accessibility                 | Checks whether user interfaces can be used by people with different abilities. | Biome `a11y`, `eslint-plugin-jsx-a11y`                  |
| `runtime-accessibility` — Runtime accessibility | Audits rendered pages and components for accessibility issues.                 | axe-core with Playwright, Storybook a11y, Lighthouse CI |
| `visual-regression` — Visual regression         | Compares reviewed UI screenshots to catch unintended visual changes.           | Playwright Test                                         |
| `interactions` — UI interaction tests           | Runs tests that exercise UI behavior through keyboard and pointer input.       | `@testing-library/user-event`                           |
| `styles` — CSS quality                          | Checks CSS syntax and configured style conventions.                            | Stylelint                                               |
| `monorepo` — Monorepo consistency               | Checks whether packages in a monorepo follow shared rules.                     | syncpack, workspace scripts                             |
| `secrets` — Secret scanning                     | Finds credentials and sensitive values committed to the repository.            | Gitleaks                                                |
| `licenses` — License policy                     | Checks dependency licenses against an allow/deny policy.                       | license-checker                                         |
| `documentation` — Documentation                 | Checks Markdown structure and style.                                           | markdownlint                                            |
| `performance` — Performance budgets             | Protects configured web or build performance budgets.                          | Lighthouse CI, Size Limit                               |
| `release` — Release readiness                   | Checks release metadata and package change intent.                             | Changesets                                              |
| `ci` — CI workflow health                       | Checks workflow syntax and security issues in CI configuration.                | actionlint, zizmor                                      |
| `package-health` — Package publishing           | Checks what npm consumers receive.                                             | Publint, Are The Types Wrong?                           |

## Existing project checks

RepNix detects and runs the safe commands your repository already uses for:

- Type safety — TypeScript.
- Linting — ESLint, Oxlint, or Biome.
- Formatting — Prettier, Oxfmt, or Biome.
- Tests — Jest, Vitest, or a safe existing test script.
- Test coverage — c8 or Stryker when a coverage or mutation command is configured.
- Accessibility — active Biome `a11y` rules or `eslint-plugin-jsx-a11y` rules in an ESLint configuration.
- Runtime accessibility — active axe-core Playwright tests, Storybook accessibility tests, or a Lighthouse CI accessibility assertion.
- Visual regression — active Playwright screenshot assertions run through a dedicated visual test script.
- UI interaction tests — active Testing Library `user-event` tests run through a dedicated interaction test script.
- CSS quality — Stylelint with a configuration and active CSS check.
- Monorepo consistency — syncpack or safe workspace scripts.
- Secret scanning — Gitleaks when its binary or repository script is available.
- Source code security — CodeQL when its CLI is available.
- Property-based testing — fast-check through a dedicated safe test script.
- Fuzz testing — Jazzer.js through a bounded regression-mode script.
- Public API compatibility — API Extractor through a configured API report script.
- License policy — license-checker with an optional allow/deny policy.
- Documentation — markdownlint for Markdown files.
- Performance — Lighthouse CI or existing performance scripts with an explicit configuration.
- Release readiness — Changesets and its configuration.
- CI workflow health — actionlint for GitHub Actions workflows.

## Specialist checks

When the repository needs additional coverage, RepNix can recommend and orchestrate:

- **Dead code:** Knip for unused files, exports, and dependencies.
- **Duplication:** jscpd for copy/paste drift.
- **Dependency security:** OSV-Scanner using its offline vulnerability database.
- **Source code security:** CodeQL using its CLI and bundled default queries, or Semgrep with a repository-owned `.semgrep.yml` rules file.
- **Infrastructure security:** Checkov for supported IaC and Trivy for local configuration misconfigurations.
- **CI security:** zizmor for GitHub Actions workflows, alongside actionlint's syntax checks.
- **Architecture:** dependency-cruiser or active `eslint-plugin-boundaries` rules.
- **Bundle size:** Size Limit when an explicit budget already exists.
- **Accessibility:** eslint-plugin-jsx-a11y through an existing ESLint setup.
- **Runtime accessibility:** axe-core with Playwright, Storybook's accessibility addon, or an accessibility assertion in an existing Lighthouse CI audit. Route selection and component test setup remain project decisions.
- **Visual regression:** Playwright Test screenshot comparisons. A project must add assertions and review screenshot baselines before RepNix can run the check.
- **CSS quality:** Stylelint with a standard starter configuration. Project-specific design token rules require an explicit token policy.
- **Workspace consistency:** syncpack for dependency and package metadata drift.
- **Coverage:** c8 for threshold checks and Stryker for mutation testing.
- **Property-based testing:** fast-check inside project-authored tests, reported when a dedicated test script is configured.
- **Fuzz testing:** Jazzer.js with a project-authored target and a bounded regression-mode script.
- **Secret scanning:** Gitleaks, using a local binary or CI-provided binary.
- **License policy:** license-checker with explicit allowed or denied licenses.
- **Filesystem scanning and SBOM:** Trivy can also scan local source trees for vulnerabilities, secrets, licenses, and misconfigurations and generate SBOMs; RepNix currently runs its misconfiguration scanner to keep this separate from OSV-Scanner and Gitleaks.
- **Documentation:** markdownlint for Markdown files.
- **Performance:** Lighthouse CI when a URL/build configuration and budgets exist.
- **Release readiness:** Changesets when the repository uses changesets.
- **CI workflow health:** actionlint for GitHub Actions workflow files.

## Package publishing

Publishable npm packages can also use:

- **Publint** for exports, entry points, module formats, package metadata, and published files.
- **Are The Types Wrong?** for TypeScript consumer compatibility across Node and bundler resolution modes.
- **API Extractor** for a reviewable API report that catches unintended public declaration changes.

Package-health checks analyze a local packed artifact with lifecycle scripts disabled. They do not implicitly run a repository `prepack` script or fetch registry data. If the package normally builds during `prepack`, run that build explicitly before `repnix check package-health` so the packed artifact matches the one you intend to publish.

## Reading the report

- A **category** is the kind of protection being measured, such as tests or dependency security.
- A **provider** is the tool that performs the check, such as Vitest, Knip, or OSV-Scanner.
- **Covered** means an active provider contributes the capability. **Partly covered** means some related capabilities are active but a gap remains. **Missing** means no active provider was found.
- A **finding** is an issue reported by a check. A **check error** means the tool could not finish, usually because setup or configuration needs attention.
- `repnix audit` is for deciding what to add. `repnix check` is for a quick result, and `repnix check --details` explains what to do about findings.

If `repnix check` says that no applicable health checks ran, RepNix did not find an active provider for that category. That is not the same as being covered; run `repnix audit` to see whether a provider is missing, disabled, or not relevant to the repository.

`@testing-library/user-event` simulates keyboard and pointer input inside component tests. RepNix reports it under `interactions` when a dedicated interaction script runs tests that use the library; the full test suite remains in `tests`.

## UI design

Applications using `ui-preview-kit` can configure `ui-preview.config.json` and the
`health:ui` script `ui-preview check --format json`. RepNix then runs the browser
audit in the `ui-design` category. It reports configured style mismatches, overflow
and contrast findings with screen, viewport and screenshot context. Configured
design baselines also detect changes to spacing, typography and colors. Run
`ui-preview record --write` once and review the resulting baseline before checking.

Run `repnix check ui-design --details` for details or
`repnix check ui-design --format markdown --output .repnix/ui-design.md` for a
shareable report. Install Playwright and Chromium in the application first and
configure a local preview server. Setup can scaffold a root application that already
uses the kit. Configure workspace applications individually in a monorepo.
Screenshot comparisons remain available through the separate visual-regression
provider after references have been reviewed.
