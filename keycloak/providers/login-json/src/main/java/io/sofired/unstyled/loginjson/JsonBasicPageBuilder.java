package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.keycloak.broker.provider.BrokeredIdentityContext;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.AuthenticationContextBean;
import org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean;
import org.keycloak.forms.login.freemarker.model.ClientBean;
import org.keycloak.forms.login.freemarker.model.CodeBean;
import org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean;
import org.keycloak.forms.login.freemarker.model.LogoutConfirmBean;
import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;
import org.keycloak.forms.login.freemarker.model.RealmBean;
import org.keycloak.forms.login.freemarker.model.SAMLPostFormBean;
import org.keycloak.forms.login.freemarker.model.UrlBean;
import org.keycloak.forms.login.freemarker.model.WebAuthnAuthenticatorsBean;
import org.keycloak.forms.login.freemarker.model.X509ConfirmBean;

final class JsonBasicPageBuilder {
    /** The attribute an info or registration page's heading comes from, when set: a message key or plain text. */
    private static final String MESSAGE_HEADER = "messageHeader";

    private final JsonProviderContext context;
    private final JsonContractSupport support;

    JsonBasicPageBuilder(JsonProviderContext context, JsonContractSupport support) {
        this.context = context;
        this.support = support;
    }

    Map<String, Object> buildLoginDetails(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message(page == LoginFormsPages.LOGIN_PASSWORD ? "doLogIn" : "loginAccountTitle"));

        Map<String, Object> capabilities = new LinkedHashMap<>();
        capabilities.put("registrationAllowed", context.realm() != null && context.realm().isRegistrationAllowed());
        capabilities.put("rememberMe", context.realm() != null && context.realm().isRememberMe());
        capabilities.put("resetPasswordAllowed", context.realm() != null && context.realm().isResetPasswordAllowed());
        capabilities.put("loginWithEmailAllowed", context.realm() != null && context.realm().isLoginWithEmailAllowed());
        capabilities.put("registrationEmailAsUsername", context.realm() != null && context.realm().isRegistrationEmailAsUsername());
        details.put("capabilities", capabilities);

        List<Map<String, Object>> fields = new ArrayList<>();
        // A realm offering passkeys gets them in the username field's
        // autofill, as Keycloak's templates do. Keycloak also sets the
        // attribute on the password-only form, but login-password.ftl offers
        // no passkey there, so neither does the contract.
        Map<String, Object> passkey = page == LoginFormsPages.LOGIN_PASSWORD ? null
            : JsonWebAuthnOptions.passkey(context.attributes(), context.findAttributeValue(WebAuthnAuthenticatorsBean.class),
                support.message("webauthn-doAuthenticate"));
        if (page != LoginFormsPages.LOGIN_PASSWORD) {
            fields.add(JsonContractSupport.formField(
                "username",
                "text",
                support.usernameLabel(),
                true,
                passkey != null ? "username webauthn" : "username",
                support.firstFormValue("username")
            ));
        }
        if (page != LoginFormsPages.LOGIN_USERNAME) {
            fields.add(support.passwordField("password", "password", "current-password"));
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", fields);
        support.message("doLogIn").putIn(form, "submitLabel");
        details.put("form", form);
        if (passkey != null) {
            details.put("passkey", passkey);
        }

        List<Map<String, Object>> socialProviders = support.extractSocialProviders();
        if (!socialProviders.isEmpty()) {
            details.put("socialProviders", socialProviders);
        }

        // As the templates: login.ftl offers both, login-username.ftl only
        // registration, login-password.ftl only the password reset.
        details.put("links", support.accountLinks(
            page != LoginFormsPages.LOGIN_PASSWORD,
            true,
            page != LoginFormsPages.LOGIN_USERNAME
        ));

        return details;
    }

    /**
     * Registration ({@code register.ftl}). The fields are the realm's
     * user-profile attributes from the page's {@code profile} bean, as
     * {@code user-profile-commons.ftl} renders them, with {@code password} and
     * {@code password-confirm} inserted just after {@code username} (or after
     * {@code email} when the email is the username) when the password form
     * action asks for them ({@code passwordRequired}), and the
     * {@code termsAccepted} checkbox when the terms action does. A realm that
     * requires reCAPTCHA hands the page to the browser: the SPA cannot run
     * Keycloak's widget.
     */
    Map<String, Object> buildRegisterDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        String header = stringAttribute(MESSAGE_HEADER);
        JsonContractSupport.putTitle(details, support.message(header != null ? header : "registerTitle"));
        details.put("links", support.signInLinks(false));
        boolean emailAsUsername = context.realm() != null && context.realm().isRegistrationEmailAsUsername();
        boolean passwordRequired = context.attributes().containsKey("passwordRequired");

        Map<String, Object> capabilities = new LinkedHashMap<>();
        capabilities.put("registrationEmailAsUsername", emailAsUsername);
        capabilities.put("verifyEmail", context.realm() != null && context.realm().isVerifyEmail());
        capabilities.put("passwordRequired", passwordRequired);
        details.put("capabilities", capabilities);

        List<Map<String, Object>> fields = new ArrayList<>();
        if (context.attributes().get("profile") instanceof AbstractUserProfileBean profile) {
            JsonUserProfileFields profileFields = new JsonUserProfileFields(
                support::text, JsonLocaleBlock.language(context.attributes().get(JsonLocaleBlock.ATTRIBUTE)));
            fields.addAll(profileFields.fields(profile));
            List<Map<String, Object>> groups = profileFields.groups(profile);
            if (!groups.isEmpty()) {
                details.put("groups", groups);
            }
        } else {
            // Without the realm's user profile the SPA cannot know the fields.
            details.put("handoff", "browser");
        }

        if (passwordRequired) {
            List<Map<String, Object>> passwords = List.of(
                support.passwordField("password", "password", "new-password"),
                support.passwordField("password-confirm", "passwordConfirm", "new-password")
            );
            // As register.ftl: just under the username, or the email when it is
            // the username. Keycloak's template drops the passwords entirely
            // when that attribute is not in the profile, which leaves a form
            // that cannot succeed; the contract keeps them, at the end.
            String anchor = emailAsUsername ? "email" : "username";
            int at = fields.size();
            for (int i = 0; i < fields.size(); i++) {
                if (anchor.equals(fields.get(i).get("name"))) {
                    at = i + 1;
                    break;
                }
            }
            fields.addAll(at, passwords);
        }

        if (context.attributes().containsKey("termsAcceptanceRequired")) {
            Map<String, Object> terms = new LinkedHashMap<>();
            support.message("termsTitle").putIn(terms, "title");
            support.message("termsText").putIn(terms, "text");
            details.put("terms", terms);
            fields.add(JsonContractSupport.formField(
                "termsAccepted", "checkbox", support.message("acceptTerms"), true, null, "on"
            ));
        }
        if (context.attributes().containsKey("recaptchaRequired")) {
            details.put("handoff", "browser");
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", fields);
        support.message("doRegister").putIn(form, "submitLabel");
        details.put("form", form);

        if (context.formData() != null && !context.formData().isEmpty()) {
            details.put("formData", JsonValueSanitizer.sanitizeFormData(context.formData()));
        }

        return details;
    }

    Map<String, Object> buildResetPasswordDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("emailForgotTitle"));
        details.put("links", support.signInLinks(false));
        AuthenticationContextBean authContext = context.findAttributeValue(AuthenticationContextBean.class);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        support.message("doSubmit").putIn(form, "submitLabel");
        form.put("fields", List.of(
            JsonContractSupport.formField(
                "username",
                "text",
                support.usernameLabel(),
                true,
                "username",
                JsonContractSupport.firstNonBlank(
                    support.firstFormValue("username"),
                    authContext != null ? authContext.getAttemptedUsername() : null
                )
            )
        ));
        details.put("form", form);

        if (context.formData() != null && !context.formData().isEmpty()) {
            details.put("formData", JsonValueSanitizer.sanitizeFormData(context.formData()));
        }

        return details;
    }

    Map<String, Object> buildGenericDetails(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", page.name());

        if (context.formData() != null && !context.formData().isEmpty()) {
            details.put("formData", JsonValueSanitizer.sanitizeFormData(context.formData()));
        }

        Map<String, Object> simpleAttributes = support.extractSimpleAttributes();
        if (!simpleAttributes.isEmpty()) {
            details.put("attributes", simpleAttributes);
        }

        return details;
    }

    /**
     * The user-profile pages: update-profile ({@code login-update-profile.ftl}),
     * update-email ({@code update-email.ftl}) and IdP review
     * ({@code idp-review-user-profile.ftl}). The fields are the realm's
     * user-profile attributes, built from the page's {@code profile} bean as
     * {@code user-profile-commons.ftl} renders them. Update-email adds the
     * "sign out other devices" checkbox; update-profile and update-email
     * offer {@code cancel-aia} during an application-initiated action.
     */
    Map<String, Object> buildUserProfileDetails(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", page.name());
        JsonContractSupport.putTitle(details, support.message(switch (page) {
            case UPDATE_EMAIL -> "updateEmailTitle";
            case IDP_REVIEW_USER_PROFILE -> "loginIdpReviewProfileTitle";
            default -> "loginProfileTitle";
        }));

        Object bean = context.attributes().get("profile");
        List<Map<String, Object>> fields = new ArrayList<>();
        if (bean instanceof AbstractUserProfileBean profile) {
            JsonUserProfileFields profileFields = new JsonUserProfileFields(
                support::text, JsonLocaleBlock.language(context.attributes().get(JsonLocaleBlock.ATTRIBUTE)));
            fields.addAll(profileFields.fields(profile));
            List<Map<String, Object>> groups = profileFields.groups(profile);
            if (!groups.isEmpty()) {
                details.put("groups", groups);
            }
        } else {
            // Without the realm's user profile the SPA cannot know the fields.
            details.put("handoff", "browser");
        }
        if (page == LoginFormsPages.UPDATE_EMAIL) {
            fields.add(support.logoutSessionsField());
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        // Labels from the realm's messages, like the attribute labels.
        support.message("doSubmit").putIn(form, "submitLabel");
        form.put("fields", fields);
        details.put("form", form);

        if (page != LoginFormsPages.IDP_REVIEW_USER_PROFILE && context.attributes().containsKey("isAppInitiatedAction")) {
            details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel-aia", "true", support.message("doCancel"))));
        }
        return details;
    }

    /**
     * Update-password required action. Mirrors {@code login-update-password.ftl}:
     * new password, confirmation, and the "sign out other devices" checkbox
     * (checked by default). App-initiated actions add a cancel option.
     */
    Map<String, Object> buildUpdatePasswordDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("updatePasswordTitle"));

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        support.message("doSubmit").putIn(form, "submitLabel");
        form.put("fields", List.of(
            support.passwordField("password-new", "passwordNew", "new-password"),
            support.passwordField("password-confirm", "passwordConfirm", "new-password"),
            support.logoutSessionsField()
        ));
        details.put("form", form);

        if (context.attributes().containsKey("isAppInitiatedAction")) {
            details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel-aia", "true", support.message("doCancel"))));
        }
        return details;
    }

    /**
     * OAuth consent screen, as in {@code login-oauth-grant.ftl}: the client,
     * the requested scopes, a hidden {@code session_code}, and accept/cancel
     * submits to the realm's consent action (a POST-only endpoint). The
     * field has the name Keycloak reads to bind the submit to this step,
     * whatever name the template of that Keycloak version uses.
     */
    Map<String, Object> buildOAuthGrantDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("oauthGrantTitle", consentClientName()));
        OAuthGrantBean oauth = context.findAttributeValue(OAuthGrantBean.class);
        UrlBean url = context.findAttributeValue(UrlBean.class);

        // The envelope's actionUrl (the absolute form action) is the consent
        // endpoint. Without a form action, fall back to UrlBean, which then
        // returns the realm's absolute consent URL.
        if (context.actionUri() == null && url != null && url.getOauthAction() != null) {
            details.put("actionUrl", url.getOauthAction());
        }

        List<Map<String, Object>> scopes = new ArrayList<>();
        if (oauth != null) {
            details.put("client", oauth.getClient());
            if (oauth.getClientScopesRequested() != null) {
                for (OAuthGrantBean.ClientScopeEntry scope : oauth.getClientScopesRequested()) {
                    Map<String, Object> entry = new LinkedHashMap<>();
                    support.text(scope.getConsentScreenText()).putIn(entry, "consentScreenText");
                    // Keycloak 26.7 and later name the scope-parameter accessor differently; the contract keeps one name.
                    String parameter = KeycloakCompat.scopeParameter(scope);
                    if (parameter != null) {
                        entry.put("dynamicScopeParameter", parameter);
                    }
                    scopes.add(entry);
                }
            }
        }
        details.put("scopes", scopes);

        List<Map<String, Object>> fields = new ArrayList<>();
        if (oauth != null && oauth.getCode() != null) {
            fields.add(JsonContractSupport.formField("session_code", "hidden", null, true, null, oauth.getCode()));
        } else {
            // Without its code the submit is not bound to this step, so the
            // SPA must not complete this page.
            details.put("handoff", "browser");
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        support.message("doYes").putIn(form, "submitLabel");
        form.put("submitName", "accept");
        form.put("submitValue", "Yes");
        form.put("fields", fields);
        details.put("form", form);
        details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel", "No", support.message("doNo"))));
        return details;
    }

    /**
     * X.509 client-certificate confirmation ({@code login-x509-info.ftl}).
     * Keycloak's authenticator has already read the certificate (from the
     * lookup SPI, so from a header a trusted hop set; the threat model leaves
     * that to the deployer) and mapped it to a user. The form posts
     * {@code login} (Continue), which signs that user in, and {@code cancel}
     * (the template's "Ignore"), which drops the identity and moves on to the
     * flow's next alternative,
     * normally the password form. Neither posts a field.
     *
     * <p>Mirrors the template, including its quirk: the authenticator always
     * adds {@code isUserEnabled} to the form data, as {@code "true"} or
     * {@code "false"}, and the template only tests that the key exists. So
     * the user name and Cancel are shown on the failure pages too (the name
     * is then Keycloak's {@code unknown user}), with the failure in
     * {@code messages}. {@code x509.userEnabled} carries the value, which the
     * template ignores, for a client that wants to tell them apart. (The
     * authenticator follows every failure page with {@code attempted()}, so
     * on 26.6 to 26.8 the flow has moved on and a client sees the failure in
     * {@code messages} on the next step instead.)
     */
    Map<String, Object> buildX509ConfirmDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.X509_CONFIRM.name());
        JsonContractSupport.putTitle(details, support.message("doLogIn"));

        Map<String, String> data = context.attributes().get("x509") instanceof X509ConfirmBean bean && bean.getFormData() != null
            ? bean.getFormData()
            : Map.of();
        boolean offersUser = data.containsKey("isUserEnabled");
        Map<String, Object> x509 = new LinkedHashMap<>();
        // The template shows "No certificate" when there is no subject; the
        // contract omits what has no value.
        if (data.get("subjectDN") != null) {
            x509.put("subjectDN", data.get("subjectDN"));
        }
        if (offersUser) {
            if (data.get("username") != null) {
                x509.put("username", data.get("username"));
            }
            x509.put("userEnabled", Boolean.parseBoolean(data.get("isUserEnabled")));
        }
        details.put("x509", x509);

        MessageText proceed = support.message("doContinue");
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of());
        proceed.putIn(form, "submitLabel");
        form.put("submitName", "login");
        form.put("submitValue", proceed.text());
        details.put("form", form);
        if (offersUser) {
            MessageText ignore = support.message("doIgnore");
            details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel", ignore.text(), ignore)));
        }
        return details;
    }

    /**
     * Logout confirmation. Mirrors {@code logout-confirm.ftl}: a POST to the
     * realm's logout-confirm action carrying the hidden {@code session_code},
     * submitted by the {@code confirmLogout} button. Like consent, the action
     * is POST-only, so it comes from UrlBean rather than a form action.
     */
    Map<String, Object> buildLogoutConfirmDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("logoutConfirmTitle"));
        LogoutConfirmBean logoutConfirm = context.findAttributeValue(LogoutConfirmBean.class);
        UrlBean url = context.findAttributeValue(UrlBean.class);

        if (context.actionUri() == null && url != null && url.getLogoutConfirmAction() != null) {
            details.put("actionUrl", url.getLogoutConfirmAction());
        }

        List<Map<String, Object>> fields = new ArrayList<>();
        if (logoutConfirm != null && logoutConfirm.getCode() != null) {
            fields.add(JsonContractSupport.formField("session_code", "hidden", null, true, null, logoutConfirm.getCode()));
        } else {
            // Keycloak rejects the confirmation without its session code, so
            // the SPA cannot complete this page.
            details.put("handoff", "browser");
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        support.message("doLogout").putIn(form, "submitLabel");
        form.put("submitName", "confirmLogout");
        form.put("submitValue", "Log out");
        form.put("fields", fields);
        details.put("form", form);
        return details;
    }

    /**
     * Keycloak's info page, with the continuation {@code info.ftl} offers as
     * typed links: {@code pageRedirectUri} (back to the application), else
     * {@code actionUri} (proceed, often a one-time action-token link), else
     * the client's base URL. With {@code skipLink} set the template shows no
     * link, and {@code links} is empty: the page is a terminal state.
     */
    Map<String, Object> buildInfoDetails(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.INFO.name());
        // Without a header, the page's title is its message, which the provider adds.
        String header = stringAttribute(MESSAGE_HEADER);
        if (header != null) {
            JsonContractSupport.putTitle(details, support.message(header));
        }

        List<MessageText> requiredActions = requiredActionLabels();
        if (!requiredActions.isEmpty()) {
            JsonContractSupport.putTexts(details, "requiredActions", requiredActions);
        }

        List<Map<String, Object>> links = new ArrayList<>();
        if (!context.attributes().containsKey("skipLink")) {
            String pageRedirect = stringAttribute("pageRedirectUri");
            String action = stringAttribute("actionUri");
            String clientBase = clientBaseUrl();
            if (pageRedirect != null) {
                links.add(support.link("back-to-application", pageRedirect, "${backToApplication}"));
            } else if (action != null) {
                links.add(support.link("proceed", action, "${proceedWithAction}"));
            } else if (clientBase != null) {
                links.add(support.link("back-to-application", clientBase, "${backToApplication}"));
            }
        }
        details.put("links", links);

        Map<String, Object> simpleAttributes = support.extractSimpleAttributes();
        if (!simpleAttributes.isEmpty()) {
            details.put("attributes", simpleAttributes);
        }

        return details;
    }

    /** Keycloak's error page: back to the application, as {@code error.ftl}, unless {@code skipLink} is set. */
    Map<String, Object> buildErrorDetails(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", page.name());
        JsonContractSupport.putTitle(details, support.message("errorTitle"));

        List<Map<String, Object>> links = new ArrayList<>();
        String clientBase = clientBaseUrl();
        if (!context.attributes().containsKey("skipLink") && clientBase != null) {
            links.add(support.link("back-to-application", clientBase, "${backToApplication}"));
        }
        details.put("links", links);

        if (context.formData() != null && !context.formData().isEmpty()) {
            details.put("formData", JsonValueSanitizer.sanitizeFormData(context.formData()));
        }

        Map<String, Object> simpleAttributes = support.extractSimpleAttributes();
        if (!simpleAttributes.isEmpty()) {
            details.put("attributes", simpleAttributes);
        }

        return details;
    }

    /**
     * The page-expired page's two links, as {@code login-page-expired.ftl}:
     * restart the login, or continue it from the current step. The continue
     * link drops {@code session_code} and {@code execution}, as the resume URL
     * does: on a GET Keycloak would treat the pair as a submission of the step.
     */
    Map<String, Object> buildExpiredDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_PAGE_EXPIRED.name());
        JsonContractSupport.putTitle(details, support.message("pageExpiredTitle"));

        UrlBean url = context.attributes().get("url") instanceof UrlBean bean ? bean : null;
        String restart = url != null ? blankToNull(url.getLoginRestartFlowUrl()) : null;
        String loginAction = url != null ? blankToNull(url.getLoginAction()) : null;
        details.put("restartPath", restart);

        List<Map<String, Object>> links = new ArrayList<>();
        if (restart != null) {
            links.add(support.link("restart", restart, "${pageExpiredMsg1}"));
        }
        if (loginAction != null) {
            links.add(support.link("continue", JsonContractSupport.withoutStepSubmission(loginAction), "${pageExpiredMsg2}"));
        }
        details.put("links", links);
        return details;
    }

    /**
     * The verify-email step: the address the mail went to, and Keycloak's
     * resend link. The resend is the form action itself, with its
     * {@code session_code} and {@code execution}: a GET there runs the
     * required action's {@code processAction}, which sends the mail again
     * and renders this page anew.
     */
    Map<String, Object> buildVerifyEmailDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_VERIFY_EMAIL.name());
        JsonContractSupport.putTitle(details, support.message("emailVerifyTitle"));
        String email = stringAttribute(VERIFY_EMAIL_ADDRESS);
        if (email != null) {
            details.put("email", email);
            support.message("emailVerifyInstruction1", email).putIn(details, "instruction");
        }

        List<Map<String, Object>> links = new ArrayList<>();
        if (context.actionUri() != null) {
            links.add(support.link("resend", context.actionUri().toString(), "${doClickHere}", "${emailVerifyInstruction3}"));
        } else {
            // Without the step's action there is no way to resend from JSON.
            details.put("handoff", "browser");
        }
        details.put("links", links);
        return details;
    }

    /** The attribute the provider stores the verify-email address under (Keycloak's template reads {@code user.email}). */
    static final String VERIFY_EMAIL_ADDRESS = "unstyledVerifyEmailAddress";

    private List<MessageText> requiredActionLabels() {
        List<MessageText> labels = new ArrayList<>();
        if (context.attributes().get("requiredActions") instanceof Iterable<?> actions) {
            for (Object action : actions) {
                if (action != null) {
                    labels.add(support.message("requiredAction." + action));
                }
            }
        }
        return labels;
    }

    /** The client as the consent page names it: its display name, else its ID. */
    private String consentClientName() {
        if (context.client() == null) {
            return null;
        }
        String name = blankToNull(context.client().getName());
        return name != null ? support.text(name).text() : context.client().getClientId();
    }

    private String clientBaseUrl() {
        return context.attributes().get("client") instanceof ClientBean client ? blankToNull(client.getBaseUrl()) : null;
    }

    private String stringAttribute(String key) {
        Object value = context.attributes().get(key);
        return value == null ? null : blankToNull(String.valueOf(value));
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    /**
     * Device-code entry ({@code login-oauth2-device-verify-user-code.ftl}),
     * for the OAuth 2.0 device authorization grant. Keycloak's page POSTs
     * {@code device_user_code} to the realm's {@code /device} endpoint, but a
     * POST there that accepts JSON is routed to the device authorization
     * request instead. The same endpoint verifies a code on
     * {@code GET ?user_code=} (the grant's {@code verification_uri_complete}),
     * so the contract's form is a GET with {@code user_code}. A valid code
     * continues to the realm's sign-in; an invalid one renders this page
     * again with Keycloak's error.
     */
    Map<String, Object> buildDeviceVerifyUserCodeDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE.name());
        JsonContractSupport.putTitle(details, support.message("oauth2DeviceVerificationTitle"));
        String action = context.attributes().get("url") instanceof UrlBean url ? blankToNull(url.getOauth2DeviceVerificationAction()) : null;
        if (action == null) {
            details.put("handoff", "browser");
            return details;
        }
        details.put("actionUrl", action);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "GET");
        form.put("fields", List.of(JsonContractSupport.formField(
            "user_code", "text", support.message("verifyOAuth2DeviceUserCode"), true, "off", null
        )));
        support.message("doSubmit").putIn(form, "submitLabel");
        details.put("form", form);
        return details;
    }

    /**
     * The out-of-band code page ({@code code.ftl}): with the redirect URI
     * {@code urn:ietf:wg:oauth:2.0:oob}, Keycloak shows the authorization
     * code for the user to copy into the application, or the error. There is
     * nothing to submit and nowhere to go next, so {@code links} is empty.
     */
    Map<String, Object> buildCodeDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.CODE.name());
        if (!(context.attributes().get("code") instanceof CodeBean bean)) {
            details.put("handoff", "browser");
            return details;
        }
        Map<String, Object> code = new LinkedHashMap<>();
        code.put("success", bean.isSuccess());
        if (bean.isSuccess()) {
            code.put("code", bean.getCode());
            JsonContractSupport.putTitle(details, support.message("codeSuccessTitle"));
            support.message("copyCodeInstruction").putIn(details, "instruction");
        } else {
            code.put("error", bean.getError());
            JsonContractSupport.putTitle(details, support.message("codeErrorTitle", bean.getError()));
        }
        details.put("code", code);
        details.put("links", List.of());
        return details;
    }

    /**
     * Front-channel logout ({@code frontchannel-logout.ftl}): the clients to
     * log out, each through its front-channel logout URL, which Keycloak's
     * page loads in a hidden iframe, then the post-logout redirect it sends
     * the browser to once they have loaded. The SPA does the same from
     * {@code frontChannelLogout} and the {@code back-to-application} link.
     */
    Map<String, Object> buildFrontChannelLogoutDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.FRONTCHANNEL_LOGOUT.name());
        if (!(context.attributes().get("logout") instanceof FrontChannelLogoutBean bean)) {
            details.put("handoff", "browser");
            return details;
        }
        JsonContractSupport.putTitle(details, support.message("frontchannel-logout.title"));
        support.message("frontchannel-logout.message").putIn(details, "instruction");
        List<Map<String, Object>> clients = new ArrayList<>();
        if (bean.getClients() != null) {
            bean.getClients().forEach(client -> {
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("name", client.getName());
                entry.put("url", client.getFrontChannelLogoutUrl());
                clients.add(entry);
            });
        }
        details.put("frontChannelLogout", clients);
        List<Map<String, Object>> links = new ArrayList<>();
        String redirect = blankToNull(bean.getLogoutRedirectUri());
        if (redirect != null) {
            links.add(support.link("back-to-application", redirect, "${doContinue}"));
        }
        details.put("links", links);
        return details;
    }

    /** The attribute {@code createResponse} stores the brokered identity under for the IdP-linking pages. */
    static final String BROKER_CONTEXT = "brokerContext";
    /** The provider's display name (or capitalized alias), as {@code createResponse} sets it for the IdP-linking pages. */
    static final String IDP_DISPLAY_NAME = "idpDisplayName";
    /** The form field {@code IdpConfirmLinkAuthenticator} and {@code IdpConfirmOverrideLinkAuthenticator} read. */
    private static final String SUBMIT_ACTION = "submitAction";

    /**
     * "Account already exists" ({@code login-idp-link-confirm.ftl}): during a
     * first broker login Keycloak found an account with the same email or
     * username. The template posts {@code submitAction}: {@code linkAccount}
     * continues to verify the existing account and link it,
     * {@code updateProfile} goes back to review the brokered profile. Keycloak's
     * "User with ... already exists" sentence arrives in {@code messages}, as the
     * authenticator sets it.
     */
    Map<String, Object> buildIdpLinkConfirmDetails() {
        Map<String, Object> details = brokerPage(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM);
        String displayName = stringAttribute(IDP_DISPLAY_NAME);
        JsonContractSupport.putTitle(details, support.message("confirmLinkIdpTitle"));
        details.put("form", submitActionForm(support.message("confirmLinkIdpContinue", displayName), "linkAccount"));
        details.put("secondaryActions", List.of(
            JsonContractSupport.secondaryAction(SUBMIT_ACTION, "updateProfile", support.message("confirmLinkIdpReviewProfile"))
        ));
        return details;
    }

    /**
     * "Broker link already exists" ({@code login-idp-link-confirm-override.ftl}):
     * the existing account is already linked to another account at the same
     * provider. The template posts {@code submitAction=confirmOverride} to
     * replace that link, and offers Keycloak's restart link instead.
     */
    Map<String, Object> buildIdpLinkOverrideDetails() {
        Map<String, Object> details = brokerPage(LoginFormsPages.LOGIN_IDP_LINK_CONFIRM_OVERRIDE);
        String displayName = stringAttribute(IDP_DISPLAY_NAME);
        JsonContractSupport.putTitle(details, support.message("confirmOverrideIdpTitle"));
        details.put("form", submitActionForm(support.message("confirmOverrideIdpContinue", displayName), "confirmOverride"));
        List<Map<String, Object>> links = new ArrayList<>();
        UrlBean url = context.attributes().get("url") instanceof UrlBean bean ? bean : null;
        String restart = url != null ? blankToNull(url.getLoginRestartFlowUrl()) : null;
        if (restart != null) {
            links.add(support.link("restart", restart, "${pageExpiredMsg1}"));
        }
        details.put("links", links);
        return details;
    }

    /**
     * "Link {provider}" ({@code login-idp-link-email.ftl}): Keycloak mailed the
     * existing account a link that confirms linking it. The template's two
     * links both GET the step's action. With {@code session_code} and
     * {@code execution} that is a submission: {@code IdpEmailVerificationAuthenticator}
     * sends the mail again, or finishes the step when the mailed link was
     * already opened in another browser. The {@code resend} link keeps them;
     * the {@code continue} link leaves them out, so it re-runs the step
     * without mailing again: it finishes the step once the link was opened,
     * and otherwise shows this page again.
     */
    Map<String, Object> buildIdpLinkEmailDetails() {
        Map<String, Object> details = brokerPage(LoginFormsPages.LOGIN_IDP_LINK_EMAIL);
        String displayName = stringAttribute(IDP_DISPLAY_NAME);
        JsonContractSupport.putTitle(details, support.message("emailLinkIdpTitle", displayName));
        if (context.attributes().get(BROKER_CONTEXT) instanceof BrokeredIdentityContext broker) {
            support.message("emailLinkIdp1", displayName, broker.getUsername(), realmDisplayName()).putIn(details, "instruction");
        }
        List<Map<String, Object>> links = new ArrayList<>();
        if (context.actionUri() != null) {
            String action = context.actionUri().toString();
            links.add(support.link("resend", action, "${doClickHere}", "${emailLinkIdp3}"));
            links.add(support.link("continue", JsonContractSupport.withoutStepSubmission(action),
                "${emailLinkIdp4}", "${doClickHere}", "${emailLinkIdp5}"));
        } else {
            details.put("handoff", "browser");
        }
        details.put("links", links);
        return details;
    }

    /**
     * The envelope shared by the IdP-linking pages: {@code pageId} and the
     * provider being linked. Without the brokered identity, which every one
     * of them is rendered with, the page stays on Keycloak's HTML.
     */
    private Map<String, Object> brokerPage(LoginFormsPages page) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", page.name());
        if (context.attributes().get(BROKER_CONTEXT) instanceof BrokeredIdentityContext broker
            && broker.getIdpConfig() != null
            && broker.getIdpConfig().getAlias() != null) {
            Map<String, Object> provider = new LinkedHashMap<>();
            provider.put("alias", broker.getIdpConfig().getAlias());
            provider.put("displayName", JsonContractSupport.firstNonBlank(stringAttribute(IDP_DISPLAY_NAME), broker.getIdpConfig().getAlias()));
            details.put("identityProvider", provider);
        } else {
            details.put("handoff", "browser");
        }
        if (context.actionUri() == null) {
            details.put("handoff", "browser");
        }
        return details;
    }

    /** A form with no fields, submitted by a button that posts {@code submitAction=value}. */
    private static Map<String, Object> submitActionForm(MessageText label, String value) {
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        label.putIn(form, "submitLabel");
        form.put("submitName", SUBMIT_ACTION);
        form.put("submitValue", value);
        form.put("fields", List.of());
        return form;
    }

    /** {@code realm.displayName} as the templates read it: the display name, else the realm's name. */
    private String realmDisplayName() {
        if (context.attributes().get("realm") instanceof RealmBean realm && realm.getDisplayName() != null) {
            return realm.getDisplayName();
        }
        return context.realm() != null ? context.realm().getName() : null;
    }

    /**
     * Terms and Conditions ({@code terms.ftl}), the TERMS_AND_CONDITIONS
     * required action. Keycloak's form has two submit buttons: {@code accept}
     * records the acceptance; {@code cancel} declines, which fails the
     * required action. Neither posts a field.
     */
    Map<String, Object> buildTermsDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("termsTitle"));
        Map<String, Object> terms = new LinkedHashMap<>();
        support.message("termsTitle").putIn(terms, "title");
        support.message("termsText").putIn(terms, "text");
        details.put("terms", terms);

        MessageText accept = support.message("doAccept");
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of());
        accept.putIn(form, "submitLabel");
        form.put("submitName", "accept");
        form.put("submitValue", accept.text());
        details.put("form", form);
        MessageText decline = support.message("doDecline");
        details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel", decline.text(), decline)));
        return details;
    }

    /**
     * Deleting a credential ({@code delete-credential.ftl}), the
     * application-initiated {@code delete_credential} action. {@code accept}
     * deletes it; {@code cancel-aia} cancels the action. The credential is the
     * one the action's parameter names; Keycloak passes its label.
     */
    Map<String, Object> buildDeleteCredentialDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        String label = stringAttribute("credentialLabel");
        if (label != null) {
            details.put("credentialLabel", label);
        }
        JsonContractSupport.putTitle(details, support.message("deleteCredentialTitle", label == null ? "" : label));
        support.message("deleteCredentialMessage", label == null ? "" : label).putIn(details, "instruction");

        MessageText confirm = support.message("doConfirmDelete");
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of());
        confirm.putIn(form, "submitLabel");
        form.put("submitName", "accept");
        form.put("submitValue", confirm.text());
        details.put("form", form);
        MessageText cancel = support.message("doCancel");
        details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel-aia", cancel.text(), cancel)));
        return details;
    }

    /**
     * Deleting the account ({@code delete-account-confirm.ftl}), the
     * {@code delete_account} action. The confirm button posts no field; when
     * the action is application-initiated ({@code triggered_from_aia}) a
     * {@code cancel-aia} button cancels it.
     */
    Map<String, Object> buildDeleteAccountDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("deleteAccountConfirm"));
        support.message("irreversibleAction").putIn(details, "instruction");
        JsonContractSupport.putTexts(details, "consequences", List.of(
            support.message("loggingOutImmediately"),
            support.message("errasingData")
        ));
        support.message("finalDeletionConfirmation").putIn(details, "finalConfirmation");

        // No submitName: the template's confirm button has no name, and
        // DeleteAccount.processAction reads no form field, so an empty POST
        // confirms (cancel-aia is handled before the action runs).
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of());
        support.message("doConfirmDelete").putIn(form, "submitLabel");
        details.put("form", form);
        if (Boolean.TRUE.equals(context.attributes().get("triggered_from_aia"))) {
            MessageText cancel = support.message("doCancel");
            details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel-aia", "true", cancel)));
        }
        return details;
    }

    /**
     * The attribute {@link JsonLoginFormsProvider} sets for {@code link-idp-action.ftl}:
     * the alias of the identity provider the {@code idp_link} action links,
     * which Keycloak keeps as the action's parameter rather than a form attribute.
     */
    static final String LINK_IDP_ALIAS = "unstyled.linkIdpAlias";

    /**
     * Linking an identity provider ({@code link-idp-action.ftl}), the
     * application-initiated {@code idp_link} action. The template's
     * {@code continue} button sends the user on to the provider;
     * {@code cancel-aia} cancels the action. Without the provider's alias or
     * the step's action the page stays on Keycloak's HTML.
     */
    Map<String, Object> buildLinkIdpActionDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        String alias = stringAttribute(LINK_IDP_ALIAS);
        if (alias == null || context.actionUri() == null) {
            details.put("handoff", "browser");
            return details;
        }
        Map<String, Object> provider = new LinkedHashMap<>();
        provider.put("alias", alias);
        String displayName = JsonContractSupport.firstNonBlank(stringAttribute(IDP_DISPLAY_NAME), alias);
        provider.put("displayName", displayName);
        details.put("identityProvider", provider);
        JsonContractSupport.putTitle(details, support.message("linkIdpActionTitle", displayName));

        MessageText proceed = support.message("doContinue");
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of());
        proceed.putIn(form, "submitLabel");
        form.put("submitName", "continue");
        form.put("submitValue", proceed.text());
        details.put("form", form);
        MessageText cancel = support.message("doCancel");
        details.put("secondaryActions", List.of(JsonContractSupport.secondaryAction("cancel-aia", cancel.text(), cancel)));
        return details;
    }

    /**
     * Organization selection ({@code select-organization.ftl}): a user who
     * belongs to several organizations picks the one to sign in to. Keycloak's
     * page lists the organizations as links; choosing one sets the hidden
     * {@code kc.org} field to its alias and posts the form. The contract
     * carries that as a required {@code kc.org} radio, one option per
     * organization.
     */
    Map<String, Object> buildSelectOrganizationDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        if (!(context.attributes().get("user") instanceof org.keycloak.email.freemarker.beans.ProfileBean user)
            || user.getOrganizations() == null || user.getOrganizations().isEmpty()) {
            details.put("handoff", "browser");
            return details;
        }
        MessageText title = support.message("organization.select");
        JsonContractSupport.putTitle(details, title);
        List<Map<String, Object>> organizations = new ArrayList<>();
        List<Map<String, Object>> options = new ArrayList<>();
        for (org.keycloak.forms.login.freemarker.model.OrganizationBean organization : user.getOrganizations()) {
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("alias", organization.getAlias());
            entry.put("name", organization.getName());
            entry.put("domains", organization.getDomains() == null ? List.of() : List.copyOf(organization.getDomains()));
            organizations.add(entry);
            Map<String, Object> option = new LinkedHashMap<>();
            option.put("value", organization.getAlias());
            option.put("label", organization.getName() == null ? organization.getAlias() : organization.getName());
            options.add(option);
        }
        details.put("organizations", organizations);

        Map<String, Object> field = JsonContractSupport.formField("kc.org", "radio", title, true, null, null);
        field.put("options", options);
        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("fields", List.of(field));
        support.message("doContinue").putIn(form, "submitLabel");
        details.put("form", form);
        return details;
    }

    /**
     * The SAML POST-binding auto-submit form. Keycloak would render an HTML
     * page whose onload submits a form to the SP's ACS; the JSON shape hands
     * the SPA everything it needs to build and submit that POST itself.
     */
    Map<String, Object> buildSamlPostFormDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        JsonContractSupport.putTitle(details, support.message("saml.post-form.title"));

        // Keycloak builds this bean inside the HTML render path we bypass, from
        // the form data (SAMLResponse/SAMLRequest/RelayState/url), so rebuild
        // it from the same source.
        SAMLPostFormBean bean = context.formData() != null ? new SAMLPostFormBean(context.formData()) : null;
        Map<String, Object> samlPost = new LinkedHashMap<>();
        boolean postable = bean != null
            && bean.getUrl() != null && !bean.getUrl().isBlank()
            && (bean.getSAMLRequest() != null || bean.getSAMLResponse() != null);
        if (postable) {
            samlPost.put("url", bean.getUrl());
            samlPost.put("binding", "POST");
            if (bean.getSAMLRequest() != null) {
                samlPost.put("SAMLRequest", bean.getSAMLRequest());
            }
            if (bean.getSAMLResponse() != null) {
                samlPost.put("SAMLResponse", bean.getSAMLResponse());
            }
            if (bean.getRelayState() != null) {
                samlPost.put("relayState", bean.getRelayState());
            }
        } else {
            // Without an ACS URL and a SAML message the SPA has nothing to
            // post; leave the page to Keycloak.
            details.put("handoff", "browser");
        }
        details.put("samlPost", samlPost);
        return details;
    }

    Map<String, Object> buildGenericTemplateDetails(String template) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("template", template);
        if (context.formData() != null && !context.formData().isEmpty()) {
            details.put("formData", JsonValueSanitizer.sanitizeFormData(context.formData()));
        }
        return details;
    }
}
