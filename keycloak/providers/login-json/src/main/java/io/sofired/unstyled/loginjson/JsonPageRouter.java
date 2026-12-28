package io.sofired.unstyled.loginjson;

import java.util.EnumSet;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import org.keycloak.forms.login.LoginFormsPages;

final class JsonPageRouter {
    /**
     * Pages whose JSON rendering carries everything an SPA needs to complete
     * the step: a submittable form (or, for the SAML POST binding, the target
     * and fields to post). Only these are handed off to the login SPA; every
     * other page stays on Keycloak's own HTML so users are never stranded on a
     * step the SPA cannot render. Widen this set only together with a builder
     * that emits every field Keycloak's template submits, plus e2e coverage.
     *
     * <p>WebAuthn sign-in, registration and their error page carry the
     * WebAuthn options in the {@code webauthn} block and the exact fields
     * Keycloak reads (see {@link JsonWebAuthnOptions}).
     */
    private static final Set<LoginFormsPages> SPA_RENDERABLE_PAGES = EnumSet.of(
        LoginFormsPages.LOGIN,
        LoginFormsPages.LOGIN_USERNAME,
        LoginFormsPages.LOGIN_PASSWORD,
        LoginFormsPages.REGISTER,
        LoginFormsPages.LOGIN_RESET_PASSWORD,
        LoginFormsPages.LOGIN_TOTP,
        LoginFormsPages.LOGIN_CONFIG_TOTP,
        LoginFormsPages.LOGIN_RESET_OTP,
        LoginFormsPages.LOGIN_WEBAUTHN,
        LoginFormsPages.ERROR_WEBAUTHN,
        LoginFormsPages.LOGIN_SELECT_AUTHENTICATOR,
        LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_INPUT,
        LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG,
        LoginFormsPages.LOGIN_UPDATE_PASSWORD,
        LoginFormsPages.LOGIN_UPDATE_PROFILE,
        LoginFormsPages.UPDATE_EMAIL,
        LoginFormsPages.IDP_REVIEW_USER_PROFILE,
        LoginFormsPages.OAUTH_GRANT,
        LoginFormsPages.LOGOUT_CONFIRM,
        LoginFormsPages.LOGIN_VERIFY_EMAIL,
        LoginFormsPages.LOGIN_IDP_LINK_CONFIRM,
        LoginFormsPages.LOGIN_IDP_LINK_CONFIRM_OVERRIDE,
        LoginFormsPages.LOGIN_IDP_LINK_EMAIL,
        LoginFormsPages.INFO,
        LoginFormsPages.ERROR,
        LoginFormsPages.LOGIN_PAGE_EXPIRED,
        LoginFormsPages.LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE,
        LoginFormsPages.CODE,
        LoginFormsPages.FRONTCHANNEL_LOGOUT,
        LoginFormsPages.SAML_POST_FORM,
        LoginFormsPages.X509_CONFIRM
    );

    /**
     * Pages deliberately left on Keycloak's own HTML: the explicit "browser"
     * half of the routing decision, so a page is never in neither set by
     * accident. Every {@link LoginFormsPages} constant must be in exactly one
     * of this set and {@code SPA_RENDERABLE_PAGES} (enforced by
     * {@code LoginFormsPagesCoverageTest}, which fails when a Keycloak upgrade
     * adds a constant nobody has decided on). Moving a page out of here means
     * the same as widening the SPA set: a builder, plus e2e coverage. Empty:
     * every page has a builder.
     */
    private static final Set<LoginFormsPages> BROWSER_HANDLED_PAGES = EnumSet.noneOf(LoginFormsPages.class);

    private static final Set<String> SPA_RENDERABLE_TEMPLATES = Set.of(
        "webauthn-register.ftl",
        "select-authenticator.ftl",
        "login-select-authenticator.ftl",
        "login-recovery-authn-code-input.ftl",
        "login-recovery-authn-code-config.ftl",
        "info.ftl",
        "error.ftl",
        "terms.ftl",
        "delete-credential.ftl",
        "delete-account-confirm.ftl",
        "select-organization.ftl",
        "link-idp-action.ftl",
        "saml-post-form.ftl"
    );

    /**
     * Aliases of result pages (including the out-of-band code page, whose URL
     * carries the authorization code, and front-channel logout, whose client
     * list exists only in the request that ended the session): the SPA
     * renders them from the JSON it fetched,
     * with their typed {@code links}, but a browser navigation that lands on
     * one is never handed off. No URL re-renders an info, error or expired
     * page (re-fetching the step's action would show the step, not the
     * result), and the navigation may have been a one-time action-token
     * link, which must never become a resume URL.
     */
    private static final Set<String> RESULT_PAGE_ALIASES = Set.of("info", "error", "expired", "code", "frontchannel-logout");

    /**
     * Pages that are never resumed whatever else is true. {@code saml-post-form} is a
     * one-shot POST of a SAML message to a service provider's ACS: no GET of any
     * URL re-renders it, and with same-origin brokering its ACS even passes the
     * realm check, so it must not become a resume URL.
     */
    private static final Set<String> ONE_SHOT_PAGE_ALIASES = Set.of("saml-post-form");

    static boolean isResumable(String pageAlias) {
        return pageAlias == null || !(RESULT_PAGE_ALIASES.contains(pageAlias) || ONE_SHOT_PAGE_ALIASES.contains(pageAlias));
    }

    /**
     * The public page aliases the SPA can render, from both sets. The
     * contract publishes this list (packages/contract/schema/spa-page-aliases.json)
     * and the e2e payload check requires each to be exercised.
     */
    static java.util.SortedSet<String> spaRenderableAliases() {
        java.util.SortedSet<String> aliases = new java.util.TreeSet<>();
        SPA_RENDERABLE_PAGES.forEach(page -> aliases.add(JsonPageAliases.pageAlias(page)));
        SPA_RENDERABLE_TEMPLATES.forEach(template -> aliases.add(JsonPageAliases.templateAlias(template)));
        return aliases;
    }

    static boolean isSpaRenderable(LoginFormsPages page) {
        return page != null && SPA_RENDERABLE_PAGES.contains(page);
    }

    /** True when the page is on the browser side of the routing decision, explicitly. */
    static boolean isBrowserHandled(LoginFormsPages page) {
        return page != null && BROWSER_HANDLED_PAGES.contains(page);
    }

    static boolean isSpaRenderableTemplate(String template) {
        return template != null && SPA_RENDERABLE_TEMPLATES.contains(template);
    }

    private final JsonBasicPageBuilder basicPages;
    private final JsonAuthenticatorPageBuilder authenticatorPages;
    private final Map<LoginFormsPages, Function<LoginFormsPages, Map<String, Object>>> pageRoutes;
    private final Map<String, Function<String, Map<String, Object>>> templateRoutes;

    JsonPageRouter(JsonBasicPageBuilder basicPages, JsonAuthenticatorPageBuilder authenticatorPages) {
        this.basicPages = basicPages;
        this.authenticatorPages = authenticatorPages;
        this.pageRoutes = Map.ofEntries(
            Map.entry(LoginFormsPages.LOGIN, basicPages::buildLoginDetails),
            Map.entry(LoginFormsPages.LOGIN_USERNAME, basicPages::buildLoginDetails),
            Map.entry(LoginFormsPages.LOGIN_PASSWORD, basicPages::buildLoginDetails),
            Map.entry(LoginFormsPages.REGISTER, ignored -> basicPages.buildRegisterDetails()),
            Map.entry(LoginFormsPages.LOGIN_RESET_PASSWORD, ignored -> basicPages.buildResetPasswordDetails()),
            Map.entry(LoginFormsPages.LOGIN_TOTP, ignored -> authenticatorPages.buildTotpLoginDetails()),
            Map.entry(LoginFormsPages.LOGIN_CONFIG_TOTP, ignored -> authenticatorPages.buildTotpConfigDetails()),
            Map.entry(LoginFormsPages.LOGIN_RESET_OTP, ignored -> authenticatorPages.buildResetOtpDetails()),
            Map.entry(LoginFormsPages.LOGIN_WEBAUTHN, ignored -> authenticatorPages.buildWebAuthnDetails()),
            Map.entry(LoginFormsPages.LOGIN_SELECT_AUTHENTICATOR, ignored -> authenticatorPages.buildSelectAuthenticatorDetails()),
            Map.entry(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_INPUT, ignored -> authenticatorPages.buildRecoveryCodeInputDetails()),
            Map.entry(LoginFormsPages.LOGIN_RECOVERY_AUTHN_CODES_CONFIG, ignored -> authenticatorPages.buildRecoveryCodesConfigDetails()),
            Map.entry(LoginFormsPages.LOGIN_UPDATE_PASSWORD, ignored -> basicPages.buildUpdatePasswordDetails()),
            Map.entry(LoginFormsPages.LOGIN_UPDATE_PROFILE, basicPages::buildUserProfileDetails),
            Map.entry(LoginFormsPages.UPDATE_EMAIL, basicPages::buildUserProfileDetails),
            Map.entry(LoginFormsPages.IDP_REVIEW_USER_PROFILE, basicPages::buildUserProfileDetails),
            Map.entry(LoginFormsPages.OAUTH_GRANT, ignored -> basicPages.buildOAuthGrantDetails()),
            Map.entry(LoginFormsPages.LOGOUT_CONFIRM, ignored -> basicPages.buildLogoutConfirmDetails()),
            Map.entry(LoginFormsPages.INFO, basicPages::buildInfoDetails),
            Map.entry(LoginFormsPages.ERROR, basicPages::buildErrorDetails),
            Map.entry(LoginFormsPages.ERROR_WEBAUTHN, ignored -> authenticatorPages.buildWebAuthnErrorDetails()),
            Map.entry(LoginFormsPages.LOGIN_PAGE_EXPIRED, ignored -> basicPages.buildExpiredDetails()),
            Map.entry(LoginFormsPages.LOGIN_VERIFY_EMAIL, ignored -> basicPages.buildVerifyEmailDetails()),
            Map.entry(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM, ignored -> basicPages.buildIdpLinkConfirmDetails()),
            Map.entry(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM_OVERRIDE, ignored -> basicPages.buildIdpLinkOverrideDetails()),
            Map.entry(LoginFormsPages.LOGIN_IDP_LINK_EMAIL, ignored -> basicPages.buildIdpLinkEmailDetails()),
            Map.entry(LoginFormsPages.LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE, ignored -> basicPages.buildDeviceVerifyUserCodeDetails()),
            Map.entry(LoginFormsPages.CODE, ignored -> basicPages.buildCodeDetails()),
            Map.entry(LoginFormsPages.FRONTCHANNEL_LOGOUT, ignored -> basicPages.buildFrontChannelLogoutDetails()),
            Map.entry(LoginFormsPages.SAML_POST_FORM, ignored -> basicPages.buildSamlPostFormDetails()),
            Map.entry(LoginFormsPages.X509_CONFIRM, ignored -> basicPages.buildX509ConfirmDetails())
        );
        this.templateRoutes = Map.ofEntries(
            Map.entry("webauthn-register.ftl", authenticatorPages::buildWebAuthnRegisterDetails),
            Map.entry("select-authenticator.ftl", ignored -> authenticatorPages.buildSelectAuthenticatorDetails()),
            Map.entry("login-select-authenticator.ftl", ignored -> authenticatorPages.buildSelectAuthenticatorDetails()),
            Map.entry("login-recovery-authn-code-input.ftl", ignored -> authenticatorPages.buildRecoveryCodeInputDetails()),
            Map.entry("login-recovery-authn-code-config.ftl", ignored -> authenticatorPages.buildRecoveryCodesConfigDetails()),
            // createForm("info.ftl"): the info page by template (update-email's confirmation).
            Map.entry("info.ftl", ignored -> basicPages.buildInfoDetails(LoginFormsPages.INFO)),
            // createForm("error.ftl"), as DeleteAccount does when deleting is forbidden.
            Map.entry("error.ftl", ignored -> basicPages.buildErrorDetails(LoginFormsPages.ERROR)),
            Map.entry("terms.ftl", ignored -> basicPages.buildTermsDetails()),
            Map.entry("delete-credential.ftl", ignored -> basicPages.buildDeleteCredentialDetails()),
            Map.entry("delete-account-confirm.ftl", ignored -> basicPages.buildDeleteAccountDetails()),
            Map.entry("select-organization.ftl", ignored -> basicPages.buildSelectOrganizationDetails()),
            Map.entry("link-idp-action.ftl", ignored -> basicPages.buildLinkIdpActionDetails()),
            Map.entry("saml-post-form.ftl", ignored -> basicPages.buildSamlPostFormDetails())
        );
    }

    /** The templates this router has a bespoke builder for. */
    java.util.Set<String> routedTemplates() {
        return templateRoutes.keySet();
    }

    Map<String, Object> buildPageDetails(LoginFormsPages page) {
        Function<LoginFormsPages, Map<String, Object>> route = pageRoutes.get(page);
        if (route == null) {
            return basicPages.buildGenericDetails(page);
        }
        return route.apply(page);
    }

    Map<String, Object> buildTemplateDetails(String template) {
        Function<String, Map<String, Object>> route = templateRoutes.get(template);
        Map<String, Object> details = route == null
            ? basicPages.buildGenericTemplateDetails(template)
            : route.apply(template);
        details.put("template", template);
        return details;
    }
}
