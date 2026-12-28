package io.sofired.unstyled.loginjson;

import java.io.IOException;
import java.util.Properties;
import java.util.logging.Level;
import org.keycloak.Config;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.theme.Theme;

/**
 * The off switch: Unstyled's filters hand off and translate only for a request
 * whose login theme opts in, the same test {@link JsonLoginFormsProvider} makes
 * ({@code unstyledJson=true}, which the bundled {@code unstyled} theme sets and
 * a child theme inherits). For any other request the filter hands off and
 * translates nothing, so switching the login theme turns Unstyled off.
 *
 * <p>The theme is the one Keycloak selects for the request, in the order of its
 * {@code DefaultThemeSelectorProvider}: the client's {@code login_theme}
 * attribute when it is non-empty, else the realm's login theme, else the
 * server's default ({@code --spi-theme--default}). Where a request has no
 * client, the realm's theme and then the default apply. The default is read
 * from Keycloak's configuration, not through the session's context, so the
 * gate works where the context holds no realm. Failing to resolve the theme
 * means off, never an error.
 *
 * <p>This is a post-matching gate: the session's context has its realm set. A
 * pre-matching filter has neither session nor realm. In the action-token
 * filter the client is not known either (the token carries it), so the gate
 * judges there by the realm alone, and a client-level theme override is not
 * honoured. Code that uses the gate there must not assume client-awareness.
 *
 * <p>A rule for every filter that uses the gate: the gate decides only whether
 * to hand off or translate. Stripping any {@code X-Unstyled-*} header and
 * {@code no-store} on a response that carries one or is a translation must not
 * depend on it, so such a header never reaches a client whatever the theme.
 */
final class ThemeGate {
    static final String CLIENT_ATTRIBUTE = "login_theme";

    private ThemeGate() {
    }

    /**
     * True when the login theme selected for the request opts in.
     *
     * @param client the request's client; null when it has none
     */
    static boolean active(KeycloakSession session, RealmModel realm, ClientModel client) {
        if (session == null || realm == null) {
            return false;
        }
        try {
            String name = nonEmpty(client == null ? null : client.getAttribute(CLIENT_ATTRIBUTE));
            if (name == null) {
                name = nonEmpty(realm.getLoginTheme());
            }
            if (name == null) {
                // Keycloak's own default (keycloak.v2 and the like) never opts in.
                name = nonEmpty(Config.scope("theme").get("default"));
            }
            return name != null && active(session.theme().getTheme(name, Theme.Type.LOGIN));
        } catch (IOException | RuntimeException e) {
            BoundedLog.FILTERS.log(Level.WARNING, "A login theme could not be resolved " + FailOpen.describe(e)
                + "; the Unstyled filters do nothing for it");
            return false;
        }
    }

    /** True when the theme sets {@value JsonLoginFormsProvider#THEME_JSON_FLAG}. */
    static boolean active(Theme theme) {
        if (theme == null) {
            return false;
        }
        try {
            Properties properties = theme.getProperties();
            return optsIn(properties);
        } catch (IOException | RuntimeException e) {
            BoundedLog.FILTERS.log(Level.WARNING, "A login theme's properties could not be read " + FailOpen.describe(e)
                + "; the Unstyled filters do nothing for it");
            return false;
        }
    }

    /**
     * The one definition of "this theme opts in", shared with
     * {@link JsonLoginFormsProvider} so the page and the filters cannot disagree.
     */
    static boolean optsIn(Properties properties) {
        return properties != null && Boolean.parseBoolean(properties.getProperty(JsonLoginFormsProvider.THEME_JSON_FLAG));
    }

    /** As Keycloak reads a theme name: null or empty is unset; nothing is trimmed, so a padded name is looked up as written. */
    private static String nonEmpty(String value) {
        return value == null || value.isEmpty() ? null : value;
    }
}
