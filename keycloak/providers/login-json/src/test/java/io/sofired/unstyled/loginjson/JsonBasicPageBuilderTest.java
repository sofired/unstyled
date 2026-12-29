package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.ClientBean;
import org.keycloak.forms.login.freemarker.model.IdentityProviderBean;
import org.keycloak.forms.login.freemarker.model.LogoutConfirmBean;
import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;
import org.keycloak.forms.login.freemarker.model.UrlBean;
import org.keycloak.models.utils.FormMessage;

final class JsonBasicPageBuilderTest {
    @Test
    void aRealmOfferingPasskeysAddsThemToTheUsernameFieldsAutofill() {
        // Keycloak's username form sets these when the realm's WebAuthn
        // passwordless policy enables passkeys.
        Map<String, Object> passkeyAttributes = Map.of(
            "enableWebAuthnConditionalUI", true,
            "challenge", "Y2hhbGxlbmdl",
            "rpId", "localhost",
            "isUserIdentified", "false");
        for (LoginFormsPages page : List.of(LoginFormsPages.LOGIN, LoginFormsPages.LOGIN_USERNAME)) {
            Map<String, Object> offered = builder(JsonTestSupport.context(
                "exec-1", false, "code-1", JsonTestSupport.realm("test-realm", true, false), JsonTestSupport.client("reference-spa"),
                URI.create("http://localhost/action"), new MultivaluedHashMap<>(), passkeyAttributes
            )).buildLoginDetails(page);
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) offered.get("form")).get("fields");
            assertEquals("username webauthn", fields.get(0).get("autocomplete"), page.name());
            assertEquals("conditional", ((Map<?, ?>) offered.get("passkey")).get("mediation"), page.name());
        }

        // Keycloak's password-only form gets the attribute too, but its
        // template offers no passkey.
        Map<String, Object> passwordOnly = builder(JsonTestSupport.context(
            "exec-1", false, "code-1", JsonTestSupport.realm("test-realm", true, false), JsonTestSupport.client("reference-spa"),
            URI.create("http://localhost/action"), new MultivaluedHashMap<>(), passkeyAttributes
        )).buildLoginDetails(LoginFormsPages.LOGIN_PASSWORD);
        assertFalse(passwordOnly.containsKey("passkey"));

        Map<String, Object> plain = builder(JsonTestSupport.context(
            "exec-1", false, "code-1", JsonTestSupport.realm("test-realm", true, false), JsonTestSupport.client("reference-spa"),
            URI.create("http://localhost/action"), new MultivaluedHashMap<>(), Map.of()
        )).buildLoginDetails(LoginFormsPages.LOGIN);
        assertFalse(plain.containsKey("passkey"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) plain.get("form")).get("fields");
        assertEquals("username", fields.get(0).get("autocomplete"));
    }

    @Test
    void buildLoginDetailsIncludesCapabilitiesAndSocialProviders() {
        IdentityProviderBean.IdentityProvider provider = mock(IdentityProviderBean.IdentityProvider.class);
        when(provider.getAlias()).thenReturn("github");
        when(provider.getProviderId()).thenReturn("github");
        when(provider.getDisplayName()).thenReturn("GitHub");
        when(provider.getLoginUrl()).thenReturn("http://localhost/github");
        when(provider.getIconClasses()).thenReturn("fa-github");
        IdentityProviderBean social = mock(IdentityProviderBean.class);
        when(social.getProviders()).thenReturn(List.of(provider));

        JsonBasicPageBuilder builder = builder(
            JsonTestSupport.context(
                "exec-1",
                false,
                "code-1",
                JsonTestSupport.realm("test-realm", true, false),
                JsonTestSupport.client("reference-spa"),
                URI.create("http://localhost/action"),
                new MultivaluedHashMap<>(),
                Map.of("social", social)
            )
        );

        Map<String, Object> details = builder.buildLoginDetails(LoginFormsPages.LOGIN);

        assertEquals("exec-1", details.get("execution"));
        assertEquals("test-realm", details.get("realm"));
        assertEquals("reference-spa", details.get("clientId"));
        assertEquals(Map.of(
            "registrationAllowed", true,
            "rememberMe", false,
            "resetPasswordAllowed", true,
            "loginWithEmailAllowed", true,
            "registrationEmailAsUsername", false
        ), details.get("capabilities"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) details.get("form")).get("fields");
        assertEquals(List.of("username", "password"), fields.stream().map(field -> (String) field.get("name")).toList());
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> socialProviders = (List<Map<String, Object>>) details.get("socialProviders");
        assertEquals("github", socialProviders.get(0).get("alias"));
    }

    @Test
    void buildRegisterDetailsIncludesSanitizedFormData() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("firstName", "Flow");
        formData.add("email", "flow@example.com");
        formData.add("password", "secret");

        Map<String, Object> details = builder(registerContext(formData, Map.of("profile", profile("username", "email")))).buildRegisterDetails();

        @SuppressWarnings("unchecked")
        Map<String, Object> sanitized = (Map<String, Object>) details.get("formData");
        assertEquals("Flow", sanitized.get("firstName"));
        assertEquals("flow@example.com", sanitized.get("email"));
        assertFalse(sanitized.containsKey("password"));
    }

    @Test
    void registerFieldsComeFromTheProfileWithThePasswordsAfterTheUsername() {
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("profile", profile("username", "email", "firstName", "department"));
        attributes.put("passwordRequired", true);

        Map<String, Object> details = builder(registerContext(new MultivaluedHashMap<>(), attributes)).buildRegisterDetails();

        assertFalse(details.containsKey("handoff"));
        assertEquals(
            List.of("username", "password", "password-confirm", "email", "firstName", "department"),
            registerFieldNames(details)
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> capabilities = (Map<String, Object>) details.get("capabilities");
        assertEquals(true, capabilities.get("passwordRequired"));
    }

    @Test
    void registerPutsThePasswordsAfterTheEmailWhenItIsTheUsernameAndAddsTerms() {
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("profile", profile("email", "firstName"));
        attributes.put("passwordRequired", true);
        attributes.put("termsAcceptanceRequired", true);

        JsonProviderContext context = JsonTestSupport.context(
            null, false, null, JsonTestSupport.realm("test-realm", true, true), JsonTestSupport.client("reference-spa"),
            null, new MultivaluedHashMap<>(), attributes
        );
        Map<String, Object> details = builder(context).buildRegisterDetails();

        assertEquals(List.of("email", "password", "password-confirm", "firstName", "termsAccepted"), registerFieldNames(details));
        // The test formatter echoes message keys.
        assertEquals(Map.of("title", "termsTitle", "titleKey", "termsTitle", "text", "termsText", "textKey", "termsText"), details.get("terms"));
    }

    @Test
    void registerKeepsThePasswordsAtTheEndWhenTheProfileHasNoUsername() {
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("profile", profile("email", "firstName"));
        attributes.put("passwordRequired", true);

        Map<String, Object> details = builder(registerContext(new MultivaluedHashMap<>(), attributes)).buildRegisterDetails();

        assertEquals(List.of("email", "firstName", "password", "password-confirm"), registerFieldNames(details));
    }

    @Test
    void registerHandsOffWithoutAProfileOrWhenRecaptchaIsRequired() {
        assertEquals("browser", builder(registerContext(new MultivaluedHashMap<>(), Map.of())).buildRegisterDetails().get("handoff"));
        Map<String, Object> recaptcha = Map.of("profile", profile("username"), "recaptchaRequired", true);
        assertEquals("browser", builder(registerContext(new MultivaluedHashMap<>(), recaptcha)).buildRegisterDetails().get("handoff"));
    }

    private static JsonProviderContext registerContext(MultivaluedHashMap<String, String> formData, Map<String, Object> attributes) {
        return JsonTestSupport.context(
            null, false, null, JsonTestSupport.realm("test-realm", true, false), JsonTestSupport.client("reference-spa"),
            null, formData, attributes
        );
    }

    private static org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean profile(String... names) {
        List<org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean.Attribute> attributes = new java.util.ArrayList<>();
        for (String name : names) {
            org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean.Attribute attribute =
                mock(org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean.Attribute.class);
            when(attribute.getName()).thenReturn(name);
            when(attribute.getDisplayName()).thenReturn(name);
            when(attribute.getAnnotations()).thenReturn(Map.of());
            when(attribute.getValidators()).thenReturn(Map.of());
            attributes.add(attribute);
        }
        org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean profile =
            mock(org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean.class);
        when(profile.getAttributes()).thenReturn(attributes);
        return profile;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> registerFieldNames(Map<String, Object> details) {
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<String, Object>) details.get("form")).get("fields");
        return fields.stream().map(field -> field.get("name")).toList();
    }

    @Test
    void buildInfoAndErrorDetailsIncludeAllowedAttributes() {
        JsonBasicPageBuilder successBuilder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                Map.of("attemptedUsername", "flowuser")
            )
        );

        Map<String, Object> info = successBuilder.buildInfoDetails(LoginFormsPages.INFO);
        @SuppressWarnings("unchecked")
        Map<String, Object> infoAttributes = (Map<String, Object>) info.get("attributes");
        assertEquals("flowuser", infoAttributes.get("attemptedUsername"));
        assertFalse(info.containsKey("summary"));

        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("username", "baduser");
        formData.add("password", "badpass");
        JsonBasicPageBuilder errorBuilder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                formData,
                Map.of()
            )
        );

        Map<String, Object> error = errorBuilder.buildErrorDetails(LoginFormsPages.ERROR);
        @SuppressWarnings("unchecked")
        Map<String, Object> errorFormData = (Map<String, Object>) error.get("formData");
        assertEquals("baduser", errorFormData.get("username"));
        assertFalse(errorFormData.containsKey("password"));
        assertFalse(error.containsKey("summary"));
    }

    @Test
    void buildExpiredAndGenericTemplateDetailsExposeExpectedFields() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("username", "flowuser");
        JsonBasicPageBuilder builder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                formData,
                Map.of("url", expiredUrls())
            )
        );

        Map<String, Object> expired = builder.buildExpiredDetails();
        assertEquals("http://localhost/restart?client_id=app&tab_id=t1", expired.get("restartPath"));
        assertFalse(expired.containsKey("summary"));

        Map<String, Object> genericTemplate = builder.buildGenericTemplateDetails("unknown.ftl");
        assertEquals("unknown.ftl", genericTemplate.get("template"));
        @SuppressWarnings("unchecked")
        Map<String, Object> genericFormData = (Map<String, Object>) genericTemplate.get("formData");
        assertEquals("flowuser", genericFormData.get("username"));
    }

    @Test
    void buildSamlPostFormDetailsExposesSamlPostBinding() {
        // Keycloak carries the POST-binding values in the form data.
        MultivaluedHashMap<String, String> samlForm = new MultivaluedHashMap<>();
        samlForm.add("SAMLResponse", "PHNhbWxSZXNwb25zZS8+");
        samlForm.add("RelayState", "relay-123");
        samlForm.add("url", "https://sp.example.com/acs");

        JsonBasicPageBuilder builder = builder(
            JsonTestSupport.context(
                "exec-saml",
                false,
                "code-saml",
                JsonTestSupport.realm("test-realm", true, false),
                JsonTestSupport.client("saml-test-client"),
                URI.create("https://sp.example.com/acs"),
                samlForm,
                Map.of()
            )
        );

        Map<String, Object> details = builder.buildSamlPostFormDetails();

        @SuppressWarnings("unchecked")
        Map<String, Object> samlPost = (Map<String, Object>) details.get("samlPost");
        assertEquals("POST", samlPost.get("binding"));
        assertEquals("https://sp.example.com/acs", samlPost.get("url"));
        assertEquals("PHNhbWxSZXNwb25zZS8+", samlPost.get("SAMLResponse"));
        assertEquals("relay-123", samlPost.get("relayState"));
        assertFalse(samlPost.containsKey("SAMLRequest"));
        assertFalse(details.containsKey("handoff"));
    }

    @Test
    void buildUpdatePasswordDetailsMirrorsKeycloakTemplateFields() {
        JsonBasicPageBuilder builder = builder(simpleContext(Map.of()));

        Map<String, Object> details = builder.buildUpdatePasswordDetails();

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) details.get("form")).get("fields");
        assertEquals(List.of("password-new", "password-confirm", "logout-sessions"),
            fields.stream().map(field -> (String) field.get("name")).toList());
        assertEquals("checkbox", fields.get(2).get("type"));
        assertEquals("on", fields.get(2).get("value"));
        assertEquals(true, fields.get(2).get("checked"));
        assertFalse(details.containsKey("secondaryActions"));
    }

    @Test
    void buildUpdatePasswordDetailsOffersCancelForAppInitiatedActions() {
        JsonBasicPageBuilder builder = builder(simpleContext(Map.of("isAppInitiatedAction", true)));

        Map<String, Object> details = builder.buildUpdatePasswordDetails();

        JsonTestSupport.assertSecondaryActionsMatchSchema(details);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> actions = (List<Map<String, Object>>) details.get("secondaryActions");
        assertEquals("cancel-aia", actions.get(0).get("name"));
        assertEquals("true", actions.get(0).get("value"));
    }

    @Test
    void buildOAuthGrantDetailsExposesConsentFormAndScopes() {
        OAuthGrantBean.ClientScopeEntry profile = mock(OAuthGrantBean.ClientScopeEntry.class);
        when(profile.getConsentScreenText()).thenReturn("${profileScopeConsentText}");
        OAuthGrantBean.ClientScopeEntry custom = mock(OAuthGrantBean.ClientScopeEntry.class);
        when(custom.getConsentScreenText()).thenReturn("Read your invoices");
        // The scope-parameter accessor is named differently in Keycloak 26.7 and later; each line stubs its own.
        KeycloakCompatTestSupport.stubScopeParameter(custom, "2026");
        OAuthGrantBean oauth = mock(OAuthGrantBean.class);
        when(oauth.getCode()).thenReturn("grant-code");
        when(oauth.getClient()).thenReturn("Consent App");
        when(oauth.getClientScopesRequested()).thenReturn(List.of(profile, custom));
        UrlBean url = mock(UrlBean.class);
        when(url.getOauthAction()).thenReturn("http://localhost/realms/test/login-actions/consent");

        JsonBasicPageBuilder builder = builder(simpleContext(Map.of("oauth", oauth, "url", url)));

        Map<String, Object> details = builder.buildOAuthGrantDetails();

        // With a form action set, the envelope's (absolute) actionUrl is the
        // consent endpoint; the builder must not override it.
        assertFalse(details.containsKey("actionUrl"));
        assertEquals("Consent App", details.get("client"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> scopes = (List<Map<String, Object>>) details.get("scopes");
        // ${key} texts resolve through the message bundle (the test formatter echoes the key).
        assertEquals("profileScopeConsentText", scopes.get(0).get("consentScreenText"));
        assertEquals("Read your invoices", scopes.get(1).get("consentScreenText"));
        assertEquals("2026", scopes.get(1).get("dynamicScopeParameter"));
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) details.get("form");
        assertEquals("accept", form.get("submitName"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");
        assertEquals("session_code", fields.get(0).get("name"));
        assertEquals("hidden", fields.get(0).get("type"));
        assertEquals("grant-code", fields.get(0).get("value"));
        assertFalse(details.containsKey("handoff"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(details);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> actions = (List<Map<String, Object>>) details.get("secondaryActions");
        assertEquals("cancel", actions.get(0).get("name"));
    }

    @Test
    void buildOAuthGrantDetailsFallsBackToRealmConsentUrlWithoutFormAction() {
        UrlBean url = mock(UrlBean.class);
        when(url.getOauthAction()).thenReturn("http://localhost/realms/test/login-actions/consent");
        JsonProviderContext context = JsonTestSupport.context(
            "exec-1", false, "code-1",
            JsonTestSupport.realm("test-realm", true, false),
            JsonTestSupport.client("reference-spa"),
            null,
            new MultivaluedHashMap<>(),
            Map.of("url", url)
        );

        Map<String, Object> details = builder(context).buildOAuthGrantDetails();

        assertEquals("http://localhost/realms/test/login-actions/consent", details.get("actionUrl"));
    }

    @Test
    void buildOAuthGrantDetailsWithoutAConsentCodeIsNotSpaRenderable() {
        // Keycloak rejects a consent submit without OAuthGrantBean's code, so
        // the page must not claim the SPA can complete it.
        OAuthGrantBean withoutCode = mock(OAuthGrantBean.class);
        for (Map<String, Object> attributes : List.<Map<String, Object>>of(Map.of(), Map.of("oauth", withoutCode))) {
            JsonProviderContext context = JsonTestSupport.context(
                "exec-1", false, "code-1",
                JsonTestSupport.realm("test-realm", true, false),
                JsonTestSupport.client("reference-spa"),
                URI.create("http://localhost/realms/test/login-actions/consent"),
                new MultivaluedHashMap<>(),
                attributes
            );

            Map<String, Object> details = builder(context).buildOAuthGrantDetails();

            assertEquals("browser", details.get("handoff"), attributes.keySet().toString());
            @SuppressWarnings("unchecked")
            Map<String, Object> form = (Map<String, Object>) details.get("form");
            assertEquals(List.of(), form.get("fields"));
        }
    }

    @Test
    void buildSamlPostFormDetailsWithoutSomethingToPostIsNotSpaRenderable() {
        // The SPA needs the ACS URL and a SAML message to build the POST.
        MultivaluedHashMap<String, String> noUrl = new MultivaluedHashMap<>();
        noUrl.add("SAMLResponse", "PHNhbWxSZXNwb25zZS8+");
        MultivaluedHashMap<String, String> noMessage = new MultivaluedHashMap<>();
        noMessage.add("url", "https://sp.example.com/acs");
        noMessage.add("RelayState", "relay-123");
        for (MultivaluedHashMap<String, String> formData : java.util.Arrays.<MultivaluedHashMap<String, String>>asList(null, new MultivaluedHashMap<>(), noUrl, noMessage)) {
            JsonProviderContext context = JsonTestSupport.context(
                "exec-saml", false, "code-saml",
                JsonTestSupport.realm("test-realm", true, false),
                JsonTestSupport.client("saml-test-client"),
                URI.create("https://sp.example.com/acs"),
                formData,
                Map.of()
            );

            Map<String, Object> details = builder(context).buildSamlPostFormDetails();

            assertEquals("browser", details.get("handoff"), String.valueOf(formData));
            assertEquals(Map.of(), details.get("samlPost"));
        }
    }

    @Test
    void buildLogoutConfirmDetailsWithoutASessionCodeIsNotSpaRenderable() {
        // Without LogoutConfirmBean's code the form cannot be submitted, so the
        // page must not claim the SPA can complete it.
        UrlBean url = mock(UrlBean.class);
        when(url.getLogoutConfirmAction()).thenReturn("http://localhost/realms/test/protocol/openid-connect/logout/logout-confirm");
        JsonProviderContext context = JsonTestSupport.context(
            null, false, "code-1",
            JsonTestSupport.realm("test-realm", true, false),
            JsonTestSupport.client("reference-spa"),
            null,
            new MultivaluedHashMap<>(),
            Map.of("url", url)
        );

        Map<String, Object> details = builder(context).buildLogoutConfirmDetails();

        assertEquals("browser", details.get("handoff"));
    }

    @Test
    void buildLogoutConfirmDetailsMirrorsKeycloakTemplate() {
        LogoutConfirmBean logoutConfirm = mock(LogoutConfirmBean.class);
        when(logoutConfirm.getCode()).thenReturn("logout-code");
        UrlBean url = mock(UrlBean.class);
        when(url.getLogoutConfirmAction()).thenReturn(
            "http://localhost/realms/test/protocol/openid-connect/logout/logout-confirm?client_id=app&tab_id=t1"
        );
        JsonProviderContext context = JsonTestSupport.context(
            null, false, "code-1",
            JsonTestSupport.realm("test-realm", true, false),
            JsonTestSupport.client("reference-spa"),
            null,
            new MultivaluedHashMap<>(),
            Map.of("logoutConfirm", logoutConfirm, "url", url)
        );

        Map<String, Object> details = builder(context).buildLogoutConfirmDetails();

        // logout-confirm.ftl: POST to url.logoutConfirmAction with a hidden
        // session_code, submitted by the confirmLogout button.
        assertEquals(
            "http://localhost/realms/test/protocol/openid-connect/logout/logout-confirm?client_id=app&tab_id=t1",
            details.get("actionUrl")
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) details.get("form");
        assertEquals("confirmLogout", form.get("submitName"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");
        assertEquals(1, fields.size());
        assertEquals("session_code", fields.get(0).get("name"));
        assertEquals("hidden", fields.get(0).get("type"));
        assertEquals("logout-code", fields.get(0).get("value"));
    }

    private static JsonProviderContext simpleContext(Map<String, Object> attributes) {
        return JsonTestSupport.context(
            "exec-1",
            false,
            "code-1",
            JsonTestSupport.realm("test-realm", true, false),
            JsonTestSupport.client("reference-spa"),
            URI.create("http://localhost/action"),
            new MultivaluedHashMap<>(),
            attributes
        );
    }

    @Test
    void deviceCodeEntryIsAGetOfTheDeviceEndpointWithTheUserCode() {
        UrlBean url = mock(UrlBean.class);
        when(url.getOauth2DeviceVerificationAction()).thenReturn("/realms/r/device");
        Map<String, Object> details = builder(JsonTestSupport.context(
            "USER_CODE_VERIFICATION", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of("url", url)
        )).buildDeviceVerifyUserCodeDetails();

        assertEquals("LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE", details.get("pageId"));
        assertEquals("/realms/r/device", details.get("actionUrl"));
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) details.get("form");
        assertEquals("GET", form.get("method"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");
        assertEquals(List.of("user_code"), fields.stream().map(field -> field.get("name")).toList());
        assertEquals(true, fields.get(0).get("required"));
        assertFalse(details.containsKey("handoff"));

        Map<String, Object> noUrl = builder(JsonTestSupport.context(
            "USER_CODE_VERIFICATION", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildDeviceVerifyUserCodeDetails();
        assertEquals("browser", noUrl.get("handoff"));
    }

    @Test
    void theOutOfBandCodePageCarriesTheCodeOrTheErrorAndNoLinks() {
        Map<String, Object> success = builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(),
            Map.of("code", new org.keycloak.forms.login.freemarker.model.CodeBean("the-code", null))
        )).buildCodeDetails();
        assertEquals("CODE", success.get("pageId"));
        assertEquals(Map.of("success", true, "code", "the-code"), success.get("code"));
        assertEquals("codeSuccessTitle", success.get("title"));
        assertEquals("copyCodeInstruction", success.get("instruction"));
        assertEquals(List.of(), success.get("links"));

        JsonProviderContext failed = JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(),
            Map.of("code", new org.keycloak.forms.login.freemarker.model.CodeBean(null, "invalid_scope"))
        );
        // A formatter that shows the arguments, to prove the error reaches the title.
        Map<String, Object> failure = new JsonBasicPageBuilder(failed, new JsonContractSupport(
            failed, message -> message.getMessage() + java.util.Arrays.toString(message.getParameters()), key -> true
        )).buildCodeDetails();
        assertEquals(Map.of("success", false, "error", "invalid_scope"), failure.get("code"));
        assertEquals("codeErrorTitle[invalid_scope]", failure.get("title"));
        assertFalse(failure.containsKey("instruction"));

        Map<String, Object> noBean = builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildCodeDetails();
        assertEquals("browser", noBean.get("handoff"));
    }

    @Test
    void frontChannelLogoutListsTheClientsToLogOutAndTheRedirect() {
        org.keycloak.protocol.oidc.FrontChannelLogoutHandler.ClientInfo app =
            mock(org.keycloak.protocol.oidc.FrontChannelLogoutHandler.ClientInfo.class);
        when(app.getName()).thenReturn("App");
        when(app.getFrontChannelLogoutUrl()).thenReturn("http://app.example/logout?sid=s1");
        org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean logout =
            mock(org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean.class);
        when(logout.getClients()).thenReturn(List.of(app));
        when(logout.getLogoutRedirectUri()).thenReturn("http://app.example/bye");

        Map<String, Object> details = builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), Map.of("logout", logout)
        )).buildFrontChannelLogoutDetails();
        assertEquals("FRONTCHANNEL_LOGOUT", details.get("pageId"));
        assertEquals(List.of(Map.of("name", "App", "url", "http://app.example/logout?sid=s1")), details.get("frontChannelLogout"));
        assertEquals(
            List.of(Map.of("type", "back-to-application", "url", "http://app.example/bye", "label", "doContinue", "labelKey", "doContinue")),
            details.get("links")
        );

        // Without a post-logout redirect the page ends there.
        when(logout.getLogoutRedirectUri()).thenReturn(null);
        assertEquals(List.of(), builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), Map.of("logout", logout)
        )).buildFrontChannelLogoutDetails().get("links"));

        assertEquals("browser", builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildFrontChannelLogoutDetails().get("handoff"));
    }

    private static final URI FIRST_BROKER_LOGIN = URI.create(
        "http://localhost/realms/r/login-actions/first-broker-login?session_code=c1&execution=e1&client_id=app&tab_id=t1"
    );

    private static Map<String, Object> brokerAttributes(Map<String, Object> extra) {
        org.keycloak.models.IdentityProviderModel idp = new org.keycloak.models.IdentityProviderModel();
        idp.setAlias("upstream");
        // Newer Keycloak refuses a brokered identity from a disabled IdP.
        idp.setEnabled(true);
        idp.setDisplayName("Upstream IdP");
        org.keycloak.broker.provider.BrokeredIdentityContext broker =
            new org.keycloak.broker.provider.BrokeredIdentityContext("id-1", idp);
        broker.setUsername("jane");
        Map<String, Object> attributes = new java.util.HashMap<>(extra);
        attributes.put(JsonBasicPageBuilder.BROKER_CONTEXT, broker);
        attributes.put(JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP");
        return attributes;
    }

    private static JsonBasicPageBuilder brokerBuilder(URI action, Map<String, Object> attributes) {
        return builder(JsonTestSupport.context(
            "e1", false, "c1", JsonTestSupport.realm("r", false, false), null, action,
            new MultivaluedHashMap<>(), attributes
        ));
    }

    @SuppressWarnings("unchecked")
    @Test
    void idpLinkConfirmPostsSubmitActionToLinkOrToReviewTheProfile() {
        Map<String, Object> details = brokerBuilder(FIRST_BROKER_LOGIN, brokerAttributes(Map.of())).buildIdpLinkConfirmDetails();
        assertEquals("LOGIN_IDP_LINK_CONFIRM", details.get("pageId"));
        assertEquals(Map.of("alias", "upstream", "displayName", "Upstream IdP"), details.get("identityProvider"));
        assertEquals("confirmLinkIdpTitle", details.get("title"));
        Map<String, Object> form = (Map<String, Object>) details.get("form");
        assertEquals("POST", form.get("method"));
        assertEquals("submitAction", form.get("submitName"));
        assertEquals("linkAccount", form.get("submitValue"));
        assertEquals(List.of(), form.get("fields"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(details);
        assertEquals(
            List.of(Map.of("name", "submitAction", "type", "submit", "label", "confirmLinkIdpReviewProfile", "labelKey", "confirmLinkIdpReviewProfile", "value", "updateProfile")),
            details.get("secondaryActions")
        );
        assertFalse(details.containsKey("handoff"));
    }

    @SuppressWarnings("unchecked")
    @Test
    void idpLinkOverridePostsConfirmOverrideAndOffersTheRestartLink() {
        UrlBean url = mock(UrlBean.class);
        when(url.getLoginRestartFlowUrl()).thenReturn("/realms/r/login-actions/restart?client_id=app&tab_id=t1");
        Map<String, Object> details = brokerBuilder(FIRST_BROKER_LOGIN, brokerAttributes(Map.of("url", url))).buildIdpLinkOverrideDetails();
        assertEquals("LOGIN_IDP_LINK_CONFIRM_OVERRIDE", details.get("pageId"));
        assertEquals("confirmOverrideIdpTitle", details.get("title"));
        Map<String, Object> form = (Map<String, Object>) details.get("form");
        assertEquals("submitAction", form.get("submitName"));
        assertEquals("confirmOverride", form.get("submitValue"));
        assertFalse(details.containsKey("secondaryActions"));
        assertEquals(
            List.of(Map.of("type", "restart", "url", "/realms/r/login-actions/restart?client_id=app&tab_id=t1", "label", "pageExpiredMsg1", "labelKey", "pageExpiredMsg1")),
            links(details)
        );
        assertFalse(details.containsKey("handoff"));
    }

    @Test
    void idpLinkEmailResendsWithTheStepBindingAndContinuesWithoutIt() {
        Map<String, Object> details = brokerBuilder(FIRST_BROKER_LOGIN, brokerAttributes(Map.of())).buildIdpLinkEmailDetails();
        assertEquals("LOGIN_IDP_LINK_EMAIL", details.get("pageId"));
        assertEquals("emailLinkIdpTitle", details.get("title"));
        assertEquals("emailLinkIdp1", details.get("instruction"));
        assertEquals(List.of(
            Map.of("type", "resend", "url", FIRST_BROKER_LOGIN.toString(), "label", "doClickHere emailLinkIdp3"),
            Map.of(
                "type", "continue",
                "url", "http://localhost/realms/r/login-actions/first-broker-login?client_id=app&tab_id=t1",
                "label", "emailLinkIdp4 doClickHere emailLinkIdp5"
            )
        ), links(details));
        assertFalse(details.containsKey("handoff"));
    }

    @Test
    void idpLinkingPagesStayOnKeycloakWithoutTheBrokeredIdentityOrTheStepsAction() {
        for (Map<String, Object> details : List.of(
            brokerBuilder(FIRST_BROKER_LOGIN, Map.of()).buildIdpLinkConfirmDetails(),
            brokerBuilder(FIRST_BROKER_LOGIN, Map.of()).buildIdpLinkOverrideDetails(),
            brokerBuilder(FIRST_BROKER_LOGIN, Map.of()).buildIdpLinkEmailDetails(),
            brokerBuilder(null, brokerAttributes(Map.of())).buildIdpLinkConfirmDetails(),
            brokerBuilder(null, brokerAttributes(Map.of())).buildIdpLinkOverrideDetails(),
            brokerBuilder(null, brokerAttributes(Map.of())).buildIdpLinkEmailDetails()
        )) {
            assertEquals("browser", details.get("handoff"), String.valueOf(details.get("pageId")));
        }
        assertEquals(List.of(), links(brokerBuilder(null, brokerAttributes(Map.of())).buildIdpLinkEmailDetails()));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> form(Map<String, Object> details) {
        return (Map<String, Object>) details.get("form");
    }

    private static Map<String, Object> templatePage(Map<String, Object> attributes, java.util.function.Function<JsonBasicPageBuilder, Map<String, Object>> build) {
        return build.apply(builder(JsonTestSupport.context(
            "exec-1", false, "code-1", null, null, URI.create("http://localhost/realms/r/login-actions/required-action?session_code=c1"),
            new MultivaluedHashMap<>(), attributes
        )));
    }

    @Test
    void termsAcceptsWithItsButtonAndDeclinesWithCancel() {
        Map<String, Object> terms = templatePage(Map.of(), JsonBasicPageBuilder::buildTermsDetails);
        assertEquals(Map.of("title", "termsTitle", "titleKey", "termsTitle", "text", "termsText", "textKey", "termsText"), terms.get("terms"));
        assertEquals("accept", form(terms).get("submitName"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(terms);
        assertEquals(List.of(), form(terms).get("fields"));
        assertEquals(List.of(Map.of("name", "cancel", "type", "submit", "label", "doDecline", "labelKey", "doDecline", "value", "doDecline")), terms.get("secondaryActions"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void deleteCredentialNamesTheCredentialAndCancelsTheAction() {
        Map<String, Object> page = templatePage(Map.of("credentialLabel", "phone"), JsonBasicPageBuilder::buildDeleteCredentialDetails);
        assertEquals("phone", page.get("credentialLabel"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(page);
        assertEquals("accept", form(page).get("submitName"));
        assertEquals("cancel-aia", ((List<Map<String, Object>>) page.get("secondaryActions")).get(0).get("name"));
    }

    @Test
    void deleteAccountOffersCancelOnlyWhenApplicationInitiated() {
        Map<String, Object> plain = templatePage(Map.of(), JsonBasicPageBuilder::buildDeleteAccountDetails);
        assertFalse(plain.containsKey("secondaryActions"));
        assertFalse(form(plain).containsKey("submitName"));
        assertEquals(List.of("loggingOutImmediately", "errasingData"), plain.get("consequences"));
        Map<String, Object> aia = templatePage(Map.of("triggered_from_aia", true), JsonBasicPageBuilder::buildDeleteAccountDetails);
        JsonTestSupport.assertSecondaryActionsMatchSchema(aia);
        assertEquals(List.of(Map.of("name", "cancel-aia", "type", "submit", "label", "doCancel", "labelKey", "doCancel", "value", "true")), aia.get("secondaryActions"));
    }

    @Test
    void linkIdpActionNamesTheProviderAndContinuesOrCancels() {
        Map<String, Object> page = templatePage(
            Map.of(JsonBasicPageBuilder.LINK_IDP_ALIAS, "upstream", JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP"),
            JsonBasicPageBuilder::buildLinkIdpActionDetails);
        assertEquals(Map.of("alias", "upstream", "displayName", "Upstream IdP"), page.get("identityProvider"));
        assertEquals(Map.of("method", "POST", "fields", List.of(), "submitLabel", "doContinue", "submitLabelKey", "doContinue",
            "submitName", "continue", "submitValue", "doContinue"), form(page));
        JsonTestSupport.assertSecondaryActionsMatchSchema(page);
        assertEquals(List.of(Map.of("name", "cancel-aia", "type", "submit", "label", "doCancel", "labelKey", "doCancel", "value", "doCancel")),
            page.get("secondaryActions"));
        assertFalse(page.containsKey("handoff"));
    }

    @Test
    void linkIdpActionEmitsOnlyItsDocumentedFields() {
        Map<String, Object> page = templatePage(
            Map.of(JsonBasicPageBuilder.LINK_IDP_ALIAS, "upstream", JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP",
                "credentialLabel", "phone", "idpAlias", "Upstream"),
            JsonBasicPageBuilder::buildLinkIdpActionDetails);
        Map<String, Object> envelope = templatePage(Map.of(), pages -> pages.buildGenericTemplateDetails("link-idp-action.ftl"));
        java.util.Set<String> added = new java.util.TreeSet<>(page.keySet());
        added.removeAll(envelope.keySet());
        assertEquals(java.util.Set.of("form", "identityProvider", "secondaryActions", "title", "titleKey"), added);
    }

    @Test
    void linkIdpActionFallsBackToTheAliasForTheDisplayName() {
        Map<String, Object> page = templatePage(Map.of(JsonBasicPageBuilder.LINK_IDP_ALIAS, "upstream"),
            JsonBasicPageBuilder::buildLinkIdpActionDetails);
        assertEquals(Map.of("alias", "upstream", "displayName", "upstream"), page.get("identityProvider"));
    }

    @Test
    void linkIdpActionStaysOnKeycloakWithoutTheProviderOrTheStepsAction() {
        Map<String, Object> noAlias = templatePage(Map.of(JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP"),
            JsonBasicPageBuilder::buildLinkIdpActionDetails);
        assertEquals("browser", noAlias.get("handoff"));
        assertFalse(noAlias.containsKey("identityProvider"));
        assertFalse(noAlias.containsKey("form"));

        Map<String, Object> noAction = builder(JsonTestSupport.context(
            "exec-1", false, "code-1", null, null, null, new MultivaluedHashMap<>(),
            Map.of(JsonBasicPageBuilder.LINK_IDP_ALIAS, "upstream")
        )).buildLinkIdpActionDetails();
        assertEquals("browser", noAction.get("handoff"));
        assertFalse(noAction.containsKey("form"));
    }

    @Test
    void selectOrganizationOffersEachOrganizationAsAKcOrgChoice() {
        org.keycloak.forms.login.freemarker.model.OrganizationBean acme = mock(org.keycloak.forms.login.freemarker.model.OrganizationBean.class);
        when(acme.getAlias()).thenReturn("acme");
        when(acme.getName()).thenReturn("Acme");
        when(acme.getDomains()).thenReturn(java.util.Set.of("acme.example"));
        org.keycloak.email.freemarker.beans.ProfileBean user = mock(org.keycloak.email.freemarker.beans.ProfileBean.class);
        when(user.getOrganizations()).thenReturn(List.of(acme));

        Map<String, Object> page = templatePage(Map.of("user", user), JsonBasicPageBuilder::buildSelectOrganizationDetails);
        assertEquals(List.of(Map.of("alias", "acme", "name", "Acme", "domains", List.of("acme.example"))), page.get("organizations"));
        @SuppressWarnings("unchecked")
        Map<String, Object> field = ((List<Map<String, Object>>) form(page).get("fields")).get(0);
        assertEquals("kc.org", field.get("name"));
        assertEquals("radio", field.get("type"));
        assertEquals(List.of(Map.of("value", "acme", "label", "Acme")), field.get("options"));

        when(user.getOrganizations()).thenReturn(List.of());
        assertEquals("browser", templatePage(Map.of("user", user), JsonBasicPageBuilder::buildSelectOrganizationDetails).get("handoff"));
    }

    private static UrlBean accountUrls() {
        UrlBean url = mock(UrlBean.class);
        when(url.getRegistrationUrl()).thenReturn("/realms/r/login-actions/registration?client_id=app&tab_id=t1");
        when(url.getLoginResetCredentialsUrl()).thenReturn("/realms/r/login-actions/reset-credentials?client_id=app&tab_id=t1");
        return url;
    }

    private static List<Object> linkTypes(Map<String, Object> details) {
        return links(details).stream().map(link -> link.get("type")).toList();
    }

    private static Map<String, Object> loginPage(LoginFormsPages page, Map<String, Object> attributes) {
        return builder(JsonTestSupport.context(
            "exec-1", false, "code-1", JsonTestSupport.realm("test-realm", true, false), JsonTestSupport.client("app"),
            null, new MultivaluedHashMap<>(), attributes
        )).buildLoginDetails(page);
    }

    @Test
    void loginPagesLinkToRegistrationAndPasswordResetAsTheirTemplatesDo() {
        Map<String, Object> login = loginPage(LoginFormsPages.LOGIN, Map.of("url", accountUrls()));
        assertEquals(
            List.of(
                Map.of("type", "register", "url", "/realms/r/login-actions/registration?client_id=app&tab_id=t1", "label", "doRegister", "labelKey", "doRegister"),
                Map.of("type", "reset-credentials", "url", "/realms/r/login-actions/reset-credentials?client_id=app&tab_id=t1", "label", "doForgotPassword", "labelKey", "doForgotPassword")
            ),
            links(login)
        );
        assertEquals(List.of("register"), linkTypes(loginPage(LoginFormsPages.LOGIN_USERNAME, Map.of("url", accountUrls()))));
        assertEquals(List.of("reset-credentials"), linkTypes(loginPage(LoginFormsPages.LOGIN_PASSWORD, Map.of("url", accountUrls()))));
    }

    @Test
    void registrationIsNotOfferedWhenTheRenderDisablesItOrTheRealmHasNoPasswords() {
        Map<String, Object> disabled = Map.of("url", accountUrls(), "registrationDisabled", true);
        assertEquals(List.of("reset-credentials"), linkTypes(loginPage(LoginFormsPages.LOGIN, disabled)));

        org.keycloak.forms.login.freemarker.model.RealmBean noPasswords = mock(org.keycloak.forms.login.freemarker.model.RealmBean.class);
        when(noPasswords.isPassword()).thenReturn(false);
        assertEquals(List.of("reset-credentials"), linkTypes(loginPage(LoginFormsPages.LOGIN, Map.of("url", accountUrls(), "realm", noPasswords))));

        org.keycloak.models.RealmModel closed = JsonTestSupport.realm("test-realm", true, false);
        when(closed.isRegistrationAllowed()).thenReturn(false);
        when(closed.isResetPasswordAllowed()).thenReturn(false);
        Map<String, Object> none = builder(JsonTestSupport.context(
            "exec-1", false, "code-1", closed, null, null, new MultivaluedHashMap<>(), Map.of("url", accountUrls())
        )).buildLoginDetails(LoginFormsPages.LOGIN);
        assertEquals(List.of(), links(none));
        // Without Keycloak's url bean there is nothing to link to.
        assertEquals(List.of(), links(loginPage(LoginFormsPages.LOGIN, Map.of())));
    }

    private static UrlBean expiredUrls() {
        UrlBean url = mock(UrlBean.class);
        when(url.getLoginRestartFlowUrl()).thenReturn("http://localhost/restart?client_id=app&tab_id=t1");
        when(url.getLoginAction()).thenReturn(
            "http://localhost/realms/r/login-actions/required-action?session_code=c1&execution=UPDATE_PASSWORD&client_id=app&tab_id=t1"
        );
        return url;
    }

    private static ClientBean clientWithBaseUrl(String baseUrl) {
        ClientBean client = mock(ClientBean.class);
        when(client.getBaseUrl()).thenReturn(baseUrl);
        return client;
    }

    private static Map<String, Object> resultPage(Map<String, Object> attributes, boolean error) {
        JsonBasicPageBuilder builder = builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), attributes
        ));
        return error ? builder.buildErrorDetails(LoginFormsPages.ERROR) : builder.buildInfoDetails(LoginFormsPages.INFO);
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> links(Map<String, Object> details) {
        return (List<Map<String, Object>>) details.get("links");
    }

    @Test
    void infoLinksFollowTheTemplatesPrecedence() {
        ClientBean client = clientWithBaseUrl("http://app.example/");
        Map<String, Object> all = Map.of(
            "pageRedirectUri", "http://app.example/after",
            "actionUri", "http://localhost/realms/r/login-actions/action-token?key=k",
            "client", client
        );
        assertEquals(
            List.of(Map.of("type", "back-to-application", "url", "http://app.example/after", "label", "backToApplication", "labelKey", "backToApplication")),
            links(resultPage(all, false))
        );
        assertEquals(
            List.of(Map.of("type", "proceed", "url", "http://localhost/realms/r/login-actions/action-token?key=k", "label", "proceedWithAction", "labelKey", "proceedWithAction")),
            links(resultPage(Map.of("actionUri", "http://localhost/realms/r/login-actions/action-token?key=k", "client", client), false))
        );
        assertEquals("http://app.example/", links(resultPage(Map.of("client", client), false)).get(0).get("url"));
        // No continuation at all: a terminal state, not a missing field.
        assertEquals(List.of(), links(resultPage(Map.of("client", clientWithBaseUrl("")), false)));
    }

    @Test
    void skipLinkLeavesInfoAndErrorPagesWithoutLinks() {
        ClientBean client = clientWithBaseUrl("http://app.example/");
        Map<String, Object> info = resultPage(Map.of("skipLink", true, "pageRedirectUri", "http://app.example/after", "client", client), false);
        assertEquals(List.of(), links(info));
        assertEquals("INFO", info.get("pageId"));
        assertEquals(List.of(), links(resultPage(Map.of("skipLink", true, "client", client), true)));
        assertEquals(
            List.of(Map.of("type", "back-to-application", "url", "http://app.example/", "label", "backToApplication", "labelKey", "backToApplication")),
            links(resultPage(Map.of("client", client), true))
        );
    }

    @Test
    void infoListsTheRequiredActionsTheTemplateNames() {
        Map<String, Object> info = resultPage(Map.of("requiredActions", List.of("UPDATE_PASSWORD", "VERIFY_EMAIL")), false);
        assertEquals(List.of("requiredAction.UPDATE_PASSWORD", "requiredAction.VERIFY_EMAIL"), info.get("requiredActions"));
    }

    @Test
    void expiredOffersRestartAndAContinueLinkThatDoesNotSubmitTheStep() {
        Map<String, Object> expired = builder(JsonTestSupport.context(
            null, false, null, null, null, null, new MultivaluedHashMap<>(), Map.of("url", expiredUrls())
        )).buildExpiredDetails();
        assertEquals(
            List.of(
                Map.of("type", "restart", "url", "http://localhost/restart?client_id=app&tab_id=t1", "label", "pageExpiredMsg1", "labelKey", "pageExpiredMsg1"),
                Map.of("type", "continue", "url", "http://localhost/realms/r/login-actions/required-action?client_id=app&tab_id=t1", "label", "pageExpiredMsg2", "labelKey", "pageExpiredMsg2")
            ),
            links(expired)
        );
    }

    @Test
    void verifyEmailCarriesTheAddressAndAResendLinkThatKeepsTheStepBinding() {
        URI action = URI.create("http://localhost/realms/r/login-actions/required-action?session_code=c1&execution=VERIFY_EMAIL&client_id=app&tab_id=t1");
        Map<String, Object> details = builder(JsonTestSupport.context(
            "VERIFY_EMAIL", false, "c1", null, null, action, new MultivaluedHashMap<>(),
            Map.of(JsonBasicPageBuilder.VERIFY_EMAIL_ADDRESS, "user@example.com")
        )).buildVerifyEmailDetails();
        assertEquals("LOGIN_VERIFY_EMAIL", details.get("pageId"));
        assertEquals("user@example.com", details.get("email"));
        assertEquals(
            List.of(Map.of("type", "resend", "url", action.toString(), "label", "doClickHere emailVerifyInstruction3")),
            links(details)
        );
        assertFalse(details.containsKey("handoff"));

        Map<String, Object> noAction = builder(JsonTestSupport.context(
            "VERIFY_EMAIL", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildVerifyEmailDetails();
        assertEquals("browser", noAction.get("handoff"));
        assertEquals(List.of(), links(noAction));
    }

    private static Map<String, Object> x509Page(Map<String, String> formData) {
        org.keycloak.forms.login.freemarker.model.X509ConfirmBean bean =
            mock(org.keycloak.forms.login.freemarker.model.X509ConfirmBean.class);
        when(bean.getFormData()).thenReturn(formData);
        return builder(JsonTestSupport.context(
            "exec-x", false, null, JsonTestSupport.realm("x509-realm", false, false), JsonTestSupport.client("reference-spa"),
            URI.create("http://localhost/action"), new MultivaluedHashMap<>(), Map.of("x509", bean)
        )).buildX509ConfirmDetails();
    }

    @Test
    void x509ConfirmShowsTheCertificateAndTheIdentifiedUserWithContinueAndCancel() {
        // What X509ClientCertificateAuthenticator.createSuccessResponse puts in the form data.
        Map<String, Object> page = x509Page(Map.of(
            "subjectDN", "CN=x509user, O=Unstyled Test", "username", "x509user", "isUserEnabled", "true"));

        assertEquals("X509_CONFIRM", page.get("pageId"));
        assertEquals("exec-x", page.get("execution"));
        assertEquals(Map.of("subjectDN", "CN=x509user, O=Unstyled Test", "username", "x509user", "userEnabled", true),
            page.get("x509"));
        // login-x509-info.ftl: Continue is the submit named login, Ignore the one named cancel; no fields.
        assertEquals("login", form(page).get("submitName"));
        assertEquals("doContinue", form(page).get("submitValue"));
        assertEquals(List.of(), form(page).get("fields"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(page);
        assertEquals(List.of(Map.of("name", "cancel", "type", "submit", "label", "doIgnore", "labelKey", "doIgnore", "value", "doIgnore")),
            page.get("secondaryActions"));
    }

    @Test
    void x509ConfirmFollowsTheTemplateOnTheFailurePagesToo() {
        // createErrorResponse adds isUserEnabled=false; the template tests only that the key exists,
        // so it still shows the name ("unknown user") and Cancel. userEnabled tells them apart.
        Map<String, Object> page = x509Page(Map.of(
            "subjectDN", "CN=stranger", "username", "unknown user", "isUserEnabled", "false"));

        JsonTestSupport.assertSecondaryActionsMatchSchema(page);
        assertEquals(Map.of("subjectDN", "CN=stranger", "username", "unknown user", "userEnabled", false), page.get("x509"));
        assertEquals("cancel", ((Map<?, ?>) ((List<?>) page.get("secondaryActions")).get(0)).get("name"));
    }

    @Test
    void x509ConfirmWithoutTheIsUserEnabledKeyOffersContinueOnly() {
        Map<String, Object> page = x509Page(Map.of("subjectDN", "CN=x509user"));

        assertEquals(Map.of("subjectDN", "CN=x509user"), page.get("x509"));
        assertFalse(page.containsKey("secondaryActions"));
        assertEquals("login", form(page).get("submitName"));
    }

    @Test
    void x509ConfirmWithNoBeanHasNoSubjectAndStillSubmits() {
        Map<String, Object> page = builder(JsonTestSupport.context(
            "exec-x", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildX509ConfirmDetails();

        assertEquals(Map.of(), page.get("x509"));
        assertEquals("login", form(page).get("submitName"));
    }

    @Test
    void labelsAndButtonsAreKeycloakMessagesInTheRequestsLocale() {
        // A formatter standing in for the realm's message bundle in some locale.
        java.util.function.Function<FormMessage, String> german = message -> "de:" + message.getMessage();
        Map<String, Object> passkeyAttributes = Map.of(
            "enableWebAuthnConditionalUI", true, "challenge", "Y2hhbGxlbmdl", "rpId", "localhost");

        Map<String, Object> login = builder(labelContext(true, passkeyAttributes), german)
            .buildLoginDetails(LoginFormsPages.LOGIN);
        assertEquals(List.of("de:usernameOrEmail", "de:password"), labels(login));
        assertEquals("de:doLogIn", form(login).get("submitLabel"));
        assertEquals("de:webauthn-doAuthenticate", ((Map<?, ?>) ((Map<?, ?>) login.get("passkey")).get("form")).get("submitLabel"));
        assertEquals(List.of("de:username"),
            labels(builder(labelContext(false, Map.of()), german).buildLoginDetails(LoginFormsPages.LOGIN_USERNAME)));

        Map<String, Object> reset = builder(labelContext(true, Map.of()), german).buildResetPasswordDetails();
        assertEquals(List.of("de:usernameOrEmail"), labels(reset));
        assertEquals("de:doSubmit", form(reset).get("submitLabel"));

        Map<String, Object> update = builder(labelContext(true, Map.of("isAppInitiatedAction", true)), german)
            .buildUpdatePasswordDetails();
        assertEquals(List.of("de:passwordNew", "de:passwordConfirm", "de:logoutOtherSessions"), labels(update));
        JsonTestSupport.assertSecondaryActionsMatchSchema(update);
        assertEquals("de:doSubmit", form(update).get("submitLabel"));
        assertEquals("de:doCancel", ((Map<?, ?>) ((List<?>) update.get("secondaryActions")).get(0)).get("label"));

        // Only the button text follows the locale: the posted values stay fixed
        // tokens, so a client never sees a locale-dependent value.
        OAuthGrantBean oauth = mock(OAuthGrantBean.class);
        when(oauth.getCode()).thenReturn("consent-code");
        Map<String, Object> consent = builder(labelContext(true, Map.of("oauth", oauth)), german).buildOAuthGrantDetails();
        assertEquals("de:doYes", form(consent).get("submitLabel"));
        assertEquals("Yes", form(consent).get("submitValue"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(consent);
        assertEquals(List.of(Map.of("name", "cancel", "type", "submit", "label", "de:doNo", "labelKey", "doNo", "value", "No")),
            consent.get("secondaryActions"));

        LogoutConfirmBean logoutConfirm = mock(LogoutConfirmBean.class);
        when(logoutConfirm.getCode()).thenReturn("logout-code");
        Map<String, Object> logout = builder(labelContext(true, Map.of("logoutConfirm", logoutConfirm)), german)
            .buildLogoutConfirmDetails();
        assertEquals("de:doLogout", form(logout).get("submitLabel"));
        assertEquals("Log out", form(logout).get("submitValue"));
    }

    @Test
    void aLabelWithoutAMessageFallsBackToItsKey() {
        // As Keycloak's templates print the key of a missing message: never an
        // empty label, and a formatter that fails does not fail the page.
        List<java.util.function.Function<FormMessage, String>> broken = List.of(
            message -> null,
            message -> " ",
            message -> {
                throw new IllegalStateException("no bundle");
            });
        for (java.util.function.Function<FormMessage, String> formatter : broken) {
            Map<String, Object> login = builder(labelContext(true, Map.of()), formatter).buildLoginDetails(LoginFormsPages.LOGIN);
            assertEquals(List.of("usernameOrEmail", "password"), labels(login));
            assertEquals("doLogIn", form(login).get("submitLabel"));
            assertEquals(List.of("passwordNew", "passwordConfirm", "logoutOtherSessions"),
                labels(builder(labelContext(true, Map.of()), formatter).buildUpdatePasswordDetails()));
        }
    }

    private static JsonProviderContext labelContext(boolean loginWithEmailAllowed, Map<String, Object> attributes) {
        return JsonTestSupport.context(
            "exec-1", false, "code-1", JsonTestSupport.realm("test-realm", loginWithEmailAllowed, false),
            JsonTestSupport.client("reference-spa"), URI.create("http://localhost/action"),
            new MultivaluedHashMap<>(), attributes
        );
    }

    private static List<Object> labels(Map<String, Object> details) {
        return ((List<?>) form(details).get("fields")).stream().<Object>map(field -> ((Map<?, ?>) field).get("label")).toList();
    }

    private static JsonBasicPageBuilder builder(JsonProviderContext context) {
        return builder(context, FormMessage::getMessage);
    }

    private static JsonBasicPageBuilder builder(
        JsonProviderContext context, java.util.function.Function<FormMessage, String> formatter
    ) {
        return new JsonBasicPageBuilder(context, new JsonContractSupport(context, formatter, key -> true));
    }
}
