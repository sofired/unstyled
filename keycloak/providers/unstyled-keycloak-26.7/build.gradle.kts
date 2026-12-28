// The login-json provider for Keycloak 26.7.
plugins {
    id("unstyled.keycloak-provider")
}

keycloakProvider {
    keycloakVersion = "26.7.5"
    compat = "26.7"
}
