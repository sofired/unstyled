package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.Response;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.logging.Level;
import org.junit.jupiter.api.Test;
import org.keycloak.models.RealmModel;

class BrowserHandoffTest {
    private static final URI FRONTEND = URI.create("https://kc.example/");
    private static final String BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    private static final String RESUME = "https://kc.example/realms/test/login-actions/authenticate?client_id=app&tab_id=t1";
    private final LogCapture capture = new LogCapture();
    private final LogCapture missing = new LogCapture();

    private static RealmModel realm(String name, Map<String, String> attributes) {
        RealmModel realm = mock(RealmModel.class);
        when(realm.getName()).thenReturn(name);
        attributes.forEach((key, value) -> when(realm.getAttribute(key)).thenReturn(value));
        return realm;
    }

    private Response redirect(String resume, URI frontend, Map<String, String> environment, RealmModel realm) {
        return BrowserHandoff.redirect(resume, frontend, environment::get, realm, capture.log(), missing.log());
    }

    @Test
    void onlyAGetThatListsHtmlAndNoJsonAndRenderedIsACandidate() {
        assertTrue(BrowserHandoff.isCandidate("GET", BROWSER, 200));
        assertTrue(BrowserHandoff.isCandidate("GET", "text/html", 200));
        assertFalse(BrowserHandoff.isCandidate("POST", BROWSER, 200));
        assertFalse(BrowserHandoff.isCandidate("HEAD", BROWSER, 200));
        assertFalse(BrowserHandoff.isCandidate("get", BROWSER, 200));
        assertFalse(BrowserHandoff.isCandidate(null, BROWSER, 200));
        assertFalse(BrowserHandoff.isCandidate("GET", null, 200));
        assertFalse(BrowserHandoff.isCandidate("GET", "*/*", 200));
        assertFalse(BrowserHandoff.isCandidate("GET", "application/json", 200));
        assertFalse(BrowserHandoff.isCandidate("GET", "text/html, application/json", 200));
        assertFalse(BrowserHandoff.isCandidate("GET", "text/html, application/problem+json;q=0.5", 200));
        for (int status : new int[] {302, 400, 401, 404, 500}) {
            assertFalse(BrowserHandoff.isCandidate("GET", BROWSER, status), String.valueOf(status));
        }
    }

    @Test
    void theRedirectIsA303ToAPathWithAReferrerPolicyAndNoBodyOrCacheLine() {
        Response response = redirect(RESUME, FRONTEND, Map.of("UNSTYLED_LOGIN_UI_URL", "/login"), realm("test", Map.of()));

        assertEquals(303, response.getStatus());
        assertEquals("/login?flow=%2Frealms%2Ftest%2Flogin-actions%2Fauthenticate%3Fclient_id%3Dapp%26tab_id%3Dt1",
            response.getHeaderString("Location"));
        assertEquals("no-referrer", response.getHeaderString("Referrer-Policy"));
        assertNull(response.getHeaders().getFirst("Cache-Control"), "the provider sets the one line on the session's response");
        assertNull(response.getEntity());
        assertTrue(response.getHeaders().keySet().stream().noneMatch(name -> name.toLowerCase().startsWith("x-unstyled-")));
        assertEquals(List.of(), capture.messages());
    }

    @Test
    void theSpaPathComesFromTheRealmAttributeWhenThereIsNoRealmVariable() {
        Response response = redirect(RESUME, FRONTEND, Map.of(), realm("test", Map.of("unstyled.loginUiUrl", "/spa/login")));
        assertTrue(response.getHeaderString("Location").startsWith("/spa/login?flow=%2Frealms%2Ftest%2F"));
    }

    @Test
    void anAbsoluteSpaUrlOnTheFrontendOriginBecomesAPath() {
        Response response = redirect(RESUME, FRONTEND, Map.of("UNSTYLED_LOGIN_UI_URL", "https://kc.example/login"), realm("test", Map.of()));
        assertTrue(response.getHeaderString("Location").startsWith("/login?flow="), response.getHeaderString("Location"));
    }

    @Test
    void flowKeepsKeycloaksBasePath() {
        URI frontend = URI.create("https://kc.example/auth/");
        Response response = redirect("https://kc.example/auth/realms/test/login-actions/authenticate?tab_id=t1", frontend,
            Map.of("UNSTYLED_LOGIN_UI_URL", "/login"), realm("test", Map.of()));
        assertEquals("/login?flow=%2Fauth%2Frealms%2Ftest%2Flogin-actions%2Fauthenticate%3Ftab_id%3Dt1", response.getHeaderString("Location"));
    }

    @Test
    void aResumeUrlOnAnotherOriginIsNotHandedOffAndLogsOneWarning() {
        Map<String, String> environment = Map.of("UNSTYLED_LOGIN_UI_URL", "/login");
        for (String resume : List.of("https://evil.example/realms/test/login-actions/authenticate",
            "http://kc.example/realms/test/login-actions/authenticate",
            "https://kc.example:8443/realms/test/login-actions/authenticate",
            "https://kc.example/admin/master/console/", "https://kc.example/login-actions/authenticate")) {
            assertNull(redirect(resume, FRONTEND, environment, realm("test", Map.of())), resume);
        }
        assertEquals(1, capture.messages().size(), "one line however often it happens");
        assertEquals(List.of(Level.WARNING), capture.levels());
        String line = capture.messages().get(0);
        assertTrue(line.contains("frontend origin"), line);
        assertFalse(line.contains("evil") || line.contains("tab_id"), "no URL in the log");
    }

    @Test
    void anUnknownFrontendOriginIsNotHandedOff() {
        assertNull(redirect(RESUME, null, Map.of("UNSTYLED_LOGIN_UI_URL", "/login"), realm("test", Map.of())));
    }

    @Test
    void noResumeUrlMeansNoHandOffAndNoLog() {
        assertNull(redirect(null, FRONTEND, Map.of("UNSTYLED_LOGIN_UI_URL", "/login"), realm("test", Map.of())));
        assertEquals(List.of(), capture.messages());
    }

    @Test
    void aThemedRealmWithNoSpaUrlWarnsOncePerRealm() {
        for (int i = 0; i < 3; i++) {
            assertNull(redirect(RESUME, FRONTEND, Map.of(), realm("one", Map.of())));
        }
        assertNull(redirect(RESUME, FRONTEND, Map.of(), realm("two", Map.of())));
        assertEquals(2, missing.messages().size());
        assertTrue(missing.messages().get(0).contains("Realm one"), missing.messages().get(0));
        assertTrue(missing.messages().get(1).contains("Realm two"), missing.messages().get(1));
        assertEquals(List.of(Level.WARNING, Level.WARNING), missing.levels());
        assertEquals(List.of(), capture.messages(), "the shared filter log is not spent on it");
    }

    @Test
    void anInvalidSpaUrlIsNotHandedOffAndIsNotAlsoReportedAsMissing() {
        assertNull(redirect(RESUME, FRONTEND, Map.of("UNSTYLED_LOGIN_UI_URL", "https://evil.example/login"), realm("test", Map.of())));
        assertEquals(1, capture.messages().size());
        assertEquals(List.of(Level.SEVERE), capture.levels());
        assertFalse(capture.messages().get(0).contains("evil"), "the value is never logged");
    }

    @Test
    void aHostileFlowIsEncodedIntoOneParameter() {
        Response response = redirect("https://kc.example/realms/test/login-actions/authenticate?a=1&flow=/evil&b=%0d%0aSet-Cookie:x",
            FRONTEND, Map.of("UNSTYLED_LOGIN_UI_URL", "/login"), realm("test", Map.of()));
        String location = response.getHeaderString("Location");
        assertTrue(location.startsWith("/login?flow=%2Frealms%2F"), location);
        assertEquals(1, location.split("\\?", -1).length - 1, "one query");
        assertFalse(location.contains("&") || location.contains("\r") || location.contains("\n"), location);
    }

    @Test
    void onlyTheRealmsExactLogoutPathIsTheLogoutEndpoint() {
        URI base = URI.create("https://kc.example/");
        String logout = "https://kc.example/realms/test/protocol/openid-connect/logout";
        assertTrue(BrowserHandoff.isLogoutEndpoint(URI.create(logout), base, "test"));
        assertTrue(BrowserHandoff.isLogoutEndpoint(URI.create(logout + "?client_id=app&state=s"), base, "test"));
        assertTrue(BrowserHandoff.isLogoutEndpoint(URI.create("https://kc.example/realms/my%20realm/protocol/openid-connect/logout"), base, "my realm"));
        for (String other : List.of(logout + "/", logout + "/x", logout + "x", logout + ";a=b",
            logout.replace("/test/", "/test/./"), logout.replace("/test/", "/x/../test/"), logout.replace("%2F", "/").replace("openid-connect/logout", "openid-connect%2Flogout"),
            "https://kc.example/realms/other/protocol/openid-connect/logout", "https://kc.example/realms/test/protocol/openid-connect/auth",
            "https://kc.example/realms/test/protocol/saml", "https://kc.example/realms/test/login-actions/action-token?key=k",
            "https://kc.example/realms/test", "https://kc.example/protocol/openid-connect/logout", "https://kc.example/admin/realms/test/protocol/openid-connect/logout")) {
            assertFalse(BrowserHandoff.isLogoutEndpoint(URI.create(other), base, "test"), other);
        }
        for (String other : List.of(logout.replace("logout", "LOGOUT"), logout.replace("/realms/", "/Realms/"),
            logout.replace("/realms/test/", "/realms/test2/"), logout.replace("/realms/test/", "/realms/tes/"),
            logout.replace("/test/", "/test/%2e%2e/test/"), logout.replace("/protocol/", "%5Cprotocol/"),
            logout.replace("/protocol/", "/protocol%5C"), logout + "%00", logout.replace("/protocol/", "/%00protocol/"))) {
            assertFalse(BrowserHandoff.isLogoutEndpoint(URI.create(other), base, "test"), other);
        }
        // A percent-encoded letter is the same route for Keycloak.
        assertTrue(BrowserHandoff.isLogoutEndpoint(URI.create(logout.replace("logout", "%6Cogout")), base, "test"));
        assertFalse(BrowserHandoff.isLogoutEndpoint(null, base, "test"));
        assertFalse(BrowserHandoff.isLogoutEndpoint(URI.create(logout), null, "test"));
        assertFalse(BrowserHandoff.isLogoutEndpoint(URI.create(logout), base, null));
    }

    @Test
    void theLogoutEndpointFollowsKeycloaksRelativePath() {
        URI base = URI.create("https://kc.example/auth/");
        assertTrue(BrowserHandoff.isLogoutEndpoint(URI.create("https://kc.example/auth/realms/test/protocol/openid-connect/logout"), base, "test"));
        assertFalse(BrowserHandoff.isLogoutEndpoint(URI.create("https://kc.example/realms/test/protocol/openid-connect/logout"), base, "test"));
    }
}
