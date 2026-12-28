package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.AuthenticationContextBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodeInputLoginBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodesBean;
import org.keycloak.forms.login.freemarker.model.TotpBean;
import org.keycloak.forms.login.freemarker.model.TotpLoginBean;
import org.keycloak.forms.login.freemarker.model.WebAuthnAuthenticatorsBean;

final class JsonAuthenticatorPageBuilder {
    private final JsonProviderContext context;
    private final JsonContractSupport support;

    JsonAuthenticatorPageBuilder(JsonProviderContext context, JsonContractSupport support) {
        this.context = context;
        this.support = support;
    }

    Map<String, Object> buildTotpLoginDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_TOTP.name());
        details.put("links", support.signInLinks(true));
        TotpLoginBean totpLogin = context.findAttributeValue(TotpLoginBean.class);
        AuthenticationContextBean authContext = context.findAttributeValue(AuthenticationContextBean.class);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doLogIn}"));

        List<Map<String, Object>> fields = new ArrayList<>();
        // OTPFormAuthenticator reads the code from "otp" (login-otp.ftl).
        // Keycloak reports a wrong code under "totp"; PageMessages
        // puts that under fieldErrors.otp so it matches this field. Never echo it.
        fields.add(JsonContractSupport.formField("otp", "text", support.resolveText("${loginOtpOneTime}"), true, "one-time-code", null));

        if (totpLogin != null && totpLogin.getUserOtpCredentials() != null && totpLogin.getUserOtpCredentials().size() > 1) {
            fields.add(JsonContractSupport.formField("selectedCredentialId", "select", support.resolveText("${loginCredential}"), true, null, totpLogin.getSelectedCredentialId()));

            List<Map<String, Object>> options = new ArrayList<>();
            for (TotpLoginBean.OTPCredential credential : totpLogin.getUserOtpCredentials()) {
                Map<String, Object> option = new LinkedHashMap<>();
                option.put("id", credential.getId());
                option.put("label", credential.getUserLabel());
                options.add(option);
            }
            details.put("credentialOptions", options);
        }

        form.put("fields", fields);
        details.put("form", form);

        if (authContext != null) {
            details.put("showTryAnotherWayLink", authContext.showTryAnotherWayLink());
            details.put("showUsername", authContext.showUsername());
            details.put("showResetCredentials", authContext.showResetCredentials());
            details.put("attemptedUsername", authContext.getAttemptedUsername());

            if (authContext.showTryAnotherWayLink()) {
                details.put("secondaryActions", List.of(tryAnotherWay()));
            }
        }

        return details;
    }

    /**
     * OTP reset ({@code login-reset-otp.ftl}): during a password reset, the
     * user picks which of their OTP devices to remove. The template posts
     * {@code selectedCredentialId}, one radio per device, with Keycloak's
     * selection checked. Reached only when the reset flow's Reset OTP step
     * removes one device and the user has more than one.
     */
    Map<String, Object> buildResetOtpDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_RESET_OTP.name());
        TotpLoginBean devices = context.attributes().get("configuredOtpCredentials") instanceof TotpLoginBean bean ? bean : null;
        if (devices == null || devices.getUserOtpCredentials() == null || devices.getUserOtpCredentials().isEmpty()) {
            details.put("handoff", "browser");
            return details;
        }
        details.put("instruction", support.resolveText("${otp-reset-description}"));

        List<Map<String, Object>> options = new ArrayList<>();
        for (TotpLoginBean.OTPCredential credential : devices.getUserOtpCredentials()) {
            Map<String, Object> option = new LinkedHashMap<>();
            option.put("value", credential.getId());
            option.put("label", credential.getUserLabel() == null || credential.getUserLabel().isBlank()
                ? credential.getId() : credential.getUserLabel());
            options.add(option);
        }
        Map<String, Object> field = JsonContractSupport.formField(
            "selectedCredentialId", "radio", support.resolveText("${otp-reset-description}"), true, null,
            devices.getSelectedCredentialId()
        );
        field.put("options", options);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doSubmit}"));
        form.put("fields", List.of(field));
        details.put("form", form);
        return details;
    }

    Map<String, Object> buildTotpConfigDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("pageId", LoginFormsPages.LOGIN_CONFIG_TOTP.name());
        TotpBean totp = context.findAttributeValue(TotpBean.class);

        if (totp != null) {
            details.put("setup", buildTotpSetup(totp));
        }

        // Mirrors login-config-totp.ftl: the code, the hidden secret and mode
        // UpdateTotp reads back, the device label, and "sign out other devices".
        List<Map<String, Object>> fields = new ArrayList<>();
        fields.add(JsonContractSupport.formField("totp", "text", support.resolveText("${authenticatorCode}"), true, "one-time-code", null));
        if (totp != null) {
            fields.add(JsonContractSupport.formField("totpSecret", "hidden", null, true, null, totp.getTotpSecret()));
        }
        if (context.attributes().get("mode") instanceof String mode && !mode.isBlank()) {
            fields.add(JsonContractSupport.formField("mode", "hidden", null, false, null, mode));
        }
        fields.add(JsonContractSupport.formField("userLabel", "text", support.resolveText("${loginTotpDeviceName}"), false, null, support.firstFormValue("userLabel")));
        Map<String, Object> logoutSessions = JsonContractSupport.formField(
            "logout-sessions", "checkbox", support.resolveText("${logoutOtherSessions}"), false, null, "on"
        );
        logoutSessions.put("checked", true);
        fields.add(logoutSessions);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doSubmit}"));
        form.put("fields", fields);
        details.put("form", form);

        if (context.attributes().containsKey("isAppInitiatedAction")) {
            details.put("secondaryActions", List.of(Map.of(
                "name", "cancel-aia",
                "type", "submit",
                "label", support.resolveText("${doCancel}"),
                "value", "true"
            )));
        }
        return details;
    }

    /**
     * WebAuthn registration ({@code webauthn-register.ftl}), used by both the
     * {@code webauthn-register} and {@code webauthn-register-passwordless}
     * required actions: they differ only in the policy behind the options.
     * The fields are exactly what {@code WebAuthnRegister.processAction}
     * reads. The authenticator's label is an ordinary field rather than
     * Keycloak's native {@code prompt()}.
     */
    Map<String, Object> buildWebAuthnRegisterDetails(String template) {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        details.put("mode", "register");

        Map<String, Object> publicKey = JsonWebAuthnOptions.creationOptions(context.attributes());
        if (publicKey != null) {
            details.put("webauthn", webauthnBlock("create", publicKey));
        } else {
            // Without a challenge the browser cannot create a credential.
            details.put("handoff", "browser");
        }

        List<Map<String, Object>> fields = new ArrayList<>();
        fields.add(hidden("clientDataJSON"));
        fields.add(hidden("attestationObject"));
        fields.add(hidden("publicKeyCredentialId"));
        fields.add(hidden("transports"));
        fields.add(hidden("error"));
        fields.add(JsonContractSupport.formField(
            "authenticatorLabel", "text", support.resolveText("${webauthn-registration-init-label-prompt}"), false, null,
            JsonContractSupport.firstNonBlank(
                support.firstFormValue("authenticatorLabel"),
                support.resolveText("${webauthn-registration-init-label}")
            )
        ));
        Map<String, Object> logoutSessions = JsonContractSupport.formField(
            "logout-sessions", "checkbox", support.resolveText("${logoutOtherSessions}"), false, null, "on"
        );
        logoutSessions.put("checked", true);
        fields.add(logoutSessions);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doRegisterSecurityKey}"));
        form.put("fields", fields);
        details.put("form", form);

        // webauthn-register.ftl offers cancel only for an application-initiated
        // action that is not a retry after an error.
        if (context.attributes().containsKey("isAppInitiatedAction") && !context.attributes().containsKey("isSetRetry")) {
            details.put("secondaryActions", List.of(cancelAia()));
        }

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
     * WebAuthn sign-in ({@code LOGIN_WEBAUTHN}), for both the 2FA and the
     * passwordless authenticator. The fields are exactly what
     * {@code WebAuthnAuthenticator.action} reads; {@code authn_use_chk} in
     * Keycloak's template is never posted, it only feeds allowCredentials.
     */
    Map<String, Object> buildWebAuthnDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        WebAuthnAuthenticatorsBean authenticatorsBean = context.findAttributeValue(WebAuthnAuthenticatorsBean.class);

        Map<String, Object> publicKey = JsonWebAuthnOptions.requestOptions(context.attributes(), authenticatorsBean);
        if (publicKey != null) {
            Map<String, Object> webauthn = webauthnBlock("get", publicKey);
            webauthn.put("isUserIdentified", JsonWebAuthnOptions.isUserIdentified(context.attributes()));
            details.put("webauthn", webauthn);
        } else {
            details.put("handoff", "browser");
        }

        // webauthn-authenticate.ftl offers registration, without login.ftl's
        // password-credential condition.
        details.put("links", support.accountLinks(true, false, false));

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${webauthn-doAuthenticate}"));
        form.put("fields", List.of(
            hidden("clientDataJSON"),
            hidden("authenticatorData"),
            hidden("signature"),
            hidden("credentialId"),
            hidden("userHandle"),
            hidden("error")
        ));
        details.put("form", form);

        if (authenticatorsBean != null && authenticatorsBean.getAuthenticators() != null) {
            List<Map<String, Object>> authenticators = new ArrayList<>();
            for (WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean authenticator : authenticatorsBean.getAuthenticators()) {
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("credentialId", authenticator.getCredentialId());
                entry.put("label", support.resolveText(authenticator.getLabel()));
                entry.put("createdAt", authenticator.getCreatedAt());
                if (authenticator.getTransports() != null) {
                    entry.put("transports", authenticator.getTransports().getDisplayNameProperties());
                    entry.put("transportIcon", authenticator.getTransports().getIconClass());
                }
                authenticators.add(entry);
            }
            details.put("authenticators", authenticators);
        }
        if (context.attributes().get("shouldDisplayAuthenticators") instanceof Boolean display) {
            details.put("shouldDisplayAuthenticators", display);
        }

        return details;
    }

    /**
     * The WebAuthn error page ({@code ERROR_WEBAUTHN}, {@code webauthn-error.ftl}).
     * Its retry posts {@code authenticationExecution} and
     * {@code isSetRetry=retry} ({@code try-again} is a plain button, never
     * posted). During an application-initiated action it also offers
     * {@code cancel-aia}, which Keycloak checks before running the action, so
     * it can share the retry form.
     */
    Map<String, Object> buildWebAuthnErrorDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());

        String execution = context.execution();
        if (execution == null || execution.isBlank()) {
            // The retry cannot name the step to restart.
            details.put("handoff", "browser");
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doTryAgain}"));
        form.put("fields", List.of(
            JsonContractSupport.formField("authenticationExecution", "hidden", null, true, null, execution),
            JsonContractSupport.formField("isSetRetry", "hidden", null, true, null, "retry")
        ));
        details.put("form", form);

        if (context.attributes().containsKey("isAppInitiatedAction")) {
            details.put("secondaryActions", List.of(cancelAia()));
        }
        return details;
    }

    private static Map<String, Object> webauthnBlock(String ceremony, Map<String, Object> publicKey) {
        Map<String, Object> webauthn = new LinkedHashMap<>();
        webauthn.put("ceremony", ceremony);
        webauthn.put("publicKey", publicKey);
        return webauthn;
    }

    /** A hidden field the SPA fills from the WebAuthn result before submitting. */
    private static Map<String, Object> hidden(String name) {
        return JsonContractSupport.formField(name, "hidden", null, false, null, null);
    }

    /** A hidden field Keycloak's template fills in, submitted unchanged. */
    private static Map<String, Object> hidden(String name, String value) {
        return JsonContractSupport.formField(name, "hidden", null, false, null, value);
    }

    private Map<String, Object> cancelAia() {
        Map<String, Object> action = new LinkedHashMap<>();
        action.put("name", "cancel-aia");
        action.put("type", "submit");
        action.put("label", support.resolveText("${doCancel}"));
        action.put("value", "true");
        return action;
    }

    Map<String, Object> buildSelectAuthenticatorDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        AuthenticationContextBean authContext = context.findAttributeValue(AuthenticationContextBean.class);

        Map<String, Object> field = JsonContractSupport.formField(
            "authenticationExecution",
            "select",
            support.resolveText("${loginChooseAuthenticator}"),
            true,
            null,
            support.firstFormValue("authenticationExecution")
        );
        List<Map<String, Object>> fieldOptions = new ArrayList<>();
        field.put("options", fieldOptions);

        if (authContext != null) {
            details.put("showTryAnotherWayLink", authContext.showTryAnotherWayLink());
            details.put("showUsername", authContext.showUsername());
            details.put("showResetCredentials", authContext.showResetCredentials());
            details.put("attemptedUsername", authContext.getAttemptedUsername());

            // select-authenticator.ftl renders one button per option, each
            // posting authenticationExecution with the option's execution id;
            // its display name and help text are message keys.
            List<Map<String, Object>> options = new ArrayList<>();
            for (org.keycloak.authentication.AuthenticationSelectionOption option : authContext.getAuthenticationSelections()) {
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("executionId", option.getAuthExecId());
                entry.put("displayName", option.getDisplayName());
                entry.put("helpText", option.getHelpText());
                entry.put("iconCssClass", option.getIconCssClass());
                entry.put("label", messageKey(option.getDisplayName()));
                entry.put("description", messageKey(option.getHelpText()));
                options.add(entry);

                Map<String, Object> choice = new LinkedHashMap<>();
                choice.put("value", option.getAuthExecId());
                choice.put("label", messageKey(option.getDisplayName()));
                fieldOptions.add(choice);
            }
            details.put("options", options);
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doContinue}"));
        form.put("fields", List.of(field));
        details.put("form", form);

        return details;
    }

    Map<String, Object> buildRecoveryCodeInputDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        RecoveryAuthnCodeInputLoginBean bean = context.findAttributeValue(RecoveryAuthnCodeInputLoginBean.class);

        if (bean != null) {
            details.put("remainingCodeCount", bean.getCodeNumber());
        }

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${doLogIn}"));
        form.put("fields", List.of(
            JsonContractSupport.formField(
                "recoveryCodeInput",
                "text",
                // As the template: "Recovery code #N", with the number Keycloak asks for.
                bean != null
                    ? support.formatMessage("auth-recovery-code-prompt", String.valueOf(bean.getCodeNumber()))
                    : support.resolveText("${recovery-authn-codes-display-name}"),
                true,
                "one-time-code",
                support.firstFormValue("recoveryCodeInput")
            )
        ));
        details.put("form", form);

        // The layout's "try another way" form, as on the OTP page.
        AuthenticationContextBean authContext = context.findAttributeValue(AuthenticationContextBean.class);
        if (authContext != null && authContext.showTryAnotherWayLink()) {
            details.put("showTryAnotherWayLink", true);
            details.put("secondaryActions", List.of(tryAnotherWay()));
        }
        return details;
    }

    /**
     * Recovery-code setup ({@code login-recovery-authn-code-config.ftl}): the
     * generated codes to show, and the form that saves them. Keycloak stores
     * the codes the form posts back ({@code generatedRecoveryAuthnCodes},
     * comma-separated, with {@code generatedAt} and {@code userLabel}), so
     * they travel as hidden fields. The confirmation checkbox sits outside
     * Keycloak's form: it only enables the save button, and Keycloak does not
     * read it.
     */
    Map<String, Object> buildRecoveryCodesConfigDetails() {
        Map<String, Object> details = new LinkedHashMap<>(support.buildCommonContext());
        RecoveryAuthnCodesBean bean = context.findAttributeValue(RecoveryAuthnCodesBean.class);
        if (bean == null) {
            details.put("handoff", "browser");
            return details;
        }
        details.put("generatedAt", bean.getGeneratedAt());
        details.put("recoveryCodes", bean.getGeneratedRecoveryAuthnCodesList());

        List<Map<String, Object>> fields = new ArrayList<>();
        fields.add(hidden("generatedRecoveryAuthnCodes", bean.getGeneratedRecoveryAuthnCodesAsString()));
        fields.add(hidden("generatedAt", String.valueOf(bean.getGeneratedAt())));
        fields.add(hidden("userLabel", support.resolveText("${recovery-codes-label-default}")));
        fields.add(JsonContractSupport.formField(
            "kcRecoveryCodesConfirmationCheck", "checkbox",
            support.resolveText("${recovery-codes-confirmation-message}"), true, null, "on"
        ));
        Map<String, Object> logoutSessions = JsonContractSupport.formField(
            "logout-sessions", "checkbox", support.resolveText("${logoutOtherSessions}"), false, null, "on"
        );
        logoutSessions.put("checked", true);
        fields.add(logoutSessions);

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", support.resolveText("${recovery-codes-action-complete}"));
        form.put("fields", fields);
        details.put("form", form);

        if (context.attributes().containsKey("isAppInitiatedAction")) {
            Map<String, Object> cancel = cancelAia();
            cancel.put("label", support.resolveText("${recovery-codes-action-cancel}"));
            details.put("secondaryActions", List.of(cancel));
        }
        return details;
    }

    /** A Keycloak message key resolved, as the templates' {@code msg(key)}; null stays null. */
    private String messageKey(String key) {
        return key == null || key.isBlank() ? null : support.resolveText("${" + key + "}");
    }

    private Map<String, Object> tryAnotherWay() {
        Map<String, Object> action = new LinkedHashMap<>();
        action.put("name", "tryAnotherWay");
        action.put("type", "submit");
        action.put("label", support.resolveText("${doTryAnotherWay}"));
        action.put("value", "on");
        return action;
    }

    private Map<String, Object> buildTotpSetup(TotpBean totp) {
        Map<String, Object> setup = new LinkedHashMap<>();
        setup.put("enabled", totp.isEnabled());
        setup.put("secretEncoded", totp.getTotpSecretEncoded());
        setup.put("qrCode", totp.getTotpSecretQrCode());
        setup.put("manualUrl", totp.getManualUrl());
        setup.put("qrUrl", totp.getQrUrl());
        setup.put("supportedApplications", totp.getSupportedApplications());
        setup.put("policy", JsonContractSupport.otpPolicy(totp.getPolicy()));
        return setup;
    }
}
