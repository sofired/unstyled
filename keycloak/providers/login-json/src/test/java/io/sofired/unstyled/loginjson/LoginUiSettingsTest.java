package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.logging.Level;
import org.junit.jupiter.api.Test;

class LoginUiSettingsTest {
    private static final URI FRONTEND = URI.create("https://login.example.com/");
    private final LogCapture capture = new LogCapture();

    private String resolve(Map<String, String> environment, Map<String, String> attributes) {
        return LoginUiSettings.resolve(environment::get, "test-realm", attributes::get, FRONTEND, capture.log());
    }

    @Test
    void nothingSetMeansNoHandOffAndNoLog() {
        assertNull(resolve(Map.of(), Map.of()));
        assertEquals(List.of(), capture.messages());
    }

    @Test
    void theRealmVariableWinsOverTheRealmAttributeWhichWinsOverTheServerVariable() {
        Map<String, String> attribute = Map.of("unstyled.loginUiUrl", "/from-attribute");
        Map<String, String> server = Map.of("UNSTYLED_LOGIN_UI_URL", "/from-server");
        assertEquals("/from-server", resolve(server, Map.of()));
        assertEquals("/from-attribute", resolve(server, attribute));
        assertEquals("/from-realm-variable",
            resolve(Map.of("UNSTYLED_LOGIN_UI_URL", "/from-server", "UNSTYLED_LOGIN_UI_URL_TEST_REALM", "/from-realm-variable"), attribute));
        // Another realm's variable does not apply.
        assertNull(resolve(Map.of("UNSTYLED_LOGIN_UI_URL_OTHER_REALM", "/x"), Map.of()));
    }

    @Test
    void aBlankValueIsUnsetAndFallsThrough() {
        assertEquals("/from-server", resolve(
            Map.of("UNSTYLED_LOGIN_UI_URL_TEST_REALM", "  ", "UNSTYLED_LOGIN_UI_URL", "/from-server"),
            Map.of("unstyled.loginUiUrl", "")));
        assertEquals(List.of(), capture.messages());
    }

    @Test
    void anAbsoluteUrlOnTheFrontendOriginResolvesToItsPath() {
        assertEquals("/login", resolve(Map.of(), Map.of("unstyled.loginUiUrl", " https://login.example.com:443/login ")));
    }

    @Test
    void anInvalidValueLogsOneErrorAndTurnsTheHandOffOffWithoutFallingThrough() {
        Map<String, String> environment = Map.of("UNSTYLED_LOGIN_UI_URL", "/from-server");
        Map<String, String> attribute = Map.of("unstyled.loginUiUrl", "https://evil.example.com/login?flow=x&key=secret");
        assertNull(resolve(environment, attribute));
        assertNull(resolve(environment, attribute));
        assertEquals(1, capture.messages().size());
        assertEquals(Level.SEVERE, capture.levels().get(0));
        String line = capture.messages().get(0);
        assertTrue(line.contains("the realm attribute unstyled.loginUiUrl"), line);
        assertTrue(line.contains("has a query"), line);
    }

    @Test
    void theLogNamesTheVariableThatWasRefusedNeverTheValue() {
        assertNull(resolve(Map.of("UNSTYLED_LOGIN_UI_URL_TEST_REALM", "//evil.example.com/x"), Map.of()));
        String line = capture.messages().get(0);
        assertTrue(line.contains("UNSTYLED_LOGIN_UI_URL_TEST_REALM"), line);
        assertTrue(!line.contains("evil"), line);
    }

    @Test
    void theSettingsComeFromTheRealmWhenThereIsNoEnvironmentOrAttribute() {
        assertNull(LoginUiSettings.find(null, null, null));
        assertEquals("/a", LoginUiSettings.find(null, "r", name -> "/a").value());
        assertEquals("/b", LoginUiSettings.find(Map.of("UNSTYLED_LOGIN_UI_URL", "/b")::get, null, null).value());
    }
}
