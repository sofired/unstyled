package io.sofired.unstyled.loginjson;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * Validation of the login SPA's URL setting. A realm admin sets the value, and
 * it becomes the target of the 303 that hands a browser (or a mailed action
 * token) to the SPA, so it must not be able to point anywhere but Keycloak's
 * own origin: an admin can pick a path there, never another host.
 *
 * <p>The value is a path ({@code /login}) or an absolute http(s) URL whose
 * origin equals Keycloak's frontend origin (scheme and host case, and the
 * scheme's default port, normalised). The result is the <em>path</em>: the
 * origin is checked and dropped, so a hand-off is always a path on the origin
 * the browser is already on.
 *
 * <p>Refused, each with its own {@link Problem}: user info, a fragment, a
 * query, a matrix parameter ({@code ;}), an empty path segment ({@code //},
 * which a browser reads as a host in a {@code Location}; one trailing slash is
 * fine), a dot segment, a backslash, a NUL or other control character, an
 * encoded dot, slash or backslash, a path under {@code /realms/},
 * {@code /admin/}, {@code /resources/} or {@code /.well-known/} (also under
 * Keycloak's own base path, and after percent-decoding), another origin, and
 * an absolute URL when the frontend origin is unknown. When it is unknown the
 * base path is too, so a path with any of those four names as a segment is
 * refused wherever it is, since it could be Keycloak's own tree under a base path.
 */
final class LoginUiUrl {
    /** Why a value was refused: fixed text, so a log line never repeats the value. */
    enum Problem {
        NOT_A_URL("is not a path or an http(s) URL"),
        NOT_HTTP("is not an http(s) URL"),
        NOT_A_PATH("does not start with a single /"),
        USER_INFO("has user info"),
        FRAGMENT("has a fragment: the hand-off adds its flow parameter after the path, where a hash-router cannot read it"),
        QUERY("has a query: the hand-off adds its own flow parameter, and a second query would be ambiguous"),
        MATRIX_PARAMETER("has a ; (a matrix parameter): Keycloak drops it when routing, so the path means something else"),
        EMPTY_SEGMENT("has an empty path segment (//): it can be read as another host"),
        DOT_SEGMENT("has a dot segment"),
        BACKSLASH("has a backslash"),
        NUL("has a NUL"),
        CONTROL("has a control, space or non-ASCII character"),
        ENCODED_DOT("has an encoded dot"),
        ENCODED_SLASH("has an encoded slash or backslash"),
        RESERVED_PATH("is under /realms/, /admin/, /resources/ or /.well-known/"),
        OTHER_ORIGIN("is not on Keycloak's frontend origin"),
        ORIGIN_UNKNOWN("is an absolute URL, but Keycloak's frontend origin is not known without a request: use a path");

        private final String text;

        Problem(String text) {
            this.text = text;
        }

        String text() {
            return text;
        }
    }

    /** A valid path, or the problem; exactly one is set. */
    record Result(String path, Problem problem) {
        boolean valid() {
            return path != null;
        }
    }

    private static final String[] RESERVED = { "/realms", "/admin", "/resources", "/.well-known" };

    private LoginUiUrl() {
    }

    /**
     * @param value the setting, as configured
     * @param frontend Keycloak's frontend base URI ({@link FrontendOrigin}); null when unknown
     */
    static Result validate(String value, URI frontend) {
        String text = value == null ? "" : value.trim();
        Problem scan = scan(text);
        if (scan != null) {
            return refuse(scan);
        }
        URI uri;
        try {
            uri = new URI(text);
        } catch (URISyntaxException e) {
            return refuse(Problem.NOT_A_URL);
        }
        if (uri.getScheme() != null) {
            String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) {
                return refuse(Problem.NOT_HTTP);
            }
            if (uri.getRawUserInfo() != null || (uri.getRawAuthority() != null && uri.getRawAuthority().contains("@"))) {
                return refuse(Problem.USER_INFO);
            }
            if (uri.getHost() == null) {
                return refuse(Problem.NOT_A_URL);
            }
            if (Translations.originOf(frontend) == null) {
                return refuse(Problem.ORIGIN_UNKNOWN);
            }
            if (!Translations.sameOrigin(uri, frontend)) {
                return refuse(Problem.OTHER_ORIGIN);
            }
        } else if (!text.startsWith("/") || text.startsWith("//") || uri.getRawAuthority() != null) {
            return refuse(Problem.NOT_A_PATH);
        }
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        String[] segments = path.split("/", -1);
        for (int i = 0; i < segments.length; i++) {
            if (segments[i].equals(".") || segments[i].equals("..")) {
                return refuse(Problem.DOT_SEGMENT);
            }
            // The first is the one before the leading slash, the last may follow a trailing one.
            if (segments[i].isEmpty() && i != 0 && i != segments.length - 1) {
                return refuse(Problem.EMPTY_SEGMENT);
            }
        }
        if (reserved(uri.getPath(), frontend)) {
            return refuse(Problem.RESERVED_PATH);
        }
        return new Result(path, null);
    }

    private static Result refuse(Problem problem) {
        return new Result(null, problem);
    }

    /** The character-level refusals, found before the value is parsed. */
    private static Problem scan(String text) {
        if (text.isEmpty()) {
            return Problem.NOT_A_URL;
        }
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\\') {
                return Problem.BACKSLASH;
            }
            if (c == 0) {
                return Problem.NUL;
            }
            if (c <= ' ' || c >= 0x7f) {
                return Problem.CONTROL;
            }
        }
        if (text.indexOf('#') >= 0) {
            return Problem.FRAGMENT;
        }
        if (text.indexOf('?') >= 0) {
            return Problem.QUERY;
        }
        String lower = text.toLowerCase(Locale.ROOT);
        if (text.indexOf(';') >= 0 || lower.contains("%3b")) {
            return Problem.MATRIX_PARAMETER;
        }
        if (lower.contains("%00")) {
            return Problem.NUL;
        }
        if (lower.contains("%2e")) {
            return Problem.ENCODED_DOT;
        }
        if (lower.contains("%2f") || lower.contains("%5c")) {
            return Problem.ENCODED_SLASH;
        }
        return null;
    }

    /** The decoded, lower-cased path is, or (after Keycloak's base path) would be, one of Keycloak's own trees. */
    private static boolean reserved(String decodedPath, URI frontend) {
        String path = decodedPath == null ? "" : decodedPath.toLowerCase(Locale.ROOT);
        if (underReserved(path)) {
            return true;
        }
        if (Translations.originOf(frontend) == null) {
            // No base path is known: Keycloak's trees could be under any.
            for (String segment : path.split("/")) {
                if (underReserved("/" + segment)) {
                    return true;
                }
            }
        } else {
            String base = Translations.basePathOf(frontend).toLowerCase(Locale.ROOT);
            String prefix = base.substring(0, base.length() - 1);
            if (!prefix.isEmpty() && (path.equals(prefix) || path.startsWith(base)) && underReserved(path.substring(prefix.length()))) {
                return true;
            }
        }
        return false;
    }

    private static boolean underReserved(String path) {
        for (String tree : RESERVED) {
            if (path.equals(tree) || path.startsWith(tree + "/")) {
                return true;
            }
        }
        return false;
    }
}
