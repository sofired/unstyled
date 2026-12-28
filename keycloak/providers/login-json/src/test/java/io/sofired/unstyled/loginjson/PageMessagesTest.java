package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import io.sofired.unstyled.loginjson.PageMessages.PageMessage;
import java.text.MessageFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.MessageType;
import org.keycloak.models.utils.FormMessage;

final class PageMessagesTest {
    private static final Map<String, String> ENGLISH = Map.of(
        "invalidUserMessage", "Invalid username or password.",
        "invalidPasswordMinLengthMessage", "Invalid password: minimum length {0}.",
        "error-invalid-length", "{0} must have a length between {1} and {2}.",
        "error-invalid-value", "{0} is invalid.",
        "expiry", "Expires in {0,choice,0#{1} seconds|1#{2} minutes}.",
        "listed", "Not allowed: {0}.");
    private static final Map<String, String> GERMAN = Map.of(
        "invalidPasswordMinLengthMessage", "Ungültiges Passwort: Es muss mindestens {0} Zeichen lang sein.");

    /** Reads messages as Keycloak formats them: the bundle's pattern, or the message itself when it has none. */
    private static List<PageMessage> read(Map<String, String> bundle, Locale locale, MessageType type, FormMessage... messages) {
        return PageMessages.read(List.of(messages), type,
            message -> bundle.containsKey(message.getMessage())
                ? new MessageFormat(bundle.get(message.getMessage()), locale).format(message.getParameters())
                : message.getMessage(),
            bundle::containsKey);
    }

    private static List<PageMessage> errors(FormMessage... messages) {
        return read(ENGLISH, Locale.ENGLISH, MessageType.ERROR, messages);
    }

    private static PageMessage error(String field, String text) {
        return new PageMessage(field, MessageType.ERROR, text, null, null);
    }

    private static Map<String, Object> field(String name, String type) {
        return Map.of("name", name, "type", type);
    }

    @SafeVarargs
    private static Map<String, Object> place(LoginFormsPages page, List<PageMessage> messages, Map<String, Object>... fields) {
        Map<String, Object> payload = new LinkedHashMap<>();
        if (fields.length > 0) {
            payload.put("form", Map.of("fields", List.of(fields)));
        }
        PageMessages.place(payload, page, messages);
        payload.remove("form");
        return payload;
    }

    private static Map<String, Object> payload(List<?> messages, Map<String, ?> fieldErrors) {
        return Map.of("messages", messages, "fieldErrors", fieldErrors);
    }

    private static Map<String, Object> general(String text) {
        return Map.of("type", "error", "text", text);
    }

    // ---- key and args

    @Test
    void aMessageFromTheBundleHasItsKeyAndTheArgumentsItsTextUses() {
        assertEquals(List.of(
            new PageMessage(null, MessageType.ERROR, "Invalid username or password.", "invalidUserMessage", null),
            new PageMessage("password", MessageType.ERROR, "Invalid password: minimum length 8.", "invalidPasswordMinLengthMessage", List.of(8))
        ), errors(new FormMessage("invalidUserMessage"), new FormMessage("password", "invalidPasswordMinLengthMessage", 8)));
    }

    @Test
    void theSameKeyHasEachLocalesText() {
        FormMessage message = new FormMessage("password", "invalidPasswordMinLengthMessage", 8);
        PageMessage english = read(ENGLISH, Locale.ENGLISH, MessageType.ERROR, message).get(0);
        PageMessage german = read(GERMAN, Locale.GERMAN, MessageType.ERROR, message).get(0);
        assertEquals("Invalid password: minimum length 8.", english.text());
        assertEquals("Ungültiges Passwort: Es muss mindestens 8 Zeichen lang sein.", german.text());
        assertEquals(english.key(), german.key());
        assertEquals(english.args(), german.args());
    }

    @Test
    void aLockedAccountsKeyIsTheOrdinaryErrorsWhileTheTextIsTheSame() {
        Map<String, String> bundle = new HashMap<>(Map.of(
            "invalidUserMessage", "Invalid username or password.",
            "accountTemporarilyDisabledMessage", "Invalid username or password.",
            "accountPermanentlyDisabledMessage", "Invalid username or password.",
            "invalidTotpMessage", "Invalid authenticator code.",
            "accountTemporarilyDisabledMessageTotp", "Invalid authenticator code.",
            "accountPermanentlyDisabledMessageTotp", "Invalid authenticator code."));
        for (String locked : List.of("accountTemporarilyDisabledMessage", "accountPermanentlyDisabledMessage")) {
            assertEquals(read(bundle, Locale.ENGLISH, MessageType.ERROR, new FormMessage("username", "invalidUserMessage")),
                read(bundle, Locale.ENGLISH, MessageType.ERROR, new FormMessage("username", locked)));
            assertEquals(read(bundle, Locale.ENGLISH, MessageType.ERROR, new FormMessage("totp", "invalidTotpMessage")),
                read(bundle, Locale.ENGLISH, MessageType.ERROR, new FormMessage("totp", locked + "Totp")));
        }
        bundle.put("accountTemporarilyDisabledMessage", "Too many attempts. Try again later.");
        assertEquals("accountTemporarilyDisabledMessage",
            read(bundle, Locale.ENGLISH, MessageType.ERROR, new FormMessage("username", "accountTemporarilyDisabledMessage")).get(0).key());
    }

    @Test
    void textThatIsNotAKeyIsSentWithoutOne() {
        assertEquals(List.of(error("nickname", "Taken: s3cret")), errors(new FormMessage("nickname", "Taken: s3cret", "s3cret")));
    }

    @Test
    void anArgumentTheTextDoesNotUseIsNull() {
        // Keycloak's validators add the rejected value to the arguments, whether or not the message shows it.
        PageMessage message = errors(new FormMessage("password", "error-invalid-value", "Password", "hunter2")).get(0);
        assertEquals("Password is invalid.", message.text());
        assertEquals(Arrays.asList("Password", null), message.args());
        assertFalse(place(LoginFormsPages.LOGIN, List.of(message), field("password", "password")).toString().contains("hunter2"));
    }

    @Test
    void aSubmittedValueTheTextDoesNotShowIsNotSent() {
        assertEquals(new PageMessage(null, MessageType.ERROR, "Invalid username or password.", "invalidUserMessage", null),
            errors(new FormMessage(null, "invalidUserMessage", "s3cret-password", "123456")).get(0));
    }

    @Test
    void anArgumentUsedInsideAChoiceIsKeptAndTheOtherBranchsIsNot() {
        PageMessage message = errors(new FormMessage(null, "expiry", 1, 60, 5)).get(0);
        assertEquals("Expires in 5 minutes.", message.text());
        assertEquals(Arrays.asList(1, null, 5), message.args());
    }

    @Test
    void aUsedArgumentThatIsNotASimpleValueLeavesOutTheKeyAndTheArguments() {
        assertEquals(error(null, "Not allowed: [a, b]."), errors(new FormMessage(null, "listed", List.of("a", "b"))).get(0));
        // One the text does not use changes nothing.
        assertEquals(Arrays.asList("Email", null),
            errors(new FormMessage(null, "error-invalid-value", "Email", List.of("a"))).get(0).args());
    }

    @Test
    void theArgumentsOfALengthErrorStayInPosition() {
        assertEquals(List.of("Nickname", 3, 20),
            errors(new FormMessage("nickname", "error-invalid-length", "Nickname", 3, 20)).get(0).args());
    }

    @Test
    void noMessagesIsAnEmptyList() {
        assertEquals(List.of(), PageMessages.read(null, null, FormMessage::getMessage, key -> true));
    }

    // ---- where a message goes

    @Test
    void anErrorOnAVisibleFieldGoesUnderItAndNowhereElse() {
        assertEquals(payload(List.of(general("Global")), Map.of("username", List.of(Map.of("text", "One"), Map.of("text", "Two")))),
            place(LoginFormsPages.LOGIN_RESET_PASSWORD, List.of(error("username", "One"), error(null, "Global"), error("username", "Two")),
                field("username", "text")));
    }

    @Test
    void anErrorOnAHiddenOrAbsentFieldOrOnAPageWithoutAFormIsGeneral() {
        List<PageMessage> messages = List.of(error("id", "Bad"));
        Map<String, Object> expected = payload(List.of(general("Bad")), Map.of());
        assertEquals(expected, place(LoginFormsPages.LOGIN, messages, field("id", "hidden")));
        assertEquals(expected, place(LoginFormsPages.LOGIN, messages, field("username", "text")));
        assertEquals(expected, place(LoginFormsPages.ERROR, messages));
        assertEquals(expected, place(null, messages));
    }

    @Test
    void anUnplacedMessageHasItsTypeAndAMessageWithoutOneIsInfo() {
        for (MessageType type : MessageType.values()) {
            PageMessage message = new PageMessage(null, type, "Text", "aKey", List.of(1));
            assertEquals(List.of(Map.of("type", type.name().toLowerCase(Locale.ROOT), "text", "Text", "key", "aKey", "args", List.of(1))),
                place(LoginFormsPages.INFO, List.of(message)).get("messages"));
        }
        assertEquals(List.of(Map.of("type", "info", "text", "Text")),
            place(LoginFormsPages.INFO, List.of(new PageMessage(null, null, "Text", null, null))).get("messages"));
    }

    @Test
    void aMessageOnAFieldThatIsNotAnErrorIsGeneral() {
        PageMessage warning = new PageMessage("username", MessageType.WARNING, "Careful", null, null);
        assertEquals(payload(List.of(Map.of("type", "warning", "text", "Careful")), Map.of()),
            place(LoginFormsPages.LOGIN, List.of(warning), field("username", "text")));
    }

    @Test
    void aRepeatedMessageIsSentOnce() {
        assertEquals(payload(List.of(general("Global")), Map.of("username", List.of(Map.of("text", "Bad")))),
            place(LoginFormsPages.LOGIN_RESET_PASSWORD, List.of(error("username", "Bad"), error("username", "Bad"), error(null, "Global"), error(null, "Global")),
                field("username", "text")));
    }

    @Test
    void theLoginPageReportsAUsernameErrorLikeAWrongPassword() {
        Map<String, Object> expected = payload(List.of(), Map.of("password", List.of(Map.of("text", "Bad"))));
        for (String field : List.of("username", "password")) {
            List<PageMessage> messages = List.of(error(field, "Bad"));
            assertEquals(expected, place(LoginFormsPages.LOGIN, messages, field("username", "text"), field("password", "password")));
            assertEquals(expected, place(LoginFormsPages.LOGIN, messages, field("password", "password")));
        }
        // A page that asks only for the username has no wrong password to tell it from.
        assertEquals(Map.of("username", List.of(Map.of("text", "Bad"))),
            place(LoginFormsPages.LOGIN_USERNAME, List.of(error("username", "Bad")), field("username", "text")).get("fieldErrors"));
    }

    @Test
    void theOneTimeCodePageReportsTheCodeErrorUnderOtpAndSetupUnderTotp() {
        List<PageMessage> messages = List.of(error("totp", "Invalid code"));
        Map<String, List<Map<String, String>>> underOtp = Map.of("otp", List.of(Map.of("text", "Invalid code")));
        assertEquals(underOtp, place(LoginFormsPages.LOGIN_TOTP, messages, field("otp", "text")).get("fieldErrors"));
        assertEquals(Map.of("totp", List.of(Map.of("text", "Invalid code"))),
            place(LoginFormsPages.LOGIN_CONFIG_TOTP, messages, field("totp", "text")).get("fieldErrors"));
    }

    @Test
    void theUpdatePasswordPageReportsThePasswordErrorUnderPasswordNew() {
        List<PageMessage> messages = List.of(error("password", "Too short"));
        assertEquals(payload(List.of(), Map.of("password-new", List.of(Map.of("text", "Too short")))),
            place(LoginFormsPages.LOGIN_UPDATE_PASSWORD, messages, field("password-new", "password"), field("password-confirm", "password")));
        assertEquals(Map.of("password", List.of(Map.of("text", "Too short"))),
            place(LoginFormsPages.LOGIN, messages, field("password", "password")).get("fieldErrors"));
    }

    // ---- registration with the email as the username

    @Test
    void aUsernameErrorGoesUnderEmailWhenRegistrationHasNoUsernameField() {
        assertEquals(payload(List.of(), Map.of("email", List.of(Map.of("text", "Username exists")))),
            place(LoginFormsPages.REGISTER, List.of(error("username", "Username exists")), field("email", "email")));
    }

    @Test
    void aUsernameErrorIsDroppedWhenEmailHasItsOwnInEitherOrder() {
        PageMessage username = error("username", "Username exists");
        PageMessage email = error("email", "Email exists");
        Map<String, Object> expected = payload(List.of(), Map.of("email", List.of(Map.of("text", "Email exists"))));
        assertEquals(expected, place(LoginFormsPages.REGISTER, List.of(username, email), field("email", "email")));
        assertEquals(expected, place(LoginFormsPages.REGISTER, List.of(email, username), field("email", "email")));
    }

    @Test
    void aUsernameErrorStaysOnUsernameWhenRegistrationHasTheFieldAndIsGeneralOnOtherPages() {
        List<PageMessage> messages = List.of(error("username", "Username exists"));
        assertEquals(Map.of("username", List.of(Map.of("text", "Username exists"))),
            place(LoginFormsPages.REGISTER, messages, field("username", "text"), field("email", "email")).get("fieldErrors"));
        assertEquals(payload(List.of(general("Username exists")), Map.of()),
            place(LoginFormsPages.LOGIN_UPDATE_PROFILE, messages, field("email", "email")));
    }

    // ---- saved messages

    @Test
    void savedErrorsAndOtherMessagesEachFillOnlyWhatTheRenderLacks() {
        PageMessage ownError = error("email", "own error");
        PageMessage ownInfo = new PageMessage(null, MessageType.INFO, "own info", null, null);
        PageMessage savedError = error("username", "saved error");
        PageMessage savedInfo = new PageMessage(null, MessageType.WARNING, "saved info", null, null);
        record Case(List<PageMessage> own, List<PageMessage> expected) {
        }
        for (Case c : List.of(
            new Case(List.of(), List.of(savedError, savedInfo)),
            new Case(List.of(ownError), List.of(ownError, savedInfo)),
            new Case(List.of(ownInfo), List.of(ownInfo, savedError)),
            new Case(List.of(ownError, ownInfo), List.of(ownError, ownInfo)))) {
            List<PageMessage> messages = new ArrayList<>(c.own());
            PageMessages.addSaved(messages, List.of(savedError, savedInfo));
            assertEquals(c.expected(), messages);
        }
    }

    // ---- the published schema

    @Test
    void thePlacedMessagesMatchThePublishedSchema() throws Exception {
        List<PageMessage> messages = errors(
            new FormMessage("password", "error-invalid-value", "Password", "hunter2"),
            new FormMessage("invalidUserMessage"),
            new FormMessage("Written out."));
        Map<String, Object> payload = place(LoginFormsPages.LOGIN, messages, field("password", "password"));
        payload.putAll(Map.of("page", "info", "pageId", "info", "detachedAuthSession", false, "handoff", "spa", "links", List.of()));
        TerminalStepSchema schema = new TerminalStepSchema();
        assertEquals(List.of(), schema.validatePayload(payload));

        payload.put("messages", List.of("plain text"));
        assertFalse(schema.validatePayload(payload).isEmpty());
    }
}
