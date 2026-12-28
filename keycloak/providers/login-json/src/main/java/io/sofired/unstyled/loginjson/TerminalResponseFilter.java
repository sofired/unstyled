package io.sofired.unstyled.loginjson;

import jakarta.annotation.Priority;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ContainerRequestFilter;
import jakarta.ws.rs.container.ContainerResponseContext;
import jakarta.ws.rs.container.ContainerResponseFilter;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.UriInfo;
import jakarta.ws.rs.ext.Provider;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.logging.Level;
import org.keycloak.http.HttpResponse;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;

/**
 * Gives a JSON client the last step of a login as data. A {@code fetch} cannot
 * read the target of a redirect or submit an auto-posting form, so for a
 * request that accepts JSON ({@link Translations#wantsJson}):
 * <ul>
 *   <li>a {@code 301}, {@code 302}, {@code 303}, {@code 307} or {@code 308}
 *   that leaves the login tree becomes {@code 200 {"redirect": "<url>"}};</li>
 *   <li>Keycloak's OIDC {@code form_post} page becomes
 *   {@code {"formPost": {"url", "fields"}}}.</li>
 * </ul>
 * A translated response is {@code application/json}, carries exactly one
 * {@code Cache-Control: no-store, no-cache, must-revalidate}, {@code Pragma:
 * no-cache} and {@code Vary: Accept}, and has no {@code Location}. Cookies,
 * {@code X-Frame-Options} and every other header are Keycloak's own.
 *
 * <p>Scope is deliberately narrow. Only responses to requests under
 * {@code <base>/realms/} are looked at, so Keycloak's admin console, its
 * resources and {@code robots.txt} keep their redirects, and a redirect to
 * Keycloak's own frontend origin under {@code <base>/realms/<the request's realm>/}
 * (a reset link's redirect to {@code required-action}) stays a redirect; one to
 * another realm, even on the same Keycloak, leaves the login and is translated.
 * The frontend origin is Keycloak's, never the request's base URI, which
 * follows the Host header.
 * The realm's login theme is the off switch, judged for the request's client
 * when it is known and else for the realm ({@link ThemeGate}); with no session
 * (an early response) the filter does nothing, so a JSON client of a realm that
 * does not use the theme gets Keycloak's redirect, as without Unstyled.
 *
 * <p>The filter engages ({@link FailOpen#response}) only on a response it will
 * translate. Every other response is left completely untouched. The provider
 * emits no {@code X-Unstyled-*} header; as defence in depth, a translated
 * response has any that appears stripped, and any failure puts Keycloak's
 * response back.
 *
 * <p>Keycloak puts its own {@code Cache-Control} on the session's
 * {@code HttpResponse}, outside the JAX-RS headers, and the two are merged when
 * the response is written; the filter replaces the session's line so that one
 * line goes out, and it does so as its last step, so a failure before it leaves
 * Keycloak's line.
 *
 * <p>The {@code form_post} page is read from the response entity, which must be
 * a {@code String} (checked on Keycloak 26.6.4, 26.7.5 and 26.8.2). Anything else, or a
 * page over {@value Translations#FORM_POST_MAX_BYTES} bytes, is not translated
 * and is logged once as a warning, so a Keycloak release that changes either
 * shows up.
 */
@Provider
@Priority(100)
public final class TerminalResponseFilter implements ContainerRequestFilter, ContainerResponseFilter {
    private static final String WHAT = "The terminal redirect and form_post translation";
    /** The request's session, kept for the response phase (see {@link #filter(ContainerRequestContext)}). */
    static final String SESSION_PROPERTY = "io.sofired.unstyled.session";
    private static final Set<Integer> REDIRECT_STATUSES = Set.of(301, 302, 303, 307, 308);

    private final Supplier<KeycloakSession> sessions;
    private final BoundedLog log;

    public TerminalResponseFilter() {
        this(KeycloakAccess::currentSession, BoundedLog.FILTERS);
    }

    TerminalResponseFilter(Supplier<KeycloakSession> sessions, BoundedLog log) {
        this.sessions = sessions;
        this.log = log;
    }

    /**
     * Keeps the request's session for the response phase. Keycloak's thread-local session is
     * gone by then on some requests (a SAML request to {@code /protocol/saml} has it on the way
     * in and not on the way out, on 26.6.4 and 26.8.2), and with no session the response filter
     * would translate nothing. The session is the one the request came in on, used as found:
     * that it is still usable in the response phase was observed live on 26.6.4 and 26.8.2,
     * not promised by Keycloak, so any failure while using it fails open to Keycloak's own response.
     */
    @Override
    public void filter(ContainerRequestContext request) {
        // Nothing is changed yet: on a failure (logged once) the response phase falls back to the thread-local session.
        FailOpen.request(log, WHAT, () -> {
            KeycloakSession session = sessions.get();
            if (session != null) {
                request.setProperty(SESSION_PROPERTY, session);
            }
        });
    }

    /** The session kept on the way in, else the thread-local one, else null. */
    private KeycloakSession sessionOf(ContainerRequestContext request) {
        Object kept = request.getProperty(SESSION_PROPERTY);
        return kept instanceof KeycloakSession session ? session : sessions.get();
    }

    @Override
    public void filter(ContainerRequestContext request, ContainerResponseContext response) {
        settleHandoffCacheControl(request, response);
        Map<String, Object> body;
        try {
            body = decide(request, response);
        } catch (Throwable t) {
            // Deciding changes nothing, so there is nothing to put back; and a response that is
            // not translated is not touched, markers included.
            FailOpen.rethrowFatal(t);
            try {
                log.log(Level.WARNING, WHAT + " failed " + FailOpen.describe(t) + "; Keycloak's response goes out unchanged");
            } catch (Throwable ignored) {
                FailOpen.rethrowFatal(ignored);
            }
            return;
        }
        if (body != null) {
            FailOpen.response(log, WHAT, response, undo -> translate(sessionOf(request), response, body));
        }
    }

    /**
     * Leaves one {@code Cache-Control: no-store} line on a browser hand-off ({@link BrowserHandoff}).
     * Keycloak's {@code @NoCache} endpoints put their own line on the JAX-RS response after the
     * provider has answered, and it is sent next to the session's line, so the JAX-RS line is
     * dropped. Only for a 303 with a {@code Location} that the provider marked on the session;
     * anything else is untouched.
     */
    private void settleHandoffCacheControl(ContainerRequestContext request, ContainerResponseContext response) {
        KeycloakSession session;
        try {
            session = sessionOf(request);
            if (session == null || !Boolean.TRUE.equals(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE))
                || response.getStatus() != 303 || response.getHeaders().getFirst(HttpHeaders.LOCATION) == null) {
                return;
            }
        } catch (Throwable t) {
            FailOpen.rethrowFatal(t);
            return;
        }
        // No undo for the session's line: the provider already set no-store there, so a failure leaves
        // Keycloak's own line next to it at worst.
        FailOpen.response(log, "The browser hand-off's Cache-Control", response, ignoredUndo -> {
            var headers = response.getHeaders();
            headers.remove(HttpHeaders.CACHE_CONTROL);
            var context = session.getContext();
            HttpResponse httpResponse = context == null ? null : context.getHttpResponse();
            if (httpResponse == null) {
                headers.putSingle(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE);
            } else {
                httpResponse.setHeader(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE);
            }
        });
    }

    /** The JSON body to answer with, or null to leave the response alone. Changes nothing. */
    private Map<String, Object> decide(ContainerRequestContext request, ContainerResponseContext response) {
        if (!Translations.wantsJson(request.getHeaderString(HttpHeaders.ACCEPT))) {
            return null;
        }
        UriInfo uriInfo = request.getUriInfo();
        String basePath = Translations.basePathOf(uriInfo.getBaseUri());
        if (!Translations.underRealms(uriInfo.getRequestUri(), basePath)) {
            return null;
        }
        int status = response.getStatus();
        if (REDIRECT_STATUSES.contains(status)) {
            return redirect(sessionOf(request), response, basePath);
        }
        if (status == 200 && isHtml(response.getMediaType()) && response.getEntity() != null) {
            return formPost(sessionOf(request), response);
        }
        return null;
    }

    private Map<String, Object> redirect(KeycloakSession session, ContainerResponseContext response, String basePath) {
        Object header = response.getHeaders().getFirst(HttpHeaders.LOCATION);
        if (header == null || session == null) {
            return null;
        }
        String location = header.toString();
        URI frontend = FrontendOrigin.resolve(session, basePath);
        if (!Translations.isOutOfScope(location, frontend, realmName(session)) || !themed(session)) {
            return null;
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("redirect", location);
        return body;
    }

    private Map<String, Object> formPost(KeycloakSession session, ContainerResponseContext response) {
        if (session == null) {
            return null;
        }
        Object entity = response.getEntity();
        if (!(entity instanceof String html)) {
            // The canary: the page is read as a String. Say so once, for a realm that is ours, if that stops being true.
            if (themed(session)) {
                log.log(Level.WARNING, WHAT + ": an unrecognised HTML 200 for a JSON client was not translated: it has a "
                    + entity.getClass().getName() + " entity, not a String");
            }
            return null;
        }
        if (html.length() > Translations.FORM_POST_MAX_BYTES
            || html.getBytes(StandardCharsets.UTF_8).length > Translations.FORM_POST_MAX_BYTES) {
            if (themed(session)) {
                log.log(Level.WARNING, WHAT + ": an unrecognised HTML 200 for a JSON client was not translated: it is over "
                    + Translations.FORM_POST_MAX_BYTES + " bytes");
            }
            return null;
        }
        Map<String, Object> formPost = Translations.parseFormPost(html);
        if (formPost == null) {
            if (html.contains(Translations.FORM_POST_TITLE) && themed(session)) {
                log.log(Level.WARNING, WHAT + ": a form_post page was not translated because it is not in the form Unstyled reads"
                    + " (a repeated field name, no usable target or no fields)");
            }
            return null;
        }
        if (!themed(session)) {
            return null;
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("formPost", formPost);
        return body;
    }

    /** The stored name of the request's realm, or null when Keycloak has not resolved one. */
    private static String realmName(KeycloakSession session) {
        var context = session.getContext();
        RealmModel realm = context == null ? null : context.getRealm();
        return realm == null ? null : realm.getName();
    }

    /** The theme gate for the request's client where Keycloak knows it, else the realm. */
    private static boolean themed(KeycloakSession session) {
        var context = session.getContext();
        if (context == null) {
            return false;
        }
        RealmModel realm = context.getRealm();
        ClientModel client = context.getClient();
        return realm != null && ThemeGate.active(session, realm, client);
    }

    /**
     * Replaces the response with the JSON body. The entity is set first and the headers are
     * fetched afterwards: Keycloak's RESTEasy (Reactive) builds a new response in
     * {@code setEntity}, and edits made to a header map fetched before it are lost. The
     * session's Cache-Control is replaced last.
     */
    private void translate(KeycloakSession session, ContainerResponseContext response, Map<String, Object> body) {
        response.setStatus(200);
        response.setEntity(body, null, MediaType.APPLICATION_JSON_TYPE);
        var headers = response.getHeaders();
        headers.remove(HttpHeaders.LOCATION);
        headers.remove(HttpHeaders.CONTENT_LENGTH);
        headers.remove(HttpHeaders.CACHE_CONTROL);
        headers.putSingle("Pragma", "no-cache");
        if (!varies(headers.get(HttpHeaders.VARY))) {
            // A new list, not an append to the existing one.
            List<Object> vary = new ArrayList<>();
            if (headers.get(HttpHeaders.VARY) != null) {
                vary.addAll(headers.get(HttpHeaders.VARY));
            }
            vary.add(HttpHeaders.ACCEPT);
            headers.put(HttpHeaders.VARY, vary);
        }
        // Keycloak's own line is on the session's response and is merged with whatever the JAX-RS
        // response carries, so replace it there and send none from here. Without a session
        // response, this one carries it.
        var context = session == null ? null : session.getContext();
        HttpResponse httpResponse = context == null ? null : context.getHttpResponse();
        if (httpResponse == null) {
            headers.putSingle(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE);
        } else {
            httpResponse.setHeader(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE);
        }
    }

    /** True when a Vary value already names Accept (or everything). */
    private static boolean varies(List<Object> values) {
        if (values == null) {
            return false;
        }
        for (Object value : values) {
            for (String token : String.valueOf(value).split(",")) {
                String name = token.trim();
                if (name.equals("*") || name.equalsIgnoreCase(HttpHeaders.ACCEPT)) {
                    return true;
                }
            }
        }
        return false;
    }

    private static boolean isHtml(MediaType type) {
        return type != null && type.getType().equalsIgnoreCase("text") && type.getSubtype().equalsIgnoreCase("html");
    }
}
