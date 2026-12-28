// Keycloak extensions used only by the e2e stack: a realm's own custom
// required action that renders a template the JSON contract has no form for,
// and a switch that makes one of Unstyled's filters fail on a request that asks,
// and large deterministic responses under a realm, for the pass-through spec.
// Never shipped; docker-compose mounts the jar for tests.
plugins {
    `java-library`
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(21))
    }
}

val keycloakVersion = rootProject.extra["keycloakVersion"] as String

dependencies {
    compileOnly("org.keycloak:keycloak-server-spi:$keycloakVersion")
    compileOnly("org.keycloak:keycloak-server-spi-private:$keycloakVersion")
    compileOnly("org.keycloak:keycloak-services:$keycloakVersion")
}
