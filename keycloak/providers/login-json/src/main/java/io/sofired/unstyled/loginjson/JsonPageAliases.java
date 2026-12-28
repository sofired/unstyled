package io.sofired.unstyled.loginjson;

import org.keycloak.forms.login.LoginFormsPages;

final class JsonPageAliases {
    private JsonPageAliases() {
    }

    static String pageAlias(LoginFormsPages page) {
        return switch (page) {
            case LOGIN, LOGIN_USERNAME, LOGIN_PASSWORD -> "login";
            case REGISTER -> "register";
            case LOGIN_RESET_PASSWORD -> "reset-password";
            case LOGIN_UPDATE_PASSWORD -> "update-password";
            case LOGIN_TOTP, LOGIN_CONFIG_TOTP, LOGIN_RESET_OTP -> "otp";
            case LOGIN_WEBAUTHN -> "webauthn";
            case LOGIN_VERIFY_EMAIL -> "verify-email";
            case LOGIN_IDP_LINK_CONFIRM -> "idp-link-confirm";
            case LOGIN_IDP_LINK_CONFIRM_OVERRIDE -> "idp-link-override";
            case LOGIN_IDP_LINK_EMAIL -> "idp-link-email";
            case OAUTH_GRANT -> "oauth-grant";
            case INFO -> "info";
            case ERROR -> "error";
            case ERROR_WEBAUTHN -> "webauthn-error";
            case LOGIN_UPDATE_PROFILE, IDP_REVIEW_USER_PROFILE, UPDATE_EMAIL -> "update-profile";
            case LOGIN_PAGE_EXPIRED -> "expired";
            case CODE -> "code";
            case X509_CONFIRM -> "x509-confirm";
            case SAML_POST_FORM -> "saml-post-form";
            case LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE -> "device-verify-user-code";
            case LOGIN_RECOVERY_AUTHN_CODES_INPUT -> "recovery-codes";
            case LOGIN_RECOVERY_AUTHN_CODES_CONFIG -> "recovery-codes-config";
            case FRONTCHANNEL_LOGOUT -> "frontchannel-logout";
            case LOGOUT_CONFIRM -> "logout-confirm";
            case LOGIN_SELECT_AUTHENTICATOR -> "select-authenticator";
        };
    }

    static String templateAlias(String template) {
        return switch (template) {
            case "webauthn-register.ftl" -> "webauthn-register";
            case "select-authenticator.ftl", "login-select-authenticator.ftl" -> "select-authenticator";
            case "login-recovery-authn-code-input.ftl" -> "recovery-codes";
            case "login-recovery-authn-code-config.ftl" -> "recovery-codes-config";
            case "saml-post-form.ftl" -> "saml-post-form";
            case "info.ftl" -> "info";
            case "error.ftl" -> "error";
            case "terms.ftl" -> "terms";
            case "delete-credential.ftl" -> "delete-credential";
            case "delete-account-confirm.ftl" -> "delete-account-confirm";
            case "select-organization.ftl" -> "select-organization";
            case "link-idp-action.ftl" -> "link-idp-action";
            default -> "custom-form";
        };
    }
}
