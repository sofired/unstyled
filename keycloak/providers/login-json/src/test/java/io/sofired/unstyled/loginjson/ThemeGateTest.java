package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.io.IOException;
import java.util.Properties;
import java.util.logging.Handler;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.ThemeManager;
import org.keycloak.theme.Theme;

class ThemeGateTest {
    private static Theme theme(String flag) throws IOException {
        Theme theme = mock(Theme.class);
        Properties properties = new Properties();
        if (flag != null) {
            properties.setProperty("unstyledJson", flag);
        }
        when(theme.getProperties()).thenReturn(properties);
        return theme;
    }

    private final KeycloakSession session = mock(KeycloakSession.class);
    private final ThemeManager themes = mock(ThemeManager.class);
    private final RealmModel realm = mock(RealmModel.class);
    private final ClientModel client = mock(ClientModel.class);

    ThemeGateTest() {
        // No getContext() is stubbed: the gate must not need the session's context.
        when(session.theme()).thenReturn(themes);
    }

    @AfterEach
    void resetConfiguration() {
        ConfigStub.reset();
    }

    private static void defaultTheme(String name) {
        ConfigStub.set("default", name, "theme");
    }

    private void themeNamed(String name, String flag) throws IOException {
        Theme theme = theme(flag);
        when(themes.getTheme(name, Theme.Type.LOGIN)).thenReturn(theme);
    }

    @Test
    void aThemeThatSetsTheFlagIsActive() throws Exception {
        assertTrue(ThemeGate.active(theme("true")));
        assertTrue(ThemeGate.active(theme("TRUE")));
    }

    @Test
    void anyOtherThemeIsOff() throws Exception {
        assertFalse(ThemeGate.active(theme(null)));
        assertFalse(ThemeGate.active(theme("false")));
        assertFalse(ThemeGate.active(theme("yes")));
        assertFalse(ThemeGate.active((Theme) null));
        assertFalse(ThemeGate.active(mock(Theme.class)));
    }

    @Test
    void theRealmsLoginThemeDecidesWhereThereIsNoClient() throws Exception {
        when(realm.getLoginTheme()).thenReturn("unstyled");
        themeNamed("unstyled", "true");
        assertTrue(ThemeGate.active(session, realm, null));

        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        themeNamed("keycloak.v2", null);
        assertFalse(ThemeGate.active(session, realm, null));
    }

    @Test
    void aClientsOwnLoginThemeComesBeforeTheRealms() throws Exception {
        themeNamed("unstyled", "true");
        themeNamed("keycloak.v2", null);

        // The client opts in where the realm does not, and the other way round.
        when(realm.getLoginTheme()).thenReturn("keycloak.v2");
        when(client.getAttribute("login_theme")).thenReturn("unstyled");
        assertTrue(ThemeGate.active(session, realm, client));

        when(realm.getLoginTheme()).thenReturn("unstyled");
        when(client.getAttribute("login_theme")).thenReturn("keycloak.v2");
        assertFalse(ThemeGate.active(session, realm, client));
    }

    @Test
    void aClientWithoutAThemeOfItsOwnFallsBackToTheRealm() throws Exception {
        themeNamed("unstyled", "true");
        when(realm.getLoginTheme()).thenReturn("unstyled");
        when(client.getAttribute("login_theme")).thenReturn(null);
        assertTrue(ThemeGate.active(session, realm, client));
        when(client.getAttribute("login_theme")).thenReturn("");
        assertTrue(ThemeGate.active(session, realm, client));
    }

    /** Keycloak tests isEmpty, not isBlank: a padded name is looked up as written. */
    @Test
    void aPaddedNameIsLookedUpAsWrittenLikeKeycloakDoes() throws Exception {
        themeNamed("unstyled", "true");
        when(realm.getLoginTheme()).thenReturn(" unstyled ");
        assertFalse(ThemeGate.active(session, realm, null));
        themeNamed(" unstyled ", "true");
        assertTrue(ThemeGate.active(session, realm, null));
        when(realm.getLoginTheme()).thenReturn("unstyled");
        when(client.getAttribute("login_theme")).thenReturn(" ");
        assertFalse(ThemeGate.active(session, realm, client));
    }

    @Test
    void aRealmWithoutALoginThemeUsesTheServersConfiguredDefault() throws Exception {
        defaultTheme("unstyled");
        themeNamed("unstyled", "true");
        when(realm.getLoginTheme()).thenReturn(null);
        assertTrue(ThemeGate.active(session, realm, null));
        when(realm.getLoginTheme()).thenReturn("");
        assertTrue(ThemeGate.active(session, realm, client));
    }

    @Test
    void withNoThemeAnywhereKeycloaksOwnDefaultAppliesAndIsOff() {
        defaultTheme(null);
        when(realm.getLoginTheme()).thenReturn(null);
        assertFalse(ThemeGate.active(session, realm, null));
        defaultTheme("");
        assertFalse(ThemeGate.active(session, realm, null));
    }

    @Test
    void unreadableConfigurationIsOff() {
        ConfigStub.reset();
        when(realm.getLoginTheme()).thenReturn(null);
        assertFalse(ThemeGate.active(session, realm, null));
    }

    @Test
    void aThemeThatCannotBeResolvedIsOffNotAnError() throws Exception {
        when(realm.getLoginTheme()).thenReturn("unstyled");
        doThrow(new IOException("gone")).when(themes).getTheme("unstyled", Theme.Type.LOGIN);
        assertFalse(ThemeGate.active(session, realm, null));
        doThrow(new IllegalStateException("gone")).when(themes).getTheme("unstyled", Theme.Type.LOGIN);
        assertFalse(ThemeGate.active(session, realm, null));

        Theme broken = mock(Theme.class);
        when(broken.getProperties()).thenThrow(new IOException("gone"));
        assertFalse(ThemeGate.active(broken));
    }

    @Test
    void noSessionOrRealmIsOff() {
        assertFalse(ThemeGate.active(null, realm, null));
        assertFalse(ThemeGate.active(session, null, null));
    }

    // Classes of their own: the filters log each distinct line once for the whole JVM, so these lines are this test's alone.
    private static final class UnresolvableTheme extends IOException {
        UnresolvableTheme(String message) {
            super(message);
        }
    }

    private static final class UnreadableProperties extends IllegalStateException {
        UnreadableProperties(String message) {
            super(message);
        }
    }

    /** The warnings carry the exception's class and place, never its message. */
    @Test
    void theWarningsNeverQuoteAnExceptionMessage() throws Exception {
        Logger logger = Logger.getLogger("io.sofired.unstyled.loginjson.filters");
        java.util.List<LogRecord> records = new java.util.ArrayList<>();
        Handler handler = new Handler() {
            @Override public void publish(LogRecord record) { records.add(record); }
            @Override public void flush() { }
            @Override public void close() { }
        };
        logger.addHandler(handler);
        try {
            String hostile = "/realms/r/login-actions/action-token?key=SECRETTOKEN&flow=%2Frealms";
            when(realm.getLoginTheme()).thenReturn("unstyled");
            doThrow(new UnresolvableTheme(hostile)).when(themes).getTheme("unstyled", Theme.Type.LOGIN);
            assertFalse(ThemeGate.active(session, realm, null));
            Theme broken = mock(Theme.class);
            when(broken.getProperties()).thenThrow(new UnreadableProperties(hostile));
            assertFalse(ThemeGate.active(broken));
        } finally {
            logger.removeHandler(handler);
        }
        assertEquals(2, records.size());
        assertTrue(records.get(0).getMessage().startsWith("A login theme could not be resolved (" + UnresolvableTheme.class.getName()), records.get(0).getMessage());
        assertTrue(records.get(1).getMessage().startsWith("A login theme's properties could not be read (" + UnreadableProperties.class.getName()), records.get(1).getMessage());
        for (LogRecord record : records) {
            String line = record.getMessage();
            assertFalse(line.contains("?") || line.contains("flow=") || line.contains("key=") || line.contains("SECRET"), line);
            assertFalse(line.equals(BoundedLog.WITHHELD));
        }
    }
}
