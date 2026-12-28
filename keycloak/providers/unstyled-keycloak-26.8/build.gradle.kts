// The login-json provider for Keycloak 26.8.
plugins {
    id("unstyled.keycloak-provider")
    // Mutation testing, on demand: `./gradlew :providers:unstyled-keycloak-26.8:pitest`.
    // The plugin adds the pitest task and wires it into nothing, so test, build
    // and CI never run it. Gradle still resolves the plugin from
    // plugins.gradle.org on every build of this module, CI and the Docker image
    // included. See "Mutation testing" in docs/development/testing.md.
    id("info.solidsoft.pitest") version "1.19.0"
}

keycloakProvider {
    keycloakVersion = "26.8.4"
    compat = "26.7"
}

// The three modules build one source tree, so one module is enough. The targets
// are the pure functions behind the guarantees in docs/architecture/threat-model.md.
// pitestVersion and junit5PluginVersion are plain strings, which Dependabot does
// not track: bump them by hand.
pitest {
    pitestVersion = "1.31.0"
    junit5PluginVersion = "1.2.3"
    targetClasses = setOf(
        "io.sofired.unstyled.loginjson.LoginUiUrl*",
        "io.sofired.unstyled.loginjson.ActionTokenPath*",
        "io.sofired.unstyled.loginjson.Translations*",
        "io.sofired.unstyled.loginjson.FailOpen*",
        "io.sofired.unstyled.loginjson.ThemeGate*",
        "io.sofired.unstyled.loginjson.CarriedMessages*",
    )
    targetTests = setOf("io.sofired.unstyled.loginjson.*")
    outputFormats = setOf("XML", "HTML")
    timestampedReports = false
    threads = 2
}
