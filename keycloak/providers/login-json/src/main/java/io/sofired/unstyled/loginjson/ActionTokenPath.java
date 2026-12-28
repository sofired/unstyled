package io.sofired.unstyled.loginjson;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * Whether a request path is Keycloak's action-token endpoint,
 * {@code /realms/{realm}/login-actions/action-token}, in any spelling that
 * could reach it. Keycloak 26.6.4, 26.7.5 and 26.8.2 route only the plain
 * spelling and one trailing slash to the endpoint; matrix
 * parameters ({@code ;x=y}), percent-escapes ({@code %61ction-token},
 * {@code %2f}) and {@code //} get a 400 or 404 before the filter acts. So the
 * matching beyond those two spellings is defence in depth: it cannot be reached
 * end to end on those versions, and it keeps a token from reaching Keycloak's
 * HTML page should a Keycloak ever route one of the others.
 *
 * <p>The path is put in canonical form first: matrix parameters dropped,
 * escapes decoded, one trailing slash dropped. A path that cannot be read
 * with certainty (a segment that decodes to a slash, a backslash, a NUL or a
 * dot segment) is not matched: it is left to Keycloak, which rejects it.
 *
 * <p>Not matched either: a path with an empty segment ({@code //}) or a dot
 * segment ({@code /./}, {@code /x/../}) that is not percent-encoded. Keycloak
 * rejects dot segments and non-normalised paths with a 400 (its
 * {@code RejectNonNormalizedPathFilter}, and {@code missingNormalization} for
 * {@code //}), so these are not spellings Keycloak routes. Measured on 26.6.4,
 * 26.7.5 and 26.8.2.
 *
 * <p>For the hand-off: build the {@code flow} value from the session
 * realm's name, percent-encoded, plus the request's original raw query, never
 * from the spelling of the matched path, which may differ from what Keycloak
 * routed.
 */
final class ActionTokenPath {
    private static final Pattern ENDPOINT = Pattern.compile("^/realms/[^/]+/login-actions/action-token$");

    private ActionTokenPath() {
    }

    /**
     * True when {@code rawPath} (a request's raw path, no query) is the
     * action-token endpoint under {@code basePath}. Only the yes or no: the
     * realm is not read from the path, because a string taken from the path
     * can disagree with the realm Keycloak's router chose. A caller that
     * needs the realm takes it from the session's context.
     *
     * @param basePath Keycloak's base path, "/" or such as "/auth/" (the path of the base URI); null is "/"
     */
    static boolean matches(String rawPath, String basePath) {
        String path = canonicalPath(rawPath);
        if (path == null) {
            return false;
        }
        String prefix = basePath == null || basePath.equals("/") ? ""
            : basePath.endsWith("/") ? basePath.substring(0, basePath.length() - 1) : basePath;
        return path.startsWith(prefix) && ENDPOINT.matcher(path.substring(prefix.length())).matches();
    }

    /** The path as Keycloak's router could read it: matrix parameters dropped, escapes decoded, one trailing slash dropped; null if a segment is ambiguous. */
    private static String canonicalPath(String rawPath) {
        if (rawPath == null || !rawPath.startsWith("/")) {
            return null;
        }
        StringBuilder out = new StringBuilder();
        String[] segments = rawPath.split("/", -1);
        for (int i = 0; i < segments.length; i++) {
            String segment = segments[i];
            int semicolon = segment.indexOf(';');
            if (semicolon >= 0) {
                segment = segment.substring(0, semicolon);
            }
            String decoded;
            try {
                // '+' is a plus in a path, not a space.
                decoded = URLDecoder.decode(segment.replace("+", "%2B"), StandardCharsets.UTF_8);
            } catch (IllegalArgumentException e) {
                return null;
            }
            if (decoded.contains("/") || decoded.contains("\\") || decoded.indexOf('\0') >= 0
                || decoded.equals(".") || decoded.equals("..")) {
                return null;
            }
            out.append(i == 0 ? "" : "/").append(decoded);
        }
        String path = out.toString();
        return path.length() > 1 && path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
    }
}
