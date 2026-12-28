package io.sofired.unstyled.loginjson;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The rules the filters share for reading and rewriting Keycloak's responses,
 * as plain functions, testable without Keycloak. Origins are never the
 * request's own base URI, which follows the Host header: callers pass
 * Keycloak's frontend URL.
 *
 * <p>{@link #resumePath} and {@link #handoffUrl} are used by the browser
 * hand-off ({@link BrowserHandoff}). {@link #parseFormPost},
 * {@link #decodeAttribute} and {@link #isOutOfScope} are used by the terminal
 * response filter ({@link TerminalResponseFilter}).
 */
final class Translations {
    /** Cache-Control for every response the filters write: some carry authorization codes. */
    static final String NO_STORE = "no-store, no-cache, must-revalidate";

    /** Largest HTML body read to look for a form_post page. */
    static final int FORM_POST_MAX_BYTES = 64 * 1024;

    /** The marker of Keycloak's OIDC form_post page. */
    static final String FORM_POST_TITLE = "<TITLE>OIDC Form_Post Response</TITLE>";

    private static final Pattern FORM_ACTION = Pattern.compile("<FORM METHOD=\"POST\" ACTION=\"([^\"]*)\">");
    private static final Pattern FORM_INPUT =
        Pattern.compile("<INPUT TYPE=\"HIDDEN\" NAME=\"([^\"]*)\" VALUE=\"([^\"]*)\"\\s*/?>");
    /** A q-value is decimal digits: not an exponent, a sign, hex, "Infinity" or "NaN". */
    private static final Pattern STRICT_DECIMAL = Pattern.compile("\\d+(\\.\\d+)?");
    private static final Pattern SCHEME = Pattern.compile("^([A-Za-z][A-Za-z0-9+.-]*):");
    private static final Pattern ENTITY = Pattern.compile("&(lt|gt|quot|apos|#39|amp);");

    private Translations() {
    }

    /** True when the request explicitly accepts JSON (application/json or any application/*+json), q=0 excluded. */
    static boolean wantsJson(String accept) {
        if (accept == null) {
            return false;
        }
        for (String part : accept.split(",")) {
            String[] pieces = part.split(";");
            String type = pieces[0].trim().toLowerCase(Locale.ROOT);
            if (!type.equals("application/json") && !(type.startsWith("application/") && type.endsWith("+json"))) {
                continue;
            }
            boolean acceptable = true;
            for (int i = 1; i < pieces.length; i++) {
                // "q =0" and "q= 0" are the same parameter: whitespace inside it is not significant here.
                String param = pieces[i].replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
                if (param.startsWith("q=")) {
                    String q = param.substring(2);
                    acceptable = STRICT_DECIMAL.matcher(q).matches() && Double.parseDouble(q) > 0;
                    break;
                }
            }
            if (acceptable) {
                return true;
            }
        }
        return false;
    }

    /** True when the request lists text/html: a browser navigation, not a fetch. */
    static boolean isBrowserNavigation(String accept) {
        if (accept == null) {
            return false;
        }
        for (String part : accept.split(",")) {
            if (part.split(";")[0].trim().equalsIgnoreCase("text/html")) {
                return true;
            }
        }
        return false;
    }

    /**
     * scheme://host:port, lower case, with the scheme's default port made
     * explicit; null when the URI has no http(s) scheme or no host, so that
     * two unreadable URIs are never "the same origin".
     */
    static String originOf(URI uri) {
        if (uri == null || uri.getScheme() == null || uri.getHost() == null) {
            return null;
        }
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            return null;
        }
        int port = uri.getPort() != -1 ? uri.getPort() : scheme.equals("https") ? 443 : 80;
        return scheme + "://" + uri.getHost().toLowerCase(Locale.ROOT) + ":" + port;
    }

    /** True when both URIs have a readable origin and it is the same one. */
    static boolean sameOrigin(URI a, URI b) {
        String origin = originOf(a);
        return origin != null && origin.equals(originOf(b));
    }

    /** An http(s) origin such as https://login.example.com, or null. */
    static URI parseOrigin(String origin) {
        if (origin == null) {
            return null;
        }
        try {
            URI uri = new URI(origin.trim());
            return originOf(uri) == null ? null : uri;
        } catch (java.net.URISyntaxException e) {
            return null;
        }
    }

    /** The base URI's path with a trailing slash: "/" unless Keycloak has an http-relative-path. */
    static String basePathOf(URI base) {
        String path = base.getRawPath() == null || base.getRawPath().isEmpty() ? "/" : base.getRawPath();
        return path.endsWith("/") ? path : path + "/";
    }

    /** The path with dot segments resolved, or null when a prefix test cannot trust it (encoded dot, slash or backslash, matrix parameter, NUL). */
    static String safePath(URI uri) {
        String raw = uri.getRawPath();
        if (raw == null) {
            return "";
        }
        String lower = raw.toLowerCase(Locale.ROOT);
        if (lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00")
            || raw.contains("\\") || raw.contains(";") || raw.indexOf('\0') >= 0) {
            return null;
        }
        return uri.normalize().getRawPath();
    }

    /** Whether the path is one {@link #safePath} trusts and is under {@code <base>/realms/}. */
    static boolean underRealms(URI uri, String basePath) {
        String path = safePath(uri);
        return path != null && path.startsWith(basePath + "realms/");
    }

    /** Whether the target is on the frontend's origin and under its realms path. */
    private static boolean underRealms(URI target, URI frontend) {
        return sameOrigin(target, frontend) && underRealms(target, basePathOf(frontend));
    }

    /**
     * The resume URL as a hand-off path: frontend origin, under
     * its realms path, path and query only; else null. Also null when the
     * frontend is null (its origin is unknown: nothing can be judged on it).
     */
    static String resumePath(String resume, URI frontend) {
        if (resume == null || resume.isEmpty() || frontend == null) {
            return null;
        }
        URI url;
        try {
            url = new URI(resume);
        } catch (java.net.URISyntaxException e) {
            return null;
        }
        if (!underRealms(url, frontend)) {
            return null;
        }
        return safePath(url) + (url.getRawQuery() == null ? "" : "?" + url.getRawQuery());
    }

    /**
     * Where the login SPA is told to resume: its path (the validated login UI URL),
     * with {@code flow} set to the Keycloak path to resume. A path, never an
     * origin, so the browser stays on Keycloak's origin whatever the value.
     *
     * @throws IllegalArgumentException when {@code loginUiPath} does not start with a
     *     single {@code /} or holds {@code ?}, {@code #} or a backslash
     */
    static String handoffUrl(String loginUiPath, String flowPath) {
        // The sink that builds the 303 Location: anything but a single-slash path is refused,
        // and FailOpen then leaves Keycloak's own response.
        if (loginUiPath == null || !loginUiPath.startsWith("/") || loginUiPath.startsWith("//")
            || loginUiPath.indexOf('?') >= 0 || loginUiPath.indexOf('#') >= 0 || loginUiPath.indexOf('\\') >= 0) {
            throw new IllegalArgumentException("the login UI path is not a single-slash path");
        }
        // Browsers drop tabs and newlines from a Location, so "/\t/evil" would become "//evil".
        // LoginUiUrl already refuses these; this repeats the check where the header is built.
        String lower = loginUiPath.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("%2f") || lower.contains("%5c") || lower.contains("%2e")) {
            throw new IllegalArgumentException("the login UI path has an encoded separator or dot");
        }
        for (int i = 0; i < loginUiPath.length(); i++) {
            char c = loginUiPath.charAt(i);
            if (c <= ' ' || c >= 0x7f) {
                throw new IllegalArgumentException("the login UI path has a control, space or non-ASCII character");
            }
        }
        return loginUiPath + "?flow=" + URLEncoder.encode(flowPath, StandardCharsets.UTF_8);
    }

    /**
     * Terminal unless it goes to a login path: frontend origin, under its realms
     * tree (so /admin, /resources, /robots.txt are terminal). With a realm (the
     * request's, by its stored name) it must also be under {@code <base>/realms/<realm>/}, so
     * a redirect to another realm on the same Keycloak is terminal; the segment is
     * decoded and compared exactly. Without a realm only the first rule applies, never a looser one.
     * With a null frontend (origin unknown) or no location it is false: the redirect is left alone.
     */
    static boolean isOutOfScope(String location, URI frontend, String realm) {
        if (frontend == null || location == null) {
            return false;
        }
        // A scheme-less "//" is a network-path reference to another host (or an empty one): never in scope.
        if (location.startsWith("//")) {
            return true;
        }
        URI target;
        try {
            target = frontend.resolve(location);
        } catch (IllegalArgumentException e) {
            return true;
        }
        // Defence in depth: java.net.URI reports a null authority for the forms seen so far,
        // and the "//" prefix check above already covers them.
        if (target.getRawAuthority() != null && target.getRawAuthority().isEmpty()) {
            return true;
        }
        if (!underRealms(target, frontend)) {
            return true;
        }
        return realm != null && !realm.equals(realmSegment(target, basePathOf(frontend)));
    }

    /** The decoded realm segment of a path already known to be under {@code <base>/realms/}; null when empty. */
    private static String realmSegment(URI target, String basePath) {
        String rest = safePath(target).substring((basePath + "realms/").length());
        int slash = rest.indexOf('/');
        String segment = slash < 0 ? rest : rest.substring(0, slash);
        // A "+" is a plus in a path, not a space. URI has already refused a malformed escape.
        return segment.isEmpty() ? null : URLDecoder.decode(segment.replace("+", "%2B"), StandardCharsets.UTF_8);
    }

    /**
     * Keycloak's OIDC form_post page: a fixed template, else null. The result
     * is {@code {"url", "fields"}} in document order. The target need only be
     * an http(s) URL; the client's redirect URI rules are Keycloak's.
     */
    static Map<String, Object> parseFormPost(String html) {
        // Bounded here, not only by the caller: a page over the limit (counted in chars) is not translated.
        if (html == null || html.length() > FORM_POST_MAX_BYTES) {
            return null;
        }
        if (!html.contains(FORM_POST_TITLE)) {
            return null;
        }
        Matcher action = FORM_ACTION.matcher(html);
        if (!action.find()) {
            return null;
        }
        String url = decodeAttribute(action.group(1));
        Matcher scheme = SCHEME.matcher(url);
        if (!scheme.find() || !(scheme.group(1).equalsIgnoreCase("https") || scheme.group(1).equalsIgnoreCase("http"))
            || !url.regionMatches(scheme.end(), "//", 0, 2) || url.length() <= scheme.end() + 2) {
            return null;
        }
        Map<String, Object> fields = new LinkedHashMap<>();
        Matcher input = FORM_INPUT.matcher(html);
        while (input.find()) {
            // A map cannot hold two fields of one name; a page with that is not one Keycloak wrote, so it is left alone.
            if (fields.put(decodeAttribute(input.group(1)), decodeAttribute(input.group(2))) != null) {
                return null;
            }
        }
        if (fields.isEmpty()) {
            return null;
        }
        Map<String, Object> formPost = new LinkedHashMap<>();
        formPost.put("url", url);
        formPost.put("fields", fields);
        return formPost;
    }

    /** Reverses HtmlUtils.escapeAttribute (< > " ' &), in one pass. */
    static String decodeAttribute(String value) {
        Matcher m = ENTITY.matcher(value);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String replacement = switch (m.group(1)) {
                case "lt" -> "<";
                case "gt" -> ">";
                case "quot" -> "\"";
                case "apos", "#39" -> "'";
                default -> "&";
            };
            m.appendReplacement(out, Matcher.quoteReplacement(replacement));
        }
        m.appendTail(out);
        return out.toString();
    }
}
