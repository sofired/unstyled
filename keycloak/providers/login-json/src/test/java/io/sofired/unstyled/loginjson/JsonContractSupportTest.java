package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsProvider;
import org.keycloak.forms.login.freemarker.model.IdentityProviderBean;
import org.keycloak.models.ClientModel;
import org.keycloak.models.RealmModel;
import org.keycloak.models.utils.FormMessage;

final class JsonContractSupportTest {
    @Test
    void buildCommonContextIncludesStableFields() {
        JsonContractSupport support = new JsonContractSupport(
            context(
                "exec-1",
                true,
                "code-1",
                realm("test-realm"),
                client("reference-spa"),
                URI.create("http://localhost/action"),
                new MultivaluedHashMap<>(),
                Map.of()
            ),
            FormMessage::getMessage, key -> true
        );

        assertEquals(Map.of(
            "execution", "exec-1",
            "detachedAuthSession", true,
            "accessCode", "code-1",
            "realm", "test-realm",
            "clientId", "reference-spa"
        ), support.buildCommonContext());
    }

    @Test
    void extractSimpleAttributesUsesAllowlistAndSimplifiesValues() {
        JsonContractSupport support = new JsonContractSupport(
            context(
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                Map.of(
                    LoginFormsProvider.USERNAME_HIDDEN, true,
                    "loginHint", URI.create("http://localhost/hint"),
                    "ignored", "skip-me"
                )
            ),
            FormMessage::getMessage, key -> true
        );

        Map<String, Object> result = support.extractSimpleAttributes();

        assertEquals(true, result.get(LoginFormsProvider.USERNAME_HIDDEN));
        assertEquals("http://localhost/hint", result.get("loginHint"));
        assertFalse(result.containsKey("ignored"));
    }

    @Test
    void extractSocialProvidersSerializesConfiguredProviders() {
        IdentityProviderBean.IdentityProvider provider = mock(IdentityProviderBean.IdentityProvider.class);
        when(provider.getAlias()).thenReturn("github");
        when(provider.getProviderId()).thenReturn("github");
        when(provider.getDisplayName()).thenReturn("GitHub");
        when(provider.getLoginUrl()).thenReturn("http://localhost/github");
        when(provider.getIconClasses()).thenReturn("fa-github");

        IdentityProviderBean social = mock(IdentityProviderBean.class);
        when(social.getProviders()).thenReturn(List.of(provider));

        JsonContractSupport support = new JsonContractSupport(
            context(
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                Map.of("social", social)
            ),
            FormMessage::getMessage, key -> true
        );

        assertEquals(List.of(Map.of(
            "alias", "github",
            "providerId", "github",
            "displayName", "GitHub",
            "loginUrl", "http://localhost/github",
            "iconClasses", "fa-github"
        )), support.extractSocialProviders());
    }

    @Test
    void extractSocialProvidersIncludesNullIconClasses() {
        IdentityProviderBean.IdentityProvider provider = mock(IdentityProviderBean.IdentityProvider.class);
        when(provider.getAlias()).thenReturn("github");
        when(provider.getProviderId()).thenReturn("github");
        when(provider.getDisplayName()).thenReturn("GitHub");
        when(provider.getLoginUrl()).thenReturn("http://localhost/github");
        when(provider.getIconClasses()).thenReturn(null);

        IdentityProviderBean social = mock(IdentityProviderBean.class);
        when(social.getProviders()).thenReturn(List.of(provider));

        JsonContractSupport support = new JsonContractSupport(
            context(
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                Map.of("social", social)
            ),
            FormMessage::getMessage, key -> true
        );

        List<Map<String, Object>> providers = support.extractSocialProviders();
        assertEquals(1, providers.size());
        assertEquals("github", providers.get(0).get("alias"));
        assertEquals("github", providers.get(0).get("providerId"));
        assertEquals("GitHub", providers.get(0).get("displayName"));
        assertEquals("http://localhost/github", providers.get(0).get("loginUrl"));
        assertNull(providers.get(0).get("iconClasses"));
    }

    @Test
    void formFieldOmitsBlankValues() {
        Map<String, Object> field = JsonContractSupport.formField(
            "username",
            "text",
            MessageText.literal("Username"),
            true,
            "username",
            "   "
        );

        assertEquals("username", field.get("name"));
        assertFalse(field.containsKey("value"));
    }

    @Test
    void firstHelpersPreferNonBlankData() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("username", "flowuser");
        JsonContractSupport support = new JsonContractSupport(
            context(
                null,
                false,
                null,
                null,
                null,
                null,
                formData,
                Map.of()
            ),
            FormMessage::getMessage, key -> true
        );

        assertEquals("flowuser", support.firstFormValue("username"));
        assertEquals("flowuser", JsonContractSupport.firstNonBlank("flowuser", "fallback"));
        assertEquals("fallback", JsonContractSupport.firstNonBlank("   ", "fallback"));
    }

    @Test
    void otpPolicyReturnsEmptyMapForNull() {
        assertTrue(JsonContractSupport.otpPolicy(null).isEmpty());
    }

    private static JsonProviderContext context(
        String execution,
        boolean detachedAuthSession,
        String accessCode,
        RealmModel realm,
        ClientModel client,
        URI actionUri,
        MultivaluedHashMap<String, String> formData,
        Map<String, Object> attributes
    ) {
        return new JsonProviderContext(
            execution,
            detachedAuthSession,
            accessCode,
            realm,
            client,
            actionUri,
            formData,
            attributes,
            null,
            Map.of()
        );
    }

    private static RealmModel realm(String name) {
        RealmModel realm = mock(RealmModel.class);
        when(realm.getName()).thenReturn(name);
        return realm;
    }

    private static ClientModel client(String clientId) {
        ClientModel client = mock(ClientModel.class);
        when(client.getClientId()).thenReturn(clientId);
        return client;
    }

    @Test
    void aTextFallsBackToItsKeyWhenTheMessageLookupFails() {
        JsonProviderContext context = JsonTestSupport.context(
            null, false, null, null, null, null, new jakarta.ws.rs.core.MultivaluedHashMap<>(), java.util.Map.of()
        );
        JsonContractSupport support = new JsonContractSupport(context, message -> {
            throw new IllegalStateException("no theme");
        }, key -> true);

        org.junit.jupiter.api.Assertions.assertEquals(MessageText.literal("doSubmit"), support.text("${doSubmit}"));
        org.junit.jupiter.api.Assertions.assertEquals(MessageText.literal("Literal"), support.text("Literal"));
    }
}
