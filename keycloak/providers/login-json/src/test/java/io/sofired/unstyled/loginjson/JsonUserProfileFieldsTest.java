package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean;
import org.keycloak.models.utils.FormMessage;

final class JsonUserProfileFieldsTest {
    private final JsonUserProfileFields fields = new JsonUserProfileFields(JsonUserProfileFieldsTest::resolve, null);

    /** Resolves ${key} to "[key]" so tests can see what was looked up. */
    private static MessageText resolve(String text) {
        if (!text.startsWith("${")) {
            return MessageText.literal(text);
        }
        String key = text.substring(2, text.length() - 1);
        return new MessageText("[" + key + "]", key, null);
    }

    @Test
    void aPlainAttributeBecomesATextFieldNamedAfterIt() {
        AbstractUserProfileBean.Attribute lastName = attribute("lastName", "${lastName}", Map.of());
        when(lastName.isRequired()).thenReturn(true);
        when(lastName.getValue()).thenReturn("Q");
        when(lastName.getAutocomplete()).thenReturn("family-name");

        Map<String, Object> field = fields.field(lastName);

        assertEquals("lastName", field.get("name"));
        assertEquals("text", field.get("type"));
        assertEquals("[lastName]", field.get("label"));
        assertEquals(true, field.get("required"));
        assertEquals("Q", field.get("value"));
        assertEquals("family-name", field.get("autocomplete"));
        assertFalse(field.containsKey("readOnly"));
        assertFalse(field.containsKey("options"));
    }

    @Test
    void inputTypeAnnotationsMapToContractTypes() {
        assertEquals("text", JsonUserProfileFields.inputType(null));
        assertEquals("email", JsonUserProfileFields.inputType("html5-email"));
        assertEquals("textarea", JsonUserProfileFields.inputType("textarea"));
        assertEquals("select", JsonUserProfileFields.inputType("select"));
        assertEquals("multiselect", JsonUserProfileFields.inputType("multiselect"));
        assertEquals("radio", JsonUserProfileFields.inputType("select-radiobuttons"));
        assertEquals("checkboxes", JsonUserProfileFields.inputType("multiselect-checkboxes"));
    }

    @Test
    void selectOptionsComeFromTheOptionsValidatorWithConfiguredLabels() {
        AbstractUserProfileBean.Attribute department = attribute("department", "Department", Map.of(
            "inputType", "select",
            "inputOptionLabels", Map.of("engineering", "${dept.eng}")
        ));
        when(department.getValidators()).thenReturn(Map.of(
            "options", Map.of("options", List.of("engineering", "operations")),
            "up-immutable-attribute", Map.of(),
            "organization-member-validator", Map.of()
        ));
        when(department.getValues()).thenReturn(List.of("operations"));

        Map<String, Object> field = fields.field(department);

        assertEquals("select", field.get("type"));
        assertEquals(List.of(
            Map.of("value", "engineering", "label", "[dept.eng]", "labelKey", "dept.eng"),
            Map.of("value", "operations", "label", "operations")
        ), field.get("options"));
        // Keycloak's own bookkeeping validators are not passed on.
        assertEquals(Map.of("options", Map.of("options", List.of("engineering", "operations"))), field.get("validators"));
    }

    @Test
    void optionsCanComeFromANamedValidatorWithAnI18nPrefix() {
        AbstractUserProfileBean.Attribute colour = attribute("colour", null, Map.of(
            "inputType", "multiselect-checkboxes",
            "inputOptionsFromValidation", "palette",
            "inputOptionLabelsI18nPrefix", "colour"
        ));
        when(colour.getValidators()).thenReturn(Map.of("palette", Map.of("options", List.of("red", "blue"))));
        when(colour.getValues()).thenReturn(List.of("red"));

        Map<String, Object> field = fields.field(colour);

        assertEquals("checkboxes", field.get("type"));
        // No display name: the label falls back to the attribute's name.
        assertEquals("colour", field.get("label"));
        assertEquals(true, field.get("multivalued"));
        assertEquals(List.of("red"), field.get("values"));
        assertEquals(List.of(
            Map.of("value", "red", "label", "[colour.red]", "labelKey", "colour.red"),
            Map.of("value", "blue", "label", "[colour.blue]", "labelKey", "colour.blue")
        ), field.get("options"));
    }

    @Test
    void readOnlyMultivaluedGroupedAttributesCarryTheirHintsAndConstraints() {
        Map<String, Object> annotations = new LinkedHashMap<>();
        annotations.put("inputHelperTextBefore", "${help.before}");
        annotations.put("inputHelperTextAfter", "Shown after");
        annotations.put("inputTypePlaceholder", "${placeholder}");
        annotations.put("inputTypePattern", "[a-z]+");
        annotations.put("inputTypeMaxlength", "20");
        AbstractUserProfileBean.Attribute nickname = attribute("nickname", "Nickname", annotations);
        when(nickname.isReadOnly()).thenReturn(true);
        when(nickname.isMultivalued()).thenReturn(true);
        when(nickname.getValues()).thenReturn(List.of("a", "b"));
        AbstractUserProfileBean.AttributeGroup group = group("extras", "${extras.header}", null);
        when(nickname.getGroup()).thenReturn(group);

        Map<String, Object> field = fields.field(nickname);

        assertEquals(true, field.get("readOnly"));
        assertEquals(List.of("a", "b"), field.get("values"));
        assertEquals("extras", field.get("group"));
        assertEquals("[help.before]", field.get("helpTextBefore"));
        assertEquals("help.before", field.get("helpTextBeforeKey"));
        assertEquals("Shown after", field.get("helpTextAfter"));
        assertFalse(field.containsKey("helpTextAfterKey"));
        assertEquals("[placeholder]", field.get("placeholder"));
        assertEquals("placeholder", field.get("placeholderKey"));
        assertEquals(Map.of("pattern", "[a-z]+", "maxLength", "20"), field.get("constraints"));
    }

    @Test
    void groupsAreListedOnceInFirstUseOrder() {
        AbstractUserProfileBean.AttributeGroup meta = group("user-metadata", "${meta}", "About you");
        AbstractUserProfileBean.Attribute first = attribute("a", "A", Map.of());
        AbstractUserProfileBean.Attribute second = attribute("b", "B", Map.of());
        AbstractUserProfileBean.Attribute ungrouped = attribute("c", "C", Map.of());
        when(first.getGroup()).thenReturn(meta);
        when(second.getGroup()).thenReturn(meta);
        AbstractUserProfileBean profile = mock(AbstractUserProfileBean.class);
        when(profile.getAttributes()).thenReturn(List.of(first, ungrouped, second));

        assertEquals(
            List.of(Map.of("name", "user-metadata", "displayHeader", "[meta]", "displayHeaderKey", "meta", "displayDescription", "About you")),
            fields.groups(profile)
        );
        assertEquals(3, fields.fields(profile).size());
    }

    @Test
    void theLocaleAttributeIsAHiddenFieldWithThePagesLanguage() {
        AbstractUserProfileBean.AttributeGroup group = group("preferences", "Preferences", null);
        AbstractUserProfileBean.Attribute locale = attribute("locale", "${locale}", Map.of());
        when(locale.getValue()).thenReturn("en");
        when(locale.getGroup()).thenReturn(group);
        AbstractUserProfileBean profile = mock(AbstractUserProfileBean.class);
        when(profile.getAttributes()).thenReturn(List.of(locale));

        JsonUserProfileFields german = new JsonUserProfileFields(JsonUserProfileFieldsTest::resolve, "de");
        assertEquals(List.of(JsonContractSupport.formField("locale", "hidden", null, false, null, "de")), german.fields(profile));
        // A group of hidden fields only has nothing to head.
        assertEquals(List.of(), german.groups(profile));

        // One the user may not change is left out: submitting the page's language could be refused.
        when(locale.isReadOnly()).thenReturn(true);
        assertEquals(List.of(), german.fields(profile));
        assertEquals(List.of(), german.groups(profile));
        when(locale.isReadOnly()).thenReturn(false);

        // Without internationalization it is an attribute like any other.
        Map<String, Object> plain = fields.fields(profile).get(0);
        assertEquals("text", plain.get("type"));
        assertEquals("en", plain.get("value"));
        assertEquals(1, fields.groups(profile).size());
    }

    @Test
    void registrationAndProfilePagesSendThePagesLanguageAsTheLocaleField() {
        AbstractUserProfileBean.Attribute locale = attribute("locale", "${locale}", Map.of());
        AbstractUserProfileBean profile = mock(AbstractUserProfileBean.class);
        when(profile.getAttributes()).thenReturn(List.of(locale));
        Map<String, Object> attributes = Map.of(
            "profile", profile,
            "locale", JsonLocaleBlockTest.localeBean("de", "http://localhost:8080/step", "en", "de")
        );

        for (Map<String, Object> details : List.of(
            builder(attributes).buildRegisterDetails(),
            builder(attributes).buildUserProfileDetails(LoginFormsPages.LOGIN_UPDATE_PROFILE),
            builder(attributes).buildUserProfileDetails(LoginFormsPages.IDP_REVIEW_USER_PROFILE)
        )) {
            Map<?, ?> field = (Map<?, ?>) ((List<?>) ((Map<?, ?>) details.get("form")).get("fields")).get(0);
            assertEquals("locale", field.get("name"));
            assertEquals("hidden", field.get("type"));
            assertEquals("de", field.get("value"));
        }
    }

    @Test
    void theProfilePageBuilderHandsOffWithoutABeanAndAddsPagePerControls() {
        AbstractUserProfileBean profile = mock(AbstractUserProfileBean.class);
        AbstractUserProfileBean.Attribute email = attribute("email", "Email", Map.of());
        when(profile.getAttributes()).thenReturn(List.of(email));

        Map<String, Object> updateEmail = builder(Map.of("profile", profile, "isAppInitiatedAction", true))
            .buildUserProfileDetails(LoginFormsPages.UPDATE_EMAIL);
        assertEquals("UPDATE_EMAIL", updateEmail.get("pageId"));
        assertFalse(updateEmail.containsKey("handoff"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fieldList = (List<Map<String, Object>>) ((Map<String, Object>) updateEmail.get("form")).get("fields");
        assertEquals(List.of("email", "logout-sessions"), fieldList.stream().map(field -> field.get("name")).toList());
        // Labels come from the realm's messages (the test formatter echoes the key).
        assertEquals("logoutOtherSessions", fieldList.get(1).get("label"));
        assertEquals("doSubmit", ((Map<?, ?>) updateEmail.get("form")).get("submitLabel"));
        JsonTestSupport.assertSecondaryActionsMatchSchema(updateEmail);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> actions = (List<Map<String, Object>>) updateEmail.get("secondaryActions");
        assertEquals("doCancel", actions.get(0).get("label"));

        Map<String, Object> review = builder(Map.of("profile", profile, "isAppInitiatedAction", true))
            .buildUserProfileDetails(LoginFormsPages.IDP_REVIEW_USER_PROFILE);
        // idp-review-user-profile.ftl offers no cancel.
        assertFalse(review.containsKey("secondaryActions"));

        Map<String, Object> missing = builder(Map.of()).buildUserProfileDetails(LoginFormsPages.LOGIN_UPDATE_PROFILE);
        assertEquals("browser", missing.get("handoff"));
    }

    private static JsonBasicPageBuilder builder(Map<String, Object> attributes) {
        JsonProviderContext context = JsonTestSupport.context(
            "exec-1", false, null, null, null, null, new MultivaluedHashMap<>(), attributes
        );
        return new JsonBasicPageBuilder(context, new JsonContractSupport(context, FormMessage::getMessage, key -> true));
    }

    private static AbstractUserProfileBean.Attribute attribute(String name, String displayName, Map<String, Object> annotations) {
        AbstractUserProfileBean.Attribute attribute = mock(AbstractUserProfileBean.Attribute.class);
        when(attribute.getName()).thenReturn(name);
        when(attribute.getDisplayName()).thenReturn(displayName);
        when(attribute.getAnnotations()).thenReturn(annotations);
        when(attribute.getValidators()).thenReturn(Map.of());
        return attribute;
    }

    private static AbstractUserProfileBean.AttributeGroup group(String name, String header, String description) {
        AbstractUserProfileBean.AttributeGroup group = mock(AbstractUserProfileBean.AttributeGroup.class);
        when(group.getName()).thenReturn(name);
        when(group.getDisplayHeader()).thenReturn(header);
        when(group.getDisplayDescription()).thenReturn(description);
        return group;
    }
}
