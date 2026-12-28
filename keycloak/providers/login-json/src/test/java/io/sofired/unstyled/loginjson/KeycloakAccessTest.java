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
import org.keycloak.utils.KeycloakSessionUtil;

class KeycloakAccessTest {
    @AfterEach
    void resetState() {
        HostnameConfig.reset();
        KeycloakSessionUtil.setKeycloakSession(null);
    }

    @Test
    void theCurrentSessionIsTheOneKeycloakBoundToTheThread() {
        assertNull(KeycloakAccess.currentSession());
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakSessionUtil.setKeycloakSession(session);
        assertEquals(session, KeycloakAccess.currentSession());
    }

    @Test
    void theFrontendBaseUriIsTheFrontendUrlOfTheSessionsContext() {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo frontend = mock(KeycloakUriInfo.class);
        when(session.getContext()).thenReturn(context);
        when(context.getUri(UrlType.FRONTEND)).thenReturn(frontend);
        when(frontend.getBaseUri()).thenReturn(URI.create("https://login.example.com/"));
        assertEquals(URI.create("https://login.example.com/"), KeycloakAccess.frontendBaseUri(session));
        assertNull(KeycloakAccess.frontendBaseUri(null));
        assertNull(KeycloakAccess.frontendBaseUri(mock(KeycloakSession.class)));
    }

    @Test
    void theConfiguredHostnameIsReadFromTheHostnameV2ConfigurationWithoutASession() {
        HostnameConfig.set("https://login.example.com");
        assertEquals("https://login.example.com", KeycloakAccess.configuredHostname());
        HostnameConfig.set(null);
        assertNull(KeycloakAccess.configuredHostname());
    }
}
