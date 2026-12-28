package io.sofired.unstyled.loginjson;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.keycloak.forms.login.MessageType;
import org.keycloak.models.utils.FormMessage;
import org.keycloak.util.JsonSerialization;

/**
 * The messages of a login page that is handed to the SPA, kept in an auth-session note so the
 * SPA's own fetch of the step can show them once ({@link JsonLoginFormsProvider}).
 *
 * <p>The SPA resumes a handed-off step with a fresh render, which does not repeat an error
 * Keycloak set only on the original GET (a verify-email resend inside the cooldown, a login page
 * after a failed IdP callback). The hand-off saves such messages here, and the fresh render shows
 * them once. What is stored is what Keycloak's {@link FormMessage} holds: the field name, the
 * message key and the parameters, plus the message type and the time the note was written. It
 * never holds rendered text or HTML: the text is built, in the request's locale, when the step is
 * rendered as JSON.
 *
 * <p>The note is bound to the step it came from (the page alias and the execution). Every JSON
 * render in the auth session consumes it: the render of that step shows it, a render of any other
 * step drops it. It also expires: a note written more than {@value #MAX_AGE_SECONDS} seconds
 * before it is read is dropped, so a hand-off the SPA never followed cannot show its message
 * later. The note is bounded: {@value #MAX_MESSAGES} messages, {@value #MAX_PARAMETERS}
 * parameters each, {@value #MAX_BYTES} bytes encoded. A page over a bound stores nothing, never a
 * cut-down copy. Anything that cannot be read back, whatever the reason, reads as no messages.
 *
 * <p>This is response formatting for the SPA. It decides nothing about who may do what: Keycloak
 * set these messages for this auth session already, and the note lives in that session.
 */
final class CarriedMessages {
    /** The auth note that holds the encoded messages. */
    static final String NOTE = "unstyled.handoffMessages";
    static final int MAX_MESSAGES = 5;
    static final int MAX_PARAMETERS = 5;
    static final int MAX_BYTES = 2048;
    /**
     * A note older than this many seconds is dropped when read. Both times are wall-clock
     * seconds, possibly from different nodes, so the age is approximate; skew only drops a note.
     */
    static final int MAX_AGE_SECONDS = 60;
    private static final int VERSION = 1;
    private static final Set<String> NOTE_KEYS = Set.of("v", "t", "page", "exec", "type", "m");
    private static final Set<String> MESSAGE_KEYS = Set.of("f", "k", "p");

    private CarriedMessages() {
    }

    /** What a note holds: the step it is for, and the messages. */
    record Saved(String page, String execution, MessageType type, List<FormMessage> messages) {
        /** True for the step the note was written on: the same page alias, and the same execution (none matches none). */
        boolean isFor(String page, String execution) {
            return this.page.equals(page) && this.execution.equals(execution == null ? "" : execution);
        }
    }

    /**
     * The note's value for a page's messages, written at {@code writtenAt} (epoch seconds), or null
     * when there is nothing to store: no messages, no page alias, a parameter that is not a
     * string, a number or a boolean, or a bound exceeded.
     */
    static String encode(String page, String execution, MessageType type, List<FormMessage> messages, long writtenAt) {
        if (page == null || type == null || messages == null || messages.isEmpty() || messages.size() > MAX_MESSAGES) {
            return null;
        }
        List<Object> encoded = new ArrayList<>();
        for (FormMessage message : messages) {
            if (message == null || message.getMessage() == null) {
                return null;
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            // A message with no field is Keycloak's "global" one: left out, and global again when read.
            if (message.getField() != null && !FormMessage.GLOBAL.equals(message.getField())) {
                entry.put("f", message.getField());
            }
            entry.put("k", message.getMessage());
            Object[] parameters = message.getParameters();
            if (parameters != null && parameters.length > 0) {
                if (parameters.length > MAX_PARAMETERS) {
                    return null;
                }
                List<Object> values = new ArrayList<>();
                for (Object parameter : parameters) {
                    if (!supported(parameter)) {
                        return null;
                    }
                    values.add(parameter);
                }
                entry.put("p", values);
            }
            encoded.add(entry);
        }
        Map<String, Object> note = new LinkedHashMap<>();
        note.put("v", VERSION);
        note.put("t", writtenAt);
        note.put("page", page);
        note.put("exec", execution == null ? "" : execution);
        note.put("type", type.name());
        note.put("m", encoded);
        try {
            String value = JsonSerialization.writeValueAsString(note);
            return value.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES ? null : value;
        } catch (Exception e) {
            return null;
        }
    }

    /** True when a message in the list has a parameter that cannot be carried (not a string, number or boolean). */
    static boolean hasUnsupportedParameter(List<FormMessage> messages) {
        if (messages == null) {
            return false;
        }
        for (FormMessage message : messages) {
            Object[] parameters = message == null ? null : message.getParameters();
            if (parameters != null) {
                for (Object parameter : parameters) {
                    if (!supported(parameter)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /** The parameter types MessageFormat renders as Keycloak would have. */
    private static boolean supported(Object parameter) {
        return parameter instanceof String || parameter instanceof Integer || parameter instanceof Long || parameter instanceof Boolean;
    }

    /**
     * The messages a note holds, or null when it is absent, was written more than
     * {@value #MAX_AGE_SECONDS} seconds before {@code now} (epoch seconds), or is not exactly what
     * {@link #encode} writes: an unknown key, an empty parameter list and an unsupported
     * parameter all read as none.
     */
    static Saved decode(String value, long now) {
        if (value == null || value.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            return null;
        }
        try {
            Map<?, ?> note = JsonSerialization.readValue(value, Map.class);
            if (!note.keySet().equals(NOTE_KEYS) || !Integer.valueOf(VERSION).equals(note.get("v"))
                || !(note.get("t") instanceof Number written) || now - written.longValue() > MAX_AGE_SECONDS
                || !(note.get("page") instanceof String page)
                || !(note.get("exec") instanceof String execution) || !(note.get("type") instanceof String typeName)
                || !(note.get("m") instanceof List<?> entries) || entries.isEmpty() || entries.size() > MAX_MESSAGES) {
                return null;
            }
            MessageType type = MessageType.valueOf(typeName);
            List<FormMessage> messages = new ArrayList<>();
            for (Object entry : entries) {
                if (!(entry instanceof Map<?, ?> fields) || !MESSAGE_KEYS.containsAll(fields.keySet())
                    || !(fields.get("k") instanceof String key)) {
                    return null;
                }
                String field = null;
                if (fields.containsKey("f")) {
                    if (!(fields.get("f") instanceof String name)) {
                        return null;
                    }
                    field = name;
                }
                Object[] parameters = new Object[0];
                if (fields.containsKey("p")) {
                    if (!(fields.get("p") instanceof List<?> values) || values.isEmpty() || values.size() > MAX_PARAMETERS) {
                        return null;
                    }
                    for (Object parameter : values) {
                        if (!supported(parameter)) {
                            return null;
                        }
                    }
                    parameters = values.toArray();
                }
                messages.add(new FormMessage(field, key, parameters));
            }
            return new Saved(page, execution, type, List.copyOf(messages));
        } catch (Exception e) {
            return null;
        }
    }
}
