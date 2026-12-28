package io.sofired.unstyled.loginjson;

import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;

/**
 * The Keycloak calls whose shape differs between the Keycloak lines
 * Unstyled supports. The provider's shared code calls these;
 * each compat source folder (compat-26.6, compat-26.7, ...) implements them
 * for the Keycloak API from that version on, and each provider module compiles
 * one of them against its own Keycloak release, so the compiler checks every
 * call.
 *
 * <p>This folder: Keycloak 26.7 and later: {@code getParameterizedScopeParameter()}, the
 * name of {@code getDynamicScopeParameter()} on 26.6 and earlier (see compat-26.6).
 */
final class KeycloakCompat {
    private KeycloakCompat() {
    }

    /** The parameter of a dynamic scope on the consent page, or null for a plain scope. */
    static String scopeParameter(OAuthGrantBean.ClientScopeEntry scope) {
        return scope.getParameterizedScopeParameter();
    }
}
