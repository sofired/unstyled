package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import jakarta.annotation.Priority;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HEAD;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ResourceInfo;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriInfo;
import jakarta.ws.rs.ext.Provider;
import java.io.IOException;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URI;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.logging.Level;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.keycloak.http.HttpResponse;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakUriInfo;
import org.keycloak.models.RealmModel;
import org.keycloak.models.ThemeManager;
import org.keycloak.services.resources.LoginActionsService;
import org.keycloak.theme.Theme;
import org.keycloak.urls.UrlType;
import org.mockito.ArgumentCaptor;

/**
 * The action-token hand-off with a mocked session and request. What a real
 * RESTEasy does with it (registration, ordering, the router's answer, the
 * response that goes out) is the live check recorded in the PR text; these tests
 * cover what the filter decides.
 */
class ActionTokenRequestFilterTest {
    private static final String BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    /** Stands in for a mailed token: it must reach the SPA in `flow` and nowhere else. */
    private static final String KEY = "SECRET.TOKEN.VALUE";
    private static final String QUERY = "key=" + KEY + "&execution=e1&client_id=app";
    private static final String TOKEN_PATH = "/realms/test-realm/login-actions/action-token";

    private final LogCapture capture = new LogCapture();
    private final Map<String, String> environment = new HashMap<>(Map.of(LoginUiSettings.VARIABLE, "/login"));
    private final Map<String, String> attributes = new HashMap<>();
    private final KeycloakSession session = mock(KeycloakSession.class);
    private final KeycloakContext context = mock(KeycloakContext.class);
    private final RealmModel realm = mock(RealmModel.class);
    private final HttpResponse httpResponse = mock(HttpResponse.class);
    private final ThemeManager themes = mock(ThemeManager.class);
    private final ContainerRequestContext request = mock(ContainerRequestContext.class);
    private final UriInfo uriInfo = mock(UriInfo.class);
    private final ResourceInfo resourceInfo = mock(ResourceInfo.class);

    private String method = "GET";
    private String path = TOKEN_PATH;
    private String base = "http://localhost:8080/";
    private String accept = BROWSER;
    private KeycloakSession current = session;

    ActionTokenRequestFilterTest() throws Exception {
        when(session.getContext()).thenReturn(context);
        when(session.theme()).thenReturn(themes);
        when(context.getRealm()).thenReturn(realm);
        when(context.getHttpResponse()).thenReturn(httpResponse);
        when(realm.getName()).thenReturn("test-realm");
        when(realm.getLoginTheme()).thenReturn("unstyled");
        when(realm.getAttribute(any())).thenAnswer(i -> attributes.get(i.<String>getArgument(0)));
        Theme theme = mock(Theme.class);
        Properties properties = new Properties();
        properties.setProperty("unstyledJson", "true");
        when(theme.getProperties()).thenReturn(properties);
        when(themes.getTheme("unstyled", Theme.Type.LOGIN)).thenReturn(theme);
        // Keycloak routed it to the action-token method.
        routedTo(loginActionsMethod("action-token", GET.class));
    }

    @AfterEach
    void resetConfiguration() {
        ConfigStub.reset();
    }

    /** A method of Keycloak's login-actions resource by its @Path and verb, so the test follows the class, not a signature. */
    private static Method loginActionsMethod(String path, Class<? extends java.lang.annotation.Annotation> verb) {
        return Arrays.stream(LoginActionsService.class.getDeclaredMethods())
            .filter(m -> m.isAnnotationPresent(Path.class) && m.getAnnotation(Path.class).value().equals(path) && m.isAnnotationPresent(verb))
            .findFirst().orElseThrow(() -> new AssertionError("LoginActionsService has no @" + verb.getSimpleName() + " @Path(\"" + path + "\")"));
    }

    private void routedTo(Method method) {
        when(resourceInfo.getResourceMethod()).thenReturn(method);
        when(resourceInfo.getResourceClass()).thenReturn((Class) (method == null ? null : method.getDeclaringClass()));
    }

    private ActionTokenRequestFilter filter() {
        ActionTokenRequestFilter filter = new ActionTokenRequestFilter(environment::get, () -> current, capture.log());
        filter.resourceInfo = resourceInfo;
        return filter;
    }

    /** Runs the filter on the current request; returns the response it answered with, or null. */
    private Response run() {
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + path + "?" + QUERY));
        filter().filter(request);
        ArgumentCaptor<Response> answer = ArgumentCaptor.forClass(Response.class);
        verify(request, org.mockito.Mockito.atMost(1)).abortWith(answer.capture());
        return answer.getAllValues().isEmpty() ? null : answer.getValue();
    }

    private static String location(Response response) {
        return response.getHeaderString("Location");
    }

    private static String flowOf(Response response) {
        String query = URI.create(location(response)).getRawQuery();
        assertTrue(query.startsWith("flow="), query);
        return java.net.URLDecoder.decode(query.substring("flow=".length()), java.nio.charset.StandardCharsets.UTF_8);
    }

    private void assertNoHandoff() {
        assertNull(run(), "the request goes on to Keycloak");
    }

    // ---- what is handed off

    @Test
    void aBrowserGetIsHandedToTheSpaWithTheTokenUrlAsTheFlow() {
        Response response = run();

        assertNotNull(response);
        assertEquals(303, response.getStatus());
        assertEquals(TOKEN_PATH + "?" + QUERY, flowOf(response));
        assertTrue(location(response).startsWith("/login?flow=%2Frealms%2Ftest-realm%2Flogin-actions%2Faction-token%3Fkey%3D"), location(response));
        assertEquals("no-referrer", response.getHeaderString("Referrer-Policy"));
        assertFalse(response.hasEntity());
        assertTrue(response.getHeaders().keySet().stream().noneMatch(name -> name.toLowerCase().startsWith("x-unstyled-")));
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"*/*", "text/html", "text/html, application/json;q=0", "text/html;q=0.9, application/json;q=0.0",
        "application/xml", "TEXT/HTML"})
    void anAcceptThatDoesNotAskForJsonIsHandedOff(String value) {
        accept = value;
        assertNotNull(run(), String.valueOf(value));
    }

    @ParameterizedTest
    @ValueSource(strings = {"application/json", "application/json, text/html", "text/html, application/json;q=0.5",
        "application/vnd.api+json", "APPLICATION/JSON;charset=utf-8"})
    void anAcceptThatAsksForJsonPassesThrough(String value) {
        accept = value;
        assertNoHandoff();
        verifyNoInteractions(session);
    }

    @Test
    void aHeadIsHandedOffToo() {
        method = "HEAD";
        accept = null;
        Response response = run();
        assertNotNull(response);
        assertEquals(303, response.getStatus());
        assertFalse(response.hasEntity());
    }

    @ParameterizedTest
    @ValueSource(strings = {"POST", "PUT", "DELETE", "OPTIONS", "PATCH", "get"})
    void anyOtherMethodPassesThroughWithoutTouchingTheSession(String verb) {
        method = verb;
        assertNoHandoff();
        verifyNoInteractions(session);
    }

    @Test
    void theFlowIsBuiltFromTheSessionsRealmAndTheOriginalQueryNotFromTheMatchedSpelling() {
        // Keycloak routed these to the action-token method: the trailing slash, and (by the matcher's rule) matrix parameters and escapes.
        for (String spelling : new String[] {TOKEN_PATH + "/", "/realms/test-realm/login-actions/action-token;a=b",
            "/realms/test-realm/login-actions/%61ction-token", "/realms/test%2Drealm/login-actions/action-token"}) {
            path = spelling;
            Response response = run();
            assertNotNull(response, spelling);
            assertEquals(TOKEN_PATH + "?" + QUERY, flowOf(response), spelling);
            org.mockito.Mockito.clearInvocations(request);
        }
    }

    @Test
    void theRealmInThePathNeverDecidesTheFlow() {
        // The session's realm is what Keycloak resolved; a different string in the path does not matter.
        path = "/realms/other-realm/login-actions/action-token";
        assertEquals("/realms/test-realm/login-actions/action-token?" + QUERY, flowOf(run()));
    }

    @Test
    void aRealmNameIsPercentEncodedAsOnePathSegment() {
        when(realm.getName()).thenReturn("my realm/é#?");
        String flow = flowOf(run());
        assertEquals("/realms/my%20realm%2F%C3%A9%23%3F/login-actions/action-token?" + QUERY, flow);
    }

    @Test
    void withoutAQueryTheFlowHasNoQuestionMark() {
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH));
        filter().filter(request);
        ArgumentCaptor<Response> answer = ArgumentCaptor.forClass(Response.class);
        verify(request).abortWith(answer.capture());
        assertEquals(TOKEN_PATH, flowOf(answer.getValue()));
    }

    @Test
    void anHttpRelativePathIsPartOfTheFlow() {
        base = "http://localhost:8080/auth/";
        path = "/auth" + TOKEN_PATH;
        KeycloakUriInfo frontend = mock(KeycloakUriInfo.class);
        when(frontend.getBaseUri()).thenReturn(URI.create("http://localhost:8080/auth/"));
        when(context.getUri(UrlType.FRONTEND)).thenReturn(frontend);

        Response response = run();

        assertEquals("/auth" + TOKEN_PATH + "?" + QUERY, flowOf(response));
        assertTrue(location(response).startsWith("/login?flow=%2Fauth%2Frealms%2F"), location(response));
        // The action-token path matcher agrees (the cross-check logged nothing).
        assertTrue(capture.records().isEmpty(), capture.messages().toString());
    }

    @Test
    void theHandoffIsAPathNeverAnOriginWhateverTheHostSays() {
        // The request URI follows the Host header; the answer must not carry it.
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("https://evil.example/"));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("https://evil.example" + TOKEN_PATH + "?" + QUERY));
        filter().filter(request);
        ArgumentCaptor<Response> answer = ArgumentCaptor.forClass(Response.class);
        verify(request).abortWith(answer.capture());
        assertTrue(location(answer.getValue()).startsWith("/login?flow="), location(answer.getValue()));
        assertFalse(location(answer.getValue()).contains("evil"), location(answer.getValue()));
        assertFalse(flowOf(answer.getValue()).contains("evil"));
    }

    // ---- Cache-Control

    @Test
    void noStoreReplacesKeycloaksOwnLineOnTheSessionsResponseSoThereIsOne() {
        Response response = run();

        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
        assertNull(response.getHeaderString("Cache-Control"), "a second line on the response itself would be a second Cache-Control");
    }

    @Test
    void withoutASessionResponseTheLineGoesOnTheResponseItself() {
        when(context.getHttpResponse()).thenReturn(null);
        assertEquals(Translations.NO_STORE, run().getHeaderString("Cache-Control"));
    }

    // ---- the realm, the theme and the setting

    @Test
    void aRealmWhoseLoginThemeDoesNotOptInIsLeftAlone() throws IOException {
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        Theme plain = mock(Theme.class);
        when(plain.getProperties()).thenReturn(new Properties());
        when(themes.getTheme("keycloak.v2", Theme.Type.LOGIN)).thenReturn(plain);

        assertNoHandoff();
        verify(httpResponse, never()).setHeader(any(), any());
        assertTrue(capture.records().isEmpty());
    }

    @Test
    void noSessionNoContextOrNoRealmPassesThrough() {
        current = null;
        assertNoHandoff();
        current = session;
        when(context.getRealm()).thenReturn(null);
        org.mockito.Mockito.clearInvocations(request);
        assertNoHandoff();
        when(session.getContext()).thenReturn(null);
        org.mockito.Mockito.clearInvocations(request);
        assertNoHandoff();
        assertTrue(capture.records().isEmpty());
    }

    @Test
    void theRealmAttributeBeatsTheEnvironmentFallback() {
        attributes.put(LoginUiSettings.REALM_ATTRIBUTE, "/spa");
        assertTrue(location(run()).startsWith("/spa?flow="));
    }

    @Test
    void thePerRealmVariableBeatsTheAttribute() {
        attributes.put(LoginUiSettings.REALM_ATTRIBUTE, "/spa");
        environment.put(LoginUiSettings.VARIABLE + "_" + PageFallbackPolicy.realmKey("test-realm"), "/mine");
        assertTrue(location(run()).startsWith("/mine?flow="));
    }

    @Test
    void anAbsoluteSpaUrlOnTheFrontendOriginIsHandedOffAsItsPath() {
        KeycloakUriInfo frontend = mock(KeycloakUriInfo.class);
        when(frontend.getBaseUri()).thenReturn(URI.create("https://login.example.com/"));
        when(context.getUri(UrlType.FRONTEND)).thenReturn(frontend);
        attributes.put(LoginUiSettings.REALM_ATTRIBUTE, "https://login.example.com/app/login");

        assertTrue(location(run()).startsWith("/app/login?flow="), "a path only, never the origin");
    }

    @Test
    void noSettingMeansNoHandoff() {
        environment.clear();
        assertNoHandoff();
        verify(httpResponse, never()).setHeader(any(), any());
    }

    @Test
    void anInvalidSpaUrlHandsNothingOffAndLogsOneErrorWithoutTheValue() {
        attributes.put(LoginUiSettings.REALM_ATTRIBUTE, "https://evil.example/login?x=1");
        environment.put(LoginUiSettings.VARIABLE, "/login");

        for (int i = 0; i < 3; i++) {
            assertNoHandoff();
            org.mockito.Mockito.clearInvocations(request);
        }

        assertEquals(1, capture.records().size(), capture.messages().toString());
        assertEquals(Level.SEVERE, capture.records().get(0).getLevel());
        assertFalse(capture.messages().get(0).contains("evil"));
        verify(httpResponse, never()).setHeader(any(), any());
    }

    // ---- what Keycloak routed

    @Test
    void whatKeycloakRoutedDecidesNotThePath() {
        // Keycloak routed it to the action-token method under a spelling the matcher does not know.
        path = "/realms/test-realm/login-actions/some-future-spelling";

        Response response = run();

        assertNotNull(response);
        assertEquals("/realms/test-realm/login-actions/action-token?" + QUERY, flowOf(response));
        assertEquals(1, capture.records().size());
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(capture.messages().get(0).contains("differ"));
    }

    @Test
    void aPathThatLooksLikeTheEndpointButWasRoutedToAnotherLoginActionIsStillHandedOffAndLogged() {
        // If Keycloak renamed the method, a mailed token must still not reach it.
        routedTo(loginActionsMethod("authenticate", GET.class));

        assertNotNull(run());
        assertEquals(1, capture.records().size());
        assertTrue(capture.messages().get(0).contains("differ"));
    }

    @Test
    void aLoginActionThatIsNotTheEndpointAndDoesNotLookLikeItIsLeftAlone() {
        routedTo(loginActionsMethod("authenticate", GET.class));
        path = "/realms/test-realm/login-actions/authenticate";

        assertNoHandoff();
        assertTrue(capture.records().isEmpty());
        verifyNoInteractions(session);
    }

    @Test
    void aRequestRoutedElsewhereWhosePathIsTheEndpointIsStillHandedOffAndLoggedOnce() throws Exception {
        routedTo(Object.class.getMethod("toString"));

        for (int i = 0; i < 3; i++) {
            assertNotNull(run());
            org.mockito.Mockito.clearInvocations(request);
        }

        assertEquals(1, capture.records().size(), capture.messages().toString());
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(capture.messages().get(0).contains("differ"));
    }

    @Test
    void aRequestRoutedElsewhereWithAnotherPathIsLeftAloneAndCostsNoSessionCall() throws Exception {
        routedTo(Object.class.getMethod("toString"));
        path = "/realms/test-realm/.well-known/openid-configuration";
        assertNoHandoff();
        verifyNoInteractions(session);
        assertTrue(capture.records().isEmpty());
    }

    /** A class that is not Keycloak's, with a method that carries the endpoint's @Path. */
    static final class LookAlike {
        @Path("action-token")
        @GET
        public void actionToken() {
        }
    }

    @Test
    void aMethodOnAnotherClassWithTheEndpointsPathIsOtherNotTheEndpoint() throws Exception {
        routedTo(LookAlike.class.getMethod("actionToken"));

        // Path says endpoint too: handed off, with the one "differ" warning (the router did not say so).
        assertNotNull(run());
        assertEquals(1, capture.records().size(), capture.messages().toString());
        assertTrue(capture.messages().get(0).contains("differ"));

        // Path does not match: the look-alike alone must not hand off.
        path = "/realms/test-realm/login-actions/authenticate";
        org.mockito.Mockito.clearInvocations(request);
        assertNoHandoff();
        assertEquals(1, capture.records().size());
    }

    @Test
    void aDeclaringClassWithAnotherNameIsNotTheLoginActionsResourceAndNeverThrows() throws Exception {
        assertFalse(KeycloakAccess.isLoginActionsMethod(Object.class.getMethod("toString")));
        assertFalse(KeycloakAccess.isLoginActionsMethod(null));
        assertEquals(LoginActionsService.class.getName(), KeycloakAccess.LOGIN_ACTIONS_CLASS);
        assertTrue(KeycloakAccess.isLoginActionsMethod(loginActionsMethod("action-token", GET.class)));
    }

    @Test
    void aLinkageErrorWhileReadingTheMethodMeansUnknownAndThePathDecides() throws Exception {
        Method broken = mock(Method.class);
        when(broken.getDeclaringClass()).thenThrow(new NoClassDefFoundError("gone"));
        when(resourceInfo.getResourceMethod()).thenReturn(broken);
        assertThrows(NoClassDefFoundError.class, () -> KeycloakAccess.isLoginActionsMethod(broken));
        assertNotNull(run());
        assertTrue(capture.records().isEmpty());

        when(resourceInfo.getResourceMethod()).thenThrow(new NoClassDefFoundError("gone"));
        org.mockito.Mockito.clearInvocations(request);
        path = "/realms/test-realm/login-actions/authenticate";
        assertNoHandoff();
    }

    @Test
    void theHeadMethodOfTheEndpointIsTheEndpointToo() {
        routedTo(loginActionsMethod("action-token", HEAD.class));
        method = "HEAD";
        assertNotNull(run());
        assertTrue(capture.records().isEmpty());
    }

    @Test
    void whenJaxRsCannotSayTheMatcherDecides() {
        routedTo(null);
        assertNotNull(run());
        assertTrue(capture.records().isEmpty(), "there is nothing to cross-check");

        path = "/realms/test-realm/login-actions/authenticate";
        org.mockito.Mockito.clearInvocations(request);
        assertNoHandoff();
    }

    @Test
    void aResourceInfoThatThrowsOrIsMissingFallsBackToTheMatcher() {
        when(resourceInfo.getResourceMethod()).thenThrow(new IllegalStateException("no request bound to this thread"));
        assertNotNull(run());
        assertTrue(capture.records().isEmpty());

        ActionTokenRequestFilter bare = new ActionTokenRequestFilter(environment::get, () -> current, capture.log());
        assertNull(bare.resourceInfo);
        org.mockito.Mockito.clearInvocations(request);
        when(request.getMethod()).thenReturn("GET");
        when(request.getHeaderString("Accept")).thenReturn(BROWSER);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH + "?" + QUERY));
        bare.filter(request);
        verify(request).abortWith(any());
    }

    @Test
    void theRouterAgreesWithTheMatcherOnTheEndpointsOwnAnnotation() {
        // The filter keys on @Path("action-token") of LoginActionsService; fail loudly if a Keycloak line drops it.
        assertEquals("action-token", loginActionsMethod("action-token", GET.class).getAnnotation(Path.class).value());
        assertEquals(ActionTokenRequestFilter.ACTION_TOKEN_PATH, loginActionsMethod("action-token", HEAD.class).getAnnotation(Path.class).value());
    }

    // ---- failing open, and never logging a token

    @Test
    void aFailureLetsTheRequestGoToKeycloakAndLogsWhereNotWhy() {
        when(realm.getName()).thenThrow(new IllegalStateException("boom for key=" + KEY));

        assertNoHandoff();

        assertEquals(1, capture.records().size());
        String message = capture.messages().get(0);
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(message.contains("IllegalStateException"), message);
        assertTrue(message.contains("the request goes to Keycloak unchanged"), message);
        assertFalse(message.contains(KEY));
        verify(httpResponse, never()).setHeader(any(), any());
    }

    @Test
    void aFailureReplacingCacheControlAfterTheAbortLogsOnceAndDoesNotClaimTheRequestIsKeycloaks() {
        doThrow(new IllegalStateException("cannot set header for key=" + KEY)).when(httpResponse).setHeader(any(), any());
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH + "?" + QUERY));
        filter().filter(request); // no exception
        verify(request).abortWith(any()); // the request was answered with the hand-off
        assertEquals(1, capture.records().size());
        String message = capture.messages().get(0);
        assertEquals(Level.WARNING, capture.records().get(0).getLevel());
        assertTrue(message.contains("IllegalStateException"), message);
        assertTrue(message.contains("the hand-off goes out with Keycloak's own Cache-Control"), message);
        assertFalse(message.contains("goes to Keycloak unchanged"), message);
        assertFalse(message.contains(KEY));
    }

    @Test
    void aFailureWhileAnsweringLeavesTheRequestToKeycloak() {
        doThrow(new IllegalStateException("cannot abort")).when(request).abortWith(any());
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH + "?" + QUERY));
        filter().filter(request); // no exception
        verify(request).abortWith(any()); // the failure came from the abort itself
        assertEquals(1, capture.records().size());
        assertTrue(capture.messages().get(0).contains("IllegalStateException"));
        // Keycloak's own response is left as it built it: no Cache-Control replaced on the failed path.
        verify(httpResponse, never()).setHeader(any(), any());
    }

    @Test
    void aThrowingSessionLookupFailsOpen() {
        ActionTokenRequestFilter filter = new ActionTokenRequestFilter(environment::get, () -> {
            throw new IllegalStateException("no session");
        }, capture.log());
        filter.resourceInfo = resourceInfo;
        when(request.getMethod()).thenReturn("GET");
        when(request.getHeaderString("Accept")).thenReturn(BROWSER);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH + "?" + QUERY));

        filter.filter(request);

        verify(request, never()).abortWith(any());
        assertEquals(1, capture.records().size());
    }

    @Test
    void aVirtualMachineErrorIsNotSwallowed() {
        when(realm.getName()).thenThrow(new OutOfMemoryError("test"));
        when(request.getMethod()).thenReturn(method);
        when(request.getHeaderString("Accept")).thenReturn(accept);
        when(request.getUriInfo()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(base));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:8080" + TOKEN_PATH + "?" + QUERY));

        assertThrows(OutOfMemoryError.class, () -> filter().filter(request));
    }

    @Test
    void noLogLineEverCarriesTheTokenOrTheQuery() {
        // Every path that logs: an invalid setting, a failure, a router disagreement.
        attributes.put(LoginUiSettings.REALM_ATTRIBUTE, "https://evil.example/login");
        run();
        attributes.clear();
        path = "/realms/test-realm/login-actions/other-spelling";
        org.mockito.Mockito.clearInvocations(request);
        run();
        when(realm.getName()).thenThrow(new IllegalStateException(QUERY));
        org.mockito.Mockito.clearInvocations(request);
        run();

        assertEquals(3, capture.records().size(), capture.messages().toString()); // invalid URL, differ, failure
        for (String message : capture.messages()) {
            assertFalse(message.contains(KEY), message);
            assertFalse(message.contains("execution"), message);
            assertFalse(message.contains("?"), message);
        }
    }

    @Test
    void anInvalidEnvironmentValueAndAnInvalidPerRealmVariableEachHandNothingOff() {
        environment.put(LoginUiSettings.VARIABLE, "//evil.example/x");
        assertNoHandoff();
        assertEquals(1, capture.records().size());
        assertFalse(capture.messages().get(0).contains("evil"));

        environment.put(LoginUiSettings.VARIABLE + "_" + PageFallbackPolicy.realmKey("test-realm"), "/login?x=1");
        org.mockito.Mockito.clearInvocations(request);
        assertNoHandoff();
        assertEquals(2, capture.records().size(), capture.messages().toString());
        assertTrue(capture.messages().get(1).contains(LoginUiSettings.VARIABLE + "_"));
        assertFalse(capture.messages().get(1).contains("x=1"));
    }

    @Test
    void aThemedRealmWithNoSpaUrlIsLoggedOncePerRealmWithoutAUrl() {
        environment.clear();
        for (int i = 0; i < 3; i++) {
            assertNoHandoff();
            org.mockito.Mockito.clearInvocations(request);
        }
        assertEquals(1, capture.records().size(), capture.messages().toString());
        assertTrue(capture.messages().get(0).contains("test-realm"));
        assertTrue(capture.messages().get(0).contains("no login UI URL"));

        when(realm.getName()).thenReturn("other");
        assertNoHandoff();
        assertEquals(2, capture.records().size());
    }

    @Test
    void theFlowPathEndsExactlyInLoginActionsActionTokenBeforeAnyQuery() {
        for (String spelling : new String[] {TOKEN_PATH, TOKEN_PATH + "/", TOKEN_PATH + ";a=b"}) {
            path = spelling;
            String flow = flowOf(run());
            assertTrue(flow.substring(0, flow.indexOf('?')).endsWith("/login-actions/action-token"), flow);
            org.mockito.Mockito.clearInvocations(request);
        }
    }

    // ---- how it is registered

    @Test
    void itIsAProviderWithAPublicNoArgConstructorSoKeycloakRegistersIt() throws Exception {
        assertTrue(Modifier.isPublic(ActionTokenRequestFilter.class.getModifiers()));
        assertTrue(ActionTokenRequestFilter.class.isAnnotationPresent(Provider.class));
        assertEquals(100, ActionTokenRequestFilter.class.getAnnotation(Priority.class).value());
        assertFalse(ActionTokenRequestFilter.class.isAnnotationPresent(jakarta.ws.rs.container.PreMatching.class),
            "post-matching: the session and the realm exist only then");
        Constructor<ActionTokenRequestFilter> constructor = ActionTokenRequestFilter.class.getConstructor();
        assertNotNull(constructor.newInstance());
    }
}
