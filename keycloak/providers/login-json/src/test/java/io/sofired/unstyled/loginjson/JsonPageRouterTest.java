package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;

final class JsonPageRouterTest {
    @Test
    void routesKnownPageToBasicBuilder() {
        JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
        JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);
        JsonPageRouter router = new JsonPageRouter(basicPages, authenticatorPages);

        when(basicPages.buildLoginDetails(LoginFormsPages.LOGIN)).thenReturn(Map.of("pageKind", "login"));

        assertEquals(Map.of("pageKind", "login"), router.buildPageDetails(LoginFormsPages.LOGIN));
    }

    @Test
    void routesKnownAuthenticatorPageToAuthenticatorBuilder() {
        JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
        JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);
        JsonPageRouter router = new JsonPageRouter(basicPages, authenticatorPages);

        when(authenticatorPages.buildTotpLoginDetails()).thenReturn(Map.of("pageKind", "otp"));

        assertEquals(Map.of("pageKind", "otp"), router.buildPageDetails(LoginFormsPages.LOGIN_TOTP));
    }

    @Test
    void routesX509ConfirmToItsOwnBuilder() {
        JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
        JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);
        JsonPageRouter router = new JsonPageRouter(basicPages, authenticatorPages);

        when(basicPages.buildX509ConfirmDetails()).thenReturn(Map.of("pageKind", "x509"));

        assertEquals(Map.of("pageKind", "x509"), router.buildPageDetails(LoginFormsPages.X509_CONFIRM));
    }

    @Test
    void everySpaRenderablePageHasABespokeBuilderNotTheGenericOne() {
        for (LoginFormsPages page : LoginFormsPages.values()) {
            if (!JsonPageRouter.isSpaRenderable(page)) {
                continue;
            }
            JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
            JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);

            new JsonPageRouter(basicPages, authenticatorPages).buildPageDetails(page);

            verify(basicPages, never()).buildGenericDetails(page);
        }
    }

    @Test
    void routesKnownTemplateAndAddsTemplateField() {
        JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
        JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);
        JsonPageRouter router = new JsonPageRouter(basicPages, authenticatorPages);

        when(authenticatorPages.buildWebAuthnRegisterDetails("webauthn-register.ftl"))
            .thenReturn(new LinkedHashMap<>(Map.of("mode", "register")));

        assertEquals(Map.of(
            "mode", "register",
            "template", "webauthn-register.ftl"
        ), router.buildTemplateDetails("webauthn-register.ftl"));
    }

    @Test
    void fallsBackToGenericTemplateBuilderForUnknownTemplates() {
        JsonBasicPageBuilder basicPages = mock(JsonBasicPageBuilder.class);
        JsonAuthenticatorPageBuilder authenticatorPages = mock(JsonAuthenticatorPageBuilder.class);
        JsonPageRouter router = new JsonPageRouter(basicPages, authenticatorPages);

        when(basicPages.buildGenericTemplateDetails("unknown.ftl"))
            .thenReturn(new LinkedHashMap<>(Map.of("pageKind", "generic-template")));

        assertEquals(Map.of(
            "pageKind", "generic-template",
            "template", "unknown.ftl"
        ), router.buildTemplateDetails("unknown.ftl"));
    }

    @Test
    void keycloaksTemplatePagesHaveTheirOwnAliasesNotCustomForm() {
        for (String template : java.util.List.of("terms.ftl", "delete-credential.ftl", "delete-account-confirm.ftl", "select-organization.ftl",
            "link-idp-action.ftl", "info.ftl", "error.ftl")) {
            org.junit.jupiter.api.Assertions.assertNotEquals("custom-form", JsonPageAliases.templateAlias(template), template);
            org.junit.jupiter.api.Assertions.assertTrue(JsonPageRouter.isSpaRenderableTemplate(template), template);
        }
    }

    @Test
    void resultPagesAndTheOneShotSamlPostAreNeverResumable() {
        for (String alias : java.util.List.of("info", "error", "expired", "code", "frontchannel-logout", "saml-post-form")) {
            org.junit.jupiter.api.Assertions.assertFalse(JsonPageRouter.isResumable(alias), alias);
        }
        for (String alias : java.util.List.of("login", "register", "reset-password", "update-password", "otp", "terms",
            "update-profile", "verify-email", "device-verify-user-code", "webauthn", "select-authenticator")) {
            org.junit.jupiter.api.Assertions.assertTrue(JsonPageRouter.isResumable(alias), alias);
        }
    }
}
