rootProject.name = "unstyled-providers"

// The login-json provider, one module per supported Keycloak minor.
// They share providers/login-json/src, which is not a project of its own.
include("providers:unstyled-keycloak-26.6")
include("providers:unstyled-keycloak-26.7")
include("providers:unstyled-keycloak-26.8")
include("providers:e2e-fixtures")
