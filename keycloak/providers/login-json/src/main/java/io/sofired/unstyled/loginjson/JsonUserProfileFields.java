package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.keycloak.forms.login.freemarker.model.AbstractUserProfileBean;
import org.keycloak.models.UserModel;

/**
 * Turns a user-profile page bean (update-profile, update-email, IdP review)
 * into contract form fields, the way Keycloak's
 * {@code user-profile-commons.ftl} renders them: one field per attribute,
 * named after the attribute (the name Keycloak reads back), in the realm's
 * order, with its group, input type, options, constraints and current values.
 *
 * <p>The realm's user-profile configuration decides the fields, so they vary
 * per realm. Keycloak validates on submit and reports errors under the
 * attribute's name in {@code fieldErrors}; the constraints and validators
 * here are hints for the SPA, not the authority.
 */
final class JsonUserProfileFields {
    /** Annotation keys whose values are HTML constraints, mapped to contract names. */
    private static final Map<String, String> CONSTRAINTS = orderedMap(
        "inputTypePattern", "pattern",
        "inputTypeMinlength", "minLength",
        "inputTypeMaxlength", "maxLength",
        "inputTypeMin", "min",
        "inputTypeMax", "max",
        "inputTypeStep", "step",
        "inputTypeSize", "size",
        "inputTypeCols", "cols",
        "inputTypeRows", "rows"
    );

    private final Function<String, MessageText> text;
    private final String language;

    /**
     * @param text resolves {@code ${key}} message references, as Keycloak's {@code advancedMsg} does
     * @param language the page's language tag, or {@code null} when the realm has no internationalization
     */
    JsonUserProfileFields(Function<String, MessageText> text, String language) {
        this.text = text;
        this.language = language;
    }

    List<Map<String, Object>> fields(AbstractUserProfileBean profile) {
        List<Map<String, Object>> fields = new ArrayList<>();
        for (AbstractUserProfileBean.Attribute attribute : profile.getAttributes()) {
            if (!isPageLanguage(attribute)) {
                fields.add(field(attribute));
            } else if (!attribute.isReadOnly()) {
                // Keycloak rejects a changed read-only attribute, and the user could not correct a hidden one.
                fields.add(JsonContractSupport.formField(attribute.getName(), "hidden", null, false, null, language));
            }
        }
        return fields;
    }

    /** The attribute groups the fields refer to, in first-use order. */
    List<Map<String, Object>> groups(AbstractUserProfileBean profile) {
        Map<String, Map<String, Object>> groups = new LinkedHashMap<>();
        for (AbstractUserProfileBean.Attribute attribute : profile.getAttributes()) {
            AbstractUserProfileBean.AttributeGroup group = isPageLanguage(attribute) ? null : attribute.getGroup();
            if (group == null || group.getName() == null || groups.containsKey(group.getName())) {
                continue;
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("name", group.getName());
            putText(entry, "displayHeader", group.getDisplayHeader());
            putText(entry, "displayDescription", group.getDisplayDescription());
            groups.put(group.getName(), entry);
        }
        return new ArrayList<>(groups.values());
    }

    /**
     * Whether this is the user's {@code locale} on a page that has a language.
     * Keycloak's template never shows it: a hidden input saves the page's
     * language as the user's.
     */
    private boolean isPageLanguage(AbstractUserProfileBean.Attribute attribute) {
        return language != null && UserModel.LOCALE.equals(attribute.getName());
    }

    Map<String, Object> field(AbstractUserProfileBean.Attribute attribute) {
        Map<String, Object> annotations = attribute.getAnnotations() == null ? Map.of() : attribute.getAnnotations();
        String type = inputType(annotations.get("inputType"));
        MessageText label = resolve(attribute.getDisplayName());

        Map<String, Object> field = JsonContractSupport.formField(
            attribute.getName(),
            type,
            label == null || label.text().isBlank() ? MessageText.literal(attribute.getName()) : label,
            attribute.isRequired(),
            attribute.getAutocomplete(),
            attribute.getValue()
        );
        if (attribute.isReadOnly()) {
            // Keycloak renders these disabled, so the browser never posts them.
            field.put("readOnly", true);
        }
        boolean multiple = attribute.isMultivalued() || "multiselect".equals(type) || "checkboxes".equals(type);
        if (multiple) {
            field.put("multivalued", true);
            field.put("values", attribute.getValues() == null ? List.of() : List.copyOf(attribute.getValues()));
        }
        if (attribute.getGroup() != null && attribute.getGroup().getName() != null) {
            field.put("group", attribute.getGroup().getName());
        }
        List<Map<String, Object>> options = options(attribute, annotations);
        if (!options.isEmpty() || isChoice(type)) {
            field.put("options", options);
        }
        putText(field, "placeholder", string(annotations.get("inputTypePlaceholder")));
        putText(field, "helpTextBefore", string(annotations.get("inputHelperTextBefore")));
        putText(field, "helpTextAfter", string(annotations.get("inputHelperTextAfter")));

        Map<String, Object> constraints = new LinkedHashMap<>();
        CONSTRAINTS.forEach((annotation, name) -> putIfPresent(constraints, name, string(annotations.get(annotation))));
        if (!constraints.isEmpty()) {
            field.put("constraints", constraints);
        }
        Map<String, Object> validators = new LinkedHashMap<>();
        if (attribute.getValidators() != null) {
            attribute.getValidators().forEach((name, config) -> {
                if (!isInternalValidator(name)) {
                    validators.put(name, config);
                }
            });
        }
        if (!validators.isEmpty()) {
            Object simplified = JsonValueSanitizer.simplify(validators, 0);
            if (simplified != null) {
                field.put("validators", simplified);
            }
        }
        return field;
    }

    /**
     * The contract input type for Keycloak's {@code inputType} annotation:
     * {@code html5-email} becomes {@code email}, the select variants become
     * {@code select}, {@code multiselect}, {@code radio} and
     * {@code checkboxes}, and no annotation means {@code text}.
     */
    static String inputType(Object annotation) {
        String value = string(annotation);
        if (value == null) {
            return "text";
        }
        return switch (value) {
            case "select-radiobuttons" -> "radio";
            case "multiselect-checkboxes" -> "checkboxes";
            default -> value.startsWith("html5-") ? value.substring("html5-".length()) : value;
        };
    }

    /**
     * Validators Keycloak adds to every attribute for its own bookkeeping
     * ({@code up-*} rules such as up-immutable-attribute, and the organization
     * membership check) rather than ones a realm configured.
     */
    static boolean isInternalValidator(String name) {
        return name == null || name.startsWith("up-") || "organization-member-validator".equals(name);
    }

    private static boolean isChoice(String type) {
        return switch (type) {
            case "select", "multiselect", "radio", "checkboxes" -> true;
            default -> false;
        };
    }

    /**
     * Options come from the validator named by {@code inputOptionsFromValidation},
     * else the {@code options} validator; labels from {@code inputOptionLabels},
     * else {@code inputOptionLabelsI18nPrefix.option}, else the value itself.
     */
    private List<Map<String, Object>> options(AbstractUserProfileBean.Attribute attribute, Map<String, Object> annotations) {
        Map<String, Map<String, Object>> validators = attribute.getValidators() == null ? Map.of() : attribute.getValidators();
        Object source = null;
        String fromValidation = string(annotations.get("inputOptionsFromValidation"));
        if (fromValidation != null && validators.get(fromValidation) != null) {
            source = validators.get(fromValidation).get("options");
        }
        if (source == null && validators.get("options") != null) {
            source = validators.get("options").get("options");
        }
        List<Map<String, Object>> options = new ArrayList<>();
        if (!(source instanceof Iterable<?> values)) {
            return options;
        }
        Object labels = annotations.get("inputOptionLabels");
        String prefix = string(annotations.get("inputOptionLabelsI18nPrefix"));
        for (Object raw : values) {
            String value = string(raw);
            if (value == null) {
                continue;
            }
            MessageText label;
            if (labels instanceof Map<?, ?> labelMap) {
                Object configured = labelMap.get(value);
                label = resolve(configured == null ? value : String.valueOf(configured));
            } else if (prefix != null) {
                label = resolve("${" + prefix + "." + value + "}");
            } else {
                label = null;
            }
            Map<String, Object> option = new LinkedHashMap<>();
            option.put("value", value);
            (label == null ? MessageText.literal(value) : label).putIn(option, "label");
            options.add(option);
        }
        return options;
    }

    private MessageText resolve(String value) {
        return value == null || value.isBlank() ? null : text.apply(value);
    }

    private void putText(Map<String, Object> target, String name, String value) {
        MessageText resolved = resolve(value);
        if (resolved != null) {
            resolved.putIn(target, name);
        }
    }

    private static void putIfPresent(Map<String, Object> target, String key, Object value) {
        if (value != null) {
            target.put(key, value);
        }
    }

    private static String string(Object value) {
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).trim();
        return text.isEmpty() ? null : text;
    }

    private static Map<String, String> orderedMap(String... pairs) {
        Map<String, String> map = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            map.put(pairs[i], pairs[i + 1]);
        }
        return map;
    }
}
