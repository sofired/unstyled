package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.sofired.unstyled.loginjson.PageMessages.PageMessage;
import jakarta.ws.rs.core.MultivaluedHashMap;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.MessageType;
import org.keycloak.forms.login.freemarker.Templates;
import org.keycloak.forms.login.freemarker.model.ClientBean;
import org.keycloak.forms.login.freemarker.model.CodeBean;
import org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean;
import org.keycloak.models.ClientModel;

/**
 * Every page's {@code title} has the key of the heading in Keycloak's own template, read from the
 * login theme of the Keycloak this module builds against.
 */
final class PageTitlesTest {
    private static final Pattern HEADER = Pattern.compile("section\\s*==?\\s*\"header\"\\s*>(.*?)<#elseif", Pattern.DOTALL);
    private static final Pattern MESSAGE = Pattern.compile("(?<![A-Za-z])msg\\(\"([^\"$]+)\"");

    private static Set<String> headerKeys(String template) throws IOException {
        try (InputStream in = PageTitlesTest.class.getClassLoader().getResourceAsStream("theme/base/login/" + template)) {
            assertNotNull(in, template + " is not in the base login theme");
            Matcher header = HEADER.matcher(new String(in.readAllBytes(), StandardCharsets.UTF_8));
            Set<String> keys = new TreeSet<>();
            if (header.find()) {
                Matcher message = MESSAGE.matcher(header.group(1));
                while (message.find()) {
                    keys.add(message.group(1));
                }
            }
            return keys;
        }
    }

    private static JsonPageRouter router(Map<String, Object> attributes) {
        return router(attributes, JsonTestSupport.client("app"));
    }

    /** Shows a message as its key and arguments. */
    private static JsonPageRouter router(Map<String, Object> attributes, ClientModel client) {
        JsonProviderContext context = JsonTestSupport.context("exec-1", false, "code-1", JsonTestSupport.realm("r", true, false),
            client, URI.create("http://localhost/realms/r/login-actions/required-action?session_code=c1"),
            new MultivaluedHashMap<>(), attributes);
        JsonContractSupport support = new JsonContractSupport(context,
            message -> message.getMessage() + List.of(message.getParameters() == null ? new Object[0]
                : Stream.of(message.getParameters()).map(String::valueOf).toArray()), key -> true);
        return new JsonPageRouter(new JsonBasicPageBuilder(context, support), new JsonAuthenticatorPageBuilder(context, support));
    }

    private static Map<String, Object> attributes() {
        Map<String, Object> attributes = new HashMap<>();
        attributes.put(JsonBasicPageBuilder.IDP_DISPLAY_NAME, "Upstream IdP");
        attributes.put(JsonBasicPageBuilder.LINK_IDP_ALIAS, "upstream");
        attributes.put("credentialLabel", "phone");
        attributes.put("code", new CodeBean("the-code", null));
        attributes.put("logout", mock(FrontChannelLogoutBean.class));
        return attributes;
    }

    @ParameterizedTest
    @EnumSource(value = LoginFormsPages.class, mode = EnumSource.Mode.EXCLUDE, names = "INFO")
    void aPagesTitleIsItsTemplatesHeading(LoginFormsPages page) throws IOException {
        Object key = router(attributes()).buildPageDetails(page).get("titleKey");
        Set<String> headings = headerKeys(Templates.getTemplate(page));
        assertTrue(headings.contains(key), page + " has the title " + key + "; its template's heading is " + headings);
        assertEquals(page == LoginFormsPages.CODE ? 2 : 1, headings.size(), page + " has headings to test one by one: " + headings);
    }

    static List<String> templates() {
        return router(Map.of()).routedTemplates().stream()
            // login-select-authenticator.ftl isn't in Keycloak's theme; an info page's title is tested below.
            .filter(template -> !Set.of("login-select-authenticator.ftl", "info.ftl", "select-organization.ftl").contains(template))
            .sorted().toList();
    }

    @ParameterizedTest
    @MethodSource("templates")
    void aTemplatePagesTitleIsItsTemplatesHeading(String template) throws IOException {
        assertEquals(headerKeys(template), Set.of(router(attributes()).buildTemplateDetails(template).get("titleKey")), template);
    }

    @Test
    void anOrganizationPageHasATitleThoughItsTemplateHasNoHeading() throws IOException {
        assertEquals(Set.of(), headerKeys("select-organization.ftl"));
        var organization = mock(org.keycloak.forms.login.freemarker.model.OrganizationBean.class);
        when(organization.getAlias()).thenReturn("acme");
        when(organization.getName()).thenReturn("Acme");
        var user = mock(org.keycloak.email.freemarker.beans.ProfileBean.class);
        when(user.getOrganizations()).thenReturn(List.of(organization));
        assertEquals("organization.select", router(Map.of("user", user)).buildTemplateDetails("select-organization.ftl").get("titleKey"));
    }

    @Test
    void aFailedCodePageIsTitledWithItsError() {
        Map<String, Object> page = router(Map.of("code", new CodeBean(null, "invalid_scope"))).buildPageDetails(LoginFormsPages.CODE);
        assertTitle(page, "codeErrorTitle[invalid_scope]", "codeErrorTitle", List.of("invalid_scope"));
    }

    @Test
    void aTitleNamesTheProviderOrTheCredential() {
        assertTitle(router(attributes()).buildPageDetails(LoginFormsPages.LOGIN_IDP_LINK_EMAIL),
            "emailLinkIdpTitle[Upstream IdP]", "emailLinkIdpTitle", List.of("Upstream IdP"));
        assertTitle(router(attributes()).buildTemplateDetails("link-idp-action.ftl"),
            "linkIdpActionTitle[Upstream IdP]", "linkIdpActionTitle", List.of("Upstream IdP"));
        assertTitle(router(attributes()).buildTemplateDetails("delete-credential.ftl"),
            "deleteCredentialTitle[phone]", "deleteCredentialTitle", List.of("phone"));
    }

    @Test
    void aConsentPageIsTitledWithTheClientsNameOrElseItsId() {
        assertTitle(router(Map.of(), consentClient(null)).buildPageDetails(LoginFormsPages.OAUTH_GRANT),
            "oauthGrantTitle[app]", "oauthGrantTitle", List.of("app"));
        for (var name : Map.of("Shop", "Shop", "${client_shop}", "client_shop[]").entrySet()) {
            ClientModel client = consentClient(name.getKey());
            assertTitle(router(Map.of("client", new ClientBean(null, client)), client).buildPageDetails(LoginFormsPages.OAUTH_GRANT),
                "oauthGrantTitle[" + name.getValue() + "]", "oauthGrantTitle", List.of(name.getValue()));
        }
    }

    private static ClientModel consentClient(String name) {
        ClientModel client = JsonTestSupport.client("app");
        when(client.getName()).thenReturn(name);
        return client;
    }

    @Test
    void registrationAndInfoPagesTakeTheirHeaderAsTheTitle() {
        Map<String, Object> header = Map.of("messageHeader", "ownHeader");
        assertTitle(router(header).buildPageDetails(LoginFormsPages.REGISTER), "ownHeader[]", "ownHeader", null);
        assertTitle(router(header).buildPageDetails(LoginFormsPages.INFO), "ownHeader[]", "ownHeader", null);
        assertTitle(router(header).buildTemplateDetails("info.ftl"), "ownHeader[]", "ownHeader", null);
    }

    @Test
    void anInfoPageWithoutAHeaderIsTitledWithItsMessages() {
        assertFalse(router(Map.of()).buildPageDetails(LoginFormsPages.INFO).containsKey("title"));
        // Keycloak's account deletion sets an empty header.
        assertFalse(router(Map.of("messageHeader", "")).buildPageDetails(LoginFormsPages.INFO).containsKey("title"));

        assertEquals(Map.of(), titled());
        assertEquals(Map.of("title", "Email sent to jane.", "titleKey", "sent", "titleArgs", List.of("jane"), "titleFromMessages", true),
            titled(new PageMessage(null, MessageType.INFO, "Email sent to jane.", "sent", List.of("jane"))));
        assertEquals(Map.of("title", "Written out", "titleFromMessages", true), titled(new PageMessage(null, MessageType.INFO, "Written out", null, null)));
        assertEquals(Map.of("title", "Q &amp; A", "titleFromMessages", true), titled(new PageMessage(null, MessageType.INFO, "Q &amp; A", null, null)));
        // Two messages joined have no key of their own.
        assertEquals(Map.of("title", "Sent.", "titleKey", "sent", "titleFromMessages", true), titled(
            new PageMessage(null, MessageType.INFO, "Sent.", "sent", null),
            new PageMessage("email", MessageType.INFO, "Sent.", "sent", null)));
        assertEquals(Map.of("title", "One. Two.", "titleFromMessages", true), titled(
            new PageMessage(null, MessageType.INFO, "One.", "one", null), new PageMessage(null, MessageType.INFO, "Two.", "two", null)));
    }

    private static Map<String, Object> titled(PageMessage... messages) {
        Map<String, Object> payload = new LinkedHashMap<>();
        PageMessages.putTitle(payload, new ArrayList<>(List.of(messages)));
        return payload;
    }

    private static void assertTitle(Map<String, Object> page, String title, String key, List<Object> args) {
        assertEquals(title, page.get("title"));
        assertEquals(key, page.get("titleKey"));
        assertEquals(args, page.get("titleArgs"));
    }
}
