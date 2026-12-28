# Task completion
- Run the suites that cover the change; see `suggested_commands`.
- End-to-end tests don't run on pull requests, only after a merge to `main`. For any change that could affect a login, run them locally first, or start `e2e-on-demand.yml` on the branch (needs write access).
- A bug fix needs a test that fails without it.
- A change to the JSON payloads updates the schema, the generated types and `docs/contracts/json-login-v1.md` together.
- A security-relevant change updates `docs/architecture/threat-model.md`.
- Anything a user of Unstyled would notice needs an entry under `## [Unreleased]` in `CHANGELOG.md`.
