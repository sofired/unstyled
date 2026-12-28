// The Keycloak you run: Docker Compose builds its image on it, the e2e
// fixtures compile against it, and it picks the provider module below.
// -PkeycloakVersion=... wins (the image build passes it), then
// KEYCLOAK_VERSION in the repository's .env, which Docker Compose reads too.
// The provider modules each pin their own supported release.
val keycloakVersion: String = (findProperty("keycloakVersion") as String?)
    ?: file("../.env").takeIf { it.isFile }
        ?.readLines()
        // Optional quotes and a trailing comment, as Docker Compose allows.
        ?.mapNotNull { Regex("""^\s*KEYCLOAK_VERSION\s*=\s*["']?([0-9A-Za-z._-]+)["']?\s*(#.*)?$""").find(it)?.groupValues?.get(1) }
        ?.lastOrNull()
    ?: throw GradleException("No Keycloak version: set KEYCLOAK_VERSION in ../.env or pass -PkeycloakVersion=<version>")

extra["keycloakVersion"] = keycloakVersion

allprojects {
    group = "io.sofired.unstyled"
    // The release workflow passes -PreleaseVersion=<tag without v>, so the
    // attached JARs are unstyled-keycloak-<line>-<version>.jar.
    version = (rootProject.findProperty("releaseVersion") as String?) ?: "0.1.0-SNAPSHOT"

    repositories {
        mavenCentral()
    }
}

subprojects {
    tasks.withType<Test>().configureEach {
        useJUnitPlatform()
        // Print the whole assertion message, so a failure can be read from the CI log.
        testLogging {
            events("failed")
            exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
        }
    }
}

// One provider module per supported Keycloak minor:
// providers/unstyled-keycloak-<major>.<minor>. The module for keycloakVersion is the
// one for its minor, else the newest one below it, else the oldest; it is
// compiled against keycloakVersion itself (unstyled.keycloak-provider), so a
// Keycloak release without a module of its own, such as a new minor the
// weekly job probes, still gets the provider for the nearest API line.
fun minorOf(version: String): List<Int> =
    version.split(".").take(2).map { it.takeWhile(Char::isDigit).toIntOrNull() ?: 0 }

val minorOrder = compareBy<List<Int>>({ it[0] }, { it[1] })
val providerModules: Map<List<Int>, String> = subprojects
    .filter { it.name.startsWith("unstyled-keycloak-") }
    .associate { minorOf(it.name.removePrefix("unstyled-keycloak-")) to it.path }
val target = minorOf(keycloakVersion)
val selectedProviderModule: String = providerModules[target]
    ?: providerModules.keys.filter { minorOrder.compare(it, target) <= 0 }.maxWithOrNull(minorOrder)?.let { providerModules[it] }
    ?: providerModules.getValue(providerModules.keys.minWith(minorOrder))
extra["selectedProviderModule"] = selectedProviderModule

evaluationDependsOn(selectedProviderModule)

// The provider for keycloakVersion, as build/provider/login-json.jar: what the
// Keycloak image installs.
tasks.register<Copy>("providerJar") {
    description = "Builds the provider module for keycloakVersion into build/provider/login-json.jar."
    from(project(selectedProviderModule).tasks.named("jar"))
    into(layout.buildDirectory.dir("provider"))
    rename { "login-json.jar" }
    doFirst { logger.lifecycle("Provider for Keycloak $keycloakVersion: $selectedProviderModule") }
}

// Downloads what providerJar compiles against, and nothing else. The Keycloak
// image build runs it before the provider source is copied, so that layer is
// reused while only source changes (keycloak/Dockerfile).
tasks.register("providerDependencies") {
    description = "Resolves the compile classpath of the provider module for keycloakVersion."
    inputs.files(project(selectedProviderModule).configurations.named("compileClasspath"))
    val module = selectedProviderModule
    doLast { logger.lifecycle("Resolved ${inputs.files.files.size} compile dependencies for $module") }
}

tasks.register("providerTestClasses") {
    description = "Compiles the main and test sources of the provider module for keycloakVersion."
    dependsOn("$selectedProviderModule:testClasses")
}

tasks.register("providerTest") {
    description = "Runs the unit tests of the provider module for keycloakVersion."
    dependsOn("$selectedProviderModule:test")
}
