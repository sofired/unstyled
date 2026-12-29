package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MultivaluedHashMap;
import jakarta.ws.rs.core.Response;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.AuthenticationSelectionOption;
import org.keycloak.credential.CredentialTypeMetadata;
import org.keycloak.credential.CredentialTypeMetadata.Category;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.AuthenticationContextBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodeInputLoginBean;
import org.keycloak.forms.login.freemarker.model.UrlBean;
import org.keycloak.models.AuthenticationExecutionModel;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakUriInfo;
import org.keycloak.models.RealmModel;
import org.keycloak.models.ThemeManager;
import org.keycloak.sessions.AuthenticationSessionModel;
import org.keycloak.theme.Theme;

final class JsonLoginFormsProviderTest {
    @Test
    void unstyledThemeActiveWhenResolvedThemeSetsJsonFlag() throws Exception {
        JsonLoginFormsProvider provider = newProviderWithThemeFlag("true");

        assertTrue((Boolean) invoke(provider, "unstyledThemeActive", new Class<?>[0]));
    }

    @Test
    void loginThemeIsResolvedOncePerRender() throws Exception {
        // A JSON render asks for the theme twice (unstyledThemeActive, then the
        // common attributes); it must be looked up once per render, and again
        // on the next render because the client, and with it the theme, can
        // change between renders on one provider. Drive the real createForm
        // path, stubbing only FreeMarker's attribute set-up.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        HttpHeaders headers = mock(HttpHeaders.class);
        doReturn(context).when(session).getContext();
        when(context.getRequestHeaders()).thenReturn(headers);
        when(headers.getHeaderString("Accept")).thenReturn("application/json");
        java.util.Properties properties = new java.util.Properties();
        properties.setProperty("unstyledJson", "true");
        Theme theme = mock(Theme.class);
        when(theme.getProperties()).thenReturn(properties);
        ThemeManager themeManager = mock(ThemeManager.class);
        doReturn(themeManager).when(session).theme();
        when(themeManager.getTheme(Theme.Type.LOGIN)).thenReturn(theme);
        JsonLoginFormsProvider provider = spy(new JsonLoginFormsProvider(session));
        stubFreeMarker(provider, "handleThemeResources", new java.util.Properties(), Theme.class, java.util.Locale.class);
        stubFreeMarker(provider, "handleMessages", null, java.util.Locale.class, java.util.Properties.class);
        stubFreeMarker(provider, "prepareBaseUriBuilder", mock(jakarta.ws.rs.core.UriBuilder.class), boolean.class);
        stubFreeMarker(
            provider, "createCommonAttributes", null,
            Theme.class, java.util.Locale.class, java.util.Properties.class, jakarta.ws.rs.core.UriBuilder.class, LoginFormsPages.class
        );

        Response first = provider.createForm("info.ftl");
        verify(themeManager, times(1)).getTheme(Theme.Type.LOGIN);
        Response second = provider.createForm("info.ftl");
        verify(themeManager, times(2)).getTheme(Theme.Type.LOGIN);

        assertEquals(200, first.getStatus());
        assertEquals(200, second.getStatus());
        // A JSON entity means the render took the JSON path, not stock HTML.
        assertInstanceOf(Map.class, first.getEntity());
        assertContractVersion((Map<?, ?>) first.getEntity());
        assertContractVersion((Map<?, ?>) second.getEntity());
    }

    @Test
    void unstyledThemeInactiveWithoutJsonFlag() throws Exception {
        JsonLoginFormsProvider provider = newProviderWithThemeFlag(null);

        assertFalse((Boolean) invoke(provider, "unstyledThemeActive", new Class<?>[0]));
    }

    @Test
    void unstyledThemeInactiveWithAFlagOtherThanUnstyledJson() throws Exception {
        // Only unstyledJson activates the theme: a theme that sets another flag
        // name stays HTML. The name is split so a search for HK identifiers
        // finds no live use of it.
        String otherFlag = new String(new char[] {'h', 'k'}) + "Json";
        JsonLoginFormsProvider provider = newProviderWithThemeProperty(otherFlag, "true");

        assertFalse((Boolean) invoke(provider, "unstyledThemeActive", new Class<?>[0]));
    }

    @Test
    void themeResolutionFailureWarnsOncePerRealm() throws Exception {
        // A realm silently falling back to stock HTML is an operator problem,
        // so it is logged as a warning, but once per realm, not per request.
        String realm = "theme-warning-realm-" + System.nanoTime();
        assertTrue(JsonLoginFormsProvider.firstThemeFailureFor(realm));
        assertFalse(JsonLoginFormsProvider.firstThemeFailureFor(realm));
        assertTrue(JsonLoginFormsProvider.firstThemeFailureFor(realm + "-other"));

        // The failure path itself still falls back to stock behaviour.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();
        ThemeManager themeManager = mock(ThemeManager.class);
        doReturn(themeManager).when(session).theme();
        when(themeManager.getTheme(Theme.Type.LOGIN)).thenThrow(new IOException("boom"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "realm", realm(realm + "-path", true, false));
        assertFalse((Boolean) invoke(provider, "unstyledThemeActive", new Class<?>[0]));
        assertFalse(JsonLoginFormsProvider.firstThemeFailureFor(realm + "-path"));
    }

    @Test
    void selectedOtpCredentialIdIgnoresNonStringValues() {
        assertEquals("cred-1", JsonLoginFormsProvider.selectedOtpCredentialId(Map.of("selectedOtpCredentialId", "cred-1")));
        assertNull(JsonLoginFormsProvider.selectedOtpCredentialId(Map.of("selectedOtpCredentialId", 42)));
        assertNull(JsonLoginFormsProvider.selectedOtpCredentialId(Map.of()));
    }

    @Test
    void unstyledThemeInactiveWhenThemeResolutionFails() throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();
        ThemeManager themeManager = mock(ThemeManager.class);
        doReturn(themeManager).when(session).theme();
        when(themeManager.getTheme(Theme.Type.LOGIN)).thenThrow(new IOException("boom"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);

        assertFalse((Boolean) invoke(provider, "unstyledThemeActive", new Class<?>[0]));
    }

    @Test
    void theResumeUrlNeverResumesAResultPage() throws Exception {
        // The SPA renders info, error and page-expired pages from JSON it
        // fetched; a navigation landing on one stays on Keycloak's HTML, since
        // re-fetching the action would show the step, not the result.
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create(
            "http://localhost/realms/test/login-actions/required-action?session_code=abc&execution=VERIFY_EMAIL&client_id=app&tab_id=t1"
        ));

        // The hand-off asks the router; the guard itself is pinned through the real hand-off in
        // resultPagesAndPagesTheSpaCannotCompleteAreNotHandedOff.
        for (String alias : List.of("info", "error", "expired", "code", "frontchannel-logout")) {
            assertFalse(JsonPageRouter.isResumable(alias), alias);
        }
        assertEquals(
            "http://localhost/realms/test/login-actions/required-action?client_id=app&tab_id=t1",
            resume(provider, "verify-email", true)
        );
    }

    @Test
    void idpLinkingPagesResumeAtTheFirstBrokerLoginStepWithoutSubmittingIt() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create(
            "http://localhost/realms/test/login-actions/first-broker-login?session_code=abc&execution=e1&client_id=app&tab_id=t1&client_data=d1"
        ));

        for (String alias : List.of("idp-link-confirm", "idp-link-override", "idp-link-email")) {
            assertEquals(
                "http://localhost/realms/test/login-actions/first-broker-login?client_id=app&tab_id=t1&client_data=d1",
                resume(provider, alias, true),
                alias
            );
        }
    }

    @Test
    void idpLinkingPagesGetTheBrokerModelCreateResponseBuilds() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        org.keycloak.models.IdentityProviderModel idp = new org.keycloak.models.IdentityProviderModel();
        idp.setAlias("upstream");
        // Newer Keycloak refuses a brokered identity from a disabled IdP.
        idp.setEnabled(true);
        org.keycloak.broker.provider.BrokeredIdentityContext broker =
            new org.keycloak.broker.provider.BrokeredIdentityContext("id-1", idp);
        java.util.Map<String, Object> attributes = new java.util.HashMap<>(Map.of("identityProviderBrokerCtx", broker));
        setField(provider, "attributes", attributes);

        // Without a display name, Keycloak shows the capitalized alias.
        invoke(provider, "addPageModel", new Class<?>[] { LoginFormsPages.class }, LoginFormsPages.LOGIN_IDP_LINK_CONFIRM);
        assertEquals(broker, attributes.get("brokerContext"));
        assertEquals("Upstream", attributes.get("idpAlias"));
        assertEquals("Upstream", attributes.get("idpDisplayName"));

        idp.setDisplayName("Upstream IdP");
        invoke(provider, "addPageModel", new Class<?>[] { LoginFormsPages.class }, LoginFormsPages.LOGIN_IDP_LINK_EMAIL);
        assertEquals("Upstream IdP", attributes.get("idpDisplayName"));

        // No brokered identity: nothing to add, and no failure.
        java.util.Map<String, Object> none = new java.util.HashMap<>();
        setField(provider, "attributes", none);
        invoke(provider, "addPageModel", new Class<?>[] { LoginFormsPages.class }, LoginFormsPages.LOGIN_IDP_LINK_CONFIRM_OVERRIDE);
        assertTrue(none.isEmpty());
    }

    @Test
    void recoveryCodeSetupStoresTheCodesItShowsInTheAuthSession() throws Exception {
        // Keycloak's required action accepts only the codes its createResponse
        // stored in the auth session; the JSON path must store the same
        // ones it puts in the payload.
        JsonLoginFormsProvider provider = newProvider();
        java.util.Map<String, String> notes = new java.util.HashMap<>();
        org.keycloak.sessions.AuthenticationSessionModel authSession = mock(org.keycloak.sessions.AuthenticationSessionModel.class);
        org.mockito.Mockito.doAnswer(call -> notes.put(call.getArgument(0), call.getArgument(1)))
            .when(authSession).setAuthNote(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
        java.util.Map<String, Object> attributes = new java.util.HashMap<>();
        setField(provider, "attributes", attributes);
        setField(provider, "authenticationSession", authSession);

        invoke(provider, "addPageModel", new Class<?>[] { LoginFormsPages.class }, LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG);

        org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodesBean shown =
            (org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodesBean) attributes.get("recoveryAuthnCodesConfigBean");
        assertEquals(shown.getGeneratedRecoveryAuthnCodesAsString(),
            notes.get(org.keycloak.authentication.authenticators.browser.RecoveryAuthnCodesFormAuthenticator.GENERATED_RECOVERY_AUTHN_CODES_NOTE));
        assertEquals(Long.toString(shown.getGeneratedAt()),
            notes.get(org.keycloak.authentication.authenticators.browser.RecoveryAuthnCodesFormAuthenticator.GENERATED_AT_NOTE));
    }

    @Test
    void deviceCodeEntryResumesAtTheRealmsDeviceEndpoint() throws Exception {
        // The page has no form action; GET /device renders it again.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        org.keycloak.forms.login.freemarker.model.UrlBean url = mock(org.keycloak.forms.login.freemarker.model.UrlBean.class);
        when(url.getOauth2DeviceVerificationAction()).thenReturn("http://localhost/realms/test/device");
        setField(provider, "attributes", new java.util.HashMap<>(Map.of("url", url)));

        String marked = resume(provider, "device-verify-user-code", true);

        assertEquals("http://localhost/realms/test/device", marked);
        // Another origin is never a resume target.
        when(url.getOauth2DeviceVerificationAction()).thenReturn("http://evil.example/realms/test/device");
        assertNull(resume(provider, "device-verify-user-code", true));
    }

    @Test
    void theResumeUrlNeverFallsBackToTheRequestUri() throws Exception {
        // No form action: the request URI could be a one-time action-token
        // link, so there must be no resume URL at all.
        JsonLoginFormsProvider provider = newProvider();

        String marked = resume(provider, "login", true);

        assertNull(marked);
    }

    @Test
    void theResumeUrlResumesRegistrationWithoutItsPostOnlyParameters() throws Exception {
        // A GET of the registration action with session_code and execution
        // runs the step's action in Keycloak 26.6 to 26.8; without them it
        // re-renders the page.
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create(
            "http://localhost/realms/test/login-actions/registration?session_code=abc&execution=e1&client_id=app&tab_id=t1&client_data=cd"
        ));

        String marked = resume(provider, "register", true);

        assertEquals(
            "http://localhost/realms/test/login-actions/registration?client_id=app&tab_id=t1&client_data=cd",
            marked
        );
    }

    @Test
    void everyLoginActionsResumeDropsTheParametersThatSubmitTheStep() throws Exception {
        for (String endpoint : List.of("authenticate", "reset-credentials", "registration", "first-broker-login")) {
            JsonLoginFormsProvider provider = newProvider();
            setField(provider, "actionUri", URI.create(
                "http://localhost/realms/test/login-actions/" + endpoint + "?session_code=abc&execution=e1&client_id=app&tab_id=t1"
            ));
            assertEquals(
                "http://localhost/realms/test/login-actions/" + endpoint + "?client_id=app&tab_id=t1",
                resume(provider, "login", true),
                endpoint
            );
        }
    }

    @Test
    void requiredActionResumeAndBrowserUrlDropTheParametersThatSubmitTheAction() throws Exception {
        // A GET of required-action with execution runs the action's
        // processAction with an empty form; without session_code and
        // execution Keycloak renders the current required action.
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create(
            "http://localhost/realms/test/login-actions/required-action?session_code=abc&execution=CONFIGURE_TOTP&client_id=app&tab_id=t1&client_data=cd"
        ));
        String expected = "http://localhost/realms/test/login-actions/required-action?client_id=app&tab_id=t1&client_data=cd";

        assertEquals(expected, resume(provider, "otp", true));
        assertEquals(expected, invoke(provider, "reRenderUrl", new Class<?>[0]));
    }

    @Test
    void theResumeUrlNeverResumesToThePostOnlyConsentAction() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create("http://localhost/realms/test/login-actions/consent"));

        String marked = resume(provider, "oauth-grant", true);

        assertNull(marked);
    }

    @Test
    void relativeLinkTargetsAreResolvedAgainstTheRequestBaseUri() throws Exception {
        // UrlBean builds the page-expired restart URL relative to the server.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        org.keycloak.forms.login.freemarker.model.UrlBean url = mock(org.keycloak.forms.login.freemarker.model.UrlBean.class);
        when(url.getLoginRestartFlowUrl()).thenReturn("/realms/test/login-actions/restart?client_id=app&tab_id=t1");
        when(url.getLoginAction()).thenReturn("not a uri");
        setField(provider, "attributes", new java.util.HashMap<>(Map.of("url", url)));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_PAGE_EXPIRED, "expired", true);

        String restart = "http://localhost:3000/realms/test/login-actions/restart?client_id=app&tab_id=t1";
        assertEquals(restart, entity.get("restartPath"));
        // The continue target is not a URI at all, so it is dropped.
        assertEquals(List.of(Map.of("type", "restart", "url", restart, "label", "pageExpiredMsg1")), entity.get("links"));
    }

    @Test
    void theLocaleBlockCarriesAbsoluteSwitchUrlsOnAPageAGetReRenders() throws Exception {
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE,
            JsonLocaleBlockTest.localeBean("de", "/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD", "en", "de"))));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        Map<?, ?> locale = (Map<?, ?>) entity.get("locale");
        assertEquals("de", locale.get("current"));
        assertEquals(List.of(
            Map.of("languageTag", "de", "label", "Deutsch",
                "url", "http://localhost:3000/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD&kc_locale=de"),
            Map.of("languageTag", "en", "label", "English",
                "url", "http://localhost:3000/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD&kc_locale=en")
        ), JsonLocaleBlockTest.withSortedQueries(locale.get("supported")));
    }

    @Test
    void theLocaleBlockOfAResultPageHasNoSwitchUrls() throws Exception {
        // No GET re-renders a result page, so the language menu's links would show another step.
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE,
            JsonLocaleBlockTest.localeBean("de", "/realms/test/login-actions/authenticate?client_id=app&tab_id=t1", "en", "de"))));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.INFO, "info", true);

        Map<?, ?> locale = (Map<?, ?>) entity.get("locale");
        assertEquals("de", locale.get("current"));
        assertEquals(List.of(Map.of("languageTag", "de", "label", "Deutsch"), Map.of("languageTag", "en", "label", "English")),
            locale.get("supported"));
    }

    @Test
    void aRealmWithoutInternationalizationGetsNoLocaleBlock() throws Exception {
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "realm", realm("test-realm", true, false));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertFalse(entity.containsKey("locale"));
    }

    @Test
    void theUnavailablePageKeepsTheLocaleBlock() throws Exception {
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "actionUri", URI.create("http://localhost:3000/realms/test/login-actions/required-action?session_code=c&execution=custom"));
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE,
            JsonLocaleBlockTest.localeBean("de", "/realms/test/login-actions/required-action?execution=custom", "en", "de"))));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PROFILE, "update-profile", false);

        assertEquals("unavailable", entity.get("page"));
        assertEquals("de", ((Map<?, ?>) entity.get("locale")).get("current"));
        // The response body leaves out null values.
        Map<String, Object> body = new java.util.LinkedHashMap<>(entity);
        body.values().removeIf(java.util.Objects::isNull);
        assertEquals(List.of(), new TerminalStepSchema().validatePayload(body));
    }

    @Test
    void thePagesAfterAnEmailActionLinkHaveNoSwitchUrls() throws Exception {
        // Keycloak keeps the handled action token in the auth session's key note and
        // copies it into every language-menu link as key=.
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "realm", realm("test-realm", true, false));
        org.keycloak.sessions.AuthenticationSessionModel authSession = mock(org.keycloak.sessions.AuthenticationSessionModel.class);
        when(authSession.getAuthNote(JsonLocaleBlock.ACTION_TOKEN_NOTE)).thenReturn("eyJhbGciOi");
        setField(provider, "authenticationSession", authSession);
        // A link without key= proves the note alone decides.
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE,
            JsonLocaleBlockTest.localeBean("de", "/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD", "en", "de"))));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertEquals(List.of(Map.of("languageTag", "de", "label", "Deutsch"), Map.of("languageTag", "en", "label", "English")),
            ((Map<?, ?>) entity.get("locale")).get("supported"));
    }

    @Test
    void theActionTokenRequestHasNoSwitchUrls() throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        when(uriInfo.getRequestUri()).thenReturn(URI.create("http://localhost:3000/realms/test/login-actions/action-token?key=eyJ&client_id=app"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE,
            JsonLocaleBlockTest.localeBean("de", "/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD", "en", "de"))));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertEquals(List.of(Map.of("languageTag", "de", "label", "Deutsch"), Map.of("languageTag", "en", "label", "English")),
            ((Map<?, ?>) entity.get("locale")).get("supported"));
    }

    @Test
    void aLocaleModelThatFailsLeavesThePageWithoutTheBlock() throws Exception {
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        setField(provider, "realm", realm("test-realm", true, false));
        org.keycloak.theme.beans.LocaleBean broken = mock(org.keycloak.theme.beans.LocaleBean.class);
        when(broken.getCurrentLanguageTag()).thenReturn("de");
        when(broken.getSupported()).thenThrow(new IllegalStateException("broken theme"));
        setField(provider, "attributes", new java.util.HashMap<>(Map.of(JsonLocaleBlock.ATTRIBUTE, broken)));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertEquals("update-password", entity.get("page"));
        assertTrue(entity.containsKey("form"));
        assertEquals("spa", entity.get("handoff"));
        assertFalse(entity.containsKey("locale"));
    }

    private static JsonLoginFormsProvider providerAtBaseUri(String baseUri) {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(baseUri));
        return new JsonLoginFormsProvider(session);
    }

    @Test
    void relativeFormActionsAreResolvedAgainstTheRequestBaseUri() throws Exception {
        // Keycloak sets a relative action on the consent page; the contract
        // must still carry an absolute URL at the public origin.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "actionUri", URI.create("/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD"));
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);
        String marked = resume(provider, "update-password", true);

        // The form still posts with execution; the GET resume drops it.
        assertEquals("http://localhost:3000/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD", entity.get("actionUrl"));
        assertEquals("http://localhost:3000/realms/test/login-actions/required-action", marked);
    }

    @Test
    void emailedPasswordUpdateResumeUrlOnlyCarriesSessionRoutingParameters() throws Exception {
        JsonLoginFormsProvider provider = providerAtBaseUri("http://localhost:3000/");
        AuthenticationSessionModel authentication = mock(AuthenticationSessionModel.class);
        when(authentication.getAuthNote(JsonLocaleBlock.ACTION_TOKEN_NOTE)).thenReturn("email-token");
        setField(provider, "authenticationSession", authentication);
        setField(provider, "actionUri", URI.create("/realms/test/login-actions/required-action"
            + "?session_code=code&execution=UPDATE_PASSWORD&client_id=app&tab_id=tab&client_data=opaque"
            + "&key=email-token&token=other-token&auth_session_id=signed"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertEquals("http://localhost:3000/realms/test/login-actions/required-action?client_id=app&tab_id=tab&client_data=opaque",
            entity.get("resumeUrl"));
        when(authentication.getAuthNote(JsonLocaleBlock.ACTION_TOKEN_NOTE)).thenReturn(null);
        assertFalse(jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true).containsKey("resumeUrl"));
    }

    @Test
    void resumeUrlFollowsKeycloaksRelativePath() throws Exception {
        // Served under http-relative-path=/auth, realm actions live under
        // /auth/realms/; a /realms/ action on that origin is not Keycloak's.
        String auth = "http://localhost:3000/auth/realms/test/login-actions/authenticate?tab_id=t1";
        String bare = "http://localhost:3000/realms/test/login-actions/authenticate?tab_id=t1";
        assertEquals(auth, resumeHeader("http://localhost:3000/auth/", auth));
        assertNull(resumeHeader("http://localhost:3000/auth/", bare));
        assertEquals(bare, resumeHeader("http://localhost:3000/", bare));
        assertEquals(bare, resumeHeader("http://localhost:3000", bare));
        assertNull(resumeHeader("http://localhost:3000/", "http://localhost:3000/realmsx/test/login-actions/authenticate"));
    }

    private static String resumeHeader(String baseUri, String action) throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create(baseUri));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "actionUri", URI.create(action));
        return resume(provider, "login", true);
    }

    @Test
    void builderActionThatIsNotAUriIsDroppedInsteadOfFailingTheRender() throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "realm", keycloakHtmlFallback(realm("test-realm", true, false)));
        setField(provider, "client", client("consent-app"));
        UrlBean url = mock(UrlBean.class);
        when(url.getOauthAction()).thenReturn("/realms/test/login-actions/consent?tab_id=a b");
        provider.setAttribute("url", url);

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.OAUTH_GRANT, "oauth-grant", true);

        assertEquals("oauth-grant", entity.get("page"));
        assertNull(entity.get("actionUrl"));
    }

    @Test
    void neverResumesToAFormActionOutsideTheRealm() throws Exception {
        // The SAML POST page's target is the service provider's ACS. Should a
        // form action ever point off the Keycloak origin or outside /realms/,
        // it is not a re-renderable Keycloak step.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);

        for (String action : List.of(
            "https://sp.example.com/acs",
            "https://sp.example.com/realms/test/login-actions/authenticate",
            "http://localhost:3000/admin/master/console/"
        )) {
            setField(provider, "actionUri", URI.create(action));
            String marked = resume(provider, "saml-post-form", true);
            assertNull(marked, action);
        }

        setField(provider, "actionUri", URI.create("http://localhost:3000/realms/test/login-actions/authenticate?session_code=x&tab_id=t1"));
        String marked = resume(provider, "login", true);
        assertEquals("http://localhost:3000/realms/test/login-actions/authenticate?tab_id=t1", marked);
    }

    @Test
    void consentActionFromUrlBeanIsMadeAbsolute() throws Exception {
        // Keycloak sets no form action for the consent page; UrlBean then
        // builds a relative consent URL with the tab/client query parameters.
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        doReturn(context).when(session).getContext();
        when(context.getUri()).thenReturn(uriInfo);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("http://localhost:3000/"));
        JsonLoginFormsProvider provider = new JsonLoginFormsProvider(session);
        setField(provider, "realm", keycloakHtmlFallback(realm("test-realm", true, false)));
        setField(provider, "client", client("consent-app"));
        UrlBean url = mock(UrlBean.class);
        when(url.getOauthAction()).thenReturn("/realms/test/login-actions/consent?client_id=consent-app&tab_id=t1");
        provider.setAttribute("url", url);

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.OAUTH_GRANT, "oauth-grant", true);
        String marked = resume(provider, "oauth-grant", true);

        assertEquals(
            "http://localhost:3000/realms/test/login-actions/consent?client_id=consent-app&tab_id=t1",
            entity.get("actionUrl")
        );
        // Consent is POST-only and has no form action: never a resume target.
        assertNull(marked);
    }

    @Test
    void buildJsonResponseMarksUnsupportedPagesForBrowserHandoff() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create("http://localhost/realms/test/login-actions/required-action?execution=UPDATE_PROFILE"));
        setField(provider, "realm", keycloakHtmlFallback(realm("test-realm", true, false)));
        setField(provider, "client", client("reference-spa"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PROFILE, "update-profile", false);

        assertEquals("browser", entity.get("handoff"));
        // Without execution, so the GET renders the step instead of submitting it.
        assertEquals("http://localhost/realms/test/login-actions/required-action", entity.get("browserUrl"));
    }

    @Test
    void buildJsonResponseMarksRenderablePagesForSpaHandoff() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create("http://localhost/realms/test/login-actions/required-action?execution=UPDATE_PASSWORD"));
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PASSWORD, "update-password", true);

        assertEquals("spa", entity.get("handoff"));
        assertNull(entity.get("browserUrl"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) entity.get("form")).get("fields");
        assertEquals(List.of("password-new", "password-confirm", "logout-sessions"),
            fields.stream().map(field -> (String) field.get("name")).toList());
    }

    @Test
    void spaRenderableSetsMatchWhatTheBuildersCanComplete() {
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_UPDATE_PASSWORD));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.OAUTH_GRANT));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.SAML_POST_FORM));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_CONFIG_TOTP));
        // No builder, or a builder that omits fields Keycloak's template submits.
        // User-profile pages built from the realm's profile.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_UPDATE_PROFILE));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.UPDATE_EMAIL));
        // IdP review after a brokered first login.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.IDP_REVIEW_USER_PROFILE));
        // Recovery-code setup carries Keycloak's whole form.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG));
        assertTrue(JsonPageRouter.isSpaRenderableTemplate("login-recovery-authn-code-config.ftl"));
        // OTP reset and device-code entry.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_RESET_OTP));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE));
        // Result pages and verify-email carry typed links; result pages
        // are rendered from fetched JSON only, never resumed.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.INFO));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.ERROR));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_PAGE_EXPIRED));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_VERIFY_EMAIL));
        assertTrue(JsonPageRouter.isSpaRenderableTemplate("info.ftl"));
        assertFalse(JsonPageRouter.isResumable("info"));
        assertFalse(JsonPageRouter.isResumable("error"));
        assertFalse(JsonPageRouter.isResumable("expired"));
        // The out-of-band code page's URL carries the authorization code.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.CODE));
        assertFalse(JsonPageRouter.isResumable("code"));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.FRONTCHANNEL_LOGOUT));
        assertFalse(JsonPageRouter.isResumable("frontchannel-logout"));
        assertTrue(JsonPageRouter.isResumable("verify-email"));
        assertTrue(JsonPageRouter.isResumable("login"));
        // IdP linking during a first broker login: steps, so resumed.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM_OVERRIDE));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_IDP_LINK_EMAIL));
        assertTrue(JsonPageRouter.isResumable("idp-link-confirm"));
        assertTrue(JsonPageRouter.isResumable("idp-link-override"));
        assertTrue(JsonPageRouter.isResumable("idp-link-email"));
        // X.509 confirmation: a step, so resumed like the login page.
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.X509_CONFIRM));
        assertTrue(JsonPageRouter.isResumable("x509-confirm"));
        // WebAuthn carries its options and Keycloak's exact fields.
        assertTrue(JsonPageRouter.isSpaRenderableTemplate("webauthn-register.ftl"));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.LOGIN_WEBAUTHN));
        assertTrue(JsonPageRouter.isSpaRenderable(LoginFormsPages.ERROR_WEBAUTHN));
        // Keycloak has no such template; passwordless registration
        // renders webauthn-register.ftl.
        assertFalse(JsonPageRouter.isSpaRenderableTemplate("webauthn-register-passwordless.ftl"));
        // Keycloak names it login-recovery-authn-code-config.ftl.
        assertFalse(JsonPageRouter.isSpaRenderableTemplate("login-recovery-authn-codes-config.ftl"));
        assertFalse(JsonPageRouter.isSpaRenderableTemplate("some-custom-form.ftl"));
    }

    @Test
    void wantsJsonRequiresExplicitJsonAcceptType() throws Exception {
        JsonLoginFormsProvider provider = newProviderWithAcceptHeaders("text/html, */*");

        assertFalse((Boolean) invoke(provider, "wantsJson", new Class<?>[0]));
    }

    @Test
    void wantsJsonAcceptsExplicitApplicationJson() throws Exception {
        JsonLoginFormsProvider provider = newProviderWithAcceptHeaders("application/json");

        assertTrue((Boolean) invoke(provider, "wantsJson", new Class<?>[0]));
    }

    @Test
    void wantsJsonAcceptsExplicitStructuredJsonSubtype() throws Exception {
        JsonLoginFormsProvider provider = newProviderWithAcceptHeaders("application/problem+json");

        assertTrue((Boolean) invoke(provider, "wantsJson", new Class<?>[0]));
    }

    @Test
    void wantsJsonTreatsQZeroAsNotAcceptableLikeTheResponseFilter() throws Exception {
        // JAX-RS's getAcceptableMediaTypes ignored q=0; the provider and the filter now share Translations.wantsJson.
        assertFalse((Boolean) invoke(newProviderWithAcceptHeaders("text/html;q=0.9, application/json;q=0"), "wantsJson", new Class<?>[0]));
        assertTrue((Boolean) invoke(newProviderWithAcceptHeaders("text/html;q=0.9, application/json;q=0.1"), "wantsJson", new Class<?>[0]));
        assertFalse((Boolean) invoke(newProviderWithAcceptHeaders(null), "wantsJson", new Class<?>[0]));
    }

    @Test
    void buildJsonResponseUsesRecoveryCodeInputFieldName() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "execution", "exec-1");
        setField(provider, "accessCode", "code-1");
        setField(provider, "actionUri", URI.create("http://localhost/action"));
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));
        provider.setAttribute("recovery", recoveryBean(7));

        @SuppressWarnings("unchecked")
        Response response = (Response) invoke(
            provider,
            "buildJsonResponse",
            new Class<?>[] { LoginFormsPages.class, String.class, String.class, boolean.class, java.util.Properties.class },
            LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_INPUT,
            "recovery-codes",
            null,
            true,
            new java.util.Properties()
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> entity = (Map<String, Object>) response.getEntity();
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) entity.get("form");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");

        assertEquals("recovery-codes", entity.get("page"));
        assertEquals("http://localhost/action", entity.get("actionUrl"));
        assertEquals(7, entity.get("remainingCodeCount"));
        // The test theme has no messages: Keycloak gives the key back.
        assertEquals("doLogIn", form.get("submitLabel"));
        assertEquals("auth-recovery-code-prompt", fields.get(0).get("label"));
        assertEquals("recoveryCodeInput", fields.get(0).get("name"));
        assertEquals("one-time-code", fields.get(0).get("autocomplete"));
    }

    @Test
    void buildJsonResponseSerializesAuthenticatorSelectionOptions() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "execution", "exec-2");
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));
        provider.setAttribute("auth", authContext("flowuser"));

        @SuppressWarnings("unchecked")
        Response response = (Response) invoke(
            provider,
            "buildJsonResponse",
            new Class<?>[] { LoginFormsPages.class, String.class, String.class, boolean.class, java.util.Properties.class },
            LoginFormsPages.LOGIN_SELECT_AUTHENTICATOR,
            "select-authenticator",
            null,
            true,
            new java.util.Properties()
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> entity = (Map<String, Object>) response.getEntity();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> options = (List<Map<String, Object>>) entity.get("options");

        assertEquals("select-authenticator", entity.get("page"));
        assertEquals("flowuser", entity.get("attemptedUsername"));
        assertFalse((Boolean) entity.get("showTryAnotherWayLink"));
        assertEquals(2, options.size());
        assertEquals("otp-display-name", options.get(0).get("displayName"));
        assertEquals("auth-recovery-authn-code-form-display-name", options.get(1).get("displayName"));
    }

    @Test
    void buildJsonResponseRedactsSensitiveRegistrationFormData() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "realm", keycloakHtmlFallback(realm("test-realm", true, false)));
        setField(provider, "client", client("reference-spa"));

        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("firstName", "Flow");
        formData.add("email", "flow@example.com");
        formData.add("password", "secret");
        formData.add("credentialId", "do-not-leak");
        setField(provider, "formData", formData);

        @SuppressWarnings("unchecked")
        Response response = (Response) invoke(
            provider,
            "buildJsonResponse",
            new Class<?>[] { LoginFormsPages.class, String.class, String.class, boolean.class, java.util.Properties.class },
            LoginFormsPages.REGISTER,
            "register",
            null,
            true,
            new java.util.Properties()
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> entity = (Map<String, Object>) response.getEntity();
        @SuppressWarnings("unchecked")
        Map<String, Object> sanitized = (Map<String, Object>) entity.get("formData");

        assertEquals("Flow", sanitized.get("firstName"));
        assertEquals("flow@example.com", sanitized.get("email"));
        assertFalse(sanitized.containsKey("password"));
        assertFalse(sanitized.containsKey("credentialId"));
    }

    @Test
    void buildJsonResponseOmitsBlankFieldValues() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));

        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("username", "   ");
        setField(provider, "formData", formData);

        @SuppressWarnings("unchecked")
        Response response = (Response) invoke(
            provider,
            "buildJsonResponse",
            new Class<?>[] { LoginFormsPages.class, String.class, String.class, boolean.class, java.util.Properties.class },
            LoginFormsPages.LOGIN,
            "login",
            null,
            true,
            new java.util.Properties()
        );
        @SuppressWarnings("unchecked")
        Map<String, Object> entity = (Map<String, Object>) response.getEntity();
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) entity.get("form");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");

        assertEquals("username", fields.get(0).get("name"));
        assertNull(fields.get(0).get("value"));
        assertNull(fields.get(1).get("value"));
    }

    @Test
    void everyPagePayloadCarriesTheContractVersion() throws Exception {
        // contractVersion is part of the envelope, so it is on every page,
        // whether the SPA can render it or not.
        for (LoginFormsPages page : LoginFormsPages.values()) {
            String alias = JsonPageAliases.pageAlias(page);
            for (boolean spaRenderable : new boolean[] { true, false }) {
                JsonLoginFormsProvider provider = newProvider();
                setField(provider, "realm", realm("test-realm", true, false));
                setField(provider, "client", client("reference-spa"));

                Map<String, Object> entity = jsonEntity(provider, page, alias, spaRenderable);

                assertEquals("json-login-v1", entity.get("contractVersion"), page + " spaRenderable=" + spaRenderable);
            }
        }
    }

    @Test
    void templateAliasMapsRecoveryCodeTemplate() throws Exception {
        assertEquals(
            "recovery-codes",
            JsonPageAliases.templateAlias("login-recovery-authn-code-input.ftl")
        );
    }

    @Test
    void pageAliasMapsRecoveryCodeConfigPageConsistently() {
        assertEquals(
            "recovery-codes-config",
            JsonPageAliases.pageAlias(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG)
        );
    }

    /**
     * The resume URL the browser hand-off would use for a page: null for a page that is not resumable.
     * For the URL-shape cases only; it copies the hand-off's guard, which is pinned through the real
     * hand-off in resultPagesAndPagesTheSpaCannotCompleteAreNotHandedOff.
     */
    private static String resume(JsonLoginFormsProvider provider, String alias, boolean spaRenderable) throws Exception {
        if (!spaRenderable || !JsonPageRouter.isResumable(alias)) {
            return null;
        }
        return (String) invoke(provider, "resumeUrl", new Class<?>[] { String.class }, alias);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> jsonEntity(
        JsonLoginFormsProvider provider,
        LoginFormsPages page,
        String alias,
        boolean spaRenderable
    ) throws Exception {
        Response response = (Response) invoke(
            provider,
            "buildJsonResponse",
            new Class<?>[] { LoginFormsPages.class, String.class, String.class, boolean.class, java.util.Properties.class },
            page,
            alias,
            null,
            spaRenderable,
            new java.util.Properties()
        );
        return (Map<String, Object>) response.getEntity();
    }

    /**
     * Stubs a protected FreeMarkerLoginFormsProvider method on a spy, so a
     * test can run the provider's own render path without FreeMarker.
     */
    private static void stubFreeMarker(JsonLoginFormsProvider spy, String name, Object result, Class<?>... types)
        throws Exception {
        Method method = org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider.class.getDeclaredMethod(name, types);
        method.setAccessible(true);
        // Matchers must be registered after when(spy), right before the call.
        Object stubbing = result == null ? org.mockito.Mockito.doNothing().when(spy) : doReturn(result).when(spy);
        Object[] matchers = new Object[types.length];
        for (int i = 0; i < types.length; i++) {
            matchers[i] = types[i] == boolean.class ? org.mockito.ArgumentMatchers.anyBoolean() : org.mockito.ArgumentMatchers.any();
        }
        method.invoke(stubbing, matchers);
    }

    private static JsonLoginFormsProvider newProvider() {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();
        return new JsonLoginFormsProvider(session);
    }

    private static JsonLoginFormsProvider newProviderWithThemeFlag(String unstyledJsonValue) throws Exception {
        return newProviderWithThemeProperty("unstyledJson", unstyledJsonValue);
    }

    private static JsonLoginFormsProvider newProviderWithThemeProperty(String name, String value) throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();

        java.util.Properties properties = new java.util.Properties();
        if (value != null) {
            properties.setProperty(name, value);
        }
        Theme theme = mock(Theme.class);
        when(theme.getProperties()).thenReturn(properties);
        ThemeManager themeManager = mock(ThemeManager.class);
        doReturn(themeManager).when(session).theme();
        when(themeManager.getTheme(Theme.Type.LOGIN)).thenReturn(theme);

        return new JsonLoginFormsProvider(session);
    }

    private static JsonLoginFormsProvider newProviderWithAcceptHeaders(String accept) {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        HttpHeaders headers = mock(HttpHeaders.class);
        doReturn(context).when(session).getContext();
        when(context.getRequestHeaders()).thenReturn(headers);
        when(headers.getHeaderString("Accept")).thenReturn(accept);
        return new JsonLoginFormsProvider(session);
    }

    /** A realm that falls back to Keycloak's HTML for pages the contract cannot complete. */
    private static RealmModel keycloakHtmlFallback(RealmModel realm) {
        when(realm.getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE)).thenReturn("keycloak-html");
        return realm;
    }

    @Test
    void failingClosedTurnsAPageWithNoContractFormIntoTheUnavailableError() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create("http://localhost/realms/test/login-actions/required-action?session_code=c&execution=custom"));
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_UPDATE_PROFILE, "update-profile", false);

        assertEquals("unavailable", entity.get("page"));
        assertEquals("unsupported_page", entity.get("error"));
        assertEquals("update-profile", entity.get("pageAlias"));
        assertEquals("spa", entity.get("handoff"));
        assertNull(entity.get("browserUrl"));
        assertFalse(entity.containsKey("form"));
    }

    @Test
    void failingClosedReportsAContractPageThatCannotBeCompletedAsIncomplete() throws Exception {
        // Logout confirmation without its session code downgrades to "browser".
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "realm", realm("test-realm", true, false));
        setField(provider, "client", client("reference-spa"));

        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGOUT_CONFIRM, "logout-confirm", true);

        assertEquals("unavailable", entity.get("page"));
        assertEquals("incomplete_page", entity.get("error"));
        assertEquals("logout-confirm", entity.get("pageAlias"));
    }

    @Test
    void failingClosedHandsABrowserNavigationToTheSpa() throws Exception {
        JsonLoginFormsProvider provider = newProvider();
        setField(provider, "actionUri", URI.create("http://localhost/realms/test/login-actions/required-action?session_code=c&execution=custom"));
        setField(provider, "realm", realm("test-realm", true, false));
        assertTrue((Boolean) invoke(provider, "failsClosed", new Class<?>[0]));
        assertEquals("http://localhost/realms/test/login-actions/required-action", resume(provider, "custom-form", true));

        setField(provider, "realm", keycloakHtmlFallback(realm("test-realm", true, false)));
        assertFalse((Boolean) invoke(provider, "failsClosed", new Class<?>[0]));
    }

    @Test
    void theRenderFailedBodyIsAContractPayload() {
        Map<String, Object> body = JsonLoginFormsProvider.renderFailedPayload();
        assertEquals("unavailable", body.get("page"));
        assertEquals("render_failed", body.get("error"));
        for (String key : List.of("contractVersion", "messages", "fieldErrors", "detachedAuthSession", "handoff")) {
            assertTrue(body.containsKey(key), key);
        }
        assertEquals(List.of(Map.of("type", "error", "text", "Failed to render login form JSON.")), body.get("messages"));
    }

    private static RealmModel realm(String name, boolean loginWithEmailAllowed, boolean registrationEmailAsUsername) {
        RealmModel realm = mock(RealmModel.class);
        when(realm.getName()).thenReturn(name);
        when(realm.isLoginWithEmailAllowed()).thenReturn(loginWithEmailAllowed);
        when(realm.isRegistrationEmailAsUsername()).thenReturn(registrationEmailAsUsername);
        when(realm.isRegistrationAllowed()).thenReturn(true);
        when(realm.isRememberMe()).thenReturn(false);
        when(realm.isResetPasswordAllowed()).thenReturn(true);
        when(realm.isVerifyEmail()).thenReturn(false);
        return realm;
    }

    private static ClientModel client(String clientId) {
        ClientModel client = mock(ClientModel.class);
        when(client.getClientId()).thenReturn(clientId);
        return client;
    }

    private static RecoveryAuthnCodeInputLoginBean recoveryBean(int remainingCodes) {
        RecoveryAuthnCodeInputLoginBean bean = mock(RecoveryAuthnCodeInputLoginBean.class);
        when(bean.getCodeNumber()).thenReturn(remainingCodes);
        return bean;
    }

    private static AuthenticationContextBean authContext(String attemptedUsername) throws Exception {
        AuthenticationContextBean context = mock(AuthenticationContextBean.class);
        when(context.showTryAnotherWayLink()).thenReturn(false);
        when(context.showUsername()).thenReturn(true);
        when(context.showResetCredentials()).thenReturn(false);
        when(context.getAttemptedUsername()).thenReturn(attemptedUsername);
        // Built before stubbing: on newer Keycloak, building an option calls
        // the session's mocks, which Mockito refuses mid-stubbing.
        List<AuthenticationSelectionOption> selections = List.of(
            selection("exec-otp", "otp-display-name", "otp-help-text", "kcAuthenticatorOTPClass"),
            selection(
                "exec-recovery",
                "auth-recovery-authn-code-form-display-name",
                "auth-recovery-authn-code-form-help-text",
                "kcAuthenticatorDefaultClass"
            )
        );
        when(context.getAuthenticationSelections()).thenReturn(selections);
        return context;
    }

    private static AuthenticationSelectionOption selection(
        String executionId,
        String displayName,
        String helpText,
        String iconCssClass
    ) throws Exception {
        KeycloakSession session = sessionProxy();
        AuthenticationExecutionModel execution = new AuthenticationExecutionModel();
        execution.setId(executionId);
        execution.setAuthenticator(executionId);

        AuthenticationSelectionOption option = new AuthenticationSelectionOption(session, execution);
        setField(
            option,
            "credentialTypeMetadata",
            CredentialTypeMetadata.builder()
                .type(executionId)
                .displayName(displayName)
                .helpText(helpText)
                .iconCssClass(iconCssClass)
                .removeable(true)
                .category(Category.TWO_FACTOR)
                .build(session)
        );
        return option;
    }

    private static KeycloakSession sessionProxy() {
        KeycloakContext context = mock(KeycloakContext.class);
        return (KeycloakSession) Proxy.newProxyInstance(
            JsonLoginFormsProviderTest.class.getClassLoader(),
            new Class<?>[] { KeycloakSession.class },
            (proxy, method, args) -> switch (method.getName()) {
                case "getContext" -> context;
                case "getProvider" -> mock(Authenticator.class);
                case "close" -> null;
                default -> defaultValue(method.getReturnType());
            }
        );
    }

    private static Object defaultValue(Class<?> returnType) {
        if (!returnType.isPrimitive()) {
            return null;
        }
        if (returnType == boolean.class) {
            return false;
        }
        if (returnType == int.class) {
            return 0;
        }
        if (returnType == long.class) {
            return 0L;
        }
        if (returnType == double.class) {
            return 0d;
        }
        if (returnType == float.class) {
            return 0f;
        }
        if (returnType == short.class) {
            return (short) 0;
        }
        if (returnType == byte.class) {
            return (byte) 0;
        }
        if (returnType == char.class) {
            return (char) 0;
        }
        return null;
    }

    private static void setField(Object target, String fieldName, Object value) throws Exception {
        Field field = findField(target.getClass(), fieldName);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static Field findField(Class<?> type, String fieldName) throws Exception {
        Class<?> current = type;
        while (current != null) {
            try {
                return current.getDeclaredField(fieldName);
            } catch (NoSuchFieldException ignored) {
                current = current.getSuperclass();
            }
        }
        throw new NoSuchFieldException(fieldName);
    }

    private static Object invoke(Object target, String methodName, Class<?>[] parameterTypes, Object... args)
        throws Exception {
        Method method = target.getClass().getDeclaredMethod(methodName, parameterTypes);
        method.setAccessible(true);
        Object result = method.invoke(target, args);
        // Every payload a test builds must carry the contract version.
        if ("buildJsonResponse".equals(methodName) && ((Response) result).getEntity() instanceof Map<?, ?> entity) {
            assertContractVersion(entity);
        }
        return result;
    }

    private static void assertContractVersion(Map<?, ?> entity) {
        assertEquals("json-login-v1", entity.get("contractVersion"));
    }

    private static Object invokeStatic(Class<?> type, String methodName, Class<?>[] parameterTypes, Object... args)
        throws Exception {
        Method method = type.getDeclaredMethod(methodName, parameterTypes);
        method.setAccessible(true);
        return method.invoke(null, args);
    }

    // ---- the browser hand-off

    private static final String BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    /** A provider whose session looks like a browser GET on https://kc.example, with a realm that sets the SPA URL. */
    private static JsonLoginFormsProvider handoffProvider(String method, String accept, org.keycloak.http.HttpResponse httpResponse)
        throws Exception {
        return handoffProvider(method, accept, httpResponse, "https://kc.example/realms/test/login-actions/authenticate?client_id=app");
    }

    private static JsonLoginFormsProvider handoffProvider(String method, String accept, org.keycloak.http.HttpResponse httpResponse,
        String requestUri) throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();
        org.keycloak.http.HttpRequest request = mock(org.keycloak.http.HttpRequest.class);
        when(request.getHttpMethod()).thenReturn(method);
        when(context.getHttpRequest()).thenReturn(request);
        HttpHeaders headers = mock(HttpHeaders.class);
        when(headers.getHeaderString(HttpHeaders.ACCEPT)).thenReturn(accept);
        when(context.getRequestHeaders()).thenReturn(headers);
        when(context.getHttpResponse()).thenReturn(httpResponse);
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("https://kc.example/"));
        when(uriInfo.getRequestUri()).thenReturn(URI.create(requestUri));
        when(context.getUri()).thenReturn(uriInfo);
        when(context.getUri(org.keycloak.urls.UrlType.FRONTEND)).thenReturn(uriInfo);

        JsonLoginFormsProvider provider = spy(new JsonLoginFormsProvider(session));
        RealmModel realm = realm("test", true, false);
        when(realm.getAttribute("unstyled.loginUiUrl")).thenReturn("/login");
        setField(provider, "realm", realm);
        setField(provider, "actionUri", URI.create(
            "https://kc.example/realms/test/login-actions/authenticate?session_code=abc&execution=e1&client_id=app&tab_id=t1"));
        return provider;
    }

    private static Response handoff(JsonLoginFormsProvider provider, Response html, String alias, boolean renderable)
        throws Exception {
        // The JSON path's own decision is its own tests' business here: this pins the rest.
        org.mockito.Mockito.doReturn(true).when(provider).jsonPathServesSpa(any(), any(), any(), anyBoolean());
        return (Response) invoke(provider, "browserHandoff",
            new Class<?>[] { Response.class, String.class, boolean.class, LoginFormsPages.class, String.class },
            html, alias, renderable, null, null);
    }

    @Test
    void aBrowserGetOfAResumablePageIsHandedToTheSpaWithOneNoStoreLine() throws Exception {
        org.keycloak.http.HttpResponse httpResponse = mock(org.keycloak.http.HttpResponse.class);
        JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, httpResponse);

        Response redirect = handoff(provider, Response.ok("<html/>").build(), "login", true);

        assertEquals(303, redirect.getStatus());
        assertEquals("/login?flow=%2Frealms%2Ftest%2Flogin-actions%2Fauthenticate%3Fclient_id%3Dapp%26tab_id%3Dt1",
            redirect.getHeaderString("Location"));
        assertEquals("no-referrer", redirect.getHeaderString("Referrer-Policy"));
        assertNull(redirect.getHeaders().getFirst("Cache-Control"));
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
        assertTrue(redirect.getHeaders().keySet().stream().noneMatch(name -> name.toLowerCase().startsWith("x-unstyled-")));
    }

    @Test
    void withNoSessionResponseTheRedirectCarriesTheNoStoreLine() throws Exception {
        JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, null);
        Response redirect = handoff(provider, Response.ok("<html/>").build(), "login", true);
        assertEquals(Translations.NO_STORE, redirect.getHeaders().getFirst("Cache-Control"));
        assertEquals(1, redirect.getHeaders().get("Cache-Control").size());
    }

    @Test
    void everyPageTheSpaCanResumeIsHandedOffAndNoResultPageIs() throws Exception {
        for (String alias : List.of("login", "otp", "register", "reset-password", "update-password", "consent-other")) {
            JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, mock(org.keycloak.http.HttpResponse.class));
            assertEquals(303, handoff(provider, Response.ok("<html/>").build(), alias, true).getStatus(), alias);
        }
        for (String alias : List.of("info", "error", "expired", "code", "frontchannel-logout")) {
            JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, mock(org.keycloak.http.HttpResponse.class));
            assertNull(handoff(provider, Response.ok("<html/>").build(), alias, true), alias);
        }
    }

    @Test
    void aPageTheSpaCannotCompleteOrWithNoResumeUrlIsNotHandedOff() throws Exception {
        JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, mock(org.keycloak.http.HttpResponse.class));
        // A realm that falls back to Keycloak's HTML does not hand a page the SPA cannot render to it.
        RealmModel html = keycloakHtmlFallback(realm("test", true, false));
        when(html.getAttribute("unstyled.loginUiUrl")).thenReturn("/login");
        setField(provider, "realm", html);
        assertNull(handoff(provider, Response.ok("<html/>").build(), "update-profile", false));
        // The consent action is POST-only, so it is never a resume URL.
        setField(provider, "actionUri", URI.create("https://kc.example/realms/test/login-actions/consent?session_code=c"));
        assertNull(handoff(provider, Response.ok("<html/>").build(), "consent", true));
        setField(provider, "actionUri", null);
        assertNull(handoff(provider, Response.ok("<html/>").build(), "login", true));
    }

    @Test
    void onlyABrowserGetOf200IsHandedOff() throws Exception {
        for (String[] request : new String[][] {{"POST", BROWSER}, {"HEAD", BROWSER}, {"GET", "application/json"},
            {"GET", "text/html, application/json"}, {"GET", "*/*"}, {"GET", null}}) {
            JsonLoginFormsProvider provider = handoffProvider(request[0], request[1], mock(org.keycloak.http.HttpResponse.class));
            assertNull(handoff(provider, Response.ok("<html/>").build(), "login", true), String.join(" ", String.valueOf(request[0]), String.valueOf(request[1])));
        }
        for (int status : new int[] {400, 401, 404, 500}) {
            JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, mock(org.keycloak.http.HttpResponse.class));
            assertNull(handoff(provider, Response.status(status).entity("<html/>").build(), "login", true), String.valueOf(status));
        }
    }

    @Test
    void aFailureLeavesKeycloaksPageAndItsCacheControlAlone() throws Exception {
        org.keycloak.http.HttpResponse httpResponse = mock(org.keycloak.http.HttpResponse.class);
        JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, httpResponse);
        RealmModel broken = realm("test", true, false);
        when(broken.getAttribute("unstyled.loginUiUrl")).thenThrow(new IllegalStateException("key=SECRET"));
        setField(provider, "realm", broken);

        assertNull(handoff(provider, Response.ok("<html/>").build(), "login", true));
        org.mockito.Mockito.verifyNoInteractions(httpResponse);
    }

    private static KeycloakSession sessionOf(JsonLoginFormsProvider provider) throws Exception {
        java.lang.reflect.Field field = org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider.class.getDeclaredField("session");
        field.setAccessible(true);
        return (KeycloakSession) field.get(provider);
    }

    private static final String LOGOUT = "https://kc.example/realms/test/protocol/openid-connect/logout";

    /** The logout confirmation has no form action: its resume URL is the logout request. */
    private static JsonLoginFormsProvider logoutProvider(String requestUri, org.keycloak.http.HttpResponse httpResponse) throws Exception {
        JsonLoginFormsProvider provider = handoffProvider("GET", BROWSER, httpResponse, requestUri);
        setField(provider, "actionUri", null);
        return provider;
    }

    @Test
    void aBrowserGetOfTheLogoutEndpointIsHandedToTheSpaWithOneNoStoreLine() throws Exception {
        org.keycloak.http.HttpResponse httpResponse = mock(org.keycloak.http.HttpResponse.class);
        JsonLoginFormsProvider provider = logoutProvider(LOGOUT + "?client_id=app&state=s%201", httpResponse);

        Response redirect = handoff(provider, Response.ok("<html/>").build(), "logout-confirm", true);

        assertEquals(303, redirect.getStatus());
        assertEquals("/login?flow=%2Frealms%2Ftest%2Fprotocol%2Fopenid-connect%2Flogout%3Fclient_id%3Dapp%26state%3Ds%25201",
            redirect.getHeaderString("Location"));
        assertNull(redirect.getHeaders().getFirst("Cache-Control"));
        verify(httpResponse).setHeader("Cache-Control", Translations.NO_STORE);
        // The mark the response filter reads to leave one no-store line on this @NoCache endpoint.
        verify(sessionOf(provider)).setAttribute(BrowserHandoff.SESSION_ATTRIBUTE, Boolean.TRUE);
        assertNoUnstyledHeader(redirect);
    }

    @Test
    void theLogoutHandoffWithNoSessionResponseCarriesOneNoStoreLine() throws Exception {
        Response redirect = handoff(logoutProvider(LOGOUT + "?client_id=app", null), Response.ok("<html/>").build(), "logout-confirm", true);
        assertEquals(1, redirect.getHeaders().get("Cache-Control").size());
        assertEquals(Translations.NO_STORE, redirect.getHeaders().getFirst("Cache-Control"));
        assertNoUnstyledHeader(redirect);
    }

    @Test
    void onlyTheExactLogoutPathIsHandedOffAsALogoutConfirmation() throws Exception {
        for (String request : List.of(LOGOUT + "/", LOGOUT + "/extra", LOGOUT + "x", "https://kc.example/realms/other/protocol/openid-connect/logout",
            "https://kc.example/realms/test/protocol/openid-connect/auth", "https://kc.example/realms/test/login-actions/action-token?key=k",
            "https://kc.example/realms/test/protocol/openid-connect/logout;x=1",
            "https://kc.example/realms/test/x/../protocol/openid-connect/logout", "https://kc.example/realms/test/protocol/saml",
            "https://other.example/realms/test/protocol/openid-connect/logout",
            "https://kc.example/realms/test/protocol/openid-connect/LOGOUT", "https://kc.example/Realms/test/protocol/openid-connect/logout",
            "https://kc.example/realms/test2/protocol/openid-connect/logout", "https://kc.example/realms/tes/protocol/openid-connect/logout",
            "https://kc.example/realms/test/%2e%2e/test/protocol/openid-connect/logout",
            "https://kc.example/realms/test/protocol/openid-connect%5Clogout", "https://kc.example/realms/test/protocol/openid-connect/logout%00")) {
            JsonLoginFormsProvider provider = logoutProvider(request, mock(org.keycloak.http.HttpResponse.class));
            assertNull(handoff(provider, Response.ok("<html/>").build(), "logout-confirm", true), request);
        }
    }

    @Test
    void anEncodedLetterOfTheLogoutPathIsTheSameRoute() throws Exception {
        JsonLoginFormsProvider provider = logoutProvider("https://kc.example/realms/test/protocol/openid-connect/%6Cogout?client_id=app",
            mock(org.keycloak.http.HttpResponse.class));
        assertEquals(303, handoff(provider, Response.ok("<html/>").build(), "logout-confirm", true).getStatus());
    }

    @Test
    void theLogoutRequestIsNotAResumeUrlForAnyOtherPage() throws Exception {
        JsonLoginFormsProvider provider = logoutProvider(LOGOUT + "?client_id=app", mock(org.keycloak.http.HttpResponse.class));
        assertNull(handoff(provider, Response.ok("<html/>").build(), "login", true));
    }

    @Test
    void aLogoutConfirmationThatIsNotABrowserGetOf200IsNotHandedOff() throws Exception {
        for (String[] request : new String[][] {{"POST", BROWSER}, {"GET", "application/json"}, {"GET", "text/html, application/json"}}) {
            JsonLoginFormsProvider provider = handoffProvider(request[0], request[1], mock(org.keycloak.http.HttpResponse.class), LOGOUT);
            setField(provider, "actionUri", null);
            assertNull(handoff(provider, Response.ok("<html/>").build(), "logout-confirm", true), request[0] + " " + request[1]);
        }
        assertNull(handoff(logoutProvider(LOGOUT, mock(org.keycloak.http.HttpResponse.class)), Response.status(400).entity("<html/>").build(),
            "logout-confirm", true));
    }

    @Test
    void aFailureOfTheLogoutHandoffLeavesKeycloaksPageAndItsCacheControlAlone() throws Exception {
        org.keycloak.http.HttpResponse httpResponse = mock(org.keycloak.http.HttpResponse.class);
        JsonLoginFormsProvider provider = logoutProvider(LOGOUT + "?client_id=app", httpResponse);
        RealmModel broken = realm("test", true, false);
        when(broken.getAttribute("unstyled.loginUiUrl")).thenThrow(new IllegalStateException("key=SECRET"));
        setField(provider, "realm", broken);

        assertNull(handoff(provider, Response.ok("<html/>").build(), "logout-confirm", true));
        org.mockito.Mockito.verifyNoInteractions(httpResponse);
        verify(sessionOf(provider), org.mockito.Mockito.never()).setAttribute(any(), any());
    }

    // ---- wiring: the real createForm / createResponse (review round 1)

    /**
     * A provider on the real createForm/createResponse path, with FreeMarker stubbed out:
     * a browser or JSON GET on https://kc.example, the realm's SPA URL /login, and a login theme
     * that does or does not opt in.
     */
    private static JsonLoginFormsProvider wired(String accept, boolean unstyledTheme, String pageFallback) throws Exception {
        return wired(accept, unstyledTheme, pageFallback, URI.create("https://kc.example/"));
    }

    private static JsonLoginFormsProvider wired(String accept, boolean unstyledTheme, String pageFallback, URI frontend)
        throws Exception {
        KeycloakSession session = mock(KeycloakSession.class);
        KeycloakContext context = mock(KeycloakContext.class);
        doReturn(context).when(session).getContext();
        org.keycloak.http.HttpRequest request = mock(org.keycloak.http.HttpRequest.class);
        when(request.getHttpMethod()).thenReturn("GET");
        when(context.getHttpRequest()).thenReturn(request);
        HttpHeaders headers = mock(HttpHeaders.class);
        when(headers.getHeaderString(HttpHeaders.ACCEPT)).thenReturn(accept);
        when(context.getRequestHeaders()).thenReturn(headers);
        when(context.getHttpResponse()).thenReturn(mock(org.keycloak.http.HttpResponse.class));
        KeycloakUriInfo uriInfo = mock(KeycloakUriInfo.class);
        when(uriInfo.getBaseUri()).thenReturn(URI.create("https://kc.example/"));
        when(context.getUri()).thenReturn(uriInfo);
        KeycloakUriInfo frontendInfo = mock(KeycloakUriInfo.class);
        when(frontendInfo.getBaseUri()).thenReturn(frontend);
        when(context.getUri(org.keycloak.urls.UrlType.FRONTEND)).thenReturn(frontendInfo);
        java.util.Properties properties = new java.util.Properties();
        if (unstyledTheme) {
            properties.setProperty("unstyledJson", "true");
        }
        Theme theme = mock(Theme.class);
        when(theme.getProperties()).thenReturn(properties);
        ThemeManager themeManager = mock(ThemeManager.class);
        doReturn(themeManager).when(session).theme();
        when(themeManager.getTheme(Theme.Type.LOGIN)).thenReturn(theme);

        JsonLoginFormsProvider provider = spy(new JsonLoginFormsProvider(session));
        RealmModel realm = realm("test", true, false);
        when(realm.getAttribute("unstyled.loginUiUrl")).thenReturn("/login");
        if (pageFallback != null) {
            when(realm.getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE)).thenReturn(pageFallback);
        }
        setField(provider, "realm", realm);
        setField(provider, "actionUri", URI.create(
            "https://kc.example/realms/test/login-actions/authenticate?session_code=abc&execution=e1&client_id=app&tab_id=t1"));
        stubFreeMarker(provider, "handleThemeResources", new java.util.Properties(), Theme.class, java.util.Locale.class);
        stubFreeMarker(provider, "handleMessages", null, java.util.Locale.class, java.util.Properties.class);
        stubFreeMarker(provider, "prepareBaseUriBuilder", mock(jakarta.ws.rs.core.UriBuilder.class), boolean.class);
        stubFreeMarker(provider, "createCommonAttributes", null,
            Theme.class, java.util.Locale.class, java.util.Properties.class, jakarta.ws.rs.core.UriBuilder.class, LoginFormsPages.class);
        stubFreeMarker(provider, "processTemplate", Response.ok("<html>Keycloak</html>").build(),
            Theme.class, String.class, java.util.Locale.class);
        return provider;
    }

    private static void assertHandedOff(Response response) {
        assertEquals(303, response.getStatus());
        String location = response.getHeaderString("Location");
        assertTrue(location.startsWith("/login?flow=%2Frealms%2Ftest%2Flogin-actions%2Fauthenticate%3F"), location);
        assertNoUnstyledHeader(response);
    }

    /** The provider emits no X-Unstyled-* header of any name or case, on any response. */
    private static void assertNoUnstyledHeader(Response response) {
        for (String name : response.getHeaders().keySet()) {
            assertFalse(name.toLowerCase(java.util.Locale.ROOT).startsWith("x-unstyled-"), name);
        }
    }

    private static void assertKeycloaksHtml(Response response) {
        assertEquals(200, response.getStatus());
        assertNull(response.getHeaderString("Location"));
        assertEquals("<html>Keycloak</html>", response.getEntity());
    }

    @Test
    void createFormHandsABrowserNavigationToTheSpa() throws Exception {
        assertHandedOff(wired(BROWSER, true, null).createForm("terms.ftl"));
    }

    @Test
    void createResponseHandsABrowserNavigationToTheSpa() throws Exception {
        assertHandedOff(wired(BROWSER, true, null).createResponse(LoginFormsPages.LOGIN));
    }

    @Test
    void aJsonRequestGetsTheContractNotTheHandOff() throws Exception {
        for (String accept : List.of("application/json", "text/html, application/json")) {
            Response form = wired(accept, true, null).createForm("terms.ftl");
            assertEquals(200, form.getStatus());
            assertInstanceOf(Map.class, form.getEntity());
            assertContractVersion((Map<?, ?>) form.getEntity());
            assertNoUnstyledHeader(form);
            assertNull(form.getHeaderString("Location"));
            Response page = wired(accept, true, null).createResponse(LoginFormsPages.LOGIN);
            assertInstanceOf(Map.class, page.getEntity());
            assertNoUnstyledHeader(page);
            assertNull(page.getHeaderString("Location"));
        }
    }

    @Test
    void resultPagesAndPagesTheSpaCannotCompleteAreNotHandedOff() throws Exception {
        // A result page is not resumable: Keycloak's own page goes out, in a realm that fails closed or not.
        for (String fallback : new String[] { null, "keycloak-html" }) {
            for (LoginFormsPages result : List.of(LoginFormsPages.INFO, LoginFormsPages.ERROR)) {
                Response response = wired(BROWSER, true, fallback).createResponse(result);
                assertKeycloaksHtml(response);
                assertNoUnstyledHeader(response);
            }
        }
        // A page the SPA cannot complete is left to Keycloak when the realm falls back to its HTML...
        Response fallsBack = wired(BROWSER, true, "keycloak-html").createForm("custom-form.ftl");
        assertKeycloaksHtml(fallsBack);
        assertNoUnstyledHeader(fallsBack);
        // ...and handed to the SPA's "unavailable" page when the realm fails closed.
        Response failsClosed = wired(BROWSER, true, null).createForm("custom-form.ftl");
        assertEquals(303, failsClosed.getStatus());
        assertNoUnstyledHeader(failsClosed);
    }

    @Test
    void noResponseTheProviderBuildsCarriesAnXUnstyledHeader() throws Exception {
        // JSON pages, as a form and as a page, for a client that accepts JSON.
        for (String accept : List.of("application/json", "text/html, application/json", "*/*")) {
            assertNoUnstyledHeader(wired(accept, true, null).createForm("terms.ftl"));
            assertNoUnstyledHeader(wired(accept, true, null).createResponse(LoginFormsPages.LOGIN));
        }
        // A page the realm lets the JSON path answer with the contract even where the browser would get HTML.
        Response orgs = wired("application/json", true, "keycloak-html").createForm("select-organization.ftl");
        assertInstanceOf(Map.class, orgs.getEntity());
        assertNoUnstyledHeader(orgs);
        // HTML pages left as Keycloak rendered them: a page the SPA cannot complete (the realm falls back to
        // Keycloak's HTML), and a realm whose theme is off.
        Response html = wired(BROWSER, true, "keycloak-html").createForm("select-organization.ftl");
        assertKeycloaksHtml(html);
        assertNoUnstyledHeader(html);
        assertNoUnstyledHeader(wired(BROWSER, false, null).createResponse(LoginFormsPages.LOGIN));
        // The browser hand-off 303, from a form and from a page.
        assertHandedOff(wired(BROWSER, true, null).createForm("terms.ftl"));
        assertHandedOff(wired(BROWSER, true, null).createResponse(LoginFormsPages.LOGIN));
        // The provider's own 500 when rendering the JSON fails (a form and a page).
        for (boolean asForm : new boolean[] { true, false }) {
            JsonLoginFormsProvider broken = wired("application/json", true, null);
            // The theme resolves for the gate, then fails when the attributes are built. This
            // relies on the gate calling getTheme() exactly once; the 500 assertion below fails
            // (with a 200) if that changes.
            Theme theme = broken.getTheme();
            org.mockito.Mockito.doReturn(theme).doThrow(new IOException("boom")).when(broken).getTheme();
            Response serverError = asForm ? broken.createForm("terms.ftl") : broken.createResponse(LoginFormsPages.LOGIN);
            assertEquals(500, serverError.getStatus());
            assertNoUnstyledHeader(serverError);
        }
        // The hand-off failing open: the second render throws, and Keycloak's own page goes out.
        JsonLoginFormsProvider failing = recoveryProvider(new java.util.HashMap<>(), new java.util.HashMap<>(), "/login");
        org.mockito.Mockito.doThrow(new IllegalStateException("render failed")).when(failing)
            .jsonPathServesSpa(any(), any(), any(), anyBoolean());
        Response failedOpen = failing.createResponse(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG);
        assertKeycloaksHtml(failedOpen);
        assertNoUnstyledHeader(failedOpen);
    }

    @Test
    void withTheThemeOffKeycloaksResponseComesBackUntouched() throws Exception {
        Response form = wired(BROWSER, false, null).createForm("terms.ftl");
        assertKeycloaksHtml(form);
        Response page = wired(BROWSER, false, null).createResponse(LoginFormsPages.LOGIN);
        assertKeycloaksHtml(page);
    }

    /** The idp_link action's render: Keycloak sets idpDisplayName, and the alias is the action's parameter. */
    private static JsonLoginFormsProvider linkIdpAction(String accept, String actionParameter) throws Exception {
        JsonLoginFormsProvider provider = wired(accept, true, null);
        org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(new java.util.HashMap<>());
        when(auth.getClientNote(org.keycloak.models.Constants.KC_ACTION_PARAMETER)).thenReturn(actionParameter);
        setField(provider, "authenticationSession", auth);
        provider.setAttribute("idpDisplayName", "Upstream IdP");
        return provider;
    }

    @Test
    @SuppressWarnings("unchecked")
    void linkIdpActionReadsTheProvidersAliasFromTheActionParameter() throws Exception {
        Map<String, Object> payload = (Map<String, Object>) linkIdpAction("application/json", "upstream")
            .createForm("link-idp-action.ftl").getEntity();
        assertEquals("link-idp-action", payload.get("page"));
        assertEquals("link-idp-action.ftl", payload.get("template"));
        assertEquals("spa", payload.get("handoff"));
        assertEquals(Map.of("alias", "upstream", "displayName", "Upstream IdP"), payload.get("identityProvider"));
        assertFalse(payload.containsKey(JsonBasicPageBuilder.LINK_IDP_ALIAS));

        // Without the parameter the page cannot name the provider: a realm that fails closed answers "unavailable".
        Map<String, Object> incomplete = (Map<String, Object>) linkIdpAction("application/json", null)
            .createForm("link-idp-action.ftl").getEntity();
        assertEquals("unavailable", incomplete.get("page"));
        assertEquals("incomplete_page", incomplete.get("error"));
        assertEquals("link-idp-action", incomplete.get("pageAlias"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void linkIdpActionCarriesTheAliasAsKeycloakHoldsIt() throws Exception {
        String hostile = "a\"</script>\u0000";
        Map<String, Object> payload = (Map<String, Object>) linkIdpAction("application/json", hostile)
            .createForm("link-idp-action.ftl").getEntity();
        assertEquals(hostile, ((Map<String, Object>) payload.get("identityProvider")).get("alias"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void onlyTheLinkIdpActionReadsTheActionParameter() throws Exception {
        for (String template : List.of("terms.ftl", "select-organization.ftl")) {
            JsonLoginFormsProvider provider = linkIdpAction("application/json", "upstream");
            provider.createForm(template);
            assertFalse(((Map<String, Object>) getField(provider, "attributes")).containsKey(JsonBasicPageBuilder.LINK_IDP_ALIAS),
                template);
        }
    }

    @Test
    void aBrowserOnTheLinkIdpActionIsHandedOff() throws Exception {
        assertHandedOff(linkIdpAction(BROWSER, "upstream").createForm("link-idp-action.ftl"));
        // A realm that falls back to Keycloak's HTML keeps the page there when the alias is missing.
        JsonLoginFormsProvider noAlias = linkIdpAction(BROWSER, null);
        when(((RealmModel) getField(noAlias, "realm")).getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE)).thenReturn("keycloak-html");
        assertKeycloaksHtml(noAlias.createForm("link-idp-action.ftl"));
    }

    @Test
    void aPageTheJsonPathDowngradesToBrowserIsNotHandedOff() throws Exception {
        // select-organization with no organizations: the builder says "browser", and a realm that falls back to
        // Keycloak's HTML sends the SPA to browserUrl, which must not 303 straight back (a loop).
        JsonLoginFormsProvider downgraded = wired(BROWSER, true, "keycloak-html");
        Response form = downgraded.createForm("select-organization.ftl");
        assertKeycloaksHtml(form);
        // The same page from a realm that fails closed is the SPA's "unavailable" page: the JSON path says "spa".
        assertEquals(303, wired(BROWSER, true, null).createForm("select-organization.ftl").getStatus());
    }

    @Test
    void aResumeUrlOffKeycloaksFrontendOriginIsNotHandedOffAndWarnsOnce() throws Exception {
        java.util.logging.Logger logger = java.util.logging.Logger.getLogger(BoundedLog.FILTERS.logger().getName());
        java.util.List<String> lines = new java.util.ArrayList<>();
        java.util.logging.Handler handler = new java.util.logging.Handler() {
            @Override public void publish(java.util.logging.LogRecord record) { lines.add(record.getLevel() + " " + record.getMessage()); }
            @Override public void flush() { }
            @Override public void close() { }
        };
        logger.addHandler(handler);
        try {
            // The request's base URI (where the form action is) is not Keycloak's frontend origin.
            for (int i = 0; i < 2; i++) {
                JsonLoginFormsProvider provider = wired(BROWSER, true, null, URI.create("https://front.example/"));
                assertKeycloaksHtml(provider.createForm("terms.ftl"));
            }
        } finally {
            logger.removeHandler(handler);
        }
        assertEquals(1, lines.size(), lines.toString());
        assertTrue(lines.get(0).startsWith("WARNING ") && lines.get(0).contains("frontend origin"), lines.get(0));
        assertFalse(lines.get(0).contains("tab_id") || lines.get(0).contains("kc.example"), "no URL in the log");
    }

    // ---- the second render must not rewrite the auth notes (review round 2)

    /** An auth session that keeps its notes in a map. */
    private static org.keycloak.sessions.AuthenticationSessionModel notesSession(Map<String, String> notes) {
        org.keycloak.sessions.AuthenticationSessionModel auth = mock(org.keycloak.sessions.AuthenticationSessionModel.class);
        org.mockito.Mockito.doAnswer(call -> notes.put(call.getArgument(0), call.getArgument(1))).when(auth).setAuthNote(any(), any());
        org.mockito.Mockito.doAnswer(call -> notes.get(call.<String>getArgument(0))).when(auth).getAuthNote(any());
        org.mockito.Mockito.doAnswer(call -> notes.remove(call.<String>getArgument(0))).when(auth).removeAuthNote(any());
        return auth;
    }

    private static final String CODES_NOTE =
        org.keycloak.authentication.authenticators.browser.RecoveryAuthnCodesFormAuthenticator.GENERATED_RECOVERY_AUTHN_CODES_NOTE;

    /** What the notes held when Keycloak's own render was done (processTemplate runs last in it). */
    private static JsonLoginFormsProvider recoveryProvider(Map<String, String> notes, Map<String, String> afterKeycloaksRender,
        String spaUrl) throws Exception {
        JsonLoginFormsProvider provider = wired(BROWSER, true, null);
        RealmModel realm = realm("test", true, false);
        when(realm.getAttribute("unstyled.loginUiUrl")).thenReturn(spaUrl);
        setField(provider, "realm", realm);
        setField(provider, "authenticationSession", notesSession(notes));
        // Keycloak's createResponse makes the codes and stores them; the stub of its template render is the
        // last thing it does, which is when the notes are what the page shows.
        Method process = org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider.class
            .getDeclaredMethod("processTemplate", Theme.class, String.class, java.util.Locale.class);
        process.setAccessible(true);
        process.invoke(org.mockito.Mockito.doAnswer(call -> {
            notes.put(CODES_NOTE, "KEYCLOAKS-CODES");
            notes.put(org.keycloak.authentication.authenticators.browser.RecoveryAuthnCodesFormAuthenticator.GENERATED_AT_NOTE, "1");
            afterKeycloaksRender.putAll(notes);
            return Response.ok("<html>Keycloak</html>").build();
        }).when(provider), any(), any(), any());
        return provider;
    }

    @Test
    void withNoSpaUrlTheRecoveryCodesKeycloakShowedStayInTheSessionAndNothingRendersTwice() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        Map<String, String> shown = new java.util.HashMap<>();
        JsonLoginFormsProvider provider = recoveryProvider(notes, shown, null);

        assertKeycloaksHtml(provider.createResponse(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG));

        assertEquals(shown, notes);
        assertEquals("KEYCLOAKS-CODES", notes.get(CODES_NOTE));
        verify(provider, org.mockito.Mockito.never()).jsonPathServesSpa(any(), any(), any(), anyBoolean());
    }

    @Test
    void aFailureOfTheSecondRenderPutsTheNotesBack() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        Map<String, String> shown = new java.util.HashMap<>();
        JsonLoginFormsProvider provider = recoveryProvider(notes, shown, "/login");
        org.mockito.Mockito.doAnswer(call -> {
            call.callRealMethod();
            assertTrue(!shown.equals(notes), "the second render rewrote the notes");
            throw new IllegalStateException("render failed");
        }).when(provider).jsonPathServesSpa(any(), any(), any(), anyBoolean());

        assertKeycloaksHtml(provider.createResponse(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG));

        assertEquals(shown, notes);
    }

    @Test
    void aDowngradeOfTheSecondRenderPutsTheNotesBack() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        Map<String, String> shown = new java.util.HashMap<>();
        JsonLoginFormsProvider provider = recoveryProvider(notes, shown, "/login");
        org.mockito.Mockito.doAnswer(call -> {
            call.callRealMethod();
            assertTrue(!shown.equals(notes), "the second render rewrote the notes");
            return false;
        }).when(provider).jsonPathServesSpa(any(), any(), any(), anyBoolean());

        assertKeycloaksHtml(provider.createResponse(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG));

        assertEquals(shown, notes);
    }

    @Test
    void aHandOffLeavesTheSecondRendersNotesForTheSpasOwnFetchToReplace() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        JsonLoginFormsProvider provider = recoveryProvider(notes, new java.util.HashMap<>(), "/login");
        Response response = provider.createResponse(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG);
        assertEquals(303, response.getStatus());
        assertTrue(notes.get(CODES_NOTE) != null);
    }

    @Test
    void aPageThatReportsAnErrorOrAnInfoMessageIsHandedOffLikeAnyOther() throws Exception {
        // The first-broker-login "account already exists" step and a resend inside the
        // verification mail's cooldown carry Keycloak's own error on a GET: the SPA renders it.
        JsonLoginFormsProvider error = wired(BROWSER, true, null);
        setField(error, "messages", List.of(new org.keycloak.models.utils.FormMessage(null, "User already exists.")));
        setField(error, "messageType", org.keycloak.forms.login.MessageType.ERROR);
        assertEquals(303, error.createForm("terms.ftl").getStatus());
        // Keycloak puts an info message on most required-action pages.
        JsonLoginFormsProvider info = wired(BROWSER, true, null);
        setField(info, "messages", List.of(new org.keycloak.models.utils.FormMessage(null, "You need to update your password.")));
        setField(info, "messageType", org.keycloak.forms.login.MessageType.WARNING);
        assertEquals(303, info.createForm("terms.ftl").getStatus());
        assertEquals(303, wired(BROWSER, true, null).createForm("terms.ftl").getStatus());
    }

    @Test
    void aResumablePageWithAFieldErrorIsHandedOffToo() throws Exception {
        // The error names a field (a message with a field is a field error). Only the resume URL is carried.
        JsonLoginFormsProvider fieldError = wired(BROWSER, true, null);
        setField(fieldError, "messages", List.of(new org.keycloak.models.utils.FormMessage("username", "Invalid username.")));
        setField(fieldError, "messageType", org.keycloak.forms.login.MessageType.ERROR);
        assertEquals(303, fieldError.createForm("terms.ftl").getStatus());
    }

    /** A hand-off candidate whose second render is replaced by {@code secondRender}, which may change the notes. */
    private static JsonLoginFormsProvider withSecondRender(Map<String, String> notes,
        java.util.function.Supplier<Boolean> secondRender) throws Exception {
        JsonLoginFormsProvider provider = wired(BROWSER, true, null);
        setField(provider, "authenticationSession", notesSession(notes));
        org.mockito.Mockito.doAnswer(call -> secondRender.get()).when(provider)
            .jsonPathServesSpa(any(), any(), any(), anyBoolean());
        return provider;
    }

    @Test
    void aDowngradeRestoresTheTotpSecretTheSecondRenderChanged() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>(Map.of("TOTP_SECRET_KEY", "ORIGINAL"));
        JsonLoginFormsProvider provider = withSecondRender(notes, () -> {
            notes.put("TOTP_SECRET_KEY", "CHANGED");
            return false;
        });
        assertKeycloaksHtml(provider.createForm("terms.ftl"));
        assertEquals(Map.of("TOTP_SECRET_KEY", "ORIGINAL"), notes);
    }

    @Test
    void aNoteAbsentBeforeTheSecondRenderIsRemovedAgainAfterADowngradeOrAFailure() throws Exception {
        for (boolean fails : new boolean[] {false, true}) {
            Map<String, String> notes = new java.util.HashMap<>();
            JsonLoginFormsProvider provider = withSecondRender(notes, () -> {
                notes.put("TOTP_SECRET_KEY", "SET-BY-SECOND-RENDER");
                notes.put(CODES_NOTE, "SET-BY-SECOND-RENDER");
                if (fails) {
                    throw new IllegalStateException("render failed");
                }
                return false;
            });
            assertKeycloaksHtml(provider.createForm("terms.ftl"));
            assertEquals(Map.of(), notes, fails ? "failure" : "downgrade");
        }
    }

    // ---- a one-off message carried through the hand-off

    private static final org.keycloak.forms.login.MessageType ERROR = org.keycloak.forms.login.MessageType.ERROR;
    private static final org.keycloak.forms.login.MessageType INFO = org.keycloak.forms.login.MessageType.INFO;
    private static final java.time.Instant NOW = java.time.Instant.parse("2026-03-01T12:00:00Z");
    private static final long NOW_SECONDS = NOW.getEpochSecond();
    private static final String TERMS = JsonPageAliases.templateAlias("terms.ftl");

    private static org.keycloak.models.utils.FormMessage message(String field, String key, Object... parameters) {
        return new org.keycloak.models.utils.FormMessage(field, key, parameters);
    }

    /** The provider's clock stands still at {@code now}. */
    private static void setClock(JsonLoginFormsProvider provider, java.time.Instant now) throws Exception {
        setField(provider, "clock", java.time.Clock.fixed(now, java.time.ZoneOffset.UTC));
    }

    /** A browser GET of the terms step whose render carries these messages, with auth notes in {@code notes}. */
    private static JsonLoginFormsProvider browserPage(Map<String, String> notes, List<org.keycloak.models.utils.FormMessage> messages)
        throws Exception {
        return browserPage(notesSession(notes), messages, ERROR);
    }

    private static JsonLoginFormsProvider browserPage(org.keycloak.sessions.AuthenticationSessionModel auth,
        List<org.keycloak.models.utils.FormMessage> messages, org.keycloak.forms.login.MessageType type) throws Exception {
        JsonLoginFormsProvider provider = wired(BROWSER, true, null);
        setClock(provider, NOW);
        setField(provider, "authenticationSession", auth);
        setField(provider, "execution", "e1");
        if (messages != null) {
            setField(provider, "messages", messages);
            setField(provider, "messageType", type);
        }
        return provider;
    }

    /** The SPA's JSON fetch of the same step, in the same auth session. */
    private static JsonLoginFormsProvider jsonPage(Map<String, String> notes, String execution) throws Exception {
        JsonLoginFormsProvider provider = wired("application/json", true, null);
        setClock(provider, NOW);
        setField(provider, "authenticationSession", notesSession(notes));
        setField(provider, "execution", execution);
        return provider;
    }

    /** The SPA's JSON fetch, where Keycloak's own render sets these messages. */
    private static JsonLoginFormsProvider jsonPageWith(Map<String, String> notes, List<org.keycloak.models.utils.FormMessage> messages,
        org.keycloak.forms.login.MessageType type) throws Exception {
        JsonLoginFormsProvider provider = jsonPage(notes, "e1");
        setField(provider, "messages", messages);
        setField(provider, "messageType", type);
        return provider;
    }

    private static Map<?, ?> payloadOf(Response response) {
        assertEquals(200, response.getStatus());
        return (Map<?, ?>) response.getEntity();
    }

    private static List<?> errorsOf(Response response) {
        return texts(response, true);
    }

    private static Map<?, ?> fieldErrorsOf(Response response) {
        Map<Object, Object> texts = new java.util.LinkedHashMap<>();
        ((Map<?, ?>) payloadOf(response).get("fieldErrors")).forEach((field, errors) -> texts.put(field,
            ((List<?>) errors).stream().map(error -> ((Map<?, ?>) error).get("text")).toList()));
        return texts;
    }

    private static List<?> messagesOf(Response response) {
        return texts(response, false);
    }

    /** The texts of the general messages that are errors, or of those that are not. */
    private static List<?> texts(Response response, boolean errors) {
        return ((List<?>) payloadOf(response).get("messages")).stream().map(message -> (Map<?, ?>) message)
            .filter(message -> "error".equals(message.get("type")) == errors).map(message -> message.get("text")).toList();
    }

    /** A note for the terms step written now: a global error that carries a parameter. */
    private static String savedFor(String alias) {
        return CarriedMessages.encode(alias, "e1", ERROR, List.of(message(null, "emailSendTooSoon", 30)), NOW_SECONDS);
    }

    private static org.keycloak.http.HttpResponse httpResponseOf(JsonLoginFormsProvider provider) throws Exception {
        KeycloakSession session = (KeycloakSession) getField(provider, "session");
        return session.getContext().getHttpResponse();
    }

    private static void withNoSessionResponse(JsonLoginFormsProvider provider) throws Exception {
        KeycloakSession session = (KeycloakSession) getField(provider, "session");
        KeycloakContext context = session.getContext();
        doReturn(null).when(context).getHttpResponse();
    }

    @Test
    void aHandOffSavesTheMessageKeysFieldsParametersTypeAndTimeForTheStep() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        Response response = browserPage(notes, List.of(message("username", "invalidUsernameMessage", "x", 3), message(null, "other")))
            .createForm("terms.ftl");

        assertHandedOff(response);
        CarriedMessages.Saved saved = CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS);
        assertTrue(saved.isFor(TERMS, "e1"));
        assertEquals(ERROR, saved.type());
        assertEquals(2, saved.messages().size());
        assertEquals("username", saved.messages().get(0).getField());
        assertEquals("invalidUsernameMessage", saved.messages().get(0).getMessage());
        assertEquals(List.of("x", 3), List.of(saved.messages().get(0).getParameters()));
        assertEquals(org.keycloak.models.utils.FormMessage.GLOBAL, saved.messages().get(1).getField());
        assertEquals("other", saved.messages().get(1).getMessage());
        // Stamped with the clock's time: still readable 60 s on, gone a second later.
        assertTrue(CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS + CarriedMessages.MAX_AGE_SECONDS) != null);
        assertNull(CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS + CarriedMessages.MAX_AGE_SECONDS + 1));
    }

    @Test
    void aHandOffWithAnErrorOrAnInfoOrAWarningSavesItsType() throws Exception {
        for (org.keycloak.forms.login.MessageType type : List.of(ERROR, INFO, org.keycloak.forms.login.MessageType.WARNING)) {
            Map<String, String> notes = new java.util.HashMap<>();
            assertHandedOff(browserPage(notesSession(notes), List.of(message(null, "someMessage", 1)), type).createForm("terms.ftl"));
            assertEquals(type, CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS).type());
        }
    }

    @Test
    void theHandOffsNoStoreLineIsSetOnceWhetherOrNotTheNoteIsWritten() throws Exception {
        for (boolean writeFails : new boolean[] {false, true}) {
            Map<String, String> notes = new java.util.HashMap<>();
            org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
            if (writeFails) {
                org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(auth).setAuthNote(any(), any());
            }
            JsonLoginFormsProvider provider = browserPage(auth, List.of(message(null, "emailSendTooSoon")), ERROR);
            org.keycloak.http.HttpResponse httpResponse = httpResponseOf(provider);

            Response response = provider.createForm("terms.ftl");

            assertHandedOff(response);
            verify(httpResponse, times(1)).setHeader("Cache-Control", Translations.NO_STORE);
            org.mockito.Mockito.verifyNoMoreInteractions(httpResponse);
            assertNull(response.getHeaders().getFirst("Cache-Control"), "the line is on the session's response");
            assertEquals(!writeFails, notes.containsKey(CarriedMessages.NOTE), "write fails: " + writeFails);
        }
    }

    @Test
    void withNoSessionResponseTheHandOffCarriesExactlyOneNoStoreLineWhetherOrNotTheNoteIsWritten() throws Exception {
        for (boolean writeFails : new boolean[] {false, true}) {
            Map<String, String> notes = new java.util.HashMap<>();
            org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
            if (writeFails) {
                org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(auth).setAuthNote(any(), any());
            }
            JsonLoginFormsProvider provider = browserPage(auth, List.of(message(null, "emailSendTooSoon")), ERROR);
            withNoSessionResponse(provider);

            Response response = provider.createForm("terms.ftl");

            assertHandedOff(response);
            assertEquals(List.of(Translations.NO_STORE), response.getHeaders().get("Cache-Control"), "write fails: " + writeFails);
            assertEquals(!writeFails, notes.containsKey(CarriedMessages.NOTE), "write fails: " + writeFails);
        }
    }

    @Test
    void theSpasFetchOfTheSameStepGetsTheMessageOnceAndTheNoteIsGone() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, savedFor(TERMS));

        Response first = jsonPage(notes, "e1").createForm("terms.ftl");
        assertEquals(List.of("emailSendTooSoon"), errorsOf(first));
        assertEquals(Map.of(), fieldErrorsOf(first));
        assertEquals(List.of(), messagesOf(first));
        assertFalse(notes.containsKey(CarriedMessages.NOTE));

        Response second = jsonPage(notes, "e1").createForm("terms.ftl");
        assertEquals(List.of(), errorsOf(second));
    }

    @Test
    void anInfoPageIsTitledWithItsSavedMessage() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(JsonPageAliases.pageAlias(LoginFormsPages.INFO), "e1", INFO,
            List.of(message(null, "Your email was sent.")), NOW_SECONDS));

        Response page = jsonPage(notes, "e1").createResponse(LoginFormsPages.INFO);

        assertEquals(List.of("Your email was sent."), messagesOf(page));
        assertEquals("Your email was sent.", payloadOf(page).get("title"));
        assertEquals(true, payloadOf(page).get("titleFromMessages"));
    }

    @Test
    void anInfoPageWithAHeaderDoesNotSayItsTitleIsItsMessage() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(JsonPageAliases.pageAlias(LoginFormsPages.INFO), "e1", INFO,
            List.of(message(null, "Your email was sent.")), NOW_SECONDS));

        JsonLoginFormsProvider provider = jsonPage(notes, "e1");
        provider.setAttribute("messageHeader", "Done");
        Response page = provider.createResponse(LoginFormsPages.INFO);

        assertEquals(List.of("Your email was sent."), messagesOf(page));
        assertEquals("Done", payloadOf(page).get("title"));
        assertFalse(payloadOf(page).containsKey("titleFromMessages"));
    }

    @Test
    void theSavedParametersReachTheMessageFormatting() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", ERROR,
            List.of(message(null, "emailSendTooSoon", 30, "a", true, 5_000_000_000L)), NOW_SECONDS));
        JsonLoginFormsProvider provider = jsonPage(notes, "e1");
        List<org.keycloak.models.utils.FormMessage> formatted = new java.util.ArrayList<>();
        Method format = org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider.class
            .getDeclaredMethod("formatMessage", org.keycloak.models.utils.FormMessage.class, java.util.Properties.class, java.util.Locale.class);
        format.setAccessible(true);
        format.invoke(org.mockito.Mockito.doAnswer(call -> {
            formatted.add(call.getArgument(0));
            return call.callRealMethod();
        }).when(provider), any(org.keycloak.models.utils.FormMessage.class), any(), any());

        provider.createForm("terms.ftl");

        // The render formats other text too, and the saved message more than once: each time it has the saved parameters.
        List<org.keycloak.models.utils.FormMessage> saved = formatted.stream().filter(m -> "emailSendTooSoon".equals(m.getMessage())).toList();
        assertFalse(saved.isEmpty());
        for (org.keycloak.models.utils.FormMessage each : saved) {
            assertEquals(List.of(30, "a", true, 5_000_000_000L), List.of(each.getParameters()));
        }
    }

    @Test
    void aFieldErrorComesBackAsAFieldError() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", ERROR,
            List.of(message("username", "invalidUsernameMessage")), NOW_SECONDS));
        Response onAFormWithoutTheField = jsonPage(notes, "e1").createForm("terms.ftl");
        assertEquals(Map.of(), fieldErrorsOf(onAFormWithoutTheField));
        assertEquals(List.of("invalidUsernameMessage"), errorsOf(onAFormWithoutTheField));

        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(JsonPageAliases.pageAlias(LoginFormsPages.LOGIN_RESET_PASSWORD), "e1", ERROR,
            List.of(message("username", "invalidUsernameMessage")), NOW_SECONDS));
        Response onItsForm = jsonPage(notes, "e1").createResponse(LoginFormsPages.LOGIN_RESET_PASSWORD);
        assertEquals(Map.of("username", List.of("invalidUsernameMessage")), fieldErrorsOf(onItsForm));
        assertEquals(List.of(), errorsOf(onItsForm));
    }

    @Test
    void aMessageKeepsItsKeyAndArgumentsWhenTheThemesBundleHasTheKey() throws Exception {
        java.util.Properties bundle = new java.util.Properties();
        bundle.setProperty("emailSendTooSoon", "Wait {0} seconds.");
        JsonLoginFormsProvider provider = jsonPageWith(new java.util.HashMap<>(),
            List.of(message(null, "emailSendTooSoon", 30), message(null, "Written out.")), ERROR);
        stubFreeMarker(provider, "handleThemeResources", bundle, Theme.class, java.util.Locale.class);
        KeycloakContext context = ((KeycloakSession) getField(provider, "session")).getContext();
        doReturn(java.util.Locale.ENGLISH).when(context).resolveLocale(any());

        Map<?, ?> payload = payloadOf(provider.createForm("terms.ftl"));

        assertEquals(List.of(
            Map.of("type", "error", "text", "Wait 30 seconds.", "key", "emailSendTooSoon", "args", List.of(30)),
            Map.of("type", "error", "text", "Written out.")), payload.get("messages"));
        assertEquals(Map.of(), payload.get("fieldErrors"));
        assertFalse(payload.containsKey("errors"));
        assertFalse(payload.containsKey("summary"));
    }

    @Test
    void theBundleIsLoadedAsOftenForManyMessagesAsForNone() throws Exception {
        List<Long> loads = new java.util.ArrayList<>();
        for (var own : List.of(List.<org.keycloak.models.utils.FormMessage>of(), List.of(message(null, "One."), message(null, "Two {0}.", 2)))) {
            JsonLoginFormsProvider provider = jsonPageWith(new java.util.HashMap<>(), own, ERROR);
            provider.createForm("terms.ftl");
            loads.add(org.mockito.Mockito.mockingDetails(provider).getInvocations().stream()
                .filter(call -> "handleThemeResources".equals(call.getMethod().getName())).count());
        }
        assertEquals(loads.get(0), loads.get(1));
    }

    @Test
    void aSubmittedPasswordInAMessagesParametersIsNotSent() throws Exception {
        // Keycloak's validators add the rejected value to the parameters. One error is this render's, one is saved.
        java.util.Properties bundle = new java.util.Properties();
        bundle.setProperty("error-invalid-value", "{0} is invalid.");
        bundle.setProperty("invalidUserMessage", "Invalid username or password.");
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", ERROR,
            List.of(message(null, "invalidUserMessage", "hunter2")), NOW_SECONDS));
        for (List<org.keycloak.models.utils.FormMessage> own : List.of(
            List.of(message("password", "error-invalid-value", "Password", "hunter2")),
            List.<org.keycloak.models.utils.FormMessage>of())) {
            JsonLoginFormsProvider provider = own.isEmpty() ? jsonPage(notes, "e1") : jsonPageWith(new java.util.HashMap<>(), own, ERROR);
            stubFreeMarker(provider, "handleThemeResources", bundle, Theme.class, java.util.Locale.class);
            KeycloakContext context = ((KeycloakSession) getField(provider, "session")).getContext();
            doReturn(java.util.Locale.ENGLISH).when(context).resolveLocale(any());

            Response page = provider.createForm("terms.ftl");

            assertEquals(List.of(own.isEmpty() ? "Invalid username or password." : "Password is invalid."), errorsOf(page));
            assertFalse(payloadOf(page).toString().contains("hunter2"), payloadOf(page).toString());
        }
    }

    @Test
    void anErrorKeycloakReportsUnderAnotherNameIsUnderTheFormsField() throws Exception {
        Response page = jsonPageWith(new java.util.HashMap<>(), List.of(message("password", "Too short.")), ERROR)
            .createResponse(LoginFormsPages.LOGIN_UPDATE_PASSWORD);
        assertEquals(Map.of("password-new", List.of("Too short.")), fieldErrorsOf(page));
        assertEquals(List.of(), errorsOf(page));
    }

    @Test
    void thePageThatReplacesAnIncompleteFormHasItsFieldErrorsAsGeneralMessages() throws Exception {
        // With no form left, there is no input to show the error next to.
        JsonLoginFormsProvider provider = jsonPageWith(new java.util.HashMap<>(), List.of(message("username", "invalidUsernameMessage")), ERROR);
        Map<String, Object> entity = jsonEntity(provider, LoginFormsPages.LOGIN_RESET_PASSWORD, "reset-password", false);
        assertEquals("unavailable", entity.get("page"));
        assertEquals(List.of(Map.of("type", "error", "text", "invalidUsernameMessage")), entity.get("messages"));
        assertEquals(Map.of(), entity.get("fieldErrors"));
    }

    @Test
    void aStepChangeDropsTheNote() throws Exception {
        for (String[] step : new String[][] {{"login-update-profile.ftl", "e1"}, {"terms.ftl", "e2"}, {"terms.ftl", null}}) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, savedFor(TERMS));

            Response other = jsonPage(notes, step[1]).createForm(step[0]);
            assertEquals(List.of(), errorsOf(other), step[0] + " " + step[1]);
            assertFalse(notes.containsKey(CarriedMessages.NOTE), step[0] + " " + step[1]);
            // Back on the original step, there is nothing left to show.
            assertEquals(List.of(), errorsOf(jsonPage(notes, "e1").createForm("terms.ftl")));
        }
    }

    @Test
    void aRendersOwnErrorsWinOverTheSavedOnesAndTheNoteIsConsumed() throws Exception {
        // The saved note holds a global emailSendTooSoon. Each render has errors of its own, with other keys.
        Object[][] cases = {
            {List.of(message(null, "invalidPasswordMessage")), List.of("invalidPasswordMessage"), Map.of()},
            {List.of(message("username", "invalidUsernameMessage")), List.of("invalidUsernameMessage"), Map.of()},
        };
        for (Object[] c : cases) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, savedFor(TERMS));

            @SuppressWarnings("unchecked")
            Response response = jsonPageWith(notes, (List<org.keycloak.models.utils.FormMessage>) c[0], ERROR).createForm("terms.ftl");

            assertEquals(c[1], errorsOf(response), String.valueOf(c[1]));
            assertEquals(c[2], fieldErrorsOf(response), String.valueOf(c[1]));
            assertFalse(notes.containsKey(CarriedMessages.NOTE));
            assertEquals(List.of(), errorsOf(jsonPage(notes, "e1").createForm("terms.ftl")));
        }
    }

    @Test
    void aSavedFieldErrorDoesNotReplaceTheRendersOwnGlobalError() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", ERROR,
            List.of(message("username", "invalidUsernameMessage")), NOW_SECONDS));

        Response response = jsonPageWith(notes, List.of(message(null, "invalidPasswordMessage")), ERROR).createForm("terms.ftl");

        assertEquals(List.of("invalidPasswordMessage"), errorsOf(response));
        assertEquals(Map.of(), fieldErrorsOf(response));
    }

    @Test
    void anInfoMessageOfTheRendersOwnDoesNotHideTheSavedError() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, savedFor(TERMS));

        Response response = jsonPageWith(notes, List.of(message(null, "emailVerifyInstruction1")), INFO).createForm("terms.ftl");

        assertEquals(List.of("emailSendTooSoon"), errorsOf(response));
        assertEquals(List.of("emailVerifyInstruction1"), messagesOf(response));
        assertFalse(notes.containsKey(CarriedMessages.NOTE));
    }

    @Test
    void aSavedInfoMessageComesBackAsAMessageAndTheRendersOwnInfoWinsOverIt() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", org.keycloak.forms.login.MessageType.WARNING,
            List.of(message(null, "someWarning")), NOW_SECONDS));
        Response response = jsonPage(notes, "e1").createForm("terms.ftl");
        assertEquals(List.of(), errorsOf(response));
        assertEquals(List.of("someWarning"), messagesOf(response));

        notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", INFO, List.of(message(null, "someInfo")), NOW_SECONDS));
        Response own = jsonPageWith(notes, List.of(message(null, "emailVerifyInstruction1")), INFO).createForm("terms.ftl");
        assertEquals(List.of("emailVerifyInstruction1"), messagesOf(own));
        assertEquals(List.of(), errorsOf(own));
    }

    @Test
    void aNoteIsShownAtTheSixtySecondLineAndDroppedAfterIt() throws Exception {
        for (long age : new long[] {0, CarriedMessages.MAX_AGE_SECONDS, CarriedMessages.MAX_AGE_SECONDS + 1, 3600}) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, CarriedMessages.encode(TERMS, "e1", ERROR,
                List.of(message(null, "emailSendTooSoon", 30)), NOW_SECONDS - age));

            Response response = jsonPage(notes, "e1").createForm("terms.ftl");

            assertEquals(age <= CarriedMessages.MAX_AGE_SECONDS ? List.of("emailSendTooSoon") : List.of(), errorsOf(response), "age " + age);
            assertFalse(notes.containsKey(CarriedMessages.NOTE), "consumed at age " + age);
        }
    }

    @Test
    void aJsonRenderWithNoAuthSessionIsUntouched() throws Exception {
        JsonLoginFormsProvider none = jsonPage(new java.util.HashMap<>(), "e1");
        setField(none, "authenticationSession", null);
        assertEquals(List.of(), errorsOf(none.createForm("terms.ftl")));
    }

    @Test
    void aPageOverTheSizeLimitStoresNothingAndLeavesNoOlderNote() throws Exception {
        List<List<org.keycloak.models.utils.FormMessage>> tooBig = List.of(
            java.util.stream.IntStream.rangeClosed(1, CarriedMessages.MAX_MESSAGES + 1).mapToObj(i -> message(null, "k" + i)).toList(),
            List.of(message(null, "k".repeat(CarriedMessages.MAX_BYTES))));
        for (List<org.keycloak.models.utils.FormMessage> messages : tooBig) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, savedFor(TERMS));

            assertHandedOff(browserPage(notes, messages).createForm("terms.ftl"));

            assertFalse(notes.containsKey(CarriedMessages.NOTE));
        }
    }

    @Test
    void aHandOffOfAPageWithNoMessagesClearsAnOlderNoteAndWritesNothingWhenThereIsNone() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, savedFor(TERMS));
        org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
        assertHandedOff(browserPage(auth, null, ERROR).createForm("terms.ftl"));
        assertFalse(notes.containsKey(CarriedMessages.NOTE));
        verify(auth, times(1)).removeAuthNote(CarriedMessages.NOTE);

        // With no older note there is nothing to remove, so the auth session is not written.
        org.keycloak.sessions.AuthenticationSessionModel empty = notesSession(new java.util.HashMap<>());
        assertHandedOff(browserPage(empty, null, ERROR).createForm("terms.ftl"));
        verify(empty, org.mockito.Mockito.never()).removeAuthNote(any());
        verify(empty, org.mockito.Mockito.never()).setAuthNote(any(), any());
    }

    @Test
    void aMessageWithAnUnsupportedParameterIsNotCarriedAndIsLoggedOnceWithoutItsContent() throws Exception {
        java.util.logging.Logger logger = java.util.logging.Logger.getLogger(BoundedLog.FILTERS.logger().getName());
        List<String> lines = new java.util.ArrayList<>();
        java.util.logging.Handler handler = new java.util.logging.Handler() {
            @Override public void publish(java.util.logging.LogRecord record) { lines.add(record.getLevel() + " " + record.getMessage()); }
            @Override public void flush() { }
            @Override public void close() { }
        };
        logger.addHandler(handler);
        try {
            for (int i = 0; i < 2; i++) {
                Map<String, String> notes = new java.util.HashMap<>();
                notes.put(CarriedMessages.NOTE, savedFor(TERMS));
                assertHandedOff(browserPage(notes, List.of(message(null, "secretKeyName", 1.5, "secret-value"))).createForm("terms.ftl"));
                assertFalse(notes.containsKey(CarriedMessages.NOTE), "no note, and the older one is cleared");
            }
        } finally {
            logger.removeHandler(handler);
        }
        assertEquals(1, lines.size(), lines.toString());
        assertTrue(lines.get(0).startsWith("WARNING ") && lines.get(0).contains("unsupported type"), lines.get(0));
        assertFalse(lines.get(0).contains("secretKeyName") || lines.get(0).contains("secret-value") || lines.get(0).contains("1.5"),
            "no message text or value in the log");
    }

    @Test
    void aFailureToWriteTheNoteLeavesTheHandOffWithoutIt() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
        org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(auth).setAuthNote(any(), any());

        assertHandedOff(browserPage(auth, List.of(message(null, "emailSendTooSoon")), ERROR).createForm("terms.ftl"));

        assertFalse(notes.containsKey(CarriedMessages.NOTE));
    }

    @Test
    void aHandOffWithNoAuthSessionIsStillAHandOff() throws Exception {
        JsonLoginFormsProvider provider = browserPage(new java.util.HashMap<>(), List.of(message(null, "emailSendTooSoon")));
        setField(provider, "authenticationSession", null);
        assertHandedOff(provider.createForm("terms.ftl"));
    }

    @Test
    void aFailureToReadTheNoteRendersTheStepWithoutIt() throws Exception {
        for (String failing : List.of("getAuthNote", "removeAuthNote")) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, savedFor(TERMS));
            org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
            if (failing.equals("getAuthNote")) {
                org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(auth).getAuthNote(any());
            } else {
                org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(auth).removeAuthNote(any());
            }
            JsonLoginFormsProvider provider = jsonPage(notes, "e1");
            setField(provider, "authenticationSession", auth);

            Response response = provider.createForm("terms.ftl");

            assertEquals(200, response.getStatus(), failing);
            assertEquals(List.of(), errorsOf(response), failing);
        }
    }

    @Test
    void aFailureToMergeTheNoteRendersTheStepWithItsOwnPayload() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, savedFor(TERMS));
        JsonLoginFormsProvider provider = jsonPage(notes, "e1");
        Method format = org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider.class
            .getDeclaredMethod("formatMessage", org.keycloak.models.utils.FormMessage.class, java.util.Properties.class, java.util.Locale.class);
        format.setAccessible(true);
        // The render's own messages are formatted first; only the saved message fails.
        Object failing = org.mockito.Mockito.doThrow(new IllegalStateException("key=SECRET")).when(provider);
        org.keycloak.models.utils.FormMessage savedOne = org.mockito.ArgumentMatchers.argThat(
            (org.keycloak.models.utils.FormMessage m) -> m != null && "emailSendTooSoon".equals(m.getMessage()));
        format.invoke(failing, savedOne, any(), any());

        Response response = provider.createForm("terms.ftl");

        assertEquals(200, response.getStatus());
        assertEquals("json-login-v1", payloadOf(response).get("contractVersion"));
        assertEquals(List.of(), errorsOf(response));
        assertFalse(notes.containsKey(CarriedMessages.NOTE));
    }

    @Test
    void aNoteThatCannotBeParsedRendersTheStepWithoutItAndIsRemoved() throws Exception {
        for (String garbage : List.of("not json", "{}", "{\"v\":2}", "[1]", "{\"v\":1,\"page\":\"terms\",\"exec\":\"e1\",\"type\":\"NOPE\",\"m\":[{\"k\":\"x\"}]}")) {
            Map<String, String> notes = new java.util.HashMap<>();
            notes.put(CarriedMessages.NOTE, garbage);
            Response response = jsonPage(notes, "e1").createForm("terms.ftl");
            assertEquals(200, response.getStatus(), garbage);
            assertEquals(List.of(), errorsOf(response), garbage);
            assertFalse(notes.containsKey(CarriedMessages.NOTE), garbage);
        }
    }

    @Test
    void aRefusedHandOffWritesNoNoteAndLeavesAnOlderOneAlone() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        String older = savedFor(TERMS);
        notes.put(CarriedMessages.NOTE, older);
        JsonLoginFormsProvider provider = browserPage(notes, List.of(message(null, "invalidPasswordMessage")));
        org.mockito.Mockito.doReturn(false).when(provider).jsonPathServesSpa(any(), any(), any(), anyBoolean());

        assertKeycloaksHtml(provider.createForm("terms.ftl"));

        assertEquals(Map.of(CarriedMessages.NOTE, older), notes);
    }

    @Test
    void theRealSecondRenderOfAHandOffNeitherReadsNorRemovesAnOlderNoteAndTheHandOffWritesTheNewOne() throws Exception {
        // jsonPathServesSpa is the real one here: it renders the step as JSON on the browser GET.
        Map<String, String> notes = new java.util.HashMap<>();
        notes.put(CarriedMessages.NOTE, savedFor(TERMS));
        org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
        JsonLoginFormsProvider provider = browserPage(auth, List.of(message(null, "invalidPasswordMessage")), ERROR);

        assertHandedOff(provider.createForm("terms.ftl"));

        // Only the hand-off's own write touches the note: no read, no removal.
        verify(auth, org.mockito.Mockito.never()).getAuthNote(CarriedMessages.NOTE);
        verify(auth, org.mockito.Mockito.never()).removeAuthNote(CarriedMessages.NOTE);
        verify(auth, times(1)).setAuthNote(org.mockito.ArgumentMatchers.eq(CarriedMessages.NOTE), any());
        CarriedMessages.Saved saved = CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS);
        assertEquals("invalidPasswordMessage", saved.messages().get(0).getMessage());
    }

    @Test
    void aVerifyEmailPageRoundTripsItsMessageFromTheHandOffToTheSpasFetch() throws Exception {
        Map<String, String> notes = new java.util.HashMap<>();
        org.keycloak.sessions.AuthenticationSessionModel auth = notesSession(notes);
        JsonLoginFormsProvider browser = wired(BROWSER, true, null);
        setClock(browser, NOW);
        setField(browser, "authenticationSession", auth);
        setField(browser, "execution", "e1");
        setField(browser, "messages", List.of(message(null, "emailSendTooSoon", 30)));
        setField(browser, "messageType", org.keycloak.forms.login.MessageType.ERROR);

        assertHandedOff(browser.createResponse(LoginFormsPages.LOGIN_VERIFY_EMAIL));

        CarriedMessages.Saved saved = CarriedMessages.decode(notes.get(CarriedMessages.NOTE), NOW_SECONDS);
        assertTrue(saved.isFor(JsonPageAliases.pageAlias(LoginFormsPages.LOGIN_VERIFY_EMAIL), "e1"));

        JsonLoginFormsProvider json = wired("application/json", true, null);
        setClock(json, NOW);
        setField(json, "authenticationSession", auth);
        setField(json, "execution", "e1");
        setField(json, "messages", List.of(message(null, "emailVerifyInstruction1")));
        setField(json, "messageType", INFO);

        Response response = json.createResponse(LoginFormsPages.LOGIN_VERIFY_EMAIL);

        assertEquals(List.of("emailSendTooSoon"), errorsOf(response));
        assertEquals(List.of("emailVerifyInstruction1"), messagesOf(response));
        assertFalse(notes.containsKey(CarriedMessages.NOTE));
    }

    private static Object getField(Object target, String name) throws Exception {
        Field field = findField(target.getClass(), name);
        field.setAccessible(true);
        return field.get(target);
    }
}
