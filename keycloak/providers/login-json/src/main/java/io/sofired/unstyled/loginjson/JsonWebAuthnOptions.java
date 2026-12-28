package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.keycloak.WebAuthnConstants;
import org.keycloak.forms.login.freemarker.model.WebAuthnAuthenticatorsBean;

/**
 * Builds the {@code webauthn} block of the WebAuthn pages: the options for
 * {@code navigator.credentials.get()} or {@code create()} in the W3C JSON
 * format (PublicKeyCredentialRequestOptionsJSON / CreationOptionsJSON, binary
 * values as base64url strings).
 *
 * <p>Keycloak puts these options on the page as separate attributes
 * ({@code WebAuthnAuthenticator.authenticate},
 * {@code WebAuthnRegister.requiredActionChallenge}), in its own conventions,
 * which its {@code webauthnAuthenticate.js} / {@code webauthnRegister.js}
 * translate in the browser. That translation happens here instead, so an SPA
 * needs no knowledge of Keycloak:
 * <ul>
 *   <li>a policy value of {@code "not specified"} (or blank) means "leave
 *       unset", so the option is omitted;</li>
 *   <li>{@code requireResidentKey} is {@code Yes}/{@code No}; {@code Yes} also
 *       sets the Level 2 {@code residentKey: "required"};</li>
 *   <li>{@code createTimeout} is in seconds, {@code 0} meaning no timeout;</li>
 *   <li>{@code signatureAlgorithms} is a list of COSE algorithm numbers, ES256
 *       ({@code -7}) when empty;</li>
 *   <li>{@code excludeCredentialIds} is a comma-separated string;</li>
 *   <li>an unidentified user (passwordless sign-in) gets no
 *       {@code allowCredentials}, so the browser offers discoverable
 *       credentials.</li>
 * </ul>
 */
final class JsonWebAuthnOptions {
    static final String NOT_SPECIFIED = "not specified";
    static final String PUBLIC_KEY = "public-key";
    /** The contract schema's passkey mediation values. */
    static final List<String> MEDIATIONS = List.of("conditional", "none", "optional", "required", "silent");

    private JsonWebAuthnOptions() {
    }

    /** Options for {@code navigator.credentials.get()}; null without a challenge. */
    static Map<String, Object> requestOptions(Map<String, Object> attributes, WebAuthnAuthenticatorsBean authenticators) {
        String challenge = string(attributes.get("challenge"));
        if (challenge == null) {
            return null;
        }
        Map<String, Object> publicKey = new LinkedHashMap<>();
        publicKey.put("challenge", challenge);
        putIfSpecified(publicKey, "rpId", attributes.get("rpId"));
        putTimeout(publicKey, attributes.get("createTimeout"));
        putIfSpecified(publicKey, "userVerification", attributes.get("userVerification"));

        List<Map<String, Object>> allowCredentials = new ArrayList<>();
        if (isUserIdentified(attributes) && authenticators != null && authenticators.getAuthenticators() != null) {
            for (WebAuthnAuthenticatorsBean.WebAuthnAuthenticatorBean authenticator : authenticators.getAuthenticators()) {
                if (authenticator.getCredentialId() != null && !authenticator.getCredentialId().isBlank()) {
                    allowCredentials.add(credentialDescriptor(authenticator.getCredentialId()));
                }
            }
        }
        publicKey.put("allowCredentials", allowCredentials);
        return publicKey;
    }

    /**
     * The sign-in page's {@code passkey} block, or null when the page
     * offers no passkey. A realm whose WebAuthn passwordless policy enables
     * passkeys has Keycloak's username form set
     * {@value WebAuthnConstants#ENABLE_WEBAUTHN_CONDITIONAL_UI} and the same
     * request attributes as the {@code webauthn} page; its templates then start
     * {@code navigator.credentials.get()} (autofill by default) and post the
     * result to the page's own action. 26.7 added the mediation and the
     * authenticator-attachment hint; without them, mediation is conditional, as
     * the templates default it. {@code submitLabel} is the button's resolved text.
     */
    static Map<String, Object> passkey(
        Map<String, Object> attributes, WebAuthnAuthenticatorsBean authenticators, String submitLabel
    ) {
        // Stricter than the templates, which test only that the attribute is
        // present: Keycloak only ever sets it to Boolean.TRUE.
        if (!Boolean.parseBoolean(String.valueOf(attributes.get(WebAuthnConstants.ENABLE_WEBAUTHN_CONDITIONAL_UI)))) {
            return null;
        }
        Map<String, Object> publicKey = requestOptions(attributes, authenticators);
        if (publicKey == null) {
            return null;
        }
        Map<String, Object> webauthn = new LinkedHashMap<>();
        webauthn.put("ceremony", "get");
        webauthn.put("publicKey", publicKey);
        webauthn.put("isUserIdentified", isUserIdentified(attributes));

        Map<String, Object> form = new LinkedHashMap<>();
        form.put("method", "POST");
        form.put("submitLabel", submitLabel);
        List<Map<String, Object>> fields = new ArrayList<>();
        for (String name : List.of("clientDataJSON", "authenticatorData", "signature", "credentialId", "userHandle", "error")) {
            fields.add(JsonContractSupport.formField(name, "hidden", null, false, null, null));
        }
        form.put("fields", fields);

        Map<String, Object> passkey = new LinkedHashMap<>();
        passkey.put("mediation", mediation(attributes.get("mediation")));
        putIfSpecified(passkey, "authenticatorAttachment", attributes.get("authenticatorAttachment"));
        passkey.put("webauthn", webauthn);
        passkey.put("form", form);
        return passkey;
    }

    /**
     * The policy's mediation when it is one the contract defines (matched
     * exactly, as the browser does); anything else, "not specified" included,
     * is {@code conditional}, as the templates default it.
     */
    static String mediation(Object value) {
        // List.of rejects contains(null).
        return value != null && MEDIATIONS.contains(String.valueOf(value)) ? String.valueOf(value) : "conditional";
    }

    /** Options for {@code navigator.credentials.create()}; null without a challenge or user. */
    static Map<String, Object> creationOptions(Map<String, Object> attributes) {
        String challenge = string(attributes.get("challenge"));
        String userId = string(attributes.get("userid"));
        String username = string(attributes.get("username"));
        if (challenge == null || userId == null || username == null) {
            return null;
        }
        Map<String, Object> publicKey = new LinkedHashMap<>();
        publicKey.put("challenge", challenge);

        Map<String, Object> rp = new LinkedHashMap<>();
        putIfSpecified(rp, "id", attributes.get("rpId"));
        rp.put("name", firstSpecified(attributes.get("rpEntityName"), attributes.get("rpId")));
        publicKey.put("rp", rp);

        Map<String, Object> user = new LinkedHashMap<>();
        user.put("id", userId);
        user.put("name", username);
        user.put("displayName", username);
        publicKey.put("user", user);

        publicKey.put("pubKeyCredParams", pubKeyCredParams(attributes.get("signatureAlgorithms")));
        putIfSpecified(publicKey, "attestation", attributes.get("attestationConveyancePreference"));

        Map<String, Object> selection = new LinkedHashMap<>();
        putIfSpecified(selection, "authenticatorAttachment", attributes.get("authenticatorAttachment"));
        String residentKey = specified(attributes.get("requireResidentKey"));
        if (residentKey != null) {
            boolean required = "Yes".equalsIgnoreCase(residentKey);
            selection.put("requireResidentKey", required);
            // Keycloak's webauthnRegister.js sets requireResidentKey only.
            // WebAuthn Level 2 browsers read residentKey instead, so a required
            // key also says "required"; "No" adds no Level 2 hint of its own.
            if (required) {
                selection.put("residentKey", "required");
            }
        }
        putIfSpecified(selection, "userVerification", attributes.get("userVerificationRequirement"));
        if (!selection.isEmpty()) {
            publicKey.put("authenticatorSelection", selection);
        }

        putTimeout(publicKey, attributes.get("createTimeout"));
        publicKey.put("excludeCredentials", excludeCredentials(attributes.get("excludeCredentialIds")));
        return publicKey;
    }

    static boolean isUserIdentified(Map<String, Object> attributes) {
        Object identified = attributes.get("isUserIdentified");
        return identified instanceof Boolean flag ? flag : Boolean.parseBoolean(String.valueOf(identified));
    }

    static List<Map<String, Object>> pubKeyCredParams(Object algorithms) {
        List<Map<String, Object>> params = new ArrayList<>();
        if (algorithms instanceof Iterable<?> list) {
            for (Object algorithm : list) {
                Long alg = algorithm instanceof Number number ? Long.valueOf(number.longValue()) : parseLong(algorithm);
                if (alg != null) {
                    Map<String, Object> param = new LinkedHashMap<>();
                    param.put("type", PUBLIC_KEY);
                    param.put("alg", alg);
                    params.add(param);
                }
            }
        }
        if (params.isEmpty()) {
            Map<String, Object> es256 = new LinkedHashMap<>();
            es256.put("type", PUBLIC_KEY);
            es256.put("alg", -7L);
            params.add(es256);
        }
        return params;
    }

    static List<Map<String, Object>> excludeCredentials(Object csv) {
        List<Map<String, Object>> descriptors = new ArrayList<>();
        String value = string(csv);
        if (value == null) {
            return descriptors;
        }
        Arrays.stream(value.split(","))
            .map(String::trim)
            .filter(id -> !id.isEmpty())
            .forEach(id -> descriptors.add(credentialDescriptor(id)));
        return descriptors;
    }

    private static Map<String, Object> credentialDescriptor(String id) {
        Map<String, Object> descriptor = new LinkedHashMap<>();
        descriptor.put("type", PUBLIC_KEY);
        descriptor.put("id", id);
        return descriptor;
    }

    private static void putTimeout(Map<String, Object> target, Object seconds) {
        Long value = seconds instanceof Number number ? Long.valueOf(number.longValue()) : parseLong(seconds);
        if (value != null && value > 0) {
            target.put("timeout", value * 1000);
        }
    }

    private static void putIfSpecified(Map<String, Object> target, String key, Object value) {
        String specified = specified(value);
        if (specified != null) {
            target.put(key, specified);
        }
    }

    private static String firstSpecified(Object first, Object second) {
        String value = specified(first);
        return value != null ? value : specified(second);
    }

    /** The value as a string, or null when it is absent, blank or Keycloak's "not specified". */
    static String specified(Object value) {
        String text = string(value);
        return text == null || NOT_SPECIFIED.equalsIgnoreCase(text) ? null : text;
    }

    private static String string(Object value) {
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).trim();
        return text.isEmpty() ? null : text;
    }

    private static Long parseLong(Object value) {
        String text = string(value);
        if (text == null) {
            return null;
        }
        try {
            return Long.parseLong(text);
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
