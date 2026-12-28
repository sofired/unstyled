package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import java.net.URI;
import java.util.function.Function;
import java.util.logging.Level;
import org.keycloak.models.RealmModel;

/**
 * The browser hand-off: a browser that navigates to a login page the SPA can
 * complete is answered with a 303 to the SPA, {@code <login UI path>?flow=<resume path>},
 * carrying the auth-session cookies Keycloak has already set. It is decided in
 * {@link JsonLoginFormsProvider}, where the realm, the client and the resume
 * URL are known; this class holds the decision, so it can be tested without
 * Keycloak.
 *
 * <p>The target is a path, never an origin: the login UI path comes from
 * {@link LoginUiSettings} and {@code flow} is the resume URL cut to its path
 * and query after it has been checked to be on Keycloak's frontend origin,
 * under its realms path ({@link Translations#resumePath}). Whatever the
 * {@code Host} or {@code X-Forwarded-Host} of the request, the 303 goes to a
 * path on the origin the browser is already on.
 *
 * <p>The 303 itself carries no {@code Cache-Control}: Keycloak puts its own
 * line on the session's {@code HttpResponse} and merges it into whatever
 * response goes out, so the provider replaces that line with
 * {@link Translations#NO_STORE} and exactly one line is sent (as in the
 * action-token hand-off). Only when the session has no {@code HttpResponse}
 * does the 303 carry it.
 *
 * <p>Only a 200 answer to a GET that lists {@code text/html} and no JSON is a
 * candidate ({@code Accept: text/html, application/json} is a JSON client and
 * gets the contract). Which pages qualify, and the resume URL, are the
 * provider's ({@link JsonPageRouter#isResumable}). The logout confirmation has no form
 * action, so its resume URL is the request to the logout endpoint ({@link #isLogoutEndpoint}). A provider that cannot
 * decide, for any reason, leaves Keycloak's own page ({@link FailOpen#supply}).
 */
final class BrowserHandoff {
    /**
     * Set on the Keycloak session when the provider has answered with the 303. An endpoint that
     * Keycloak marks {@code @NoCache} (the logout endpoint) puts {@code Cache-Control: no-cache} on
     * the JAX-RS response after the provider has returned, so {@link TerminalResponseFilter} makes
     * the one no-store line final for a response carrying this attribute.
     */
    static final String SESSION_ATTRIBUTE = "io.sofired.unstyled.handoff";
    private static final String LOGOUT_PATH = "/protocol/openid-connect/logout";
    static final String REFERRER_POLICY = "no-referrer";
    /**
     * "A themed realm has no login UI URL" has a budget of its own, so a server with many
     * realms cannot spend the shared filter log's 100 messages on it.
     */
    static final BoundedLog MISSING_URL_LOG = new BoundedLog(BoundedLog.FILTERS.logger(), 50);

    private BrowserHandoff() {
    }

    /** A browser navigation to a page that rendered: GET, a 200, and an Accept that lists text/html. */
    static boolean isCandidate(String method, String accept, int status) {
        return "GET".equals(method) && status == 200 && Translations.isBrowserNavigation(accept)
            && !Translations.wantsJson(accept);
    }

    /**
     * Whether a request is a navigation to the realm's RP-initiated logout endpoint,
     * {@code <realms path><realm>/protocol/openid-connect/logout}: that path and no other. The
     * match is exact (no prefix, no trailing slash, no other realm, no dot segments, encoded
     * separators or matrix parameters), because it is the one page whose resume URL is the request itself.
     *
     * @param request the request URI; null when unknown
     * @param base Keycloak's base URI; null when unknown
     */
    static boolean isLogoutEndpoint(URI request, URI base, String realmName) {
        if (request == null || base == null || realmName == null || Translations.safePath(request) == null) {
            return false;
        }
        String expected = Translations.basePathOf(base) + "realms/" + realmName + LOGOUT_PATH;
        return expected.equals(request.getPath());
    }

    /**
     * The 303 for a resume URL, or null when there is nothing to hand off.
     *
     * @param resume the absolute URL that re-renders the page; null when there is none
     * @param frontend Keycloak's frontend base URI; null when unknown
     * @param environment {@code System::getenv}, or a stub
     */
    static Response redirect(String resume, URI frontend, Function<String, String> environment, RealmModel realm, BoundedLog log,
        BoundedLog missingUrlLog) {
        if (resume == null || realm == null) {
            return null;
        }
        String ui = LoginUiSettings.resolve(environment, realm.getName(), realm::getAttribute, frontend, log);
        if (ui == null) {
            if (LoginUiSettings.find(environment, realm.getName(), realm::getAttribute) == null) {
                // A themed realm with no SPA URL: say so once per realm, since a browser lands on Keycloak's HTML.
                missingUrlLog.log(Level.WARNING, "Realm " + realm.getName() + " uses the unstyled login theme but has no login UI URL ("
                    + LoginUiSettings.VARIABLE + " or the realm attribute " + LoginUiSettings.REALM_ATTRIBUTE
                    + "): browsers are not handed off to the login SPA");
            }
            return null;
        }
        String flow = Translations.resumePath(resume, frontend);
        if (flow == null) {
            log.log(Level.WARNING, "A login page's resume URL is not on Keycloak's frontend origin under its realms path:"
                + " no hand-off to the login SPA. Check Keycloak's hostname settings.");
            return null;
        }
        return Response.status(Response.Status.SEE_OTHER)
            // A header string, not Response.location(): that resolves against the Host-driven base URI.
            .header(HttpHeaders.LOCATION, Translations.handoffUrl(ui, flow))
            .header("Referrer-Policy", REFERRER_POLICY)
            .build();
    }
}
