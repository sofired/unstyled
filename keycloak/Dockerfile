# syntax=docker/dockerfile:1
# Keycloak with the login-json provider and the unstyled login theme built in, for
# the Compose stack (dev and e2e). It is not published: releases ship the
# provider JAR for the Keycloak you run. It doubles as an example of building
# your own Keycloak image with the provider.
#
# Build context is this directory (keycloak/). The version is required and has
# no default here: Docker Compose passes KEYCLOAK_VERSION from the repository's
# .env, Gradle reads the same file, and a plain
#   docker build --build-arg KEYCLOAK_VERSION=26.8.4 keycloak
# works too. The same value is what the provider compiles against.
ARG KEYCLOAK_VERSION

# Stage 1: build the provider JAR against the Keycloak that will run it.
FROM eclipse-temurin:21-jdk-noble AS provider
ARG KEYCLOAK_VERSION
WORKDIR /src
# Wrapper first so the Gradle distribution download is a cached layer.
COPY gradlew settings.gradle.kts build.gradle.kts ./
COPY gradle/ gradle/
RUN ./gradlew --version --console=plain
# Then the build scripts alone, with no src/, and the dependencies they
# resolve: buildSrc is compiled and the selected module's compile classpath is
# downloaded in a layer that a change to provider source does not touch.
# Every module's script is copied because Gradle configures all included
# projects; --parents keeps each module's directory. That flag needs Dockerfile
# frontend 1.20 or newer, which the syntax line at the top supplies on any
# BuildKit engine. The glob picks up a new Keycloak minor's module with no edit
# here; a new module (settings.gradle.kts) or a changed build script rebuilds
# this layer.
COPY buildSrc/ buildSrc/
COPY --parents providers/*/build.gradle.kts ./
RUN test -n "${KEYCLOAK_VERSION}" || { echo "KEYCLOAK_VERSION build arg is required" >&2; exit 1; } \
 && ./gradlew providerDependencies -PkeycloakVersion="${KEYCLOAK_VERSION}" --console=plain --no-daemon
COPY providers/ providers/
# Only the provider is built: the e2e-fixtures module never reaches an image.
# providerJar picks the provider module for KEYCLOAK_VERSION (its minor's, or
# the nearest) and compiles it against KEYCLOAK_VERSION itself.
RUN test -n "${KEYCLOAK_VERSION}" || { echo "KEYCLOAK_VERSION build arg is required" >&2; exit 1; } \
 && ./gradlew providerJar -PkeycloakVersion="${KEYCLOAK_VERSION}" --console=plain --no-daemon

# Stage 2, the image: install the provider and run Keycloak's build step, so
# it starts with `start --optimized`. Build-time options live here; a runtime
# value that disagrees with one of them is ignored by --optimized. Building in
# place keeps the layers to what the build changes; a separate runtime stage
# copying /opt/keycloak back would add a second copy of the distribution.
# The JAR gets the base image's ownership (keycloak:root), and kc.sh build
# runs as the base image's keycloak user, so start-dev can still re-augment.
FROM quay.io/keycloak/keycloak:${KEYCLOAK_VERSION}
COPY --from=provider --chown=keycloak:root /src/build/provider/login-json.jar /opt/keycloak/providers/
RUN /opt/keycloak/bin/kc.sh build \
    --db=postgres \
    --health-enabled=true \
    --features=recovery-codes,update-email
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
