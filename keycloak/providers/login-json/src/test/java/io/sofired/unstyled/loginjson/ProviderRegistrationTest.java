package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.List;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsProviderFactory;
import org.keycloak.services.ui.extend.UiTabProviderFactory;

/**
 * What Keycloak reads from the JAR to find the provider and the theme. A wrong
 * class name in a services file, or a theme that doesn't set the flag the
 * provider checks, still compiles; Keycloak would skip the provider or render
 * HTML, and only the e2e suite would notice.
 */
class ProviderRegistrationTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void servicesFilesNameLoadableImplementationsOfTheirSpi() throws Exception {
        assertImplementations(LoginFormsProviderFactory.class, JsonLoginFormsProviderFactory.class);
        assertImplementations(UiTabProviderFactory.class, PageFallbackTabProviderFactory.class);
    }

    @Test
    void bundledThemeIsRegisteredAsALoginTheme() throws IOException {
        JsonNode themes = JSON.readTree(resource("META-INF/keycloak-themes.json")).get("themes");

        assertEquals(1, themes.size());
        assertEquals("unstyled", themes.get(0).get("name").asText());
        assertEquals("login", themes.get(0).get("types").get(0).asText());
    }

    @Test
    void bundledThemeSetsTheFlagTheProviderChecks() throws IOException {
        Properties properties = new Properties();
        try (InputStream in = resource("theme/unstyled/login/theme.properties")) {
            properties.load(in);
        }

        assertEquals("true", properties.getProperty(JsonLoginFormsProvider.THEME_JSON_FLAG));
    }

    private static void assertImplementations(Class<?> spi, Class<?> expected) throws Exception {
        List<String> names;
        try (InputStream in = resource("META-INF/services/" + spi.getName())) {
            names = new String(in.readAllBytes(), StandardCharsets.UTF_8).lines()
                .map(String::trim)
                .filter(line -> !line.isEmpty() && !line.startsWith("#"))
                .toList();
        }

        assertFalse(names.isEmpty(), spi.getName() + " lists no implementation");
        for (String name : names) {
            Class<?> type = Class.forName(name);
            assertTrue(spi.isAssignableFrom(type), name + " does not implement " + spi.getName());
        }
        assertEquals(List.of(expected.getName()), names);
    }

    /**
     * This module's own copy of a resource. Keycloak's JARs ship services files
     * with the same names, so the first match on the classpath isn't
     * necessarily ours: take the one from the build directory, not from a JAR.
     */
    private static InputStream resource(String path) throws IOException {
        URL own = null;
        Enumeration<URL> urls = ProviderRegistrationTest.class.getClassLoader().getResources(path);
        while (urls.hasMoreElements()) {
            URL url = urls.nextElement();
            if ("file".equals(url.getProtocol())) {
                own = url;
                break;
            }
        }
        assertNotNull(own, path + " is not among this module's resources");
        return own.openStream();
    }
}
