package io.sofired.unstyled.loginjson;

import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.UnaryOperator;
import org.keycloak.theme.beans.LocaleBean;

/**
 * The payload's {@code locale} block, read from the {@code locale} model
 * Keycloak's {@code createCommonAttributes} builds. Keycloak builds that model,
 * and its own templates show a language menu, only when the realm has
 * internationalization enabled; without it there is no block.
 *
 * <p>{@code supported} lists the realm's supported locales, as Keycloak's menu
 * does, with the label from the theme's {@code locale_<tag>} message. Each
 * entry's {@code url} is Keycloak's menu link: the current step with
 * {@code kc_locale}. It is left out where no GET re-renders the page (result
 * and one-shot pages, see {@link JsonPageRouter#isResumable}), and on pages of
 * an email action link: Keycloak copies the action token into its menu links,
 * as {@code key} (from the auth session's {@code key} note, on every page after
 * the link) or {@code token} (from the request), and the payload never repeats
 * an action token. The caller says whether the render belongs to such a link;
 * a link with either parameter is dropped whatever it says.
 */
final class JsonLocaleBlock {
    static final String ATTRIBUTE = "locale";

    /** The auth-session note Keycloak keeps a handled action token in, and copies into its menu links as {@code key}. */
    static final String ACTION_TOKEN_NOTE = "key";

    /** The query parameters that carry an action token in Keycloak's links. */
    private static final Set<String> ACTION_TOKEN_PARAMETERS = Set.of("key", "token");

    private JsonLocaleBlock() {
    }

    /** The page's language tag, or {@code null} when Keycloak built no locale model. */
    static String language(Object model) {
        return model instanceof LocaleBean bean && !isBlank(bean.getCurrentLanguageTag()) ? bean.getCurrentLanguageTag() : null;
    }

    /**
     * The block, or {@code null} when Keycloak built no locale model.
     *
     * @param model the {@code locale} attribute
     * @param withUrls whether the page can be re-rendered with a GET and does
     *     not belong to an email action link
     * @param absolute resolves a link against the request's base URI; returns
     *     {@code null} for a value that is not a URI
     */
    static Map<String, Object> from(Object model, boolean withUrls, UnaryOperator<String> absolute) {
        String current = language(model);
        if (current == null) {
            return null;
        }
        LocaleBean bean = (LocaleBean) model;
        List<Map<String, Object>> supported = new ArrayList<>();
        List<LocaleBean.Locale> locales = bean.getSupported();
        if (locales != null) {
            for (LocaleBean.Locale locale : locales) {
                if (locale == null || isBlank(locale.getLanguageTag())) {
                    continue;
                }
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("languageTag", locale.getLanguageTag());
                entry.put("label", isBlank(locale.getLabel()) ? locale.getLanguageTag() : locale.getLabel());
                String url = withUrls ? switchUrl(locale.getUrl(), absolute) : null;
                if (url != null) {
                    entry.put("url", url);
                }
                supported.add(entry);
            }
        }
        Map<String, Object> block = new LinkedHashMap<>();
        block.put("current", current);
        block.put("rtl", bean.isRtl());
        block.put("supported", supported);
        return block;
    }

    private static String switchUrl(String url, UnaryOperator<String> absolute) {
        if (isBlank(url) || carriesActionToken(url)) {
            return null;
        }
        return absolute.apply(url);
    }

    /**
     * True when the link's query has a {@code key} or {@code token} parameter
     * (Keycloak copies an action token into either), or when the link is not a URI.
     */
    static boolean carriesActionToken(String url) {
        String query;
        try {
            query = URI.create(url).getRawQuery();
        } catch (IllegalArgumentException e) {
            return true;
        }
        if (query == null) {
            return false;
        }
        for (String pair : query.split("&")) {
            int equals = pair.indexOf('=');
            String name = equals < 0 ? pair : pair.substring(0, equals);
            if (ACTION_TOKEN_PARAMETERS.contains(name)) {
                return true;
            }
        }
        return false;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
