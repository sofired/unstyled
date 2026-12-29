# Suggested commands
`CONTRIBUTING.md` covers the prerequisites and the test suites. The most used, from the repository root:

- `npm install`: install every workspace's dependencies.
- `npm run typecheck && npm test`: type-check and unit-test every workspace.
- `npm run check:markdown-links --workspace @sofired/unstyled-e2e`: check the links in the docs.
- `(cd keycloak && ./gradlew build)`: compile, test and package the provider for every supported Keycloak minor. `./gradlew :providers:unstyled-keycloak-26.8:test` tests one.
- `.github/scripts/<name>.test.sh`: the CI and release scripts' own tests, which `npm test` does not run.

## Contributor stack
```bash
npm run build:login-ui --workspace @sofired/unstyled-e2e
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml
docker compose up -d --build --wait
```
This serves the login at :3000, Keycloak at :8080, Mailpit at :8025 and a demo app at :4000.

- After a provider change, run the same `up` command again; the Keycloak image builds the provider.
- After editing a realm file in `e2e/keycloak/`, run `docker compose down -v` first so the realm is imported again.

## End-to-end tests
```bash
(cd keycloak && ./gradlew :providers:e2e-fixtures:jar)
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.e2e.yml
docker compose up -d --build --wait
npm run test:e2e
```
`npm run test:e2e:side-by-side` runs the suite on every supported Keycloak at once, each on its own stack, which it starts and removes itself.
Install the browser once with `npx playwright install chromium`, or set `CHROMIUM_PATH` to one you already have.
