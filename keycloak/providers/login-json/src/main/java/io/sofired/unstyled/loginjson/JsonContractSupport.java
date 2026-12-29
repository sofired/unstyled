package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.core.MultivaluedMap;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.keycloak.forms.login.LoginFormsProvider;
import org.keycloak.forms.login.freemarker.model.IdentityProviderBean;
import org.keycloak.forms.login.freemarker.model.RealmBean;
import org.keycloak.forms.login.freemarker.model.UrlBean;
import org.keycloak.models.OTPPolicy;
import org.keycloak.models.utils.FormMessage;

final class JsonContractSupport {
    private final JsonProviderContext context;
    private final Function<FormMessage, String> messageFormatter;
    private final Predicate<String> isKey;

    /** @param isKey tells whether the message bundle has a key; text without one is sent without a key. */
    JsonContractSupport(JsonProviderContext context, Function<FormMessage, String> messageFormatter, Predicate<String> isKey) {
        this.context = context;
        this.messageFormatter = messageFormatter;
        this.isKey = isKey;
    }

    Map<String, Object> buildCommonContext() {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("execution", context.execution());
        result.put("detachedAuthSession", context.detachedAuthSession());

        if (context.accessCode() != null) {
            result.put("accessCode", context.accessCode());
        }
        if (context.realm() != null) {
            result.put("realm", context.realm().getName());
        }
        if (context.client() != null) {
            result.put("clientId", context.client().getClientId());
        }

        return result;
    }

    Map<String, Object> extractSimpleAttributes() {
        Map<String, Object> result = new LinkedHashMap<>();
        if (context.attributes().isEmpty()) {
            return result;
        }

        for (String key : List.of(
            LoginFormsProvider.USERNAME_HIDDEN,
            LoginFormsProvider.REGISTRATION_DISABLED,
            "loginHint",
            "selectedCredential",
            "attemptedUsername"
        )) {
            if (!context.attributes().containsKey(key)) {
                continue;
            }

            Object simplified = JsonValueSanitizer.simplify(context.attributes().get(key), 0);
            if (simplified != null) {
                result.put(key, simplified);
            }
        }

        return result;
    }

    List<Map<String, Object>> extractSocialProviders() {
        Object social = context.attributes().get("social");
        if (!(social instanceof IdentityProviderBean bean)) {
            return List.of();
        }

        List<Map<String, Object>> providers = new ArrayList<>();
        for (IdentityProviderBean.IdentityProvider provider : bean.getProviders()) {
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("alias", provider.getAlias());
            entry.put("providerId", provider.getProviderId());
            entry.put("displayName", provider.getDisplayName());
            entry.put("loginUrl", provider.getLoginUrl());
            entry.put("iconClasses", provider.getIconClasses());
            providers.add(entry);
        }
        return providers;
    }

    /**
     * Resolve display text the way Keycloak's {@code advancedMsg} does: a
     * {@code ${key}} value is a message-bundle key, anything else is literal.
     */
    MessageText text(String text) {
        if (text != null && text.startsWith("${") && text.endsWith("}") && text.length() > 3) {
            return message(text.substring(2, text.length() - 1));
        }
        return MessageText.literal(text);
    }

    /**
     * A message, as Keycloak's {@code msg(key, args)}. A label is not worth
     * failing the page for: if it cannot be formatted, its text is the key.
     */
    MessageText message(String key, Object... parameters) {
        FormMessage message = new FormMessage(null, key, parameters);
        try {
            String text = messageFormatter.apply(message);
            if (text == null || text.isBlank()) {
                return MessageText.literal(key);
            }
            List<Object> args = isKey.test(key) ? PageMessages.args(message, text, messageFormatter) : null;
            return args == null ? MessageText.literal(text) : new MessageText(text, key, PageMessages.withoutUnused(args));
        } catch (RuntimeException e) {
            return MessageText.literal(key);
        }
    }

    /** Puts the page's {@code title}: the heading Keycloak's own page has. */
    static void putTitle(Map<String, Object> details, MessageText title) {
        new MessageText(plainText(title.text()), title.key(), title.args()).putIn(details, "title");
    }

    /**
     * A typed link: {@code label} joins the resolved, plain-text label parts.
     * It has a {@code labelKey} only when there is one part.
     */
    Map<String, Object> link(String type, String url, String... labelParts) {
        Map<String, Object> link = new LinkedHashMap<>();
        link.put("type", type);
        link.put("url", url);
        List<String> parts = new ArrayList<>();
        for (String part : labelParts) {
            String text = plainText(text(part).text());
            if (text != null && !text.isBlank()) {
                parts.add(text.trim());
            }
        }
        String key = labelParts.length == 1 ? text(labelParts[0]).key() : null;
        new MessageText(String.join(" ", parts), key, null).putIn(link, "label");
        return link;
    }

    /**
     * The sign-in pages' {@code register} and {@code reset-credentials}
     * links, from Keycloak's {@code url} bean, under the templates'
     * conditions: registration when the realm allows it and the render has
     * not disabled it ({@code registrationDisabled}, as on re-authentication),
     * and, when {@code registrationNeedsPassword}, only for a realm that signs
     * in with passwords ({@code realm.password}); the reset when the realm
     * allows it.
     */
    List<Map<String, Object>> accountLinks(boolean offerRegistration, boolean registrationNeedsPassword, boolean offerReset) {
        List<Map<String, Object>> links = new ArrayList<>();
        if (!(context.attributes().get("url") instanceof UrlBean url) || context.realm() == null) {
            return links;
        }
        boolean passwordRealm = !(context.attributes().get("realm") instanceof RealmBean realmBean) || realmBean.isPassword();
        if (offerRegistration
            && context.realm().isRegistrationAllowed()
            && !context.attributes().containsKey(LoginFormsProvider.REGISTRATION_DISABLED)
            && (!registrationNeedsPassword || passwordRealm)
            && hasText(url.getRegistrationUrl())) {
            links.add(link("register", url.getRegistrationUrl(), "${doRegister}"));
        }
        if (offerReset && context.realm().isResetPasswordAllowed() && hasText(url.getLoginResetCredentialsUrl())) {
            links.add(link("reset-credentials", url.getLoginResetCredentialsUrl(), "${doForgotPassword}"));
        }
        return links;
    }

    /** Navigate within Keycloak's existing authorization request. OTP must also reset the active execution. */
    List<Map<String, Object>> signInLinks(boolean restart) {
        if (context.detachedAuthSession() || !(context.attributes().get("url") instanceof UrlBean url)) {
            return List.of();
        }
        String target = restart ? url.getLoginRestartFlowUrl() : url.getLoginUrl();
        return hasText(target) ? List.of(link("restart", target, "${backToLogin}")) : List.of();
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    /**
     * Message text Keycloak's templates print through {@code kcSanitize}, as
     * plain text: the guillemet entities some link labels start with
     * ({@code &laquo; Back to Application}) become characters.
     */
    static String plainText(String text) {
        if (text == null) {
            return null;
        }
        return text.replace("&laquo;", "\u00ab").replace("&raquo;", "\u00bb").replace("&amp;", "&");
    }

    /**
     * {@code url} minus {@code session_code} and {@code execution} when it is
     * a {@code /login-actions/} URL. On a GET there Keycloak treats the
     * pair as a submission of the current step; without it, it renders the
     * step. Order and encoding of the other parameters are kept.
     */
    static String withoutStepSubmission(String url) {
        if (url == null || !url.contains("/login-actions/")) {
            return url;
        }
        return withoutQueryParams(url, Set.of("session_code", "execution"));
    }

    /** {@code value} minus the named query parameters, keeping order and encoding. */
    static String withoutQueryParams(String value, Set<String> names) {
        int queryStart = value.indexOf('?');
        if (queryStart < 0) {
            return value;
        }
        int fragmentStart = value.indexOf('#', queryStart);
        String query = fragmentStart < 0 ? value.substring(queryStart + 1) : value.substring(queryStart + 1, fragmentStart);
        String fragment = fragmentStart < 0 ? "" : value.substring(fragmentStart);
        String kept = Arrays.stream(query.split("&"))
            .filter(param -> !param.isEmpty() && !names.contains(param.split("=", 2)[0]))
            .collect(Collectors.joining("&"));
        return value.substring(0, queryStart) + (kept.isEmpty() ? "" : "?" + kept) + fragment;
    }

    static Map<String, Object> formField(
        String name,
        String type,
        MessageText label,
        boolean required,
        String autocomplete,
        String value
    ) {
        Map<String, Object> field = new LinkedHashMap<>();
        field.put("name", name);
        field.put("type", type);
        (label == null ? MessageText.literal(null) : label).putIn(field, "label");
        field.put("required", required);
        field.put("autocomplete", autocomplete);
        if (value != null && !value.isBlank()) {
            field.put("value", value);
        }
        return field;
    }

    /** Puts a list of texts, with their keys by position in {@code nameKeys} (null for a text without one) when any has one. */
    static void putTexts(Map<String, Object> target, String name, List<MessageText> texts) {
        target.put(name, texts.stream().map(MessageText::text).toList());
        List<String> keys = texts.stream().map(MessageText::key).toList();
        if (keys.stream().anyMatch(Objects::nonNull)) {
            target.put(name + "Keys", keys);
        }
    }

    /** A password field, with the labels of the button that shows and hides what the user types. */
    Map<String, Object> passwordField(String name, String labelKey, String autocomplete) {
        Map<String, Object> field = formField(name, "password", message(labelKey), true, autocomplete, null);
        message("showPassword").putIn(field, "showLabel");
        message("hidePassword").putIn(field, "hideLabel");
        return field;
    }

    /**
     * The label of a sign-in page's {@code username} field, as Keycloak's
     * templates choose it: the username alone when the realm does not sign in
     * with emails, the email alone when it is the username, else either.
     */
    MessageText usernameLabel() {
        if (context.realm() == null || !context.realm().isLoginWithEmailAllowed()) {
            return message("username");
        }
        return message(context.realm().isRegistrationEmailAsUsername() ? "email" : "usernameOrEmail");
    }

    /** A checkbox that signs the user out of their other devices, checked as in Keycloak's templates. */
    Map<String, Object> logoutSessionsField() {
        Map<String, Object> field = formField("logout-sessions", "checkbox", message("logoutOtherSessions"), false, null, "on");
        field.put("checked", true);
        return field;
    }

    /** A secondary submit button: {@code name=value} posted with the form. */
    static Map<String, Object> secondaryAction(String name, String value, MessageText label) {
        Map<String, Object> action = new LinkedHashMap<>();
        action.put("name", name);
        action.put("type", "submit");
        label.putIn(action, "label");
        action.put("value", value);
        return action;
    }

    String firstFormValue(String key) {
        MultivaluedMap<String, String> formData = context.formData();
        return formData == null ? null : formData.getFirst(key);
    }

    static String firstNonBlank(String first, String second) {
        if (first != null && !first.isBlank()) {
            return first;
        }
        return second;
    }

    static Map<String, Object> otpPolicy(OTPPolicy policy) {
        if (policy == null) {
            return Map.of();
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("type", policy.getType());
        result.put("algorithm", policy.getAlgorithm());
        result.put("digits", policy.getDigits());
        result.put("period", policy.getPeriod());
        result.put("lookAheadWindow", policy.getLookAheadWindow());
        result.put("initialCounter", policy.getInitialCounter());
        result.put("codeReusable", policy.isCodeReusable());
        return result;
    }
}
