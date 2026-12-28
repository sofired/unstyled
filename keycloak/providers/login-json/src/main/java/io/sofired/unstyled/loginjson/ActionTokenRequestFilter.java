package io.sofired.unstyled.loginjson;

import jakarta.annotation.Priority;
import jakarta.ws.rs.HttpMethod;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ContainerRequestFilter;
import jakarta.ws.rs.container.ResourceInfo;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriInfo;
import jakarta.ws.rs.ext.Provider;
import java.lang.reflect.Method;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.logging.Level;
import org.keycloak.http.HttpResponse;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;

/**
 * Hands a mailed action-token link (password reset, verify email, update email,
 * execute actions) to the login SPA instead of letting Keycloak consume the
 * token. A browser or a mail scanner that follows
 * {@code /realms/{realm}/login-actions/action-token} gets a {@code 303} to the
 * realm's SPA URL, with {@code flow} set to the token URL's own path and query;
 * the SPA then fetches that URL as JSON. The {@code 303} is answered before the
 * resource method that consumes the token runs.
 *
 * <p>This is a post-matching filter: only then are the session and the realm
 * known, so the SPA URL can be a realm attribute ({@link LoginUiSettings}). The
 * realm is the session's, never read from the path, and the {@code flow} is
 * built from that realm's name and the request's original query, never from the
 * spelling that matched.
 *
 * <p>What counts as the action-token endpoint is what Keycloak's router chose:
 * the matched resource method is {@code @Path("action-token")} on the login
 * actions resource (found by class name, with no link to Keycloak's class),
 * which JAX-RS reports through {@link ResourceInfo}. {@link ActionTokenPath}
 * is the cross-check and the fallback, and the two are a union: a {@code GET}
 * or {@code HEAD} is handed off when either says it is the endpoint, and a
 * disagreement is logged once. The matcher accepts only the exact
 * action-token path, so the union cannot widen the hand-off beyond it, and a
 * Keycloak that renames or moves the method still hands off and says so.
 *
 * <p>Only a {@code GET} or {@code HEAD} that does not ask for JSON is handed
 * off, for a realm whose login theme opts in, and only when the realm has a
 * valid SPA URL. The theme gate judges by realm here because the client is
 * inside the token and cannot be known before it is read; that is unavoidable
 * for this filter, and the filters that know the client gate per client.
 * Everything else, a failure included ({@link FailOpen}), goes to Keycloak
 * untouched. The filter writes no marker and keeps no state outside the
 * response it builds.
 */
@Provider
@Priority(100)
public final class ActionTokenRequestFilter implements ContainerRequestFilter {
    private static final String WHAT = "The action-token hand-off";
    static final String ACTION_TOKEN_PATH = "action-token";

    /** Injected by JAX-RS: a proxy that answers for the request being served. */
    @Context
    ResourceInfo resourceInfo;

    private final Function<String, String> environment;
    private final Supplier<KeycloakSession> sessions;
    private final BoundedLog log;

    public ActionTokenRequestFilter() {
        this(System::getenv, KeycloakAccess::currentSession, BoundedLog.FILTERS);
    }

    ActionTokenRequestFilter(Function<String, String> environment, Supplier<KeycloakSession> sessions, BoundedLog log) {
        this.environment = environment;
        this.sessions = sessions;
        this.log = log;
    }

    @Override
    public void filter(ContainerRequestContext request) {
        FailOpen.request(log, WHAT, () -> handOff(request));
    }

    private void handOff(ContainerRequestContext request) {
        String method = request.getMethod();
        if (!HttpMethod.GET.equals(method) && !HttpMethod.HEAD.equals(method)) {
            return;
        }
        UriInfo uriInfo = request.getUriInfo();
        if (!isActionToken(uriInfo)) {
            return;
        }
        if (Translations.wantsJson(request.getHeaderString(HttpHeaders.ACCEPT))) {
            return;
        }
        KeycloakSession session = sessions.get();
        var context = session == null ? null : session.getContext();
        RealmModel realm = context == null ? null : context.getRealm();
        if (realm == null || !ThemeGate.active(session, realm, null)) {
            return;
        }
        String basePath = Translations.basePathOf(uriInfo.getBaseUri());
        String name = realm.getName();
        String spa = LoginUiSettings.resolve(environment, name, realm::getAttribute,
            FrontendOrigin.resolve(session, basePath), log);
        if (spa == null) {
            if (LoginUiSettings.find(environment, name, realm::getAttribute) == null) {
                // Not silent: a scanner that follows the link would otherwise spend the token. Once per realm.
                log.log(Level.WARNING, WHAT + ": realm " + name + " uses the unstyled login theme but has no login UI URL, so its mailed links are not handed off");
            }
            return;
        }
        String query = uriInfo.getRequestUri().getRawQuery();
        String flow = basePath + "realms/" + pathSegment(name) + "/login-actions/" + ACTION_TOKEN_PATH
            + (query == null || query.isEmpty() ? "" : "?" + query);
        // A header, not Response.location(): that resolves against the request's base URI, which follows Host.
        Response.ResponseBuilder handoff = Response.status(Response.Status.SEE_OTHER)
            .header(HttpHeaders.LOCATION, Translations.handoffUrl(spa, flow))
            .header("Referrer-Policy", "no-referrer");
        // Keycloak has already put its own Cache-Control on the session's HttpResponse (the login-actions
        // resource does so when it is created), and that line is added to whatever the response carries.
        // Replacing it there, not adding a second line here, leaves exactly one, and it is ours.
        // A single line relies on Keycloak merging the session's response headers into an aborted response; that is deliberate.
        // The session's line is replaced only after abortWith succeeds, so a failed abort leaves
        // Keycloak's own response exactly as it built it.
        HttpResponse httpResponse = context.getHttpResponse();
        if (httpResponse == null) {
            request.abortWith(handoff.header(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE).build());
        } else {
            request.abortWith(handoff.build());
            // The request is already answered, so a failure here is not "the request goes to Keycloak".
            FailOpen.afterAbort(log, WHAT, "the hand-off goes out with Keycloak's own Cache-Control",
                () -> httpResponse.setHeader(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE));
        }
    }

    /** Where Keycloak's router sent the request, as far as JAX-RS can say. */
    private enum Route {
        ACTION_TOKEN, OTHER, UNKNOWN
    }

    /**
     * True when the request is the action-token endpoint: what Keycloak routed,
     * or else what the path says (a union, so neither can let a token through).
     */
    private boolean isActionToken(UriInfo uriInfo) {
        Route route = route();
        boolean byPath = ActionTokenPath.matches(uriInfo.getRequestUri().getRawPath(), Translations.basePathOf(uriInfo.getBaseUri()));
        if (route == Route.UNKNOWN) {
            return byPath;
        }
        boolean routed = route == Route.ACTION_TOKEN;
        if (routed != byPath) {
            log.log(Level.WARNING, WHAT + ": what Keycloak routed to the action-token endpoint and what the path matcher says differ"
                + "; the request is handed off");
        }
        return routed || byPath;
    }

    private Route route() {
        try {
            Method method = resourceInfo == null ? null : resourceInfo.getResourceMethod();
            if (method == null) {
                return Route.UNKNOWN;
            }
            Path path = method.getAnnotation(Path.class);
            return KeycloakAccess.isLoginActionsMethod(method) && path != null && ACTION_TOKEN_PATH.equals(path.value())
                ? Route.ACTION_TOKEN : Route.OTHER;
        } catch (RuntimeException | LinkageError e) {
            // A proxy that cannot answer (no request bound to this thread): use the path alone.
            return Route.UNKNOWN;
        }
    }

    /** A realm name as one path segment: percent-encoded, a space as %20. */
    static String pathSegment(String name) {
        return URLEncoder.encode(name, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
