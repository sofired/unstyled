package io.sofired.unstyled.loginjson;

import java.net.URI;
import java.util.function.Function;
import java.util.logging.Level;

/**
 * Where the login SPA lives, for a realm. The first setting found wins, in the
 * order {@link PageFallbackPolicy} uses:
 * <ol>
 *   <li>the environment variable {@code UNSTYLED_LOGIN_UI_URL_<REALM>}, where
 *   {@code <REALM>} is {@link PageFallbackPolicy#realmKey(String)};</li>
 *   <li>the realm attribute {@value #REALM_ATTRIBUTE};</li>
 *   <li>the environment variable {@value #VARIABLE}.</li>
 * </ol>
 * A blank value is unset. The value found is validated ({@link LoginUiUrl}); an
 * invalid one logs one ERROR and switches the hand-off to the SPA off for that
 * setting (it does not fall through to a lower one), so Keycloak's own
 * response goes out.
 */
final class LoginUiSettings {
    static final String VARIABLE = "UNSTYLED_LOGIN_UI_URL";
    static final String REALM_ATTRIBUTE = "unstyled.loginUiUrl";

    private LoginUiSettings() {
    }

    /** A setting's value and where it came from, as the log names it. */
    record Setting(String value, String source) {
    }

    /**
     * The value that applies to a realm, or null when none is set.
     *
     * @param environment the environment ({@code System::getenv}, or a map's {@code get} in tests)
     * @param realmName the realm's name; null when unknown
     * @param realmAttribute the realm's attributes ({@code RealmModel::getAttribute}); null when unavailable
     */
    static Setting find(Function<String, String> environment, String realmName, Function<String, String> realmAttribute) {
        if (environment != null && realmName != null) {
            String name = VARIABLE + "_" + PageFallbackPolicy.realmKey(realmName);
            String value = environment.apply(name);
            if (value != null && !value.isBlank()) {
                return new Setting(value.trim(), name);
            }
        }
        if (realmAttribute != null) {
            String value = realmAttribute.apply(REALM_ATTRIBUTE);
            if (value != null && !value.isBlank()) {
                return new Setting(value.trim(), "the realm attribute " + REALM_ATTRIBUTE);
            }
        }
        if (environment != null) {
            String value = environment.apply(VARIABLE);
            if (value != null && !value.isBlank()) {
                return new Setting(value.trim(), VARIABLE);
            }
        }
        return null;
    }

    /**
     * The SPA's path for a realm, or null when none is set or the value is
     * refused (one ERROR, once).
     *
     * @param frontend Keycloak's frontend base URI ({@link FrontendOrigin}); null when unknown
     */
    static String resolve(Function<String, String> environment, String realmName, Function<String, String> realmAttribute,
        URI frontend, BoundedLog log) {
        Setting setting = find(environment, realmName, realmAttribute);
        if (setting == null) {
            return null;
        }
        LoginUiUrl.Result result = LoginUiUrl.validate(setting.value(), frontend);
        if (!result.valid()) {
            log.log(Level.SEVERE, "The login UI URL from " + setting.source() + " " + result.problem().text()
                + ": the hand-off to the login SPA is off for it, and Keycloak's own response goes out");
            return null;
        }
        return result.path();
    }
}
