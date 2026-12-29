# Contributing to Unstyled

Contributions are welcome: bug reports, documentation fixes, tests and code.
This page covers how to propose a change, what a pull request needs, and the
rules for using AI tools.

**Found a security problem?** Don't open an issue or a pull request. Follow the
[security policy](SECURITY.md).

Everyone taking part is expected to follow the
[code of conduct](CODE_OF_CONDUCT.md). It says how to report a problem.

## Before you start

- **Bugs:** open an issue with your Keycloak version, your Unstyled version,
  the steps to reproduce it, and what you expected. Remove tokens, cookies and
  personal data from logs and payloads.
- **Small fixes**, such as a typo or an obvious bug: go straight to a pull
  request.
- **Anything larger**, such as a feature, a new setting or a change to the JSON
  contract: open an issue first, so we can agree on the approach before you
  spend time on it.

Unstyled covers only its own handling of Keycloak's login responses. Keycloak's
behaviour, and your edge's duties such as TLS, rate limiting and CORS, are
[out of scope](docs/architecture/threat-model.md#not-covered-here).

## Using AI tools

You're welcome to use AI tools and coding agents to help with your work. A
person is responsible for every contribution, however it was written, and that
person is you.

Before you open a pull request, or mark a draft ready for review, you must have:

- **reviewed the whole contribution yourself**: code, tests, documentation and
  the pull request's description;
- **understood all of it**, well enough to explain what it does and why, and to
  answer questions about it yourself;
- **checked that it works**, by running the tests that cover it, or by trying
  it yourself if it has none.

**Agent-only pull requests aren't welcome.** If you haven't reviewed
and understood your pull request yourself, I'll close it. If an agent opens one
on your behalf, keep it a draft until you've done all of the above.

The same goes for issues and security reports: confirm the problem yourself
before you report it.

## Set up

A documentation fix needs only Node.js, to check the links. For code, you need:

- **Node.js** 22 (22.12 or later), 24, or 26 and later.
- **JDK 21** for the Keycloak provider. Gradle comes with the wrapper
  (`keycloak/gradlew`).
- **Docker with Compose** for the contributor stack and the end-to-end suite.
  The React example's tests need Compose 2.24.4 or later.

Fork the repository, clone your fork, create a branch from `main`, and run
`npm install` at the root. To see a login running, start the
[contributor stack](docs/development/testing.md#run-the-contributor-stack).

## Repository layout

```text
.
├── packages/client/                        # the TypeScript client helper for login pages, published to npm
├── packages/contract/                      # the JSON contract's schema and generated types (not published)
├── examples/react-login/                   # a small React and Vite login page on the client helper (npm workspace)
├── e2e/                                    # e2e suite: Playwright, fixtures, realm imports, the nginx edge config, payload checks
├── keycloak/Dockerfile                     # Keycloak with the provider built in, for Compose (not published)
├── keycloak/providers/login-json/          # Keycloak SPI source: JSON login contract + unstyled theme, compat folders
├── keycloak/providers/unstyled-keycloak-*/ # one provider module (and artifact) per supported Keycloak minor
├── .env                                    # KEYCLOAK_VERSION: the Keycloak the Compose stack runs
├── .github/                                # CI, release and weekly workflows, and the scripts they run
├── docs/                                   # integrator guide, threat model, contract, contributor docs (development/)
├── compose/                                # development and E2E stack configuration
│   ├── docker-compose.yml                  # base: Keycloak, PostgreSQL, and the nginx edge
│   ├── docker-compose.override.yml         # local ports, Mailpit, and the demo app
│   ├── docker-compose.e2e.yml              # test fixtures and Keycloak extensions
│   ├── docker-compose.react-login.yml      # use Fieldwork as the login UI
│   ├── docker-compose.side-by-side.yml     # the e2e suite on several Keycloak releases at once
│   └── ...                                 # dev server and specialized test overlays
├── docker-compose.production.yml           # production-shaped example (docs/production.md)
└── production.env.example                  # the values docker-compose.production.yml reads
```

- The TypeScript side uses npm workspaces from the repo root.
- The JVM side is a Gradle multi-project build under `keycloak/`.

## Make your change

- **Languages:** Java for the provider, and TypeScript or JavaScript for
  everything else. The CI and release scripts in `.github/scripts/` are shell.
- **Tests:** add or update tests for any change in behaviour. A bug fix needs a
  test that fails without it.
- **Documentation:** update it in the same pull request. Describe how things
  work now; what changed belongs in the [changelog](CHANGELOG.md).
- **Changelog:** add an entry under `## [Unreleased]` for anything a user of
  Unstyled would notice.

Some changes need more than one file updated:

| If you change | Also follow |
| --- | --- |
| The provider | [How it is built](docs/development/provider.md#how-it-is-built) for each Keycloak minor |
| An environment variable, realm attribute or default | [Changing configuration](docs/development/provider.md#changing-configuration) |
| The JSON payloads | [Changing the JSON login contract](docs/development/provider.md#changing-the-json-login-contract) |
| A supported Keycloak version | [Keycloak upgrade checklist](docs/keycloak-upgrade-checklist.md) |

## Test it

Run the suites that cover what you changed, from the repository root:

| If you change | Run |
| --- | --- |
| Markdown | `npm run check:markdown-links --workspace @sofired/unstyled-e2e` |
| The provider | `(cd keycloak && ./gradlew build)`, then the [end-to-end tests](docs/development/testing.md#end-to-end-tests) |
| `packages/` or `examples/` | `npm run typecheck`, `npm test` and `npm run build` |
| The contract's schema | [regenerate the types](docs/development/testing.md#generated-types), then the same three commands |
| `.github/scripts/` | the script's own test, `.github/scripts/<name>.test.sh`, where it has one |
| `docker-compose.production.yml` or `production.env.example` | `.github/scripts/check-production-compose.sh` |
| `e2e/` or `compose/` | the [unit tests](docs/development/testing.md#unit-tests), then the [end-to-end tests](docs/development/testing.md#end-to-end-tests) |

End-to-end tests **don't run on pull requests**; they run after each merge to
`main`. If your change could affect a login, run them locally first and say so
in the pull request.

## Open a pull request

- Keep it to one change. Smaller pull requests get reviewed sooner.
- Write the title as a plain sentence that says what the change does, such as
  "Send pageId on every otp page". Pull requests are normally squashed, so the
  title becomes the commit message.
- In the description, say what changes and why, and how you tested it. Link the
  issue if there is one.
- The checks `unit`, `versions` and `CI result` must pass.
  [Continuous integration](docs/development/ci.md) explains each one. If you're
  a new contributor, they may wait for me to approve the run.

I maintain this on my own and review every pull request, so I can't promise how
quickly I'll get to yours. A pull request needs my approval and every review
thread resolved before it merges, and pushing new commits means another
approval.

Contributions are accepted under the Apache License 2.0 (section 5 of
[LICENSE](LICENSE)), as the rest of the project is.

## More for contributors

- [Building and testing](docs/development/testing.md): every suite, and how to
  run it.
- [Working on the provider](docs/development/provider.md): the per-version
  modules, configuration and the contract.
- [Continuous integration](docs/development/ci.md): what runs when, and how to
  read it.
- [Publishing a release](docs/development/publishing.md): the steps I
  follow.
