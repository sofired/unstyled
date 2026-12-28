import com.vanniktech.maven.publish.JavaLibrary
import com.vanniktech.maven.publish.JavadocJar
import com.vanniktech.maven.publish.SourcesJar

// A provider module: the login-json provider built for one Keycloak line.
// Every module compiles the same shared source, plus one compat
// folder, against its own Keycloak release, and publishes its own artifact.
//
//   plugins { id("unstyled.keycloak-provider") }
//   keycloakProvider {
//       keycloakVersion = "26.6.4"
//       compat = "26.6"
//   }
//
// The module the root build selects for -PkeycloakVersion=<v> (see the root
// build.gradle.kts) compiles against <v> instead, so the Compose image and the
// weekly job can build the provider for any Keycloak they run.
plugins {
    `java-library`
    jacoco
    id("com.vanniktech.maven.publish")
}

val keycloakProvider = extensions.create<KeycloakProviderExtension>("keycloakProvider")

val selected = rootProject.extra.properties["selectedProviderModule"] == path
// Only an explicit -PkeycloakVersion overrides the pin, never .env: a plain
// `./gradlew build` builds every module against its own release.
val requested: String? = gradle.startParameter.projectProperties["keycloakVersion"]
val targetVersion: Provider<String> = keycloakProvider.keycloakVersion.map { pinned ->
    if (selected && requested != null) requested else pinned
}

// The shared source lives in providers/login-json, which is not a project of
// its own: only these modules build and publish it.
val shared = rootProject.layout.projectDirectory.dir("providers/login-json/src")

// The contract package's schema files, read by the parity and coverage tests. They
// sit outside the Docker build context (keycloak/) on purpose: only the tests
// use them, so they are a test resource and not part of the provider JAR.
val contractSchema = rootProject.layout.projectDirectory.asFile.parentFile.resolve("packages/contract/schema")

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(21))
    }
}

sourceSets {
    main {
        java.setSrcDirs(listOf(shared.dir("main/java")))
        java.srcDir(keycloakProvider.compat.map { shared.dir("compat-$it/main/java") })
        resources.setSrcDirs(listOf(shared.dir("main/resources")))
    }
    test {
        java.setSrcDirs(listOf(shared.dir("test/java")))
        java.srcDir(keycloakProvider.compat.map { shared.dir("compat-$it/test/java") })
        resources.setSrcDirs(listOf(shared.dir("test/resources")))
        resources.srcDir(contractSchema)
    }
}

dependencies {
    // Keycloak provides these at runtime, so the artifact declares no
    // runtime dependency on any Keycloak release.
    for (artifact in listOf("keycloak-server-spi", "keycloak-server-spi-private", "keycloak-services")) {
        addProvider("compileOnly", targetVersion.map { "org.keycloak:$artifact:$it" })
        addProvider("testImplementation", targetVersion.map { "org.keycloak:$artifact:$it" })
    }
    // The base login theme's templates, which LoginTemplatesRoutedTest lists.
    addProvider("testImplementation", targetVersion.map { "org.keycloak:keycloak-themes:$it" })

    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testImplementation("org.mockito:mockito-core:5.14.2")
    // Validates the terminal steps against the published schema (Jackson 2, as Keycloak uses).
    testImplementation("com.networknt:json-schema-validator:2.0.8")
    testImplementation("org.glassfish.jersey.core:jersey-common:3.1.9")
    // Gradle 9 does not supply the JUnit Platform launcher itself.
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

// The license and notice travel in every JAR (main, sources and javadoc)
// under META-INF/ (Apache-2.0 section 4). They live at the repository root,
// outside the Gradle build. They are taken only when the parent directory
// really is the repository root (it holds this build as keycloak/): when only
// keycloak/ is present, as in the Compose Keycloak image build, whose parent
// is `/`, the JARs go without them.
val repositoryRoot = rootProject.layout.projectDirectory.dir("..")
val legalFiles = if (repositoryRoot.file("keycloak/settings.gradle.kts").asFile.isFile) {
    repositoryRoot.files("LICENSE", "NOTICE").filter { it.isFile }
} else {
    files()
}
// org.gradle.jvm.tasks.Jar covers the javadoc JAR task too, which the publish
// plugin registers with that type.
tasks.withType<org.gradle.jvm.tasks.Jar>().configureEach {
    from(legalFiles) {
        into("META-INF")
    }
}

tasks.test {
    useJUnitPlatform()
    finalizedBy(tasks.jacocoTestReport)
}

tasks.jacocoTestReport {
    dependsOn(tasks.test)
    reports {
        xml.required.set(true)
        html.required.set(true)
    }
}

// The Maven publication: io.sofired.unstyled:<module name>:<version>, with
// sources and javadoc JARs. Keycloak is compileOnly, so the POM lists no
// Keycloak dependency. `./gradlew publishToMavenLocal -PreleaseVersion=<v>`
// writes it to the local Maven repository, and CI checks the result
// (e2e/scripts/check-maven-poms.mjs).
// The Keycloak minor the module is for, from its name: unstyled-keycloak-<minor>.
// Not the compat folder, which two minors can share.
val keycloakMinor = project.name.removePrefix("unstyled-keycloak-")
mavenPublishing {
    configure(JavaLibrary(javadocJar = JavadocJar.Javadoc(), sourcesJar = SourcesJar.Sources()))
    coordinates(artifactId = project.name)
    pom {
        name.set("Unstyled for Keycloak $keycloakMinor")
        description.set("Bring your own login UI to Keycloak: the Unstyled login provider, built for Keycloak $keycloakMinor.")
        url.set("https://github.com/sofired/unstyled")
        inceptionYear.set("2026")
        licenses {
            license {
                name.set("Apache-2.0")
                url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
                distribution.set("repo")
            }
        }
        developers {
            developer {
                id.set("scottescue")
                name.set("Scott Escue")
                organization.set("Sofired")
                organizationUrl.set("https://sofired.io")
            }
        }
        organization {
            name.set("Sofired")
            url.set("https://sofired.io")
        }
        scm {
            url.set("https://github.com/sofired/unstyled")
            connection.set("scm:git:https://github.com/sofired/unstyled.git")
            developerConnection.set("scm:git:ssh://git@github.com/sofired/unstyled.git")
        }
    }
    // Signing is on, and then required for every artifact, only when a key is
    // supplied: an in-memory key (signingInMemoryKey, or the environment
    // variable ORG_GRADLE_PROJECT_signingInMemoryKey) or a keyring
    // (signing.keyId). Without one, as in CI and local builds, the publication
    // is unsigned and publishToMavenLocal still works.
    if (providers.gradleProperty("signingInMemoryKey").isPresent || providers.gradleProperty("signing.keyId").isPresent) {
        signAllPublications()
    }
}

// The javadoc JAR documents the provider's few public types; constructors and
// SPI factories need no comment of their own.
tasks.withType<Javadoc>().configureEach {
    (options as StandardJavadocDocletOptions).addBooleanOption("Xdoclint:all,-missing", true)
}
