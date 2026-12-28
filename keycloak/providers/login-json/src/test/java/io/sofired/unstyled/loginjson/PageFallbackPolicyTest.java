package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import io.sofired.unstyled.loginjson.PageFallbackPolicy.Mode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import org.junit.jupiter.api.Test;

final class PageFallbackPolicyTest {
    private static Mode resolve(Map<String, String> environment, Map<String, String> attributes) {
        return PageFallbackPolicy.resolve(environment::get, "test-realm", attributes::get);
    }

    @Test
    void failsClosedByDefault() {
        assertEquals(Mode.NONE, resolve(Map.of(), Map.of()));
    }

    @Test
    void theRealmVariableWinsOverTheRealmAttributeWhichWinsOverTheServerVariable() {
        Map<String, String> attribute = Map.of("unstyled.pageFallback", "keycloak-html");
        assertEquals(Mode.KEYCLOAK_HTML, resolve(Map.of("UNSTYLED_PAGE_FALLBACK", "none"), attribute));
        assertEquals(Mode.NONE, resolve(Map.of("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "none"), attribute));
        assertEquals(Mode.KEYCLOAK_HTML, resolve(Map.of("UNSTYLED_PAGE_FALLBACK", "keycloak-html"), Map.of()));
        // Another realm's variable does not apply.
        assertEquals(Mode.NONE, resolve(Map.of("UNSTYLED_PAGE_FALLBACK_OTHER_REALM", "keycloak-html"), Map.of()));
    }

    @Test
    void blankAndUnrecognisedValuesFallThroughToTheNextLevel() {
        assertEquals(Mode.KEYCLOAK_HTML, resolve(
            Map.of("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "  ", "UNSTYLED_PAGE_FALLBACK", "keycloak-html"), Map.of("unstyled.pageFallback", "yes please")));
        // A typo never turns the fallback on.
        assertEquals(Mode.NONE, resolve(Map.of("UNSTYLED_PAGE_FALLBACK", "keycloak_html"), Map.of()));
        assertEquals(Mode.KEYCLOAK_HTML, resolve(Map.of("UNSTYLED_PAGE_FALLBACK", " Keycloak-HTML "), Map.of()));
    }

    @Test
    void realmNamesMapToVariableSuffixes() {
        assertEquals("TEST_REALM", PageFallbackPolicy.realmKey("test-realm"));
        assertEquals("ACME_CORP", PageFallbackPolicy.realmKey("Acme.Corp"));
        assertEquals("ACME_CORP", PageFallbackPolicy.realmKey("acme-corp"));
    }

    @Test
    void worksWithoutARealm() {
        assertEquals(Mode.KEYCLOAK_HTML, PageFallbackPolicy.resolve(Map.of("UNSTYLED_PAGE_FALLBACK", "keycloak-html")::get, null, null));
    }

    @Test
    void theRenderWarnsAboutAnUnrecognisedValueAndTheTabsQuietResolutionDoesNot() {
        Map<String, String> environment = Map.of("UNSTYLED_PAGE_FALLBACK", "keycloak-html");
        Map<String, String> attributes = Map.of("unstyled.pageFallback", "yes please");
        Logger logger = Logger.getLogger(PageFallbackPolicy.class.getName());
        List<LogRecord> warnings = new ArrayList<>();
        Handler handler = new Handler() {
            @Override
            public void publish(LogRecord record) {
                if (record.getLevel().intValue() >= Level.WARNING.intValue()) {
                    warnings.add(record);
                }
            }

            @Override
            public void flush() {
            }

            @Override
            public void close() {
            }
        };
        logger.addHandler(handler);
        try {
            assertEquals(Mode.KEYCLOAK_HTML, resolve(environment, attributes));
            assertEquals(1, warnings.size());

            warnings.clear();
            PageFallbackPolicy.Resolution quiet =
                PageFallbackPolicy.resolutionQuietly(environment::get, "test-realm", attributes::get);
            assertEquals(Mode.KEYCLOAK_HTML, quiet.mode());
            assertEquals(PageFallbackPolicy.Source.VARIABLE, quiet.source());
            assertEquals(0, warnings.size());
        } finally {
            logger.removeHandler(handler);
        }
    }

    @Test
    void aModeIsReadTrimmedAndCaseInsensitively() {
        assertEquals(Mode.KEYCLOAK_HTML, Mode.of(" Keycloak-HTML "));
        assertEquals(Mode.NONE, Mode.of("none"));
        assertNull(Mode.of(null));
        assertNull(Mode.of("  "));
        assertNull(Mode.of("yes please"));
    }
}
