package io.sofired.unstyled.loginjson;

import org.keycloak.Config;
import org.keycloak.forms.login.LoginFormsProvider;
import org.keycloak.forms.login.LoginFormsProviderFactory;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

public final class JsonLoginFormsProviderFactory implements LoginFormsProviderFactory {
    /**
     * Override the built-in FreeMarker provider by reusing its provider ID with a
     * higher order. The custom provider falls back to HTML unless the request
     * explicitly prefers JSON.
     */
    public static final String ID = "freemarker";

    @Override
    public LoginFormsProvider create(KeycloakSession session) {
        return new JsonLoginFormsProvider(session);
    }

    @Override
    public void init(Config.Scope config) {
        // No factory-level configuration yet.
    }

    @Override
    public void postInit(KeycloakSessionFactory factory) {
        // No cross-provider initialization yet.
    }

    @Override
    public void close() {
        // Nothing to close.
    }

    @Override
    public String getId() {
        return ID;
    }

    @Override
    public int order() {
        return 1;
    }
}
