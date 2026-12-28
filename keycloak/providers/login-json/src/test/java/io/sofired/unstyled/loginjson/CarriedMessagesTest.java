package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.MessageType;
import org.keycloak.models.utils.FormMessage;

final class CarriedMessagesTest {
    private static final long NOW = 1_800_000_000L;

    private static FormMessage message(String field, String key, Object... parameters) {
        return new FormMessage(field, key, parameters);
    }

    private static String encode(FormMessage... messages) {
        return CarriedMessages.encode("login", "e", MessageType.ERROR, List.of(messages), NOW);
    }

    private static CarriedMessages.Saved decode(String value) {
        return CarriedMessages.decode(value, NOW);
    }

    /** A note's JSON with one message entry, and the other parts of a valid note. */
    private static String note(String entries) {
        return "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"exec\":\"\",\"type\":\"ERROR\",\"m\":" + entries + "}";
    }

    @Test
    void theKeysFieldsParametersAndTypeComeBackAsTheyWentIn() {
        String value = CarriedMessages.encode("verify-email", "VERIFY_EMAIL", MessageType.ERROR,
            List.of(message(null, "emailSendTooSoon", 30, "a", true, 5_000_000_000L), message("username", "invalidUsernameMessage")), NOW);

        CarriedMessages.Saved saved = decode(value);

        assertEquals(MessageType.ERROR, saved.type());
        assertEquals(2, saved.messages().size());
        assertEquals(FormMessage.GLOBAL, saved.messages().get(0).getField());
        assertEquals("emailSendTooSoon", saved.messages().get(0).getMessage());
        assertEquals(List.of(30, "a", true, 5_000_000_000L), List.of(saved.messages().get(0).getParameters()));
        assertEquals("username", saved.messages().get(1).getField());
        assertEquals("invalidUsernameMessage", saved.messages().get(1).getMessage());
        assertEquals(0, saved.messages().get(1).getParameters().length);
    }

    @Test
    void theNoteIsForTheStepItCameFromAndNoOther() {
        CarriedMessages.Saved saved = decode(CarriedMessages.encode("verify-email", "VERIFY_EMAIL", MessageType.ERROR,
            List.of(message(null, "k")), NOW));
        assertTrue(saved.isFor("verify-email", "VERIFY_EMAIL"));
        assertFalse(saved.isFor("login", "VERIFY_EMAIL"));
        assertFalse(saved.isFor("verify-email", "OTHER"));
        assertFalse(saved.isFor("verify-email", null));
        // No execution matches no execution.
        assertTrue(decode(CarriedMessages.encode("login", null, MessageType.INFO, List.of(message(null, "k")), NOW)).isFor("login", null));
    }

    @Test
    void theInfoAndWarningTypesAreKept() {
        for (MessageType type : List.of(MessageType.INFO, MessageType.WARNING, MessageType.SUCCESS)) {
            assertEquals(type, decode(CarriedMessages.encode("login", "e", type, List.of(message(null, "k")), NOW)).type());
        }
    }

    @Test
    void aNoteIsReadUpToSixtySecondsAfterItWasWrittenAndNotAfter() {
        String value = encode(message(null, "k"));
        assertNotNull(CarriedMessages.decode(value, NOW));
        assertNotNull(CarriedMessages.decode(value, NOW + CarriedMessages.MAX_AGE_SECONDS));
        assertNull(CarriedMessages.decode(value, NOW + CarriedMessages.MAX_AGE_SECONDS + 1));
        assertNull(CarriedMessages.decode(value, NOW + 3600));
        // A clock a little behind the writer's is no reason to drop it.
        assertNotNull(CarriedMessages.decode(value, NOW - 5));
    }

    @Test
    void nothingIsStoredForNoMessagesNoTypeOrNoPage() {
        assertNull(CarriedMessages.encode("login", "e", MessageType.ERROR, List.of(), NOW));
        assertNull(CarriedMessages.encode("login", "e", MessageType.ERROR, null, NOW));
        assertNull(CarriedMessages.encode("login", "e", null, List.of(message(null, "k")), NOW));
        assertNull(CarriedMessages.encode(null, "e", MessageType.ERROR, List.of(message(null, "k")), NOW));
        assertNull(CarriedMessages.encode("login", "e", MessageType.ERROR, List.of(new FormMessage()), NOW));
    }

    @Test
    void theMessageCountIsBoundedAtFiveNotSix() {
        CarriedMessages.Saved five = decode(CarriedMessages.encode("login", "e", MessageType.ERROR,
            Collections.nCopies(CarriedMessages.MAX_MESSAGES, message(null, "k")), NOW));
        assertEquals(5, five.messages().size());
        assertNull(CarriedMessages.encode("login", "e", MessageType.ERROR,
            Collections.nCopies(CarriedMessages.MAX_MESSAGES + 1, message(null, "k")), NOW));
    }

    @Test
    void theParameterCountIsBoundedAtFiveNotSix() {
        CarriedMessages.Saved five = decode(encode(message(null, "k", 1, 2, 3, 4, 5)));
        assertEquals(List.of(1, 2, 3, 4, 5), List.of(five.messages().get(0).getParameters()));
        assertNull(encode(message(null, "k", 1, 2, 3, 4, 5, 6)));
    }

    @Test
    void theEncodedNoteIsBoundedAt2048BytesNotMore() {
        int base = encode(message(null, "x")).getBytes(StandardCharsets.UTF_8).length;
        String exact = encode(message(null, "x" + "x".repeat(CarriedMessages.MAX_BYTES - base)));
        assertNotNull(exact);
        assertEquals(CarriedMessages.MAX_BYTES, exact.getBytes(StandardCharsets.UTF_8).length);
        assertNotNull(decode(exact));
        assertNull(encode(message(null, "x" + "x".repeat(CarriedMessages.MAX_BYTES - base + 1))));
        // Multi-byte text counts in bytes: 2 bytes per character, so half the characters is already over.
        assertNull(encode(message(null, "é".repeat(CarriedMessages.MAX_BYTES / 2))));
        // The same bound holds on read: a well-formed note one byte over is not read.
        String over = exact.replace("\"k\":\"x", "\"k\":\"xx");
        assertEquals(CarriedMessages.MAX_BYTES + 1, over.getBytes(StandardCharsets.UTF_8).length);
        assertNull(decode(over));
    }

    @Test
    void aParameterThatIsNotAStringANumberOrABooleanStoresNothing() {
        assertNull(encode(message(null, "k", new Object())));
        assertNull(encode(message(null, "k", 1.5)));
        assertNull(encode(message(null, "k", (Object) null)));
        assertNull(encode(message(null, "k", List.of(1))));
        assertTrue(CarriedMessages.hasUnsupportedParameter(List.of(message(null, "k", "ok", 1.5))));
        assertFalse(CarriedMessages.hasUnsupportedParameter(List.of(message(null, "k", "ok", 1, 2L, true), message(null, "j"))));
        assertFalse(CarriedMessages.hasUnsupportedParameter(null));
    }

    @Test
    void anythingThatIsNotExactlyWhatEncodeWritesReadsAsNothing() {
        List<String> shapes = new ArrayList<>(List.of(
            "not json", "{}", "[]", "null", "{\"v\":2}",
            note("[]"),
            note("\"x\""),
            // Missing or wrong parts of the note.
            "{\"v\":1,\"page\":\"a\",\"exec\":\"\",\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}]}",
            "{\"v\":1,\"t\":\"1\",\"page\":\"a\",\"exec\":\"\",\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}]}",
            "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}]}",
            "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"exec\":null,\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}]}",
            "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"exec\":\"\",\"type\":\"NOPE\",\"m\":[{\"k\":\"x\"}]}",
            // An unknown key, at the top and in an entry.
            "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"exec\":\"\",\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}],\"extra\":1}",
            note("[{\"k\":\"x\",\"extra\":1}]"),
            // A message with no key, a field that is not text, or a null field.
            note("[{\"p\":[1]}]"),
            note("[{\"f\":1,\"k\":\"x\"}]"),
            note("[{\"f\":null,\"k\":\"x\"}]"),
            note("[{\"k\":null}]"),
            note("[\"x\"]"),
            // Parameters: empty, not a list, nested, null, float, an object.
            note("[{\"k\":\"x\",\"p\":[]}]"),
            note("[{\"k\":\"x\",\"p\":\"1\"}]"),
            note("[{\"k\":\"x\",\"p\":[[1]]}]"),
            note("[{\"k\":\"x\",\"p\":[null]}]"),
            note("[{\"k\":\"x\",\"p\":[1.5]}]"),
            note("[{\"k\":\"x\",\"p\":[{\"a\":1}]}]"),
            // Over the counts.
            note("[" + String.join(",", Collections.nCopies(CarriedMessages.MAX_MESSAGES + 1, "{\"k\":\"x\"}")) + "]"),
            note("[{\"k\":\"x\",\"p\":[1,2,3,4,5,6]}]")));
        shapes.add(null);
        shapes.add("");
        for (String value : shapes) {
            assertNull(decode(value), String.valueOf(value));
        }
        // The same shapes with the allowed limits are read.
        assertNotNull(decode(note("[{\"k\":\"x\",\"p\":[1,2,3,4,5]}]")));
        assertNotNull(decode(note("[" + String.join(",", Collections.nCopies(CarriedMessages.MAX_MESSAGES, "{\"k\":\"x\"}")) + "]")));
        assertNotNull(decode(note("[{\"f\":\"username\",\"k\":\"x\",\"p\":[\"a\",true,1]}]")));
        // Over the byte cap, even if well formed.
        String padded = "{\"v\":1,\"t\":" + NOW + ",\"page\":\"a\",\"exec\":\"" + "e".repeat(CarriedMessages.MAX_BYTES)
            + "\",\"type\":\"ERROR\",\"m\":[{\"k\":\"x\"}]}";
        assertNull(decode(padded));
    }
}
