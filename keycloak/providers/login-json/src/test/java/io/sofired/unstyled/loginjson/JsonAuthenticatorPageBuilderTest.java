package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.keycloak.authentication.AuthenticationSelectionOption;
import org.keycloak.forms.login.freemarker.model.AuthenticationContextBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodeInputLoginBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodesBean;
import org.keycloak.forms.login.freemarker.model.TotpBean;
import org.keycloak.forms.login.freemarker.model.TotpLoginBean;
import org.keycloak.forms.login.freemarker.model.WebAuthnAuthenticatorsBean;
import org.keycloak.models.OTPPolicy;

final class JsonAuthenticatorPageBuilderTest {
    @Test
    void buildTotpLoginDetailsIncludesCredentialOptionsAndSecondaryAction() {
        TotpLoginBean.OTPCredential credentialOne = mock(TotpLoginBean.OTPCredential.class);
        when(credentialOne.getId()).thenReturn("cred-1");
        when(credentialOne.getUserLabel()).thenReturn("Phone");
        TotpLoginBean.OTPCredential credentialTwo = mock(TotpLoginBean.OTPCredential.class);
        when(credentialTwo.getId()).thenReturn("cred-2");
        when(credentialTwo.getUserLabel()).thenReturn("Tablet");

        TotpLoginBean totpLogin = mock(TotpLoginBean.class);
        when(totpLogin.getUserOtpCredentials()).thenReturn(List.of(credentialOne, credentialTwo));
        when(totpLogin.getSelectedCredentialId()).thenReturn("cred-2");

        AuthenticationContextBean authContext = mock(AuthenticationContextBean.class);
        when(authContext.showTryAnotherWayLink()).thenReturn(true);
        when(authContext.showUsername()).thenReturn(true);
        when(authContext.showResetCredentials()).thenReturn(false);
        when(authContext.getAttemptedUsername()).thenReturn("flowuser");

        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("totp", "123456");

        JsonAuthenticatorPageBuilder builder = builder(
            JsonTestSupport.context(
                "exec-otp",
                false,
                null,
                null,
                null,
                null,
                formData,
                Map.of("totpLogin", totpLogin, "auth", authContext)
            )
        );

        Map<String, Object> details = builder.buildTotpLoginDetails();

        assertEquals("LOGIN_TOTP", details.get("pageId"));
        assertEquals("flowuser", details.get("attemptedUsername"));
        assertTrue((Boolean) details.get("showTryAnotherWayLink"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(details);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> credentialOptions = (List<Map<String, Object>>) details.get("credentialOptions");
        assertEquals("cred-1", credentialOptions.get(0).get("id"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> secondaryActions = (List<Map<String, Object>>) details.get("secondaryActions");
        assertEquals("tryAnotherWay", secondaryActions.get(0).get("name"));

        // OTPFormAuthenticator reads "otp" (login-otp.ftl), and the submitted
        // code is never echoed back.
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) details.get("form")).get("fields");
        assertEquals(List.of("otp", "selectedCredentialId"), fields.stream().map(field -> (String) field.get("name")).toList());
        assertFalse(fields.get(0).containsKey("value"));
    }

    @Test
    void buildTotpConfigDetailsIncludesSetupMetadata() {
        OTPPolicy policy = mock(OTPPolicy.class);
        when(policy.getType()).thenReturn("totp");
        when(policy.getAlgorithm()).thenReturn("HmacSHA1");
        when(policy.getDigits()).thenReturn(6);
        when(policy.getPeriod()).thenReturn(30);
        when(policy.getLookAheadWindow()).thenReturn(1);
        when(policy.getInitialCounter()).thenReturn(0);
        when(policy.isCodeReusable()).thenReturn(false);

        TotpBean totp = mock(TotpBean.class);
        when(totp.isEnabled()).thenReturn(true);
        when(totp.getTotpSecretEncoded()).thenReturn("ABC123");
        when(totp.getTotpSecretQrCode()).thenReturn("data:image/png;base64,qr");
        when(totp.getManualUrl()).thenReturn("otpauth://manual");
        when(totp.getQrUrl()).thenReturn("otpauth://qr");
        when(totp.getSupportedApplications()).thenReturn(List.of("Google Authenticator"));
        when(totp.getPolicy()).thenReturn(policy);
        when(totp.getTotpSecret()).thenReturn("raw-secret");

        JsonAuthenticatorPageBuilder builder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                new MultivaluedHashMap<>(),
                Map.of("totp", totp, "mode", "manual")
            )
        );

        Map<String, Object> details = builder.buildTotpConfigDetails();

        assertEquals("LOGIN_CONFIG_TOTP", details.get("pageId"));
        @SuppressWarnings("unchecked")
        Map<String, Object> setup = (Map<String, Object>) details.get("setup");
        assertEquals("ABC123", setup.get("secretEncoded"));
        @SuppressWarnings("unchecked")
        Map<String, Object> setupPolicy = (Map<String, Object>) setup.get("policy");
        assertEquals("totp", setupPolicy.get("type"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) ((Map<?, ?>) details.get("form")).get("fields");
        // Every field login-config-totp.ftl submits, so the SPA can complete it.
        assertEquals(
            List.of("totp", "totpSecret", "mode", "userLabel", "logout-sessions"),
            fields.stream().map(field -> (String) field.get("name")).toList()
        );
        assertEquals("hidden", fields.get(1).get("type"));
        assertEquals("raw-secret", fields.get(1).get("value"));
        assertEquals("manual", fields.get(2).get("value"));
        assertEquals(true, fields.get(4).get("checked"));
        assertFalse(details.containsKey("secondaryActions"));
    }

    @Test
    void buildTotpConfigDetailsOffersCancelForAppInitiatedActions() {
        JsonAuthenticatorPageBuilder builder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                new MultivaluedHashMap<>(),
                Map.of("isAppInitiatedAction", true)
            )
        );

        Map<String, Object> details = builder.buildTotpConfigDetails();

        JsonTestSupport.assertSecondaryActionsMatchSchema(details);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> secondaryActions = (List<Map<String, Object>>) details.get("secondaryActions");
        assertEquals("cancel-aia", secondaryActions.get(0).get("name"));
        assertEquals("true", secondaryActions.get(0).get("value"));
    }

    @Test
    void buildWebAuthnDetailsCarriesRequestOptionsAndTheFieldsKeycloakReads() {
        WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean.TransportsBean transports =
            mock(WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean.TransportsBean.class);
        when(transports.getDisplayNameProperties()).thenReturn(Set.of("usb"));
        when(transports.getIconClass()).thenReturn("kcUsb");
        WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean authenticator =
            mock(WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean.class);
        when(authenticator.getCredentialId()).thenReturn("cred-1");
        when(authenticator.getLabel()).thenReturn("Security Key");
        when(authenticator.getCreatedAt()).thenReturn("2026-03-25T00:00:00Z");
        when(authenticator.getTransports()).thenReturn(transports);
        WebAuthnAuthenticatorsBean authenticators = mock(WebAuthnAuthenticatorsBean.class);
        when(authenticators.getAuthenticators()).thenReturn(List.of(authenticator));

        // The attributes WebAuthnAuthenticator.authenticate sets.
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("challenge", "Y2hhbGxlbmdl");
        attributes.put("rpId", "localhost");
        attributes.put("createTimeout", 30);
        attributes.put("userVerification", "preferred");
        attributes.put("isUserIdentified", true);
        attributes.put("shouldDisplayAuthenticators", true);
        attributes.put("authenticators", authenticators);

        Map<String, Object> webAuthn = builder(webAuthnContext("exec-1", attributes)).buildWebAuthnDetails();

        assertFalse(webAuthn.containsKey("handoff"));
        @SuppressWarnings("unchecked")
        Map<String, Object> block = (Map<String, Object>) webAuthn.get("webauthn");
        assertEquals("get", block.get("ceremony"));
        assertEquals(true, block.get("isUserIdentified"));
        assertEquals(Map.of(
            "challenge", "Y2hhbGxlbmdl",
            "rpId", "localhost",
            "timeout", 30000L,
            "userVerification", "preferred",
            "allowCredentials", List.of(Map.of("type", "public-key", "id", "cred-1"))
        ), block.get("publicKey"));
        assertEquals(
            List.of("clientDataJSON", "authenticatorData", "signature", "credentialId", "userHandle", "error"),
            fieldNames(webAuthn)
        );
        assertTrue(fields(webAuthn).stream().allMatch(field -> "hidden".equals(field.get("type"))));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> authenticatorsList = (List<Map<String, Object>>) webAuthn.get("authenticators");
        assertEquals("cred-1", authenticatorsList.get(0).get("credentialId"));
        assertEquals(Set.of("usb"), authenticatorsList.get(0).get("transports"));
        assertEquals(true, webAuthn.get("shouldDisplayAuthenticators"));
    }

    @Test
    void passwordlessSignInListsNoCredentialsSoTheBrowserOffersDiscoverableOnes() {
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("challenge", "Y2hhbGxlbmdl");
        attributes.put("rpId", "localhost");
        attributes.put("createTimeout", 0);
        attributes.put("userVerification", "not specified");
        attributes.put("isUserIdentified", false);

        Map<String, Object> webAuthn = builder(webAuthnContext("exec-1", attributes)).buildWebAuthnDetails();

        @SuppressWarnings("unchecked")
        Map<String, Object> block = (Map<String, Object>) webAuthn.get("webauthn");
        assertEquals(false, block.get("isUserIdentified"));
        // No timeout (0) and no userVerification ("not specified").
        assertEquals(Map.of("challenge", "Y2hhbGxlbmdl", "rpId", "localhost", "allowCredentials", List.of()), block.get("publicKey"));
    }

    @Test
    void webAuthnPagesWithoutAChallengeAreHandedToTheBrowser() {
        assertEquals("browser", builder(webAuthnContext("exec-1", Map.of())).buildWebAuthnDetails().get("handoff"));
        assertEquals("browser", builder(webAuthnContext(null, Map.of()))
            .buildWebAuthnRegisterDetails("webauthn-register.ftl").get("handoff"));
    }

    @Test
    void buildWebAuthnRegisterDetailsCarriesCreationOptionsAndTheFieldsKeycloakReads() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("password", "secret");

        // The attributes WebAuthnRegister.requiredActionChallenge sets.
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("challenge", "Y2hhbGxlbmdl");
        attributes.put("userid", "dXNlci0x");
        attributes.put("username", "alice");
        attributes.put("rpEntityName", "keycloak");
        attributes.put("rpId", "localhost");
        attributes.put("signatureAlgorithms", List.of(-7L, -257L));
        attributes.put("attestationConveyancePreference", "not specified");
        attributes.put("authenticatorAttachment", "platform");
        attributes.put("requireResidentKey", "Yes");
        attributes.put("userVerificationRequirement", "required");
        attributes.put("createTimeout", 60L);
        attributes.put("excludeCredentialIds", "old-1,old-2");
        attributes.put("isAppInitiatedAction", true);

        JsonProviderContext context = JsonTestSupport.context(
            null, false, null, null, null, null, formData, attributes
        );
        Map<String, Object> register = builder(context).buildWebAuthnRegisterDetails("webauthn-register.ftl");

        assertEquals("register", register.get("mode"));
        assertFalse(register.containsKey("handoff"));
        @SuppressWarnings("unchecked")
        Map<String, Object> block = (Map<String, Object>) register.get("webauthn");
        assertEquals("create", block.get("ceremony"));
        Map<String, Object> expected = new java.util.LinkedHashMap<>();
        expected.put("challenge", "Y2hhbGxlbmdl");
        expected.put("rp", Map.of("id", "localhost", "name", "keycloak"));
        expected.put("user", Map.of("id", "dXNlci0x", "name", "alice", "displayName", "alice"));
        expected.put("pubKeyCredParams", List.of(
            Map.of("type", "public-key", "alg", -7L),
            Map.of("type", "public-key", "alg", -257L)
        ));
        expected.put("authenticatorSelection", Map.of(
            "authenticatorAttachment", "platform",
            "requireResidentKey", true,
            "residentKey", "required",
            "userVerification", "required"
        ));
        expected.put("timeout", 60000L);
        expected.put("excludeCredentials", List.of(
            Map.of("type", "public-key", "id", "old-1"),
            Map.of("type", "public-key", "id", "old-2")
        ));
        // attestation is "not specified", so it is omitted.
        assertEquals(expected, block.get("publicKey"));

        assertEquals(
            List.of("clientDataJSON", "attestationObject", "publicKeyCredentialId", "transports", "error",
                "authenticatorLabel", "logout-sessions"),
            fieldNames(register)
        );
        Map<String, Object> label = fields(register).get(5);
        assertEquals("text", label.get("type"));
        // The template formatter echoes the message key.
        assertEquals("webauthn-registration-init-label", label.get("value"));
        assertEquals("checkbox", fields(register).get(6).get("type"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(register);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> actions = (List<Map<String, Object>>) register.get("secondaryActions");
        assertEquals("cancel-aia", actions.get(0).get("name"));
        @SuppressWarnings("unchecked")
        Map<String, Object> echoed = (Map<String, Object>) register.get("formData");
        assertFalse(echoed.containsKey("password"));
    }

    @Test
    void registrationRetryOffersNoCancelAndKeepsATypedLabel() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("authenticatorLabel", "My Key");
        Map<String, Object> attributes = new java.util.HashMap<>();
        attributes.put("challenge", "Y2hhbGxlbmdl");
        attributes.put("userid", "dXNlci0x");
        attributes.put("username", "alice");
        attributes.put("isAppInitiatedAction", true);
        attributes.put("isSetRetry", "retry");

        Map<String, Object> register = builder(JsonTestSupport.context(
            null, false, null, null, null, null, formData, attributes
        )).buildWebAuthnRegisterDetails("webauthn-register.ftl");

        assertFalse(register.containsKey("secondaryActions"));
        assertEquals("My Key", fields(register).get(5).get("value"));
        @SuppressWarnings("unchecked")
        Map<String, Object> publicKey = (Map<String, Object>) ((Map<String, Object>) register.get("webauthn")).get("publicKey");
        // An empty algorithm list means ES256, as webauthnRegister.js does.
        assertEquals(List.of(Map.of("type", "public-key", "alg", -7L)), publicKey.get("pubKeyCredParams"));
        assertEquals(List.of(), publicKey.get("excludeCredentials"));
    }

    @Test
    void buildWebAuthnErrorDetailsRetriesTheExecutionAndOffersCancelDuringAnAia() {
        Map<String, Object> error = builder(webAuthnContext("exec-9", Map.of("isAppInitiatedAction", true)))
            .buildWebAuthnErrorDetails();

        assertFalse(error.containsKey("handoff"));
        assertFalse(error.containsKey("summary"));
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) error.get("form");
        assertEquals("doTryAgain", form.get("submitLabel"));
        assertEquals(List.of("authenticationExecution", "isSetRetry"), fieldNames(error));
        assertEquals("exec-9", fields(error).get(0).get("value"));
        assertEquals("retry", fields(error).get(1).get("value"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(error);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> actions = (List<Map<String, Object>>) error.get("secondaryActions");
        assertEquals("cancel-aia", actions.get(0).get("name"));

        Map<String, Object> plain = builder(webAuthnContext("exec-9", Map.of())).buildWebAuthnErrorDetails();
        assertFalse(plain.containsKey("secondaryActions"));
        assertEquals("browser", builder(webAuthnContext(null, Map.of())).buildWebAuthnErrorDetails().get("handoff"));
    }

    @Test
    void webAuthnSignInLinksToRegistrationWithoutThePasswordCondition() {
        org.keycloak.forms.login.freemarker.model.UrlBean url = mock(org.keycloak.forms.login.freemarker.model.UrlBean.class);
        when(url.getRegistrationUrl()).thenReturn("/realms/r/login-actions/registration?client_id=app&tab_id=t1");
        when(url.getLoginResetCredentialsUrl()).thenReturn("/realms/r/login-actions/reset-credentials?client_id=app&tab_id=t1");
        org.keycloak.forms.login.freemarker.model.RealmBean passwordless = mock(org.keycloak.forms.login.freemarker.model.RealmBean.class);
        when(passwordless.isPassword()).thenReturn(false);
        Map<String, Object> attributes = Map.of("challenge", "Y2hhbGxlbmdl", "rpId", "localhost", "url", url, "realm", passwordless);

        Map<String, Object> webAuthn = builder(JsonTestSupport.context(
            "exec-1", false, null, JsonTestSupport.realm("test-realm", true, false), null, null,
            new MultivaluedHashMap<>(), attributes
        )).buildWebAuthnDetails();

        assertEquals(
            List.of(Map.of("type", "register", "url", "/realms/r/login-actions/registration?client_id=app&tab_id=t1", "label", "doRegister", "labelKey", "doRegister")),
            webAuthn.get("links")
        );
    }

    @Test
    void otpResetOffersEachDeviceAsARadioWithKeycloaksSelection() {
        TotpLoginBean.OTPCredential phone = mock(TotpLoginBean.OTPCredential.class);
        when(phone.getId()).thenReturn("cred-phone");
        when(phone.getUserLabel()).thenReturn("phone");
        TotpLoginBean.OTPCredential unlabelled = mock(TotpLoginBean.OTPCredential.class);
        when(unlabelled.getId()).thenReturn("cred-2");
        TotpLoginBean devices = mock(TotpLoginBean.class);
        when(devices.getUserOtpCredentials()).thenReturn(List.of(phone, unlabelled));
        when(devices.getSelectedCredentialId()).thenReturn("cred-phone");

        Map<String, Object> reset = builder(JsonTestSupport.context(
            "exec-reset-otp", false, null, null, null, null, new MultivaluedHashMap<>(),
            Map.of("configuredOtpCredentials", devices)
        )).buildResetOtpDetails();

        assertEquals("LOGIN_RESET_OTP", reset.get("pageId"));
        assertFalse(reset.containsKey("handoff"));
        Map<String, Object> field = fields(reset).get(0);
        assertEquals("selectedCredentialId", field.get("name"));
        assertEquals("radio", field.get("type"));
        assertEquals("cred-phone", field.get("value"));
        // A device without a label is shown by its id, never as a blank choice.
        assertEquals(
            List.of(Map.of("value", "cred-phone", "label", "phone"), Map.of("value", "cred-2", "label", "cred-2")),
            field.get("options")
        );

        Map<String, Object> none = builder(JsonTestSupport.context(
            "exec-reset-otp", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildResetOtpDetails();
        assertEquals("browser", none.get("handoff"));
    }

    private static JsonProviderContext webAuthnContext(String execution, Map<String, Object> attributes) {
        return JsonTestSupport.context(
            execution, false, null, null, null, null, new MultivaluedHashMap<>(), attributes
        );
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> fields(Map<String, Object> details) {
        return (List<Map<String, Object>>) ((Map<String, Object>) details.get("form")).get("fields");
    }

    private static List<Object> fieldNames(Map<String, Object> details) {
        return fields(details).stream().map(field -> field.get("name")).toList();
    }

    @Test
    void buildSelectAuthenticatorAndRecoveryDetailsSerializeOptionsAndCodes() throws Exception {
        AuthenticationContextBean authContext = mock(AuthenticationContextBean.class);
        when(authContext.showTryAnotherWayLink()).thenReturn(false);
        when(authContext.showUsername()).thenReturn(true);
        when(authContext.showResetCredentials()).thenReturn(false);
        when(authContext.getAttemptedUsername()).thenReturn("flowuser");
        // Built before stubbing: on newer Keycloak, building an option calls
        // the session's mocks, which Mockito refuses mid-stubbing.
        List<AuthenticationSelectionOption> selections = List.of(
            JsonTestSupport.selection("exec-otp", "otp-display-name", "otp-help", "kcOtp"),
            JsonTestSupport.selection("exec-recovery", "recovery-display-name", "recovery-help", "kcRecovery")
        );
        when(authContext.getAuthenticationSelections()).thenReturn(selections);

        RecoveryAuthnCodeInputLoginBean recoveryInput = mock(RecoveryAuthnCodeInputLoginBean.class);
        when(recoveryInput.getCodeNumber()).thenReturn(7);

        RecoveryAuthnCodesBean recoveryCodes = mock(RecoveryAuthnCodesBean.class);
        when(recoveryCodes.getGeneratedAt()).thenReturn(123L);
        when(recoveryCodes.getGeneratedRecoveryAuthnCodesList()).thenReturn(List.of("code-1", "code-2"));
        when(recoveryCodes.getGeneratedRecoveryAuthnCodesAsString()).thenReturn("code-1,code-2");

        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("recoveryCodeInput", "code-1");

        JsonAuthenticatorPageBuilder builder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                formData,
                Map.of(
                    "auth", authContext,
                    "recoveryInput", recoveryInput,
                    "recoveryCodes", recoveryCodes
                )
            )
        );

        Map<String, Object> selector = builder.buildSelectAuthenticatorDetails();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> options = (List<Map<String, Object>>) selector.get("options");
        assertEquals(List.of("exec-otp", "exec-recovery"), options.stream().map(option -> (String) option.get("executionId")).toList());
        assertEquals("flowuser", selector.get("attemptedUsername"));
        // The form's select carries the same choices; the test formatter echoes message keys.
        assertEquals(
            List.of(Map.of("value", "exec-otp", "label", "otp-display-name", "labelKey", "otp-display-name"), Map.of("value", "exec-recovery", "label", "recovery-display-name", "labelKey", "recovery-display-name")),
            fields(selector).get(0).get("options")
        );
        assertEquals("otp-help", options.get(0).get("description"));
        // Without another way to sign in there is no try-another-way action.
        assertFalse(builder.buildRecoveryCodeInputDetails().containsKey("secondaryActions"));

        Map<String, Object> recoveryInputDetails = builder.buildRecoveryCodeInputDetails();
        assertEquals(7, recoveryInputDetails.get("remainingCodeCount"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> recoveryFields = (List<Map<String, Object>>) ((Map<?, ?>) recoveryInputDetails.get("form")).get("fields");
        assertEquals("code-1", recoveryFields.get(0).get("value"));

        Map<String, Object> recoveryConfig = builder.buildRecoveryCodesConfigDetails();
        assertEquals(123L, recoveryConfig.get("generatedAt"));
        assertEquals(List.of("code-1", "code-2"), recoveryConfig.get("recoveryCodes"));
    }

    @Test
    void recoveryCodeSetupCarriesEveryFieldKeycloaksFormPosts() {
        RecoveryAuthnCodesBean recoveryCodes = mock(RecoveryAuthnCodesBean.class);
        when(recoveryCodes.getGeneratedAt()).thenReturn(1700000000123L);
        when(recoveryCodes.getGeneratedRecoveryAuthnCodesList()).thenReturn(List.of("AAAA-BBBB", "CCCC-DDDD"));
        when(recoveryCodes.getGeneratedRecoveryAuthnCodesAsString()).thenReturn("AAAA-BBBB,CCCC-DDDD");

        Map<String, Object> setup = builder(JsonTestSupport.context(
            "CONFIGURE_RECOVERY_AUTHN_CODES", false, null, null, null, null, new MultivaluedHashMap<>(),
            Map.of("recoveryAuthnCodesConfigBean", recoveryCodes)
        )).buildRecoveryCodesConfigDetails();

        assertFalse(setup.containsKey("handoff"));
        assertEquals(
            List.of("generatedRecoveryAuthnCodes", "generatedAt", "userLabel", "kcRecoveryCodesConfirmationCheck", "logout-sessions"),
            fieldNames(setup)
        );
        Map<String, Map<String, Object>> byName = new java.util.HashMap<>();
        fields(setup).forEach(field -> byName.put((String) field.get("name"), field));
        assertEquals("hidden", byName.get("generatedRecoveryAuthnCodes").get("type"));
        assertEquals("AAAA-BBBB,CCCC-DDDD", byName.get("generatedRecoveryAuthnCodes").get("value"));
        assertEquals("1700000000123", byName.get("generatedAt").get("value"));
        assertEquals("recovery-codes-label-default", byName.get("userLabel").get("value"));
        assertEquals(true, byName.get("kcRecoveryCodesConfirmationCheck").get("required"));
        assertFalse(byName.get("kcRecoveryCodesConfirmationCheck").containsKey("checked"));
        assertEquals(true, byName.get("logout-sessions").get("checked"));
        assertFalse(setup.containsKey("secondaryActions"));

        Map<String, Object> appInitiated = builder(JsonTestSupport.context(
            "CONFIGURE_RECOVERY_AUTHN_CODES", false, null, null, null, null, new MultivaluedHashMap<>(),
            Map.of("recoveryAuthnCodesConfigBean", recoveryCodes, "isAppInitiatedAction", true)
        )).buildRecoveryCodesConfigDetails();
        JsonTestSupport.assertSecondaryActionsMatchSchema(appInitiated);
        assertEquals(
            List.of(Map.of("name", "cancel-aia", "type", "submit", "label", "recovery-codes-action-cancel", "labelKey", "recovery-codes-action-cancel", "value", "true")),
            appInitiated.get("secondaryActions")
        );

        Map<String, Object> noBean = builder(JsonTestSupport.context(
            "CONFIGURE_RECOVERY_AUTHN_CODES", false, null, null, null, null, new MultivaluedHashMap<>(), Map.of()
        )).buildRecoveryCodesConfigDetails();
        assertEquals("browser", noBean.get("handoff"));
    }

    @Test
    void buildSelectAuthenticatorDetailsPreservesRuntimeOrdering() throws Exception {
        AuthenticationContextBean authContext = mock(AuthenticationContextBean.class);
        when(authContext.showTryAnotherWayLink()).thenReturn(true);
        when(authContext.showUsername()).thenReturn(true);
        when(authContext.showResetCredentials()).thenReturn(false);
        when(authContext.getAttemptedUsername()).thenReturn("flowuser");
        // Built before stubbing: on newer Keycloak, building an option calls
        // the session's mocks, which Mockito refuses mid-stubbing.
        List<AuthenticationSelectionOption> selections = List.of(
            JsonTestSupport.selection("exec-recovery", "recovery-display-name", "recovery-help", "kcRecovery"),
            JsonTestSupport.selection("exec-otp", "otp-display-name", "otp-help", "kcOtp")
        );
        when(authContext.getAuthenticationSelections()).thenReturn(selections);

        JsonAuthenticatorPageBuilder builder = builder(
            JsonTestSupport.context(
                null,
                false,
                null,
                null,
                null,
                null,
                new MultivaluedHashMap<>(),
                Map.of("auth", authContext)
            )
        );

        Map<String, Object> selector = builder.buildSelectAuthenticatorDetails();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> options = (List<Map<String, Object>>) selector.get("options");
        assertEquals(List.of("exec-recovery", "exec-otp"), options.stream().map(option -> (String) option.get("executionId")).toList());
        // The recovery-code page offers the way back, as the OTP page does.
        JsonTestSupport.assertSecondaryActionsMatchSchema(builder.buildRecoveryCodeInputDetails());
        assertEquals(
            List.of(Map.of("name", "tryAnotherWay", "type", "submit", "label", "doTryAnotherWay", "labelKey", "doTryAnotherWay", "value", "on")),
            builder.buildRecoveryCodeInputDetails().get("secondaryActions")
        );
    }

    @Test
    void labelsAndButtonsAreKeycloakMessagesInTheRequestsLocale() {
        TotpLoginBean.OTPCredential phone = mock(TotpLoginBean.OTPCredential.class);
        when(phone.getId()).thenReturn("cred-1");
        TotpLoginBean.OTPCredential tablet = mock(TotpLoginBean.OTPCredential.class);
        when(tablet.getId()).thenReturn("cred-2");
        TotpLoginBean totpLogin = mock(TotpLoginBean.class);
        when(totpLogin.getUserOtpCredentials()).thenReturn(List.of(phone, tablet));
        AuthenticationContextBean authContext = mock(AuthenticationContextBean.class);
        when(authContext.showTryAnotherWayLink()).thenReturn(true);
        when(authContext.getAuthenticationSelections()).thenReturn(List.of());
        RecoveryAuthnCodeInputLoginBean recoveryInput = mock(RecoveryAuthnCodeInputLoginBean.class);
        when(recoveryInput.getCodeNumber()).thenReturn(3);
        JsonAuthenticatorPageBuilder builder = germanBuilder(webAuthnContext("exec-1", Map.of(
            "totpLogin", totpLogin, "auth", authContext, "recoveryInput", recoveryInput, "isAppInitiatedAction", true)));

        Map<String, Object> otp = builder.buildTotpLoginDetails();
        assertEquals(List.of("de:loginOtpOneTime", "de:loginCredential"), labels(otp));
        assertEquals("de:doLogIn", form(otp).get("submitLabel"));
        assertEquals("de:doTryAnotherWay", secondaryLabel(otp));

        Map<String, Object> totpConfig = builder.buildTotpConfigDetails();
        assertEquals(List.of("de:authenticatorCode", "de:loginTotpDeviceName", "de:logoutOtherSessions"), labels(totpConfig));
        assertEquals("de:doSubmit", form(totpConfig).get("submitLabel"));
        assertEquals("de:doCancel", secondaryLabel(totpConfig));

        Map<String, Object> register = builder.buildWebAuthnRegisterDetails("webauthn-register");
        assertEquals("de:webauthn-registration-init-label-prompt", labelOf(register, "authenticatorLabel"));
        assertEquals("de:logoutOtherSessions", labelOf(register, "logout-sessions"));
        assertEquals("de:doRegisterSecurityKey", form(register).get("submitLabel"));
        assertEquals("de:doCancel", secondaryLabel(register));

        assertEquals("de:webauthn-doAuthenticate", form(builder.buildWebAuthnDetails()).get("submitLabel"));
        Map<String, Object> webAuthnError = builder.buildWebAuthnErrorDetails();
        assertEquals("de:doTryAgain", form(webAuthnError).get("submitLabel"));
        assertEquals("de:doCancel", secondaryLabel(webAuthnError));

        Map<String, Object> select = builder.buildSelectAuthenticatorDetails();
        assertEquals(List.of("de:loginChooseAuthenticator"), labels(select));
        assertEquals("de:doContinue", form(select).get("submitLabel"));

        // As the template: the code Keycloak asks for is numbered.
        Map<String, Object> recovery = builder.buildRecoveryCodeInputDetails();
        assertEquals(List.of("de:auth-recovery-code-prompt[3]"), labels(recovery));
        assertEquals("de:doLogIn", form(recovery).get("submitLabel"));
        assertEquals("de:doTryAnotherWay", secondaryLabel(recovery));
        assertEquals(List.of("de:recovery-authn-codes-display-name"),
            labels(germanBuilder(webAuthnContext(null, Map.of())).buildRecoveryCodeInputDetails()));
    }

    @Test
    void aLabelWithoutAMessageFallsBackToItsKey() {
        JsonProviderContext context = webAuthnContext("exec-1", Map.of("isAppInitiatedAction", true));
        JsonAuthenticatorPageBuilder builder = new JsonAuthenticatorPageBuilder(context, new JsonContractSupport(context, message -> {
            throw new IllegalStateException("no bundle");
        }, key -> true));

        Map<String, Object> totpConfig = builder.buildTotpConfigDetails();
        assertEquals(List.of("authenticatorCode", "loginTotpDeviceName", "logoutOtherSessions"), labels(totpConfig));
        assertEquals("doSubmit", form(totpConfig).get("submitLabel"));
        assertEquals("doCancel", secondaryLabel(totpConfig));
        assertEquals("doTryAgain", form(builder.buildWebAuthnErrorDetails()).get("submitLabel"));
    }

    /** A formatter standing in for the realm's message bundle in some locale; arguments follow the key. */
    private static JsonAuthenticatorPageBuilder germanBuilder(JsonProviderContext context) {
        return new JsonAuthenticatorPageBuilder(context, new JsonContractSupport(context, message ->
            "de:" + message.getMessage()
                + (message.getParameters() == null || message.getParameters().length == 0
                    ? "" : java.util.Arrays.toString(message.getParameters())), key -> true));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> form(Map<String, Object> details) {
        return (Map<String, Object>) details.get("form");
    }

    /** The labels of the fields a user sees: hidden ones have none. */
    private static List<Object> labels(Map<String, Object> details) {
        return fields(details).stream().filter(field -> !"hidden".equals(field.get("type"))).map(field -> field.get("label")).toList();
    }

    private static Object labelOf(Map<String, Object> details, String name) {
        return fields(details).stream().filter(field -> name.equals(field.get("name"))).findFirst().orElseThrow().get("label");
    }

    private static Object secondaryLabel(Map<String, Object> details) {
        return ((Map<?, ?>) ((List<?>) details.get("secondaryActions")).get(0)).get("label");
    }

    private static JsonAuthenticatorPageBuilder builder(JsonProviderContext context) {
        return new JsonAuthenticatorPageBuilder(context, new JsonContractSupport(context, message -> message.getMessage(), key -> true));
    }
}
