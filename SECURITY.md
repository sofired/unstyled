# Security policy

Unstyled runs inside Keycloak, so a flaw in it is a flaw in the identity
provider. I take reports seriously.

**In scope:** the login provider, the two filters in the provider JAR, the
`json-login-v1` contract and the
[six guarantees](docs/architecture/threat-model.md) Unstyled makes about them.

**Out of scope:** Keycloak itself, which belongs with the Keycloak project
([Keycloak's security policy](https://www.keycloak.org/security)), and your
deployment's edge: TLS, forwarded headers, path exposure, rate limiting and
CORS. [What Unstyled owns](docs/architecture/responsibilities.md) draws the line.
A flaw in a login UI you built on the contract is yours to fix, though I'd like
to hear about it if the contract made it easy to get wrong.

## Reporting a vulnerability

There is no private reporting channel yet. This repository is private, and
GitHub's private vulnerability reporting is offered only on public
repositories. Once the repository is public, private vulnerability reporting
through GitHub's Security tab will be the way to report.

Until then, don't put a vulnerability's details anywhere public: not in a
public repository, a public fork, a gist or a public discussion. Issues here
are visible only to collaborators, but they are still not a private channel.
If you are a collaborator and you find a vulnerability, don't open an issue or
pull request with the details. Tell me directly, and keep the details out of
issue titles, comments and commit messages until it is fixed.

## Supported versions

Security fixes go into the latest Unstyled release only; until the first
release, they go into `main`. A release is supported when run with one of the
three most recent Keycloak minor releases, each at its latest patch. The
README's [Keycloak version](README.md#keycloak-version) section lists them and
the policy for adding and dropping minors.

## What to expect

I maintain this on my own, so I can't promise response times. I will read a
report, tell you whether I can reproduce it, and keep you updated while I work
on a fix. I'll credit you in the fix if you'd like that.
