package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jakarta.annotation.Priority;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ContainerResponseContext;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.MultivaluedHashMap;
import jakarta.ws.rs.core.MultivaluedMap;
import jakarta.ws.rs.core.UriInfo;
import jakarta.ws.rs.ext.Provider;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.stream.Stream;
import org.junit.jupiter.api.Named;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.keycloak.common.util.HtmlUtils;
import org.keycloak.http.HttpResponse;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakUriInfo;
import org.keycloak.models.RealmModel;
import org.keycloak.models.ThemeManager;
import org.keycloak.protocol.oidc.utils.OIDCRedirectUriBuilder;
import org.keycloak.protocol.oidc.utils.OIDCResponseMode;
import org.keycloak.theme.Theme;
import org.keycloak.urls.UrlType;

/**
 * The terminal response filter with a mocked session, request and response: what it
 * decides and what it leaves alone. What a real RESTEasy does with it is the live check.
 */
class TerminalResponseFilterTest {
    private static final String FRONTEND = "http://localhost:28080/";
    private static final String CODE_REDIRECT = "http://app.example.com/callback?code=abc123&state=xyz";
    private static final String LOGIN_PATH = "/realms/r/login-actions/authenticate";

    private final LogCapture capture = new LogCapture();
    private final KeycloakSession session = mock(KeycloakSession.class);
    private final KeycloakContext context = mock(KeycloakContext.class);
    private final RealmModel realm = mock(RealmModel.class);
    private final ClientModel client = mock(ClientModel.class);
    private final HttpResponse httpResponse = mock(HttpResponse.class);
    private final ThemeManager themes = mock(ThemeManager.class);
    private KeycloakSession current = session;
    private String base = FRONTEND;
    private String frontend = FRONTEND;

    TerminalResponseFilterTest() throws Exception {
        when(session.getContext()).thenReturn(context);
        when(session.theme()).thenReturn(themes);
        when(context.getRealm()).thenReturn(realm);
        when(context.getHttpResponse()).thenReturn(httpResponse);
        when(realm.getLoginTheme()).thenReturn("unstyled");
        Theme on = theme(true);
        Theme off = theme(false);
        when(themes.getTheme("unstyled", Theme.Type.LOGIN)).thenReturn(on);
        when(themes.getTheme("keycloak.v2", Theme.Type.LOGIN)).thenReturn(off);
        KeycloakUriInfo uri = mock(KeycloakUriInfo.class);
        when(uri.getBaseUri()).thenAnswer(i -> URI.create(frontend));
        when(context.getUri(UrlType.FRONTEND)).thenReturn(uri);
    }

    private static Theme theme(boolean json) throws Exception {
        Theme theme = mock(Theme.class);
        Properties properties = new Properties();
        properties.setProperty("unstyledJson", Boolean.toString(json));
        when(theme.getProperties()).thenReturn(properties);
        return theme;
    }

    /** A response as Keycloak builds it: status, JAX-RS headers, entity; cookies and framing set. */
    private static final class Built {
        final ContainerResponseContext context = mock(ContainerResponseContext.class);
        /** Replaced by setEntity, as in RESTEasy Reactive: a map fetched before it goes stale. */
        MultivaluedMap<String, Object> headers = new MultivaluedHashMap<>();
        int status;
        Object entity;
        MediaType type;

        Built(int status, Object entity, MediaType type) {
            this.status = status;
            this.entity = entity;
            this.type = type;
            when(context.getHeaders()).thenAnswer(i -> this.headers);
            when(context.getStatus()).thenAnswer(i -> this.status);
            when(context.getEntity()).thenAnswer(i -> this.entity);
            when(context.getMediaType()).thenAnswer(i -> this.type);
            when(context.getEntityAnnotations()).thenReturn(null);
            doAnswer(i -> this.status = i.getArgument(0)).when(context).setStatus(anyInt());
            doAnswer(i -> {
                this.entity = i.getArgument(0);
                this.type = i.getArgument(2);
                this.headers = new MultivaluedHashMap<>(this.headers);
                return null;
            }).when(context).setEntity(any(), any(), any());
            headers.putSingle("Set-Cookie", "AUTH_SESSION_ID=a; Path=/; HttpOnly");
            headers.putSingle("X-Frame-Options", "SAMEORIGIN");
        }

        static Built redirect(int status, String location) {
            Built built = new Built(status, null, null);
            built.headers.putSingle("Location", location);
            built.headers.putSingle("Content-Length", "0");
            return built;
        }

        static Built html(Object entity) {
            Built built = new Built(200, entity, MediaType.TEXT_HTML_TYPE);
            built.headers.putSingle("Content-Type", "text/html;charset=utf-8");
            built.headers.putSingle("Content-Length", "1099");
            return built;
        }

        void cookiesAndFramingUntouched() {
            assertEquals(List.of("AUTH_SESSION_ID=a; Path=/; HttpOnly"), headers.get("Set-Cookie"));
            assertEquals(List.of("SAMEORIGIN"), headers.get("X-Frame-Options"));
        }

        void assertUntouched(MultivaluedMap<String, Object> before, int statusBefore, Object entityBefore, MediaType typeBefore) {
            assertEquals(statusBefore, status);
            assertSame(entityBefore, entity);
            assertEquals(typeBefore, type);
            assertEquals(before, headers);
        }
    }

    private static String marked(Built built) {
        built.headers.putSingle("X-Unstyled-Page", "login");
        built.headers.putSingle("X-Unstyled-Contract", "json-login-v1");
        return "marked";
    }

    private void run(String path, String accept, Built built) {
        ContainerRequestContext request = mock(ContainerRequestContext.class);
        UriInfo uriInfo = mock(UriInfo.class);
        // The request's own base URI follows the Host header: here it is forged.
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base.equals(FRONTEND) ? "http://evil.example/" : base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://evil.example" + path));
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        new TerminalResponseFilter(() -> current, capture.log()).filter(request, built.context);
    }

    private void run(String accept, Built built) {
        run(LOGIN_PATH, accept, built);
    }

    private static boolean noMarkers(Built built) {
        return built.headers.keySet().stream().noneMatch(n -> n.toLowerCase().startsWith("x-unstyled-"));
    }

    /** Runs the filter and asserts it changed nothing at all, markers included. */
    private void assertLeftAlone(String path, String accept, Built built) {
        MultivaluedMap<String, Object> before = new MultivaluedHashMap<>();
        built.headers.forEach((k, v) -> before.put(k, new java.util.ArrayList<>(v)));
        int status = built.status;
        Object entity = built.entity;
        MediaType type = built.type;
        run(path, accept, built);
        built.assertUntouched(before, status, entity, type);
        verify(httpResponse, never()).setHeader(any(), any());
    }

    private void assertLeftAlone(String accept, Built built) {
        assertLeftAlone(LOGIN_PATH, accept, built);
    }

    // ---- terminal redirects

    @ParameterizedTest
    @ValueSource(ints = {301, 302, 303, 307, 308})
    void aRedirectThatLeavesTheLoginTreeBecomesARedirectBody(int status) {
        Built built = Built.redirect(status, CODE_REDIRECT);
        marked(built);
        // Keycloak's own line on the JAX-RS response must go, whatever else is set.
        built.headers.putSingle("Cache-Control", "no-store, must-revalidate, max-age=0");
        run("application/json", built);

        assertEquals(200, built.status);
        assertEquals(Map.of("redirect", CODE_REDIRECT), built.entity);
        assertEquals(MediaType.APPLICATION_JSON_TYPE, built.type);
        assertFalse(built.headers.containsKey("Location"));
        assertFalse(built.headers.containsKey("Content-Length"));
        assertEquals(List.of("no-cache"), built.headers.get("Pragma"));
        assertEquals(List.of("Accept"), built.headers.get("Vary"));
        assertTrue(noMarkers(built));
        built.cookiesAndFramingUntouched();
        // One Cache-Control: the session's line is replaced, and the JAX-RS response carries none.
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
        assertFalse(built.headers.containsKey("Cache-Control"));
    }

    @Test
    void withNoSessionResponseTheJaxRsResponseCarriesTheOneCacheControl() {
        when(context.getHttpResponse()).thenReturn(null);
        Built built = Built.redirect(302, CODE_REDIRECT);
        built.headers.putSingle("Cache-Control", "no-store, must-revalidate, max-age=0");
        run("application/json", built);
        assertEquals(200, built.status);
        assertEquals(List.of(Translations.NO_STORE), built.headers.get("Cache-Control"));
    }

    @Test
    void aFormPostWithNoSessionResponseCarriesExactlyOneCacheControlOnTheJaxRsResponse() {
        when(context.getHttpResponse()).thenReturn(null);
        Built built = Built.html(TranslationsTest.FORM_POST_HTML);
        built.headers.putSingle("Cache-Control", "no-store, must-revalidate, max-age=0");
        run("application/json", built);
        assertEquals(List.of(Translations.NO_STORE), built.headers.get("Cache-Control"));
    }

    @Test
    void aTranslatedResponseNeverCarriesCrossOriginHeaders() {
        // A translated body is a readable 200 with a code in it: no CORS header may be added.
        Built redirect = Built.redirect(302, CODE_REDIRECT);
        run("application/json", redirect);
        Built formPost = Built.html(TranslationsTest.FORM_POST_HTML);
        run("application/json", formPost);
        for (Built built : List.of(redirect, formPost)) {
            assertEquals(200, built.status);
            assertTrue(built.headers.keySet().stream().noneMatch(n -> n.toLowerCase().startsWith("access-control-")), built.headers.keySet().toString());
        }
    }

    @Test
    void aForgedHostDoesNotStopATranslationUnderRealms() {
        // run() gives the request a base URI on evil.example; the frontend is Keycloak's own.
        Built built = Built.redirect(302, CODE_REDIRECT);
        run("/realms/r/protocol/openid-connect/auth", "application/json", built);
        assertEquals(200, built.status);
    }

    @Test
    void aFormPostPageThatRepeatsAFieldIsLeftAloneAndLoggedOnce() {
        String twice = TranslationsTest.FORM_POST_HTML.replace("<INPUT TYPE=\"HIDDEN\" NAME=\"code\"",
            "<INPUT TYPE=\"HIDDEN\" NAME=\"state\" VALUE=\"x\" />  <INPUT TYPE=\"HIDDEN\" NAME=\"code\"");
        assertLeftAlone("application/json", Built.html(twice));
        assertLeftAlone("application/json", Built.html(twice));
        assertEquals(1, capture.records().size());
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(capture.records().get(0).getMessage().contains("not in the form Unstyled reads"));
        // Ordinary HTML is not a form_post page and is not logged.
        assertLeftAlone("application/json", Built.html("<html><body>account</body></html>"));
        assertEquals(1, capture.records().size());
    }

    @Test
    void theErrorRedirectOfPromptNoneIsATerminalRedirectToo() {
        String location = "http://app.example.com/callback?error=login_required&state=xyz";
        Built built = Built.redirect(302, location);
        run("application/json", built);
        assertEquals(Map.of("redirect", location), built.entity);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "http://localhost:28080/login?flow=%2Frealms%2Fr",
        "/login",
        "/admin/master/console/",
        "/resources/x/login/unstyled/css/a.css",
        "/robots.txt",
        "//evil.example/x",
        "http://localhost:28080/admin/master/console/",
    })
    void aRedirectOutOfTheRealmsTreeIsTerminal(String location) {
        Built built = Built.redirect(302, location);
        run("application/json", built);
        assertEquals(Map.of("redirect", location), built.entity);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "http://localhost:28080/realms/r/login-actions/required-action?code=x",
        "/realms/r/login-actions/authenticate?client_id=a",
        "http://LOCALHOST:28080/realms/r/x",
    })
    void aRedirectToTheFrontendOriginUnderRealmsStaysARedirect(String location) {
        assertLeftAlone("application/json", Built.redirect(302, location));
    }

    @Test
    void aRedirectToAnotherRealmOnTheSameKeycloakBecomesARedirectBody() {
        when(realm.getName()).thenReturn("r");
        String location = "/realms/other/protocol/openid-connect/auth?client_id=x";
        Built built = Built.redirect(303, location);
        marked(built);
        run("application/json", built);
        assertEquals(Map.of("redirect", location), built.entity);
    }

    @Test
    void aRedirectWithinTheRequestsRealmIsFollowed() {
        when(realm.getName()).thenReturn("r");
        assertLeftAlone("application/json", Built.redirect(302, "/realms/r/login-actions/required-action?x=1"));
        assertLeftAlone("application/json", Built.redirect(302, FRONTEND + "realms/r/x"));
    }

    @Test
    void aRealmThatIsAPrefixOfTheRequestsRealmIsAnotherRealm() {
        when(realm.getName()).thenReturn("r");
        Built built = Built.redirect(302, "/realms/r2/x");
        marked(built);
        run("application/json", built);
        assertEquals(Map.of("redirect", "/realms/r2/x"), built.entity);
    }

    @Test
    void underABasePathTheRealmIsJudgedBeneathIt() {
        when(realm.getName()).thenReturn("r");
        base = "http://localhost:28080/auth/";
        frontend = "http://localhost:28080/auth/";
        assertLeftAlone("/auth/realms/r/login-actions/authenticate", "application/json", Built.redirect(302, "/auth/realms/r/x"));
        Built other = Built.redirect(302, "/auth/realms/other/x");
        marked(other);
        run("/auth/realms/r/login-actions/authenticate", "application/json", other);
        assertEquals(Map.of("redirect", "/auth/realms/other/x"), other.entity);
    }

    @Test
    void withoutARealmNameAnOffOriginRedirectIsStillARedirectBody() {
        when(realm.getName()).thenReturn(null);
        Built built = Built.redirect(302, CODE_REDIRECT);
        marked(built);
        run("application/json", built);
        assertEquals(Map.of("redirect", CODE_REDIRECT), built.entity);
    }

    @Test
    void withoutARealmNameARealmsPathIsFollowed() {
        when(realm.getName()).thenReturn(null);
        assertLeftAlone("application/json", Built.redirect(302, "/realms/other/x"));
    }

    @Test
    void aRedirectWithNoLocationIsLeftAlone() {
        assertLeftAlone("application/json", new Built(302, null, null));
    }

    @Test
    void anotherStatusIsLeftAlone() {
        for (int status : new int[] {200, 300, 304, 305, 400, 404, 500}) {
            Built built = Built.redirect(status, CODE_REDIRECT);
            assertLeftAlone("application/json", built);
        }
    }

    // ---- the request: scope and Accept

    @ParameterizedTest
    @ValueSource(strings = {
        "/admin/master/console/",
        "/admin/realms/r/users",
        "/resources/abc/login/unstyled/a.css",
        "/robots.txt",
        "/",
        "/realm/r",
        "/realmsx/r",
        "/realms/../admin/x",
        "/realms/%2e%2e/admin",
        "/realms;a=b/r/x",
        "/realms%2fr/x",
    })
    void aRequestOutsideTheRealmsTreeIsLeftAlone(String path) {
        assertLeftAlone(path, "application/json", Built.redirect(302, CODE_REDIRECT));
    }

    @Test
    void theRealmsTreeFollowsKeycloaksBasePath() {
        base = "http://localhost:28080/auth/";
        frontend = base;
        Built under = Built.redirect(302, CODE_REDIRECT);
        run("/auth/realms/r/x", "application/json", under);
        assertEquals(200, under.status);

        org.mockito.Mockito.clearInvocations(httpResponse);
        assertLeftAlone("/auth/admin/master/console/", "application/json", Built.redirect(302, CODE_REDIRECT));
        // The base path is Keycloak's: without it the path is not under /auth/realms/.
        assertLeftAlone("/realms/r/x", "application/json", Built.redirect(302, CODE_REDIRECT));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "*/*",
        "text/html",
        "application/json;q=0",
        "text/html, application/json; q=0.0",
        "application/xml",
    })
    void aRequestThatDoesNotAcceptJsonGetsKeycloaksResponse(String accept) {
        assertLeftAlone(accept, Built.redirect(302, CODE_REDIRECT));
        assertLeftAlone(accept, Built.html(formPostPage("http://app.example.com/cb", Map.of("code", "c"))));
    }

    @Test
    void noAcceptHeaderIsLeftAlone() {
        assertLeftAlone(null, Built.redirect(302, CODE_REDIRECT));
    }

    @ParameterizedTest
    @ValueSource(strings = {"application/json", "application/problem+json", "text/html, application/json", "application/json;q=0.5"})
    void anyExplicitJsonAcceptTranslates(String accept) {
        Built built = Built.redirect(302, CODE_REDIRECT);
        run(accept, built);
        assertEquals(200, built.status);
    }

    // ---- the gate

    /**
     * Runs both phases of one request the way RESTEasy does, with a property store on the
     * request, and calls {@code between} after the request phase.
     */
    private void runBothPhases(String accept, Built built, Runnable between) {
        ContainerRequestContext request = mock(ContainerRequestContext.class);
        Map<String, Object> properties = new java.util.HashMap<>();
        doAnswer(i -> properties.put(i.getArgument(0), i.getArgument(1))).when(request).setProperty(any(), any());
        when(request.getProperty(any())).thenAnswer(i -> properties.get(i.<String>getArgument(0)));
        UriInfo uriInfo = mock(UriInfo.class);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create(base + LOGIN_PATH.substring(1)));
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        TerminalResponseFilter filter = new TerminalResponseFilter(() -> current, capture.log());
        filter.filter(request);
        between.run();
        filter.filter(request, built.context);
    }

    @Test
    void theSessionOfTheWayInIsUsedWhenTheThreadLocalOneIsGoneOnTheWayOut() {
        // A SAML request to /protocol/saml has the thread-local session on the way in, not out.
        Built built = Built.redirect(302, CODE_REDIRECT);
        runBothPhases("application/json", built, () -> current = null);
        assertEquals(200, built.status);
        assertEquals(Map.of("redirect", CODE_REDIRECT), built.entity);
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
    }

    @Test
    void theSessionOfTheWayInStillMeetsTheThemeGate() {
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        Built built = Built.redirect(302, CODE_REDIRECT);
        runBothPhases("application/json", built, () -> current = null);
        assertEquals(302, built.status);
        assertEquals(CODE_REDIRECT, built.headers.getFirst("Location"));
    }

    @Test
    void aFailureToKeepTheSessionLeavesTheResponsePhaseTheThreadLocalOne() {
        // The supplier fails on the way in only.
        boolean[] failing = {true};
        ContainerRequestContext request = mock(ContainerRequestContext.class);
        UriInfo uriInfo = mock(UriInfo.class);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create(base + LOGIN_PATH.substring(1)));
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(request.getHeaderString("Accept")).thenReturn("application/json");
        TerminalResponseFilter filter = new TerminalResponseFilter(() -> {
            if (failing[0]) throw new IllegalStateException("no session yet");
            return current;
        }, capture.log());
        filter.filter(request); // no exception
        assertEquals(1, capture.records().size(), "a failure in the request phase is logged, not swallowed");
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(capture.messages().get(0).contains("IllegalStateException"), capture.messages().get(0));
        assertFalse(capture.messages().get(0).contains("no session yet"), "where, never why");
        failing[0] = false;
        Built built = Built.redirect(302, CODE_REDIRECT);
        filter.filter(request, built.context);
        assertEquals(200, built.status);
    }

    @Test
    void aVirtualMachineErrorWhileKeepingTheSessionIsNotSwallowed() {
        ContainerRequestContext request = mock(ContainerRequestContext.class);
        TerminalResponseFilter filter = new TerminalResponseFilter(() -> {
            throw new OutOfMemoryError("test");
        }, capture.log());
        assertThrows(OutOfMemoryError.class, () -> filter.filter(request));
    }

    @Test
    void withNoSessionNothingIsTranslated() {
        current = null;
        assertLeftAlone("application/json", Built.redirect(302, CODE_REDIRECT));
        assertLeftAlone("application/json", Built.html(formPostPage("http://app.example.com/cb", Map.of("code", "c"))));
    }

    @Test
    void withNoRealmNothingIsTranslated() {
        when(context.getRealm()).thenReturn(null);
        assertLeftAlone("application/json", Built.redirect(302, CODE_REDIRECT));
    }

    @Test
    void aRealmThatDoesNotUseTheThemeGetsKeycloaksRedirect() {
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        assertLeftAlone("application/json", Built.redirect(302, CODE_REDIRECT));
        assertLeftAlone("application/json", Built.html(formPostPage("http://app.example.com/cb", Map.of("code", "c"))));
    }

    @Test
    void aClientsOwnThemeDecidesWhereTheClientIsKnown() {
        when(context.getClient()).thenReturn(client);
        // The realm opts in, the client does not.
        when(client.getAttribute("login_theme")).thenReturn("keycloak.v2");
        assertLeftAlone("application/json", Built.redirect(302, CODE_REDIRECT));
        // The realm does not, the client does.
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        when(client.getAttribute("login_theme")).thenReturn("unstyled");
        Built built = Built.redirect(302, CODE_REDIRECT);
        run("application/json", built);
        assertEquals(200, built.status);
    }

    @Test
    void anUnresolvableThemeMeansOff() throws Exception {
        when(themes.getTheme("unstyled", Theme.Type.LOGIN)).thenThrow(new java.io.IOException("nope"));
        assertLeftAlone("application/json", Built.redirect(302, CODE_REDIRECT));
    }

    // ---- what is not ours is untouched, whatever headers it carries

    @Test
    void aJsonLoginPageIsLeftAlone() {
        Built page = new Built(200, Map.of("contract", "json-login-v1"), MediaType.APPLICATION_JSON_TYPE);
        marked(page);
        page.headers.putSingle("X-Unstyled-Resume", "http://localhost:28080/realms/r/login-actions/authenticate?x=1");
        assertLeftAlone("application/json", page);
        assertEquals(List.of("login"), page.headers.get("X-Unstyled-Page"));
        assertEquals(List.of("json-login-v1"), page.headers.get("X-Unstyled-Contract"));
    }

    @Test
    void anHtmlPageForAJsonClientIsLeftAlone() {
        Built page = Built.html("<html>login</html>");
        marked(page);
        assertLeftAlone("application/json", page);
    }

    @Test
    void aRedirectKeycloakKeepsKeepsItsHeaders() {
        Built built = Built.redirect(302, "/realms/r/login-actions/required-action");
        built.headers.putSingle("X-Unstyled-Page", "x");
        assertLeftAlone("application/json", built);
    }

    @Test
    void htmlThatIsNotFormPostIsLeftAlone() {
        assertLeftAlone("application/json", Built.html("<html><body>account</body></html>"));
    }

    @Test
    void aNonHtmlOrEmptyEntityIsLeftAlone() {
        assertLeftAlone("application/json", new Built(200, formPostPage("http://app.example.com/cb", Map.of("code", "c")), MediaType.TEXT_PLAIN_TYPE));
        assertLeftAlone("application/json", new Built(200, null, MediaType.TEXT_HTML_TYPE));
        assertLeftAlone("application/json", new Built(200, formPostPage("http://app.example.com/cb", Map.of("code", "c")), null));
        Built notOk = Built.html(formPostPage("http://app.example.com/cb", Map.of("code", "c")));
        notOk.status = 400;
        assertLeftAlone("application/json", notOk);
    }

    // ---- form_post

    /** Keycloak's own page, as its builder writes it. */
    private static String formPostPage(String url, Map<String, String> fields) {
        OIDCRedirectUriBuilder builder = OIDCRedirectUriBuilder.fromUri(url, OIDCResponseMode.FORM_POST, null, null);
        fields.forEach(builder::addParam);
        return (String) builder.build().getEntity();
    }

    @SuppressWarnings("unchecked")
    @Test
    void theFormPostPageBecomesAFormPostBody() {
        Built built = Built.html(TranslationsTest.FORM_POST_HTML);
        marked(built);
        built.headers.putSingle("Cache-Control", "no-store, must-revalidate, max-age=0");
        run("application/json", built);

        assertEquals(200, built.status);
        assertEquals(MediaType.APPLICATION_JSON_TYPE, built.type);
        Map<String, Object> body = (Map<String, Object>) built.entity;
        assertEquals(List.of("formPost"), List.copyOf(body.keySet()));
        Map<String, Object> formPost = (Map<String, Object>) body.get("formPost");
        assertEquals(List.of("url", "fields"), List.copyOf(formPost.keySet()));
        assertFalse(built.headers.containsKey("Content-Length"));
        assertEquals(List.of("no-cache"), built.headers.get("Pragma"));
        assertEquals(List.of("Accept"), built.headers.get("Vary"));
        assertTrue(noMarkers(built));
        built.cookiesAndFramingUntouched();
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
    }

    // ---- the published schema's terminal steps

    @Test
    void aTranslatedRedirectValidatesAgainstTheSchemasRedirectStep() throws Exception {
        TerminalStepSchema schema = new TerminalStepSchema();
        Built built = Built.redirect(302, CODE_REDIRECT);
        run("application/json", built);

        assertEquals(List.of(), schema.validate("redirectStep", built.entity));
        assertEquals(List.of(), schema.validate("terminalStep", built.entity));
        // The check bites: the other step's shape, an extra key and an empty URL are all refused.
        assertFalse(schema.validate("formPostStep", built.entity).isEmpty());
        assertFalse(schema.validate("redirectStep", Map.of("redirect", CODE_REDIRECT, "contractVersion", "json-login-v1")).isEmpty());
        assertFalse(schema.validate("redirectStep", Map.of("redirect", "")).isEmpty());
    }

    @Test
    void aTranslatedFormPostValidatesAgainstTheSchemasFormPostStep() throws Exception {
        TerminalStepSchema schema = new TerminalStepSchema();
        Built built = Built.html(TranslationsTest.FORM_POST_HTML);
        run("application/json", built);

        assertEquals(List.of(), schema.validate("formPostStep", built.entity));
        assertEquals(List.of(), schema.validate("terminalStep", built.entity));
        assertFalse(schema.validate("redirectStep", built.entity).isEmpty());
        assertFalse(schema.validate("formPostStep", Map.of("formPost", Map.of("url", "https://app.example.com/cb"))).isEmpty());
        assertFalse(schema.validate("formPostStep", Map.of("formPost", Map.of("url", "https://app.example.com/cb", "fields", Map.of("a", 1)))).isEmpty());
    }

    @SuppressWarnings("unchecked")
    @Test
    void aStateWithMarkupAndQuotesRoundTripsThroughKeycloaksOwnPage() {
        String state = "a&b<c>\"'";
        String page = formPostPage("https://app.example.com/callback?x=1&y=<2>", Map.of("state", state, "code", "c&d"));
        // The page really did escape them.
        assertTrue(page.contains("&amp;") && page.contains("&lt;") && page.contains("&quot;"));
        Built built = Built.html(page);
        run("application/json", built);

        Map<String, Object> formPost = (Map<String, Object>) ((Map<String, Object>) built.entity).get("formPost");
        // Keycloak percent-encodes the < in the URL itself; the &amp; in it is what the page escaped.
        assertEquals("https://app.example.com/callback?x=1&y=%3C2%3E", formPost.get("url"));
        Map<String, Object> fields = (Map<String, Object>) formPost.get("fields");
        assertEquals(state, fields.get("state"));
        assertEquals("c&d", fields.get("code"));
        // Escaping is undone once, not twice.
        assertEquals("&lt;", Translations.decodeAttribute(HtmlUtils.escapeAttribute("&lt;")));
    }

    /**
     * The canary: the filter reads the page as a String, so a Keycloak release that
     * builds its form_post response with another entity type must fail here.
     */
    @Test
    void keycloaksFormPostEntityIsAString() {
        Object entity = OIDCRedirectUriBuilder.fromUri("https://app.example.com/cb", OIDCResponseMode.FORM_POST, null, null)
            .addParam("code", "c").build().getEntity();
        assertInstanceOf(String.class, entity, "the form_post page is not a String: " + entity.getClass().getName());
    }

    /** Entities a Keycloak release might build a form_post page with instead of a String. */
    static Stream<Arguments> entitiesThatAreNotAString() {
        String page = TranslationsTest.FORM_POST_HTML;
        return Stream.of(
            Arguments.of(Named.of("InputStream", new java.io.ByteArrayInputStream(page.getBytes(StandardCharsets.UTF_8)))),
            Arguments.of(Named.of("byte[]", page.getBytes(StandardCharsets.UTF_8))),
            Arguments.of(Named.of("StringBuilder", new StringBuilder(page))),
            Arguments.of(Named.of("StreamingOutput",
                (jakarta.ws.rs.core.StreamingOutput) out -> out.write(page.getBytes(StandardCharsets.UTF_8)))));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("entitiesThatAreNotAString")
    void aNonStringEntityIsLeftAloneAndLoggedOnceAsAWarning(Object entity) {
        // assertLeftAlone fails if status, headers, media type or the entity itself (same instance) change.
        for (int i = 0; i < 3; i++) {
            assertLeftAlone("application/json", Built.html(entity));
        }
        List<LogRecord> records = capture.records();
        assertEquals(1, records.size(), records.toString());
        assertEquals(Level.WARNING, records.get(0).getLevel());
        assertTrue(records.get(0).getMessage().contains(entity.getClass().getName() + " entity, not a String"), records.get(0).getMessage());
    }

    @Test
    void anOverCapPageIsLeftAloneAndLoggedOnceAsAWarning() {
        String big = TranslationsTest.FORM_POST_HTML + "x".repeat(Translations.FORM_POST_MAX_BYTES);
        assertLeftAlone("application/json", Built.html(big));
        assertLeftAlone("application/json", Built.html(big));
        assertEquals(1, capture.records().size());
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
    }

    @Test
    void aPageUnderTheCapInCharactersButOverItInBytesIsLeftAlone() {
        String wide = TranslationsTest.FORM_POST_HTML + "é".repeat(Translations.FORM_POST_MAX_BYTES / 2);
        assertTrue(wide.length() <= Translations.FORM_POST_MAX_BYTES);
        assertLeftAlone("application/json", Built.html(wide));
    }

    @Test
    void aNonStringEntityOfARealmThatIsNotOursIsNotLogged() {
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        assertLeftAlone("application/json", Built.html(new java.io.ByteArrayInputStream(new byte[0])));
        assertTrue(capture.records().isEmpty());
    }

    // ---- the browser hand-off's Cache-Control

    private static final String LOGOUT_PATH = "/realms/r/protocol/openid-connect/logout";

    /** Keycloak's @NoCache endpoint puts its own line on the JAX-RS response after the provider answered. */
    private Built handoff303() {
        Built built = Built.redirect(303, "/login?flow=%2Frealms%2Fr%2Fprotocol%2Fopenid-connect%2Flogout");
        built.headers.putSingle("Cache-Control", "no-cache");
        return built;
    }

    @Test
    void aMarkedBrowserHandoffGoesOutWithTheSessionsOneNoStoreLine() {
        when(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE)).thenReturn(Boolean.TRUE);
        Built built = handoff303();
        run(LOGOUT_PATH, "text/html", built);

        assertEquals(303, built.status);
        assertEquals(List.of("/login?flow=%2Frealms%2Fr%2Fprotocol%2Fopenid-connect%2Flogout"), built.headers.get("Location"));
        assertFalse(built.headers.containsKey("Cache-Control"));
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
        assertTrue(noMarkers(built));
        built.cookiesAndFramingUntouched();
    }

    @Test
    void aMarkedBrowserHandoffWithNoSessionResponseCarriesOneNoStoreLineItself() {
        when(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE)).thenReturn(Boolean.TRUE);
        when(context.getHttpResponse()).thenReturn(null);
        Built built = handoff303();
        run(LOGOUT_PATH, "text/html", built);
        assertEquals(List.of(Translations.NO_STORE), built.headers.get("Cache-Control"));
    }

    @Test
    void aResponseTheProviderDidNotMarkKeepsItsCacheControl() {
        assertLeftAlone(LOGOUT_PATH, "text/html", handoff303());
        when(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE)).thenReturn("yes");
        assertLeftAlone(LOGOUT_PATH, "text/html", handoff303());
    }

    @Test
    void aMarkedResponseThatIsNotA303WithALocationKeepsItsCacheControl() {
        when(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE)).thenReturn(Boolean.TRUE);
        for (int status : new int[] {200, 302, 307, 400}) {
            Built built = handoff303();
            built.status = status;
            assertLeftAlone(LOGOUT_PATH, "text/html", built);
        }
        Built noLocation = handoff303();
        noLocation.headers.remove("Location");
        assertLeftAlone(LOGOUT_PATH, "text/html", noLocation);
    }

    @Test
    void aFailureSettlingTheHandoffsCacheControlPutsKeycloaksResponseBack() {
        when(session.getAttribute(BrowserHandoff.SESSION_ATTRIBUTE)).thenReturn(Boolean.TRUE);
        doThrow(new IllegalStateException("boom")).when(httpResponse).setHeader(any(), any());
        Built built = handoff303();
        run(LOGOUT_PATH, "text/html", built);

        assertEquals(303, built.status);
        assertEquals(List.of("no-cache"), built.headers.get("Cache-Control"));
        assertEquals(1, capture.records().size());
        assertFalse(capture.records().get(0).getMessage().contains("boom"));
    }

    // ---- failing open

    @Test
    void aFailureWhileTranslatingPutsKeycloaksResponseBack() {
        Built built = Built.redirect(302, CODE_REDIRECT);
        built.headers.putSingle("Cache-Control", "no-store, must-revalidate, max-age=0");
        built.headers.putSingle("Vary", "Origin");
        List<Object> originalVary = built.headers.get("Vary");
        doThrow(new IllegalStateException("boom " + CODE_REDIRECT)).when(httpResponse).setHeader(any(), any());
        run("application/json", built);

        assertEquals(302, built.status);
        assertNull(built.entity);
        assertEquals(List.of(CODE_REDIRECT), built.headers.get("Location"));
        assertEquals(List.of("no-store, must-revalidate, max-age=0"), built.headers.get("Cache-Control"));
        assertEquals(List.of("Origin"), built.headers.get("Vary"));
        assertEquals(List.of("Origin"), originalVary);
        assertFalse(built.headers.containsKey("Pragma"));
        built.cookiesAndFramingUntouched();
        assertEquals(1, capture.records().size());
        String line = capture.records().get(0).getMessage();
        assertFalse(line.contains("boom") || line.contains("callback"), line);
    }

    @Test
    void aFailureWhileDecidingLeavesTheResponseAloneAndLogs() {
        Built built = Built.redirect(302, CODE_REDIRECT);
        marked(built);
        when(context.getRealm()).thenThrow(new IllegalStateException("boom"));
        MultivaluedMap<String, Object> before = new MultivaluedHashMap<>(built.headers);
        run("application/json", built);
        assertEquals(302, built.status);
        assertEquals(before, built.headers);
        assertEquals(1, capture.records().size());
    }

    @Test
    void aVirtualMachineErrorIsNotSwallowed() {
        Built built = Built.redirect(302, CODE_REDIRECT);
        when(context.getRealm()).thenThrow(new StackOverflowError());
        assertThrows(StackOverflowError.class, () -> run("application/json", built));
    }

    @Test
    void varyIsNotDuplicatedAndKeepsWhatIsThere() {
        Built built = Built.redirect(302, CODE_REDIRECT);
        built.headers.putSingle("Vary", "Origin");
        run("application/json", built);
        assertEquals(List.of("Origin", "Accept"), built.headers.get("Vary"));

        Built already = Built.redirect(302, CODE_REDIRECT);
        already.headers.putSingle("Vary", "origin, accept");
        run("application/json", already);
        assertEquals(List.of("origin, accept"), already.headers.get("Vary"));
    }

    @Test
    void theFilterIsRegisteredAsAProviderAtPriority100WithANoArgConstructor() throws Exception {
        assertTrue(TerminalResponseFilter.class.isAnnotationPresent(Provider.class));
        assertEquals(100, TerminalResponseFilter.class.getAnnotation(Priority.class).value());
        assertTrue(java.lang.reflect.Modifier.isPublic(TerminalResponseFilter.class.getConstructor().getModifiers()));
    }
}
