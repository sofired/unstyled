package io.sofired.unstyled.loginjson;

import java.util.List;
import java.util.Map;

/**
 * Text for the page and, when it is exactly one Keycloak message, that message's key and arguments.
 * {@code key} is null for any other text, and {@code args} is null when there are none.
 */
record MessageText(String text, String key, List<Object> args) {
    static MessageText literal(String text) {
        return new MessageText(text, null, null);
    }

    /** Puts the text in {@code target} as {@code name}, with {@code nameKey} and {@code nameArgs} when it has them. */
    void putIn(Map<String, Object> target, String name) {
        target.put(name, text);
        if (key != null) {
            target.put(name + "Key", key);
            if (args != null) {
                target.put(name + "Args", args);
            }
        }
    }
}
