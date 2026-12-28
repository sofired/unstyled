package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;

/**
 * Keeps the provider and the published contract in step: every alias
 * the provider can emit is in the schema's {@code page} enum, and the list of
 * SPA-rendered aliases the contract publishes (and the e2e payload check
 * requires to be exercised) is exactly the router's.
 */
final class JsonContractSchemaParityTest {
    // packages/contract/schema is a test resource directory (see the provider build).
    private static final ObjectMapper JSON = new ObjectMapper();

    private static JsonNode readContractFile(String name) throws IOException {
        try (InputStream in = JsonContractSchemaParityTest.class.getClassLoader().getResourceAsStream(name)) {
            assertNotNull(in, name + " is not on the test classpath");
            return JSON.readTree(in);
        }
    }

    /**
     * Every template the router has a builder for, plus a template no
     * builder handles, which gets the generic {@code custom-form} alias.
     */
    private static Set<String> templates() {
        JsonPageRouter router = new JsonPageRouter(
            org.mockito.Mockito.mock(JsonBasicPageBuilder.class),
            org.mockito.Mockito.mock(JsonAuthenticatorPageBuilder.class)
        );
        Set<String> templates = new TreeSet<>(router.routedTemplates());
        templates.add("terms.ftl");
        return templates;
    }

    @Test
    void everyAliasTheProviderEmitsIsInTheSchemasPageEnum() throws IOException {
        Set<String> pageEnum = new TreeSet<>();
        readContractFile("json-login-v1.schema.json")
            .path("properties").path("page").path("enum")
            .forEach(value -> pageEnum.add(value.asText()));

        List<String> missing = new ArrayList<>();
        for (LoginFormsPages page : LoginFormsPages.values()) {
            String alias = JsonPageAliases.pageAlias(page);
            if (!pageEnum.contains(alias)) {
                missing.add(page + " -> " + alias);
            }
        }
        for (String template : templates()) {
            String alias = JsonPageAliases.templateAlias(template);
            if (!pageEnum.contains(alias)) {
                missing.add(template + " -> " + alias);
            }
        }
        assertTrue(missing.isEmpty(), "Aliases missing from the schema's page enum: " + missing);
    }

    @Test
    void thePublishedSpaAliasListIsTheRoutersList() throws IOException {
        Set<String> published = new TreeSet<>();
        JsonNode list = readContractFile("spa-page-aliases.json");
        list.forEach(value -> published.add(value.asText()));
        assertEquals(JsonPageRouter.spaRenderableAliases(), published,
            "packages/contract/schema/spa-page-aliases.json must list exactly the router's SPA-rendered aliases");
    }
}
