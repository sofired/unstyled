import org.gradle.api.provider.Property

/**
 * What a provider module targets: the Keycloak release it compiles
 * and tests against, and the compat source folder holding the Keycloak calls
 * whose shape differs between supported Keycloak lines.
 */
interface KeycloakProviderExtension {
    /** The Keycloak release, e.g. "26.6.4". */
    val keycloakVersion: Property<String>

    /** The compat folder: login-json/src/compat-<compat>, e.g. "26.6". */
    val compat: Property<String>
}
