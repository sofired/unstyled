package io.sofired.unstyled.loginjson;

import java.util.Locale;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * What happens when the provider cannot give a JSON client a complete page:
 * the contract has no form for the page (a realm's custom authenticator
 * or required action rendering its own template), or a contract page cannot
 * be completed in this render because something it needs is missing.
 *
 * <ul>
 *   <li>{@link Mode#NONE} (the default): fail closed. JSON clients get a
 *   structured {@code unavailable} error, and browser navigations are handed
 *   to the login SPA, which shows it.</li>
 *   <li>{@link Mode#KEYCLOAK_HTML}: fall back to Keycloak's server-rendered
 *   page. JSON clients get {@code handoff: "browser"} with a
 *   {@code browserUrl}, and browsers get Keycloak's own HTML.</li>
 * </ul>
 *
 * <p>The first setting found wins:
 * <ol>
 *   <li>the environment variable {@code UNSTYLED_PAGE_FALLBACK_<REALM>}, where
 *   {@code <REALM>} is {@link #realmKey(String)};</li>
 *   <li>the realm attribute {@value #REALM_ATTRIBUTE};</li>
 *   <li>the environment variable {@value #VARIABLE};</li>
 *   <li>{@link Mode#NONE}.</li>
 * </ol>
 * A blank value is unset. An unrecognised value is logged and skipped, so a
 * typo never turns the fallback on.
 */
final class PageFallbackPolicy {
    private static final Logger LOGGER = Logger.getLogger(PageFallbackPolicy.class.getName());

    static final String VARIABLE = "UNSTYLED_PAGE_FALLBACK";
    static final String REALM_ATTRIBUTE = "unstyled.pageFallback";

    enum Mode {
        NONE("none"),
        KEYCLOAK_HTML("keycloak-html");

        private final String value;

        Mode(String value) {
            this.value = value;
        }

        String value() {
            return value;
        }

        static Mode parse(String value) {
            for (Mode mode : values()) {
                if (mode.value.equals(value)) {
                    return mode;
                }
            }
            return null;
        }

        /**
         * A setting's mode, read the way every setting is: trimmed and
         * case-insensitive. Null for a blank or unrecognised value.
         */
        static Mode of(String raw) {
            return raw == null || raw.isBlank() ? null : parse(raw.trim().toLowerCase(Locale.ROOT));
        }
    }

    private PageFallbackPolicy() {
    }

    /** The mode for a realm, reading the process environment. */
    static Mode resolve(String realmName, Function<String, String> realmAttribute) {
        return resolve(System::getenv, realmName, realmAttribute);
    }

    /** Where a realm's resolved mode came from, in precedence order. */
    enum Source {
        /** The environment variable {@code UNSTYLED_PAGE_FALLBACK_<REALM>}. */
        REALM_VARIABLE,
        /** The realm attribute {@value #REALM_ATTRIBUTE}. */
        REALM_ATTRIBUTE,
        /** The environment variable {@value #VARIABLE}. */
        VARIABLE,
        /** Nothing set: the default. */
        DEFAULT
    }

    /**
     * A resolved mode and where it came from.
     *
     * @param variable the name of the environment variable when {@code source} is a variable, else null
     */
    record Resolution(Mode mode, Source source, String variable) {
    }

    /**
     * The mode for a realm.
     *
     * @param environment the environment ({@code System::getenv}, or a map's {@code get} in tests)
     * @param realmName the realm's name; null when the render has no realm
     * @param realmAttribute the realm's attributes ({@code RealmModel::getAttribute}); null when unavailable
     */
    static Mode resolve(Function<String, String> environment, String realmName, Function<String, String> realmAttribute) {
        return resolution(environment, realmName, realmAttribute, true).mode();
    }

    /**
     * The mode for a realm, and which of the settings supplied it; same
     * precedence as {@link #resolve}, but an unrecognised value is skipped
     * without a warning. For callers that report the value themselves (the
     * admin console tab), and would otherwise log it on every realm update.
     */
    static Resolution resolutionQuietly(Function<String, String> environment, String realmName,
        Function<String, String> realmAttribute) {
        return resolution(environment, realmName, realmAttribute, false);
    }

    private static Resolution resolution(Function<String, String> environment, String realmName,
        Function<String, String> realmAttribute, boolean warn) {
        if (environment != null && realmName != null) {
            String name = VARIABLE + "_" + realmKey(realmName);
            Mode mode = parse(environment.apply(name), name, warn);
            if (mode != null) {
                return new Resolution(mode, Source.REALM_VARIABLE, name);
            }
        }
        if (realmAttribute != null) {
            Mode mode = parse(realmAttribute.apply(REALM_ATTRIBUTE), "the realm attribute " + REALM_ATTRIBUTE, warn);
            if (mode != null) {
                return new Resolution(mode, Source.REALM_ATTRIBUTE, null);
            }
        }
        if (environment != null) {
            Mode mode = parse(environment.apply(VARIABLE), VARIABLE, warn);
            if (mode != null) {
                return new Resolution(mode, Source.VARIABLE, VARIABLE);
            }
        }
        return new Resolution(Mode.NONE, Source.DEFAULT, null);
    }

    /**
     * A realm name as it appears in {@code UNSTYLED_PAGE_FALLBACK_<REALM>}:
     * upper-cased, with every character other than A-Z and 0-9 replaced by
     * {@code _}. {@code test-realm} gives {@code UNSTYLED_PAGE_FALLBACK_TEST_REALM}.
     * Realm names that differ only in the replaced characters share a variable.
     */
    static String realmKey(String realmName) {
        return realmName.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "_");
    }

    private static Mode parse(String raw, String source, boolean warn) {
        Mode mode = Mode.of(raw);
        if (mode == null && warn && raw != null && !raw.isBlank()) {
            LOGGER.log(Level.WARNING, "Ignoring unrecognised value \"{0}\" for {1}; expected none or keycloak-html",
                new Object[] { raw, source });
        }
        return mode;
    }
}
