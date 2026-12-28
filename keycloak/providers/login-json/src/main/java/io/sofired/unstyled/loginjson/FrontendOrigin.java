package io.sofired.unstyled.loginjson;

import java.net.URI;
import org.keycloak.models.KeycloakSession;

/**
 * Keycloak's frontend base URI: the origin (and base path) its own pages and
 * redirects use. Never the request's base URI, which follows the Host header.
 *
 * <ol>
 *   <li>With a session, the frontend URL of the session's context
 *   ({@code UrlType.FRONTEND}), which is Keycloak's hostname configuration
 *   applied to the request.</li>
 *   <li>Without one, the configured {@code hostname} read straight from
 *   Keycloak's configuration ({@link KeycloakAccess#configuredHostname()}),
 *   when it is a full http(s) URL. A bare host name has no scheme or port to
 *   take, and without {@code hostname} the frontend follows the request: in
 *   both cases the origin is unknown, and the answer is null.</li>
 * </ol>
 * Only the origin comes from the configuration; the base path is the one the
 * caller passes (the request's base path, which Host does not influence).
 */
final class FrontendOrigin {
    private FrontendOrigin() {
    }

    /**
     * @param session the request's session; null when there is none
     * @param requestBasePath Keycloak's base path as the request sees it, such as "/" or "/auth/"
     * @return the frontend base URI (path ends in "/"), or null when the origin is unknown
     */
    static URI resolve(KeycloakSession session, String requestBasePath) {
        try {
            URI fromSession = KeycloakAccess.frontendBaseUri(session);
            if (fromSession != null && Translations.originOf(fromSession) != null) {
                return fromSession;
            }
            URI configured = Translations.parseOrigin(KeycloakAccess.configuredHostname());
            if (configured == null) {
                return null;
            }
            // Only the base path comes from the request, never the origin: the origin is Keycloak's configuration.
            String path = configured.getRawPath();
            if (path == null || path.isEmpty() || path.equals("/")) {
                path = requestBasePath == null || requestBasePath.isEmpty() ? "/" : requestBasePath;
            }
            return URI.create(configured.getScheme() + "://" + configured.getRawAuthority() + (path.endsWith("/") ? path : path + "/"));
        } catch (RuntimeException e) {
            // No configuration (a unit test, or not yet started) or a value that does not parse: unknown.
            return null;
        }
    }
}
