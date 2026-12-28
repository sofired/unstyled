package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.net.URI;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakUriInfo;
import org.keycloak.urls.UrlType;

class FrontendOriginTest {
    @AfterEach
    void resetConfiguration() {
        HostnameConfig.reset();
    }

    private static KeycloakUriInfo uriInfo(String base) {
        KeycloakUriInfo info = mock(KeycloakUriInfo.class);
        when(info.getBaseUri()).thenReturn(URI.create(base));
        return info;
    }

    private static KeycloakSession session(KeycloakUriInfo requestUri, KeycloakUriInfo frontendUri) {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        when(session.getContext()).thenReturn(context);
        when(context.getUri()).thenReturn(requestUri);
        when(context.getUri(UrlType.FRONTEND)).thenReturn(frontendUri);
        return session;
    }

    @Test
    void theSessionsFrontendUrlIsTheOrigin() {
        KeycloakSession session = session(uriInfo("http://internal:8080/"), uriInfo("https://login.example.com/auth/"));
        assertEquals(URI.create("https://login.example.com/auth/"), FrontendOrigin.resolve(session, "/"));
    }

    @Test
    void theSessionsFrontendUrlWinsOverTheConfiguredHostname() {
        HostnameConfig.set("https://configured.example.com");
        KeycloakSession session = session(uriInfo("http://internal:8080/"), uriInfo("https://login.example.com/"));
        assertEquals(URI.create("https://login.example.com/"), FrontendOrigin.resolve(session, "/"));
    }

    /** The request's own URI follows Host; the frontend URL is Keycloak's hostname applied. */
    @Test
    void aForgedHostLeavesTheOriginUnchanged() {
        KeycloakSession forged = session(uriInfo("https://evil.example.com/"), uriInfo("https://login.example.com/"));
        KeycloakSession honest = session(uriInfo("https://login.example.com/"), uriInfo("https://login.example.com/"));
        assertEquals(FrontendOrigin.resolve(honest, "/"), FrontendOrigin.resolve(forged, "/"));
        assertEquals("https://login.example.com:443", Translations.originOf(FrontendOrigin.resolve(forged, "/")));
    }

    @Test
    void withoutASessionTheConfiguredHostnameGivesTheOriginAndTheRequestsBasePath() {
        HostnameConfig.set("https://login.example.com");
        assertEquals(URI.create("https://login.example.com/"), FrontendOrigin.resolve(null, "/"));
        assertEquals(URI.create("https://login.example.com:8443/auth/"), reconfigured("https://login.example.com:8443/", "/auth"));
        assertEquals(URI.create("https://login.example.com/kc/"), reconfigured("https://login.example.com/kc", "/auth/"));
    }

    private static URI reconfigured(String hostname, String basePath) {
        HostnameConfig.set(hostname);
        return FrontendOrigin.resolve(null, basePath);
    }

    @Test
    void aSessionWithoutAFrontendUrlFallsBackToTheConfiguredHostname() {
        HostnameConfig.set("https://login.example.com");
        assertEquals(URI.create("https://login.example.com/"), FrontendOrigin.resolve(session(uriInfo("http://x/"), null), "/"));
        KeycloakSession noContext = mock(KeycloakSession.class);
        assertEquals(URI.create("https://login.example.com/"), FrontendOrigin.resolve(noContext, "/"));
    }

    @Test
    void aBareHostnameHasNoSchemeOrPortSoTheOriginIsUnknown() {
        HostnameConfig.set("login.example.com");
        assertNull(FrontendOrigin.resolve(null, "/"));
    }

    @Test
    void withoutAHostnameTheFrontendFollowsTheRequestSoTheOriginIsUnknown() {
        HostnameConfig.set(null);
        assertNull(FrontendOrigin.resolve(null, "/"));
    }

    @Test
    void aHostnameThatIsNotAnHttpUrlIsUnknown() {
        HostnameConfig.set("ftp://login.example.com");
        assertNull(FrontendOrigin.resolve(null, "/"));
    }

    @Test
    void unreadableConfigurationIsUnknownNotAnError() {
        HostnameConfig.reset();
        assertNull(FrontendOrigin.resolve(null, "/"));
    }
}
