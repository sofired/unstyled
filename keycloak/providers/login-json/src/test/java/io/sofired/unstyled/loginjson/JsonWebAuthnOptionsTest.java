package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;

final class JsonWebAuthnOptionsTest {
    private static final MessageText SIGN_IN = new MessageText("Sign in with Passkey", "webauthn-doAuthenticate", null);

    @Test
    void notSpecifiedAndBlankPolicyValuesAreOmitted() {
        assertNull(JsonWebAuthnOptions.specified("not specified"));
        assertNull(JsonWebAuthnOptions.specified("Not Specified"));
        assertNull(JsonWebAuthnOptions.specified("  "));
        assertNull(JsonWebAuthnOptions.specified(null));
        assertEquals("required", JsonWebAuthnOptions.specified("required"));
    }

    @Test
    void residentKeyNoSendsOnlyRequireResidentKeyAndStringNumbersAreParsed() {
        Map<String, Object> attributes = registration();
        attributes.put("requireResidentKey", "No");
        attributes.put("createTimeout", "45");
        attributes.put("signatureAlgorithms", List.of("-8", "not-a-number"));
        attributes.put("rpEntityName", "not specified");

        Map<String, Object> publicKey = JsonWebAuthnOptions.creationOptions(attributes);

        // As webauthnRegister.js: requireResidentKey alone, no residentKey hint.
        assertEquals(Map.of("requireResidentKey", false), publicKey.get("authenticatorSelection"));
        assertEquals(45000L, publicKey.get("timeout"));
        assertEquals(List.of(Map.of("type", "public-key", "alg", -8L)), publicKey.get("pubKeyCredParams"));
        // The RP name falls back to the RP ID when the policy names none.
        assertEquals(Map.of("id", "localhost", "name", "localhost"), publicKey.get("rp"));
    }

    @Test
    void allUnspecifiedSelectionOmitsAuthenticatorSelection() {
        Map<String, Object> attributes = registration();
        attributes.put("authenticatorAttachment", "not specified");
        attributes.put("requireResidentKey", "not specified");
        attributes.put("userVerificationRequirement", "not specified");
        attributes.put("excludeCredentialIds", " , ");

        Map<String, Object> publicKey = JsonWebAuthnOptions.creationOptions(attributes);

        assertFalse(publicKey.containsKey("authenticatorSelection"));
        assertFalse(publicKey.containsKey("timeout"));
        assertEquals(List.of(), publicKey.get("excludeCredentials"));
    }

    @Test
    void creationAndRequestOptionsNeedAChallengeAndCreationAUser() {
        assertNull(JsonWebAuthnOptions.requestOptions(Map.of(), null));
        Map<String, Object> noUser = registration();
        noUser.remove("userid");
        assertNull(JsonWebAuthnOptions.creationOptions(noUser));
        assertTrue(JsonWebAuthnOptions.isUserIdentified(Map.of("isUserIdentified", "true")));
        assertFalse(JsonWebAuthnOptions.isUserIdentified(Map.of()));
    }

    @Test
    void theLoginPageOffersNoPasskeyUnlessKeycloakEnablesIt() {
        Map<String, Object> request = new HashMap<>(Map.of("challenge", "Y2hhbGxlbmdl", "rpId", "localhost"));
        assertNull(JsonWebAuthnOptions.passkey(request, null, SIGN_IN));
        request.put("enableWebAuthnConditionalUI", false);
        assertNull(JsonWebAuthnOptions.passkey(request, null, SIGN_IN));
        // Enabled but without a challenge: nothing a browser could use.
        assertNull(JsonWebAuthnOptions.passkey(Map.of("enableWebAuthnConditionalUI", true), null, SIGN_IN));
    }

    @Test
    void thePasskeyBlockCarriesTheRequestOptionsAndThePostedFields() {
        Map<String, Object> attributes = Map.of(
            "enableWebAuthnConditionalUI", true,
            "challenge", "Y2hhbGxlbmdl",
            "rpId", "localhost",
            "userVerification", "required",
            "isUserIdentified", "false",
            "createTimeout", "60");
        Map<String, Object> passkey = JsonWebAuthnOptions.passkey(attributes, null, SIGN_IN);

        // 26.6 sets no mediation: conditional, as the templates default it.
        assertEquals("conditional", passkey.get("mediation"));
        assertFalse(passkey.containsKey("authenticatorAttachment"));
        @SuppressWarnings("unchecked")
        Map<String, Object> webauthn = (Map<String, Object>) passkey.get("webauthn");
        assertEquals("get", webauthn.get("ceremony"));
        assertEquals(false, webauthn.get("isUserIdentified"));
        assertEquals(JsonWebAuthnOptions.requestOptions(attributes, null), webauthn.get("publicKey"));
        @SuppressWarnings("unchecked")
        Map<String, Object> form = (Map<String, Object>) passkey.get("form");
        assertEquals("POST", form.get("method"));
        assertEquals("Sign in with Passkey", form.get("submitLabel"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = (List<Map<String, Object>>) form.get("fields");
        assertEquals(List.of("clientDataJSON", "authenticatorData", "signature", "credentialId", "userHandle", "error"),
            fields.stream().map(field -> (String) field.get("name")).toList());
        assertTrue(fields.stream().allMatch(field -> "hidden".equals(field.get("type"))));
    }

    @Test
    void thePasskeyBlockCarriesKeycloak267sMediationAndAttachment() {
        Map<String, Object> passkey = JsonWebAuthnOptions.passkey(Map.of(
            "enableWebAuthnConditionalUI", "true",
            "challenge", "Y2hhbGxlbmdl",
            "mediation", "optional",
            "authenticatorAttachment", "platform"), null, SIGN_IN);
        assertEquals("optional", passkey.get("mediation"));
        assertEquals("platform", passkey.get("authenticatorAttachment"));
        // Keycloak's "not specified" leaves the hint out.
        assertFalse(JsonWebAuthnOptions.passkey(Map.of(
            "enableWebAuthnConditionalUI", true,
            "challenge", "Y2hhbGxlbmdl",
            "authenticatorAttachment", "not specified"), null, SIGN_IN).containsKey("authenticatorAttachment"));
    }

    @Test
    void anUnknownMediationFallsBackToConditional() {
        for (String mediation : List.of("conditional", "none", "optional", "required", "silent")) {
            assertEquals(mediation, JsonWebAuthnOptions.mediation(mediation));
        }
        for (String mediation : List.of("not specified", "", "Optional", "sometimes")) {
            Map<String, Object> passkey = JsonWebAuthnOptions.passkey(Map.of(
                "enableWebAuthnConditionalUI", true,
                "challenge", "Y2hhbGxlbmdl",
                "mediation", mediation), null, SIGN_IN);
            assertEquals("conditional", passkey.get("mediation"), mediation);
        }
        assertEquals("conditional", JsonWebAuthnOptions.mediation(null));
    }

    @Test
    void theWebAuthnErrorPageHasItsOwnAlias() {
        assertEquals("webauthn-error", JsonPageAliases.pageAlias(LoginFormsPages.ERROR_WEBAUTHN));
        assertEquals("error", JsonPageAliases.pageAlias(LoginFormsPages.ERROR));
        assertEquals("webauthn-register", JsonPageAliases.templateAlias("webauthn-register.ftl"));
    }

    private static Map<String, Object> registration() {
        Map<String, Object> attributes = new HashMap<>();
        attributes.put("challenge", "Y2hhbGxlbmdl");
        attributes.put("userid", "dXNlci0x");
        attributes.put("username", "alice");
        attributes.put("rpId", "localhost");
        return attributes;
    }
}
