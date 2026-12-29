# The container that runs the suite in a side-by-side stack
# (compose/docker-compose.side-by-side.yml): Playwright's own image, with its
# browsers, plus the Docker CLI, because e2e/guarantees.spec.ts reads Keycloak's
# log with `docker compose logs`.
ARG PLAYWRIGHT_VERSION
FROM docker:29-cli AS docker

FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
