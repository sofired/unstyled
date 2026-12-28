package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.util.Map;
import java.util.logging.LogRecord;
import org.junit.jupiter.api.Test;

/**
 * No line the foundation logs may carry a query string, a {@code flow} value
 * or an action token, however hostile the input. Every code path that logs is
 * driven here with input that carries all three; a line that does fails the test.
 */
class FilterLogContentTest {
    private static final String HOSTILE = "/realms/r/login-actions/action-token?key=eyJ.tok.sig&flow=%2Frealms%2Fr&tab_id=t";

    @Test
    void noLineCarriesAQueryAFlowOrAToken() {
        LogCapture capture = new LogCapture();
        URI frontend = URI.create("https://login.example.com/");

        // A refused setting, from each of the three sources, with the hostile value.
        LoginUiSettings.resolve(Map.of("UNSTYLED_LOGIN_UI_URL_R", "https://login.example.com" + HOSTILE)::get, "r", null, frontend, capture.log());
        LoginUiSettings.resolve(Map.<String, String>of()::get, "r", Map.of("unstyled.loginUiUrl", HOSTILE)::get, frontend, capture.log());
        LoginUiSettings.resolve(Map.of("UNSTYLED_LOGIN_UI_URL", "https://evil.example.com" + HOSTILE)::get, "r", null, frontend, capture.log());
        LoginUiSettings.resolve(Map.of("UNSTYLED_LOGIN_UI_URL", HOSTILE.replace('?', '#'))::get, "r", null, frontend, capture.log());

        // A failing filter whose exception quotes the URL.
        FailOpen.request(capture.log(), "the action-token hand-off", () -> {
            throw new IllegalArgumentException("Illegal character in query at index 3: " + HOSTILE);
        });
        FailOpen.request(capture.log(), "the action-token hand-off", () -> {
            throw new java.net.URISyntaxException(HOSTILE, HOSTILE);
        });
        FailOpen.request(capture.log(), "the hand-off", () -> {
            throw new RuntimeException(new IllegalStateException(HOSTILE));
        });

        assertFalse(capture.records().isEmpty());
        for (LogRecord record : capture.records()) {
            String line = record.getMessage();
            assertNull(record.getThrown(), "a stack trace quotes messages: " + line);
            assertNull(record.getParameters());
            assertFalse(line.contains("?"), line);
            assertFalse(line.contains("flow="), line);
            assertFalse(line.contains("key="), line);
            assertFalse(line.contains("eyJ"), line);
            assertFalse(line.contains("tab_id"), line);
            assertTrue(!line.equals(BoundedLog.WITHHELD), "our own message was withheld: it should not have carried a query");
        }
    }

    @Test
    void theFailOpenLineNamesWhereAndNotWhy() {
        LogCapture capture = new LogCapture();
        FailOpen.request(capture.log(), "x", () -> {
            throw new IllegalStateException("secret");
        });
        assertEquals(1, capture.messages().size());
        assertFalse(capture.messages().get(0).contains("secret"));
    }
}
