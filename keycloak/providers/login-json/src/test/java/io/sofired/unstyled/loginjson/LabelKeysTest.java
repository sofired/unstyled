package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.net.URI;
import java.text.MessageFormat;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.keycloak.authentication.AuthenticationSelectionOption;
import org.keycloak.broker.provider.BrokeredIdentityContext;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.AuthenticationContextBean;
import org.keycloak.forms.login.freemarker.model.CodeBean;
import org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean;
import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;
import org.keycloak.forms.login.freemarker.model.TotpLoginBean;
import org.keycloak.models.IdentityProviderModel;

/** The keys that go with the texts of labels, titles and instructions, and the texts that have none. */
final class LabelKeysTest {
    private static final Map<String, String> ENGLISH = Map.of(
        "doLogIn", "Sign In",
        "password", "Password",
        "showPassword", "Show password",
        "hidePassword", "Hide password",
        "greeting", "Hello {0}, from {1}",
        "blank", " ",
        "back", "&laquo; Back");
    private static final Map<String, String> GERMAN = Map.of(
        "doLogIn", "Anmelden",
        "password", "Passwort",
        "showPassword", "Passwort anzeigen",
        "hidePassword", "Passwort verbergen");

    /** Formats messages as Keycloak does: the bundle's pattern, or the message itself when it has none. */
    private static JsonContractSupport support(Map<String, String> bundle, JsonProviderContext context) {
        return new JsonContractSupport(context, message -> bundle.containsKey(message.getMessage())
            ? new MessageFormat(bundle.get(message.getMessage())).format(message.getParameters())
            : message.getMessage(), bundle::containsKey);
    }

    private static JsonContractSupport support(Map<String, String> bundle) {
        return support(bundle, context(true, false));
    }

    private static JsonProviderContext context(boolean loginWithEmail, boolean emailAsUsername) {
        return JsonTestSupport.context("e1", false, "c1", JsonTestSupport.realm("r", loginWithEmail, emailAsUsername),
            JsonTestSupport.client("app"), URI.create("http://localhost/action"), new MultivaluedHashMap<>(), Map.of());
    }

    @Test
    void aMessageHasItsKeyAndTheArgumentsItsTextShows() {
        assertEquals(new MessageText("Sign In", "doLogIn", null), support(ENGLISH).message("doLogIn"));
        assertEquals(new MessageText("Hello Jane, from Acme", "greeting", List.of("Jane", "Acme")),
            support(ENGLISH).message("greeting", "Jane", "Acme"));
        // An argument the text doesn't show isn't sent.
        assertEquals(new MessageText("Sign In", "doLogIn", null), support(ENGLISH).message("doLogIn", "secret"));
    }

    @Test
    void aTextThatIsNotOneMessageHasNoKey() {
        JsonContractSupport support = support(ENGLISH);
        assertEquals(MessageText.literal("Department"), support.text("Department"));
        assertEquals(new MessageText("Password", "password", null), support.text("${password}"));
        assertEquals(MessageText.literal("notInTheBundle"), support.text("${notInTheBundle}"));
        assertEquals(MessageText.literal("blank"), support.message("blank"));
        assertEquals(MessageText.literal(null), support.text(null));
        // An argument that can't be sent as JSON: the text only.
        assertEquals("Hello [a], from Acme", support.message("greeting", List.of("a"), "Acme").text());
        assertEquals(null, support.message("greeting", List.of("a"), "Acme").key());
    }

    @Test
    void aLinkHasAKeyOnlyWhenItsLabelIsOneMessage() {
        assertEquals(Map.of("type", "back", "url", "/", "label", "« Back", "labelKey", "back"),
            support(ENGLISH).link("back", "/", "${back}"));
        assertEquals(Map.of("type", "resend", "url", "/", "label", "Sign In Password"),
            support(ENGLISH).link("resend", "/", "${doLogIn}", "${password}"));
        assertEquals(Map.of("type", "back", "url", "/", "label", "Plain"), support(ENGLISH).link("back", "/", "Plain"));
    }

    @Test
    void aTextIsPutWithItsKeyAndArguments() {
        Map<String, Object> target = new LinkedHashMap<>();
        new MessageText("Hello Jane", "hello", List.of("Jane")).putIn(target, "title");
        MessageText.literal("Phone").putIn(target, "label");
        assertEquals(Map.of("title", "Hello Jane", "titleKey", "hello", "titleArgs", List.of("Jane"), "label", "Phone"), target);
    }

    @Test
    void aListOfTextsHasItsKeysByPosition() {
        Map<String, Object> target = new LinkedHashMap<>();
        JsonContractSupport.putTexts(target, "lines", List.of(new MessageText("One", "one", null), MessageText.literal("Two")));
        assertEquals(List.of("One", "Two"), target.get("lines"));
        assertEquals(Arrays.asList("one", null), target.get("linesKeys"));

        Map<String, Object> plain = new LinkedHashMap<>();
        JsonContractSupport.putTexts(plain, "lines", List.of(MessageText.literal("One")));
        assertEquals(Map.of("lines", List.of("One")), plain);
    }

    @ParameterizedTest
    @CsvSource({"false, false, username", "false, true, username", "true, true, email", "true, false, usernameOrEmail"})
    void theUsernameLabelFollowsTheRealmsSettings(boolean loginWithEmail, boolean emailAsUsername, String key) {
        JsonProviderContext context = context(loginWithEmail, emailAsUsername);
        JsonBasicPageBuilder pages = new JsonBasicPageBuilder(context, new JsonContractSupport(context, message -> message.getMessage(), any -> true));
        for (Map<String, Object> page : List.of(
            pages.buildLoginDetails(LoginFormsPages.LOGIN),
            pages.buildLoginDetails(LoginFormsPages.LOGIN_USERNAME),
            pages.buildResetPasswordDetails())) {
            assertEquals(key, field(page, "username").get("labelKey"), String.valueOf(page.get("titleKey")));
        }
    }

    @Test
    void theKeysAreTheSameInTwoLocalesAndTheTextsAreNot() {
        Map<String, Object> english = loginPassword(ENGLISH);
        Map<String, Object> german = loginPassword(GERMAN);
        assertEquals("Sign In", english.get("title"));
        assertEquals("Anmelden", german.get("title"));
        assertEquals("doLogIn", english.get("titleKey"));
        assertEquals("doLogIn", german.get("titleKey"));

        Map<?, ?> password = field(english, "password");
        Map<?, ?> passwort = field(german, "password");
        assertEquals("Passwort anzeigen", passwort.get("showLabel"));
        assertEquals("Passwort verbergen", passwort.get("hideLabel"));
        for (String name : List.of("label", "showLabel", "hideLabel")) {
            assertFalse(password.get(name).equals(passwort.get(name)), name);
            assertEquals(password.get(name + "Key"), passwort.get(name + "Key"), name);
        }
        assertEquals(List.of("password", "showPassword", "hidePassword"),
            List.of(password.get("labelKey"), password.get("showLabelKey"), password.get("hideLabelKey")));
    }

    /** A page's builders over a bundle that shows every argument, as Keycloak's own messages do. */
    private static JsonBasicPageBuilder pages(Map<String, String> bundle, Map<String, Object> attributes) {
        JsonProviderContext context = JsonTestSupport.context("e1", false, "c1", JsonTestSupport.realm("Acme", true, false),
            JsonTestSupport.client("app"), URI.create("http://localhost/action"), new MultivaluedHashMap<>(), attributes);
        return new JsonBasicPageBuilder(context, support(bundle, context));
    }

    private static void assertText(Map<?, ?> target, String name, String text, String key, List<Object> args) {
        assertEquals(text, target.get(name), name);
        assertEquals(key, target.get(name + "Key"), name);
        assertEquals(args, target.get(name + "Args"), name);
    }

    @Test
    void anInstructionHasItsKeyAndTheArgumentsItsTextShows() {
        IdentityProviderModel idp = new IdentityProviderModel();
        idp.setAlias("upstream");
        // Newer Keycloak refuses a brokered identity from a disabled IdP.
        idp.setEnabled(true);
        BrokeredIdentityContext broker = new BrokeredIdentityContext("id-1", idp);
        broker.setUsername("jane");
        assertText(pages(Map.of("emailLinkIdp1", "Link {0} account {1} with {2}"),
            Map.of(JsonBasicPageBuilder.BROKER_CONTEXT, broker, JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP")).buildIdpLinkEmailDetails(),
            "instruction", "Link Upstream IdP account jane with Acme", "emailLinkIdp1", List.of("Upstream IdP", "jane", "Acme"));
        assertText(pages(Map.of("emailVerifyInstruction1", "Mail sent to {0}"),
            Map.of(JsonBasicPageBuilder.VERIFY_EMAIL_ADDRESS, "jane@example.com")).buildVerifyEmailDetails(),
            "instruction", "Mail sent to jane@example.com", "emailVerifyInstruction1", List.of("jane@example.com"));
        assertText(pages(Map.of("deleteCredentialMessage", "Delete {0}?"), Map.of("credentialLabel", "phone")).buildDeleteCredentialDetails(),
            "instruction", "Delete phone?", "deleteCredentialMessage", List.of("phone"));
        assertText(pages(Map.of("copyCodeInstruction", "Copy it"), Map.of("code", new CodeBean("the-code", null))).buildCodeDetails(),
            "instruction", "Copy it", "copyCodeInstruction", null);
        assertText(pages(Map.of("frontchannel-logout.message", "Logging out of these"),
            Map.of("logout", mock(FrontChannelLogoutBean.class))).buildFrontChannelLogoutDetails(),
            "instruction", "Logging out of these", "frontchannel-logout.message", null);
    }

    @Test
    void aDeviceChoiceHasTheKeyOfItsInstruction() {
        TotpLoginBean.OTPCredential phone = mock(TotpLoginBean.OTPCredential.class);
        when(phone.getId()).thenReturn("1");
        TotpLoginBean devices = mock(TotpLoginBean.class);
        when(devices.getUserOtpCredentials()).thenReturn(List.of(phone));
        JsonProviderContext context = JsonTestSupport.context("e1", false, "c1", null, null, URI.create("http://localhost/action"),
            new MultivaluedHashMap<>(), Map.of("configuredOtpCredentials", devices));
        assertText(new JsonAuthenticatorPageBuilder(context, support(Map.of("otp-reset-description", "Which one?"), context)).buildResetOtpDetails(),
            "instruction", "Which one?", "otp-reset-description", null);
    }

    @Test
    void anAccountDeletionHasTheKeysOfAllItsTexts() {
        Map<String, Object> page = pages(Map.of("irreversibleAction", "For good", "errasingData", "Erasing your data",
            "finalDeletionConfirmation", "Sure?"), Map.of()).buildDeleteAccountDetails();
        assertText(page, "instruction", "For good", "irreversibleAction", null);
        assertText(page, "finalConfirmation", "Sure?", "finalDeletionConfirmation", null);
        assertEquals(List.of("loggingOutImmediately", "Erasing your data"), page.get("consequences"));
        // The bundle here has no loggingOutImmediately.
        assertEquals(Arrays.asList(null, "errasingData"), page.get("consequencesKeys"));
    }

    @Test
    void aCustomRequiredActionWithoutAMessageHasNoKeyBesideTheOthers() {
        Map<String, Object> page = pages(Map.of("requiredAction.UPDATE_PASSWORD", "Update Password"),
            Map.of("requiredActions", List.of("UPDATE_PASSWORD", "acme"))).buildInfoDetails(LoginFormsPages.INFO);
        assertEquals(List.of("Update Password", "requiredAction.acme"), page.get("requiredActions"));
        assertEquals(Arrays.asList("requiredAction.UPDATE_PASSWORD", null), page.get("requiredActionsKeys"));
    }

    @Test
    void aConsentScopeHasAKeyUnlessTheAdminWroteItsText() {
        OAuthGrantBean.ClientScopeEntry profile = mock(OAuthGrantBean.ClientScopeEntry.class);
        when(profile.getConsentScreenText()).thenReturn("${profileScopeConsentText}");
        OAuthGrantBean.ClientScopeEntry invoices = mock(OAuthGrantBean.ClientScopeEntry.class);
        when(invoices.getConsentScreenText()).thenReturn("Read your invoices");
        OAuthGrantBean oauth = mock(OAuthGrantBean.class);
        when(oauth.getClientScopesRequested()).thenReturn(List.of(profile, invoices));
        List<?> scopes = (List<?>) pages(Map.of("profileScopeConsentText", "User profile"), Map.of("oauth", oauth))
            .buildOAuthGrantDetails().get("scopes");
        assertText((Map<?, ?>) scopes.get(0), "consentScreenText", "User profile", "profileScopeConsentText", null);
        assertText((Map<?, ?>) scopes.get(1), "consentScreenText", "Read your invoices", null, null);
    }

    @Test
    void anAuthenticatorChoiceHasTheKeysOfItsNameAndDescription() throws Exception {
        // Built before stubbing: building an option calls mocks, which Mockito refuses mid-stubbing.
        List<AuthenticationSelectionOption> selections = List.of(JsonTestSupport.selection("otp", "otp-display-name", "otp-help-text", "kcOtp"));
        AuthenticationContextBean auth = mock(AuthenticationContextBean.class);
        when(auth.getAuthenticationSelections()).thenReturn(selections);
        JsonProviderContext context = JsonTestSupport.context("e1", false, "c1", null, null, URI.create("http://localhost/action"),
            new MultivaluedHashMap<>(), Map.of("auth", auth));
        Map<String, Object> page = new JsonAuthenticatorPageBuilder(context,
            support(Map.of("otp-display-name", "Authenticator app", "otp-help-text", "Enter a code."), context)).buildSelectAuthenticatorDetails();
        Map<?, ?> option = (Map<?, ?>) ((List<?>) page.get("options")).get(0);
        assertText(option, "label", "Authenticator app", "otp-display-name", null);
        assertText(option, "description", "Enter a code.", "otp-help-text", null);
    }

    private static Map<String, Object> loginPassword(Map<String, String> bundle) {
        JsonProviderContext context = context(true, false);
        return new JsonBasicPageBuilder(context, support(bundle, context)).buildLoginDetails(LoginFormsPages.LOGIN_PASSWORD);
    }

    private static Map<?, ?> field(Map<String, Object> page, String name) {
        return ((List<?>) ((Map<?, ?>) page.get("form")).get("fields")).stream().<Map<?, ?>>map(field -> (Map<?, ?>) field)
            .filter(field -> name.equals(field.get("name"))).findFirst().orElseThrow();
    }
}
