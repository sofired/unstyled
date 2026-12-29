package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.MessageType;
import org.keycloak.models.utils.FormMessage;

/**
 * The payload's {@code messages} and {@code fieldErrors}, from Keycloak's messages for the page.
 *
 * <p>Each message appears once. An error on a visible field of {@code form.fields} goes in
 * {@code fieldErrors} under that field's name; everything else goes in {@code messages}, with its
 * type. {@link #place} decides that from the finished payload, so it runs last.
 */
final class PageMessages {
    /**
     * Keycloak words these like an ordinary wrong password or code, so a caller cannot tell that the
     * account exists and is locked. Their key would tell, so they get the ordinary error's.
     */
    private static final Map<String, String> SAME_TEXT_ON_PURPOSE = Map.of(
        "accountTemporarilyDisabledMessage", "invalidUserMessage",
        "accountPermanentlyDisabledMessage", "invalidUserMessage",
        "accountTemporarilyDisabledMessageTotp", "invalidTotpMessage",
        "accountPermanentlyDisabledMessageTotp", "invalidTotpMessage");

    private PageMessages() {
    }

    /**
     * A message in the request's locale. {@code field} is null for a general message. {@code key} is
     * null when the client gets only the text, and {@code args} is null when there are none.
     */
    record PageMessage(String field, MessageType type, String text, String key, List<Object> args) {
        boolean isError() {
            return type == MessageType.ERROR;
        }

        private Map<String, Object> toJson(boolean withType) {
            Map<String, Object> json = new LinkedHashMap<>();
            if (withType) {
                json.put("type", (type == null ? MessageType.INFO : type).name().toLowerCase(Locale.ROOT));
            }
            json.put("text", text);
            if (key != null) {
                json.put("key", key);
            }
            if (args != null) {
                json.put("args", args);
            }
            return json;
        }
    }

    /**
     * Keycloak's messages, formatted. {@code isKey} tells whether the message bundle has a key: a
     * message without one is text that was already written out, sent without a {@code key}.
     */
    static List<PageMessage> read(List<FormMessage> messages, MessageType type, Function<FormMessage, String> formatter, Predicate<String> isKey) {
        List<PageMessage> result = new ArrayList<>();
        for (FormMessage message : messages == null ? List.<FormMessage>of() : messages) {
            String field = FormMessage.GLOBAL.equals(message.getField()) ? null : message.getField();
            String text = formatter.apply(message);
            if (!isKey.test(message.getMessage())) {
                result.add(new PageMessage(field, type, text, null, null));
                continue;
            }
            List<Object> args = args(message, text, formatter);
            result.add(new PageMessage(field, type, text, args == null ? null : key(message, text, formatter), withoutUnused(args)));
        }
        return result;
    }

    /** The message's key, or the ordinary error's when the two have the same text on purpose. */
    private static String key(FormMessage message, String text, Function<FormMessage, String> formatter) {
        String ordinary = SAME_TEXT_ON_PURPOSE.get(message.getMessage());
        return ordinary != null && text.equals(formatter.apply(new FormMessage(message.getField(), ordinary))) ? ordinary : message.getMessage();
    }

    /**
     * The message's arguments by position, with null for each one its text does not use, so they
     * never say more than the text does (Keycloak can pass a rejected value to a message that does
     * not show it). Null when the text uses an argument that is not a string, a number or a boolean.
     */
    static List<Object> args(FormMessage message, String text, Function<FormMessage, String> formatter) {
        Object[] parameters = message.getParameters() == null ? new Object[0] : message.getParameters();
        List<Object> args = new ArrayList<>();
        for (int i = 0; i < parameters.length; i++) {
            Object[] without = Arrays.copyOf(parameters, parameters.length, Object[].class);
            without[i] = null;
            if (parameters[i] == null || formatter.apply(new FormMessage(message.getField(), message.getMessage(), without)).equals(text)) {
                args.add(null);
            } else if (parameters[i] instanceof String || parameters[i] instanceof Number || parameters[i] instanceof Boolean) {
                args.add(parameters[i]);
            } else {
                return null;
            }
        }
        return args;
    }

    /** {@code args}, or null when the text uses none of them. */
    static List<Object> withoutUnused(List<Object> args) {
        return args == null || args.stream().allMatch(Objects::isNull) ? null : args;
    }

    /**
     * Adds saved messages ({@link CarriedMessages}) to the render's own: errors when the render has
     * no error, other messages when it has none of those. What the render has is never replaced.
     */
    static void addSaved(List<PageMessage> own, List<PageMessage> saved) {
        boolean hasError = own.stream().anyMatch(PageMessage::isError);
        boolean hasOther = own.stream().anyMatch(message -> !message.isError());
        for (PageMessage message : saved) {
            if (message.isError() ? !hasError : !hasOther) {
                own.add(message);
            }
        }
    }

    /**
     * Titles an info page that has no header with its message, as {@code info.ftl}; only a single one has a key.
     * The text is exactly that of {@code messages}, where each message appears once.
     * {@code titleFromMessages} tells a client that the title repeats them.
     */
    static void putTitle(Map<String, Object> payload, List<PageMessage> pageMessages) {
        List<PageMessage> shown = pageMessages.stream()
            .map(message -> new PageMessage(null, message.type(), message.text(), message.key(), message.args()))
            .distinct()
            .toList();
        if (shown.isEmpty()) {
            return;
        }
        if (shown.size() == 1) {
            PageMessage message = shown.get(0);
            new MessageText(message.text(), message.key(), message.args()).putIn(payload, "title");
        } else {
            MessageText.literal(shown.stream().map(PageMessage::text).collect(Collectors.joining(" "))).putIn(payload, "title");
        }
        payload.put("titleFromMessages", true);
    }

    /** Puts {@code messages} and {@code fieldErrors} in a payload whose {@code form} is final. */
    static void place(Map<String, Object> payload, LoginFormsPages page, List<PageMessage> pageMessages) {
        Set<String> visible = visibleFields(payload);
        Set<Map<String, Object>> messages = new LinkedHashSet<>();
        Map<String, Set<Map<String, Object>>> fieldErrors = new LinkedHashMap<>();
        // Registration with the email as the username has no username field, and Keycloak can report
        // the same problem on both names: the username's errors are the email's, if it has none.
        boolean emailIsUsername = page == LoginFormsPages.REGISTER && visible.contains("email") && !visible.contains("username");
        List<PageMessage> usernameErrors = new ArrayList<>();
        for (PageMessage message : pageMessages) {
            String field = formField(page, message.field());
            if (message.isError() && emailIsUsername && "username".equals(field)) {
                usernameErrors.add(message);
            } else if (message.isError() && field != null && visible.contains(field)) {
                fieldErrors.computeIfAbsent(field, ignored -> new LinkedHashSet<>()).add(message.toJson(false));
            } else {
                messages.add(message.toJson(true));
            }
        }
        if (!usernameErrors.isEmpty() && !fieldErrors.containsKey("email")) {
            Set<Map<String, Object>> emailErrors = new LinkedHashSet<>();
            usernameErrors.forEach(message -> emailErrors.add(message.toJson(false)));
            fieldErrors.put("email", emailErrors);
        }
        Map<String, Object> errorLists = new LinkedHashMap<>();
        fieldErrors.forEach((field, errors) -> errorLists.put(field, List.copyOf(errors)));
        payload.put("messages", List.copyOf(messages));
        payload.put("fieldErrors", errorLists);
    }

    /** The form's name for a field, where Keycloak reports an error under another one. */
    private static String formField(LoginFormsPages page, String field) {
        // Keycloak reports an unknown username or a locked account under username, and a wrong
        // password under password. Its template shows both in one place, so a caller cannot tell
        // which accounts exist.
        if (page == LoginFormsPages.LOGIN && "username".equals(field)) {
            return "password";
        }
        // OTPFormAuthenticator reads the code from otp but reports a wrong one under totp.
        // TOTP setup submits totp and keeps it.
        if (page == LoginFormsPages.LOGIN_TOTP && "totp".equals(field)) {
            return "otp";
        }
        // UpdatePassword reads password-new but reports its errors under password.
        if (page == LoginFormsPages.LOGIN_UPDATE_PASSWORD && "password".equals(field)) {
            return "password-new";
        }
        return field;
    }

    /** The names of the form's fields a user can see. */
    private static Set<String> visibleFields(Map<String, Object> payload) {
        Set<String> names = new LinkedHashSet<>();
        if (payload.get("form") instanceof Map<?, ?> form && form.get("fields") instanceof List<?> fields) {
            for (Object entry : fields) {
                if (entry instanceof Map<?, ?> field && field.get("name") instanceof String name && !"hidden".equals(field.get("type"))) {
                    names.add(name);
                }
            }
        }
        return names;
    }
}
