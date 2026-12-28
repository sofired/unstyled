// The login-json provider for Keycloak 26.6.
plugins {
    id("unstyled.keycloak-provider")
}

keycloakProvider {
    keycloakVersion = "26.6.4"
    compat = "26.6"
}
