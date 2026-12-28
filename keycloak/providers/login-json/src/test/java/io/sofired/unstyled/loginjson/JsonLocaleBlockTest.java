package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.UriBuilder;
import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.function.UnaryOperator;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.keycloak.models.RealmModel;
import org.keycloak.theme.beans.LocaleBean;

/**
 * The {@code locale} block, read from the {@link LocaleBean} Keycloak's
 * {@code createCommonAttributes} builds for a realm with internationalization
 * enabled, and checked against the published schema.
 */
final class JsonLocaleBlockTest {
    private static final String STEP = "/realms/test/login-actions/authenticate?client_id=app&tab_id=t1&execution=e1";
    private static final UnaryOperator<String> ABSOLUTE =
        url -> URI.create("https://login.example.com/").resolve(url).toString();

    @Test
    void theBlockCarriesTheResolvedLocaleAndTheRealmsSupportedLocales() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), true, ABSOLUTE);

        assertEquals("de", block.get("current"));
        assertEquals(false, block.get("rtl"));
        assertEquals(List.of(
            Map.of("languageTag", "de", "label", "Deutsch",
                "url", "https://login.example.com/realms/test/login-actions/authenticate?client_id=app&execution=e1&kc_locale=de&tab_id=t1"),
            Map.of("languageTag", "en", "label", "English",
                "url", "https://login.example.com/realms/test/login-actions/authenticate?client_id=app&execution=e1&kc_locale=en&tab_id=t1")
        ), withSortedQueries(block.get("supported")));
    }

    @Test
    void aLocaleWithoutALabelMessageIsLabelledWithItsTag() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("en", STEP, "en", "x-unlabelled"), false, ABSOLUTE);

        assertEquals(List.of(
            Map.of("languageTag", "en", "label", "English"),
            Map.of("languageTag", "x-unlabelled", "label", "x-unlabelled")
        ), block.get("supported"));
    }

    @Test
    void aRightToLeftLocaleSetsRtl() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("ar", STEP, "en", "ar"), true, ABSOLUTE);

        assertEquals("ar", block.get("current"));
        assertEquals(true, block.get("rtl"));
    }

    @Test
    void thereIsNoBlockWithoutKeycloaksLocaleModel() {
        // Keycloak builds the model only when the realm has internationalization enabled.
        assertNull(JsonLocaleBlock.from(null, true, ABSOLUTE));
        assertNull(JsonLocaleBlock.from("de", true, ABSOLUTE));
    }

    @Test
    void aPageNoGetReRendersCarriesNoSwitchUrls() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), false, ABSOLUTE);

        for (Object entry : (List<?>) block.get("supported")) {
            assertFalse(((Map<?, ?>) entry).containsKey("url"), entry::toString);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {
        // The pages after an email action link: Keycloak adds the auth session's key note.
        "/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD&client_id=app&tab_id=t1&key=eyJhbGciOi",
        // The action-token request itself: Keycloak copies its token parameter.
        "/realms/test/login-actions/authenticate?client_id=app&tab_id=t1&token=eyJhbGciOi",
        // A reset-credentials link's own shape.
        "/realms/test/login-actions/action-token?key=eyJhbGciOi&client_id=app&tab_id=t1",
    })
    void aSwitchUrlThatWouldCarryAnActionTokenIsLeftOut(String step) {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("de", step, "en", "de"), true, ABSOLUTE);

        assertEquals(2, ((List<?>) block.get("supported")).size());
        for (Object entry : (List<?>) block.get("supported")) {
            assertFalse(((Map<?, ?>) entry).containsKey("url"), entry::toString);
        }
    }

    @Test
    void aKeyOrTokenParameterCountsAsAnActionToken() {
        assertTrue(JsonLocaleBlock.carriesActionToken("/realms/test/login-actions/required-action?execution=e1&key=eyJ"));
        assertTrue(JsonLocaleBlock.carriesActionToken("/realms/test/login-actions/authenticate?token=eyJ"));
        assertTrue(JsonLocaleBlock.carriesActionToken("/realms/test/login-actions/action-token?key=eyJ&client_id=app&tab_id=t1"));
        assertTrue(JsonLocaleBlock.carriesActionToken("/a?client_id=app&token"));
        assertTrue(JsonLocaleBlock.carriesActionToken("/a?key"));
        assertTrue(JsonLocaleBlock.carriesActionToken("not a uri"));
        assertFalse(JsonLocaleBlock.carriesActionToken(STEP + "&kc_locale=de"));
        assertFalse(JsonLocaleBlock.carriesActionToken("/a?tokens=1&my_token=2&keys=3&client_id=key"));
        assertFalse(JsonLocaleBlock.carriesActionToken("/a"));
    }

    @Test
    void aNormalLoginActionsLinkKeepsItsSwitchUrl() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), true, ABSOLUTE);

        for (Object entry : (List<?>) block.get("supported")) {
            assertTrue(((Map<?, ?>) entry).containsKey("url"), entry::toString);
        }
    }

    @Test
    void aSwitchUrlThatIsNotAUriIsLeftOut() {
        Map<String, Object> block = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), true, url -> null);

        for (Object entry : (List<?>) block.get("supported")) {
            assertFalse(((Map<?, ?>) entry).containsKey("url"), entry::toString);
        }
    }

    @Test
    void theBlockValidatesAgainstThePublishedSchema() throws Exception {
        TerminalStepSchema schema = new TerminalStepSchema();
        Map<String, Object> withUrls = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), true, ABSOLUTE);
        Map<String, Object> withoutUrls = JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), false, ABSOLUTE);

        assertEquals(List.of(), schema.validate("locale", withUrls));
        assertEquals(List.of(), schema.validate("locale", withoutUrls));
        // The check bites: a block without current, or an entry without its tag, is refused.
        assertFalse(schema.validate("locale", Map.of("rtl", false, "supported", List.of())).isEmpty());
        assertFalse(schema.validate("locale", Map.of("current", "de", "rtl", false,
            "supported", List.of(Map.of("label", "Deutsch")))).isEmpty());
    }

    @Test
    void aPayloadWithOrWithoutTheBlockValidatesAgainstThePublishedSchema() throws Exception {
        TerminalStepSchema schema = new TerminalStepSchema();
        Map<String, Object> payload = new java.util.LinkedHashMap<>(Map.of(
            "page", "info",
            "pageId", "info",
            "contractVersion", "json-login-v1",
            "handoff", "spa",
            "messages", List.of(Map.of("type", "success", "text", "Your account has been updated.")),
            "fieldErrors", Map.of(),
            "detachedAuthSession", false,
            "links", List.of()
        ));

        assertEquals(List.of(), schema.validatePayload(payload));
        payload.put("locale", JsonLocaleBlock.from(localeBean("de", STEP, "en", "de"), false, ABSOLUTE));
        assertEquals(List.of(), schema.validatePayload(payload));
        payload.put("locale", Map.of("current", "de"));
        assertFalse(schema.validatePayload(payload).isEmpty());
    }

    /** Keycloak's own model, as createCommonAttributes builds it for a page whose language-menu base is {@code step}. */
    static LocaleBean localeBean(String current, String step, String... supported) {
        RealmModel realm = mock(RealmModel.class);
        when(realm.getSupportedLocalesStream()).thenAnswer(ignored -> Stream.of(supported));
        Properties messages = new Properties();
        messages.setProperty("locale_en", "English");
        messages.setProperty("locale_de", "Deutsch");
        messages.setProperty("locale_ar", "عربي");
        return new LocaleBean(realm, Locale.forLanguageTag(current), UriBuilder.fromUri(step), messages);
    }

    /**
     * The entries with each url's query parameters sorted: Keycloak's UriBuilder keeps their order, the test
     * runtime's does not.
     */
    static List<Map<String, Object>> withSortedQueries(Object supported) {
        List<Map<String, Object>> sorted = new java.util.ArrayList<>();
        for (Object entry : (List<?>) supported) {
            Map<String, Object> copy = new java.util.LinkedHashMap<>();
            ((Map<?, ?>) entry).forEach((key, value) -> copy.put(String.valueOf(key), value));
            if (copy.get("url") instanceof String url && url.contains("?")) {
                int query = url.indexOf('?');
                copy.put("url", url.substring(0, query + 1)
                    + String.join("&", new java.util.TreeSet<>(List.of(url.substring(query + 1).split("&")))));
            }
            sorted.add(copy);
        }
        return sorted;
    }
}
