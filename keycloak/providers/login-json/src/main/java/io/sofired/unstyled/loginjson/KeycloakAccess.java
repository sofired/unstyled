package io.sofired.unstyled.loginjson;

import java.net.URI;
import org.keycloak.Config;
import org.keycloak.models.KeycloakSession;
import org.keycloak.urls.UrlType;
import org.keycloak.utils.KeycloakSessionUtil;

/**
 * The Keycloak calls the filters make that are the same on every supported
 * line, in one place. Calls whose shape differs between lines are in
 * {@link KeycloakCompat}; these are here because they do not, and each is
 * compiled against every line's Keycloak anyway.
 *
 * <p>{@code KeycloakSessionUtil} and {@code Config} are not documented
 * extension points; they are used only here, so a change in a later Keycloak
 * shows up in one file.
 */
final class KeycloakAccess {
    private KeycloakAccess() {
    }

    /** The session of the request being served, or null. A JAX-RS filter is not handed one. */
    static KeycloakSession currentSession() {
        return KeycloakSessionUtil.getKeycloakSession();
    }

    /** The base URI of the session's frontend URL (Keycloak's hostname applied), or null without a session or context. */
    static URI frontendBaseUri(KeycloakSession session) {
        var context = session == null ? null : session.getContext();
        var uri = context == null ? null : context.getUri(UrlType.FRONTEND);
        return uri == null ? null : uri.getBaseUri();
    }

    /**
     * Keycloak's configured {@code hostname} ({@code --hostname}, {@code kc.hostname}),
     * which needs no session: the hostname provider reads it from the
     * configuration scope {@code hostname/v2}. Null when unset. Throws when
     * Keycloak's configuration is not initialised.
     */
    static String configuredHostname() {
        return Config.scope("hostname", "v2").get("hostname");
    }

    /** The resource class of Keycloak's login actions, by name: no class literal, so a later Keycloak that moves it cannot fail linking here. */
    static final String LOGIN_ACTIONS_CLASS = "org.keycloak.services.resources.LoginActionsService";

    /** True when the matched method is declared on the login-actions resource (by name only; a caller catches a LinkageError from reading the method). */
    static boolean isLoginActionsMethod(java.lang.reflect.Method method) {
        return method != null && LOGIN_ACTIONS_CLASS.equals(method.getDeclaringClass().getName());
    }
}
