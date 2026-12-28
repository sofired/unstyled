# Security policy

Unstyled runs inside Keycloak, so a flaw in it is a flaw in the identity
provider. I take reports seriously.

**In scope:** the login provider, the two filters in the provider JAR, the
[client helper](packages/client/README.md), the `json-login-v1` contract and the
[six guarantees](docs/architecture/threat-model.md) Unstyled makes about them.

**Out of scope:** Keycloak itself, which belongs with the Keycloak project
([Keycloak's security policy](https://www.keycloak.org/security)), and your
deployment's edge: TLS, forwarded headers, path exposure, rate limiting and
CORS. [What Unstyled owns](docs/architecture/responsibilities.md) draws the line.
A flaw in a login UI you built on the contract is yours to fix, though I'd like
to hear about it if the contract made it easy to get wrong.

## Reporting a vulnerability

Report it privately on GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**, or go straight to the
[report form](https://github.com/sofired/unstyled/security/advisories/new). The
report stays private unless I publish an advisory for it.

Please reproduce the problem before you report it, and include:

- your Unstyled version (or commit) and your Keycloak version;
- the steps to reproduce it, and what an attacker gains;
- any logs or payloads that help, with tokens, cookies and personal data
  removed.

Please keep the details out of anything public, including issues, pull requests
and public forks, until a fix is released. If you plan to publish by a certain
date, tell me in the report and we'll work out the timing there.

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
