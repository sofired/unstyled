package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The shared translation rules: the Accept rules, the resumePath corpus, the form_post parser and the
 * terminal-redirect scope.
 */
class TranslationsTest {
    private static final URI FRONTEND = URI.create("http://localhost:3000/");

    // A Keycloak form_post response page, as Keycloak renders it.
    static final String FORM_POST_HTML =
        "<HTML>  <HEAD>    <TITLE>OIDC Form_Post Response</TITLE>  <SCRIPT> if (typeof history.replaceState === 'function') {  history.replaceState({}, \"some title\", \"http://localhost:3000/realms/test-realm/login-actions/authenticate?client_id=app&tab_id=t1\"); }</SCRIPT></HEAD>"
            + "  <BODY Onload=\"document.forms[0].submit()\">    <FORM METHOD=\"POST\" ACTION=\"https://app.example.com/callback?x=1&amp;y=2\">"
            + "  <INPUT TYPE=\"HIDDEN\" NAME=\"code\" VALUE=\"code-abc\" />"
            + "  <INPUT TYPE=\"HIDDEN\" NAME=\"iss\" VALUE=\"http://localhost:3000/realms/test-realm\" />"
            + "  <INPUT TYPE=\"HIDDEN\" NAME=\"state\" VALUE=\"st&amp;&lt;1&quot;&apos;\" />"
            + "      <NOSCRIPT>        <P>JavaScript is disabled.</P>        <INPUT name=\"continue\" TYPE=\"SUBMIT\" VALUE=\"CONTINUE\" />      </NOSCRIPT>    </FORM>  </BODY></HTML>";

    @ParameterizedTest
    @CsvSource(delimiter = '|', nullValues = "NULL", value = {
        "application/json|true",
        "application/json; q=0.9|true",
        "application/json;q=0|false",
        "text/html, application/json; q=0.0|false",
        "text/html,application/xhtml+xml,*/*|false",
        "*/*|false",
        "application/xml|false",
        "text/html, application/json|true",
        "application/json;q=1e0|false",
        "application/json;q=0x1|false",
        "application/json;q=Infinity|false",
        "application/json;q=NaN|false",
        "application/json;q=+1|false",
        "application/json;q=1d|false",
        "application/json;q=.5|false",
        "application/json;q=0.0|false",
        "application/json; q =0|false",
        "application/json;q= 0.0|false",
        "application/json; q = 0.5|true",
        "application/json;q=0.001|true",
        "application/json;q=1.0|true",
        "application/vnd.api+json;q=0.5|true",
        "APPLICATION/JSON|true",
        "NULL|false",
    })
    void wantsJson(String accept, boolean expected) {
        assertEquals(expected, Translations.wantsJson(accept));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', nullValues = "NULL", value = {
        "text/html,application/xhtml+xml|true",
        "text/html|true",
        "application/json|false",
        "*/*|false",
        "NULL|false",
    })
    void browserNavigation(String accept, boolean expected) {
        assertEquals(expected, Translations.isBrowserNavigation(accept));
    }

    @Test void formPostIsExtractedAndEntitiesDecoded() {
        Map<String, Object> formPost = Translations.parseFormPost(FORM_POST_HTML);
        assertEquals("https://app.example.com/callback?x=1&y=2", formPost.get("url"));
        @SuppressWarnings("unchecked")
        Map<String, Object> fields = (Map<String, Object>) formPost.get("fields");
        assertEquals(List.of("code", "iss", "state"), List.copyOf(fields.keySet()));
        assertEquals("code-abc", fields.get("code"));
        assertEquals("st&<1\"'", fields.get("state"));
        assertEquals(List.of("url", "fields"), List.copyOf(formPost.keySet()));
    }

    @Test void otherHtmlOrAScriptTargetIsNotAFormPost() {
        assertNull(Translations.parseFormPost("<html><body>login</body></html>"));
        assertNull(Translations.parseFormPost(
            FORM_POST_HTML.replace("ACTION=\"https://app.example.com", "ACTION=\"javascript:alert(1)//")));
        assertNull(Translations.parseFormPost(FORM_POST_HTML.replace("ACTION=\"https://app.example.com", "ACTION=\"https:")));
        assertNull(Translations.parseFormPost(null));
        // Over the limit: not translated, however well-formed.
        assertNull(Translations.parseFormPost(FORM_POST_HTML + " ".repeat(Translations.FORM_POST_MAX_BYTES)));
    }

    @Test void aPageWithTwoFieldsOfOneNameIsNotTranslated() {
        // A map cannot hold both, and Keycloak never writes this: leave the page alone rather than drop one.
        String twice = FORM_POST_HTML.replace("<INPUT TYPE=\"HIDDEN\" NAME=\"code\"", "<INPUT TYPE=\"HIDDEN\" NAME=\"state\" VALUE=\"x\" />  <INPUT TYPE=\"HIDDEN\" NAME=\"code\"");
        assertNull(Translations.parseFormPost(twice));
    }

    @Test void aPageOfExactlyTheLimitIsTranslatedAndOneCharMoreIsNot() {
        int pad = Translations.FORM_POST_MAX_BYTES - FORM_POST_HTML.length();
        assertNotNull(Translations.parseFormPost(FORM_POST_HTML + " ".repeat(pad)));
        assertNull(Translations.parseFormPost(FORM_POST_HTML + " ".repeat(pad + 1)));
    }

    @Test void aFormPostTitleWithoutAFormOrWithoutFieldsIsNotTranslated() {
        assertNull(Translations.parseFormPost(FORM_POST_HTML.replace("<FORM METHOD=\"POST\"", "<FORM METHOD=\"GET\"")));
        assertNull(Translations.parseFormPost(FORM_POST_HTML.replace("INPUT TYPE=\"HIDDEN\"", "INPUT TYPE=\"TEXT\"")));
    }

    @ParameterizedTest
    @ValueSource(strings = { "https://", "http://", "https:/app", "https:app", "https//app", "ftp://app", "wss://app", "xhttps://app", "//app", "app/cb" })
    void aTargetThatIsNotAnHttpUrlWithAHostIsNotTranslated(String target) {
        assertNull(Translations.parseFormPost(FORM_POST_HTML.replace("https://app.example.com/callback?x=1&amp;y=2", target)), target);
    }

    @ParameterizedTest
    @ValueSource(strings = { "https://a", "http://a", "HTTPS://a", "Http://a", "https://a:8443/cb" })
    void anHttpOrHttpsTargetWithAHostIsTranslatedWhateverTheCase(String target) {
        Map<String, Object> formPost = Translations.parseFormPost(
            FORM_POST_HTML.replace("https://app.example.com/callback?x=1&amp;y=2", target));
        assertEquals(target, formPost.get("url"));
    }

    @Test void aRedirectUriThatUriRejectsStillTranslates() {
        // new URL() accepts a pipe or braces in the query; java.net.URI does not.
        String html = FORM_POST_HTML.replace("callback?x=1&amp;y=2", "callback?x=a|b&amp;y={1}");
        assertEquals("https://app.example.com/callback?x=a|b&y={1}", Translations.parseFormPost(html).get("url"));
    }

    @Test void originComparisonNormalisesDefaultPortsAndCase() {
        URI https = URI.create("https://Login.Example.com/");
        assertFalse(Translations.isOutOfScope("https://login.example.com:443/realms/r/x", https, "r"));
        assertFalse(Translations.isOutOfScope("HTTPS://LOGIN.EXAMPLE.COM/realms/r/x", https, "r"));
        assertTrue(Translations.isOutOfScope("http://login.example.com/realms/r/x", https, "r"));
        assertTrue(Translations.isOutOfScope("https://login.example.com:8443/realms/r/x", https, "r"));
        assertEquals(Translations.originOf(URI.create("http://h/")), Translations.originOf(URI.create("http://h:80/")));
    }

    @Test void resumePathKeepsOnlyPathAndQueryOfAFrontendRealmsUrl() {
        String resume = "http://localhost:3000/realms/test/login-actions/authenticate?session_code=x&tab_id=t";
        assertEquals("/realms/test/login-actions/authenticate?session_code=x&tab_id=t", Translations.resumePath(resume, FRONTEND));
        assertEquals("/realms/r/x", Translations.resumePath("http://LOCALHOST:3000/realms/r/x", FRONTEND));
        assertEquals("/realms/r/x", Translations.resumePath("http://localhost:3000/realms/./r/x", FRONTEND));
        assertEquals("/realms/r/x", Translations.resumePath("https://login.example.com:443/realms/r/x", URI.create("https://login.example.com/")));
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {
        "https://evil.example.com/realms/test/login-actions/authenticate",
        "http://localhost:3000/admin/master/console",
        "http://localhost:3000/../etc",
        "http://localhost:3000//evil.example.com/realms/test",
        "http://localhost:3000/realms/../admin",
        "/realms/test/login-actions/authenticate",
        "not-a-url",
        "",
    })
    void rejectsUnsafeResume(String resume) {
        assertNull(Translations.resumePath(resume, FRONTEND));
    }

    @Test void anOriginIsOnlyReadableForAnHttpUriWithAHost() {
        assertEquals("http://h:80", Translations.originOf(URI.create("HTTP://H/x")));
        assertEquals("https://h:8443", Translations.originOf(URI.create("https://h:8443")));
        assertNull(Translations.originOf(URI.create("ftp://h/")));
        assertNull(Translations.originOf(URI.create("/realms/r")));
        assertNull(Translations.originOf(URI.create("http://under_score/")));
        assertNull(Translations.originOf(null));
    }

    @Test void twoUnreadableOriginsAreNeverTheSameOrigin() {
        assertFalse(Translations.sameOrigin(URI.create("http://under_score/"), URI.create("http://other_score/")));
        assertFalse(Translations.sameOrigin(URI.create("/a"), URI.create("/a")));
        assertFalse(Translations.sameOrigin(null, null));
        assertTrue(Translations.sameOrigin(URI.create("https://h/a"), URI.create("HTTPS://H:443/b")));
    }

    @Test void parseOriginTakesOnlyAnHttpUrl() {
        assertEquals(URI.create("https://login.example.com"), Translations.parseOrigin(" https://login.example.com "));
        assertNull(Translations.parseOrigin("login.example.com"));
        assertNull(Translations.parseOrigin("ftp://login.example.com"));
        assertNull(Translations.parseOrigin("https://bad host"));
        assertNull(Translations.parseOrigin(null));
    }

    @Test void theBasePathAlwaysEndsInASlash() {
        assertEquals("/", Translations.basePathOf(URI.create("https://h")));
        assertEquals("/", Translations.basePathOf(URI.create("https://h/")));
        assertEquals("/auth/", Translations.basePathOf(URI.create("https://h/auth")));
    }

    @Test void handoffUrlIsThePathWithTheFlowEncoded() {
        assertEquals("/login?flow=%2Frealms%2Fr%2Fa%3Fx%3D1%26y%3D2", Translations.handoffUrl("/login", "/realms/r/a?x=1&y=2"));
        assertEquals("/?flow=%2Frealms%2Fr", Translations.handoffUrl("/", "/realms/r"));
        // A flow value cannot add a parameter or end the query early.
        assertEquals("/login?flow=%2Frealms%2Fr%26flow%3Dx%23y", Translations.handoffUrl("/login", "/realms/r&flow=x#y"));
    }

    /** The refusals of safePath, seen through resumePath. */
    @ParameterizedTest
    @ValueSource(strings = {
        "http://localhost:3000/realms/%2e%2e/admin",
        "http://localhost:3000/realms/%2E%2e/admin",
        "http://localhost:3000/realms/r%2Fx",
        "http://localhost:3000/realms/r%2fx",
        "http://localhost:3000/realms/r%5Cx",
        "http://localhost:3000/realms/r%5cx",
        "http://localhost:3000/realms/r%00x",
        "http://localhost:3000/realms/r;x=1/y",
        "http://localhost:3000/realms/r\\x",
        "http://localhost:3000/realms/r%00",
    })
    void resumePathRefusesEncodedDotsSlashesBackslashesNulAndMatrixParameters(String resume) {
        assertNull(Translations.resumePath(resume, FRONTEND), resume);
    }

    @Test
    void safePathResolvesDotSegmentsAndRefusesWhatItCannotTrust() {
        assertEquals("/realms/r", Translations.safePath(URI.create("http://h/realms/./x/../r")));
        assertEquals("", Translations.safePath(URI.create("mailto:a@b")));
        assertNull(Translations.safePath(URI.create("http://h/a%2Fb")));
        assertNull(Translations.safePath(URI.create("http://h/a;b")));
        assertNull(Translations.safePath(URI.create("http://h/a%00b")));
    }

    @Test
    void resumePathHonoursTheFrontendsBasePath() {
        URI withBase = URI.create("http://h/auth/");
        assertEquals("/auth/realms/r", Translations.resumePath("http://h/auth/realms/r", withBase));
        assertNull(Translations.resumePath("http://h/realms/r", withBase));
        assertNull(Translations.resumePath("http://h/auth/admin/x", withBase));
        assertNull(Translations.resumePath("http://h/authx/realms/r", withBase));
    }

    @Test
    void resumePathWithoutAKnownFrontendIsNullNotAnError() {
        assertNull(Translations.resumePath("http://localhost:3000/realms/r", null));
    }

    @Test
    void aRelativeRedirectIntoTheRealmsTreeIsInScope() {
        assertFalse(Translations.isOutOfScope("/realms/r/x", FRONTEND, "r"));
        assertFalse(Translations.isOutOfScope("/realms/r/login-actions/authenticate?x=1", FRONTEND, "r"));
        assertFalse(Translations.isOutOfScope("http://localhost:3000/realms/r/x", FRONTEND, "r"));
        assertFalse(Translations.isOutOfScope("/auth/realms/r/x", URI.create("http://localhost:3000/auth/"), "r"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "/admin/master/console",
        "/resources/abc/x.js",
        "/robots.txt",
        "/realms/../admin",
        "/realms/%2e%2e/admin",
        "/realms/r%2F..%2Fadmin",
        "/realms/r;x/y",
        "//evil.example.com/realms/r/x",
        "https://evil.example.com/realms/r/x",
        "javascript:alert(1)",
        "mailto:a@b",
        "http://[bad",
        "http://localhost:3000/../admin",
        "/realm",
        "///realms/r/x",
        "////realms/r/x",
        "//realms/r/x",
        "http:///realms/r/x",
    })
    void everythingElseIsTerminal(String location) {
        assertTrue(Translations.isOutOfScope(location, FRONTEND, "r"), location);
    }

    @Test
    void aBasePathMovesWhatIsInScope() {
        URI withBase = URI.create("http://localhost:3000/auth/");
        assertTrue(Translations.isOutOfScope("/realms/r/x", withBase, "r"));
        assertTrue(Translations.isOutOfScope("/auth/admin/master/console", withBase, "r"));
        assertTrue(Translations.isOutOfScope("/auth/resources/x", withBase, "r"));
    }

    @Test
    void aRedirectToAnotherRealmOnTheSameOriginIsTerminal() {
        assertTrue(Translations.isOutOfScope("/realms/upstream/protocol/openid-connect/auth?client_id=x", FRONTEND, "app"));
        assertTrue(Translations.isOutOfScope("http://localhost:3000/realms/upstream/x", FRONTEND, "app"));
        assertFalse(Translations.isOutOfScope("/realms/app/protocol/openid-connect/auth", FRONTEND, "app"));
        assertFalse(Translations.isOutOfScope("/realms/app", FRONTEND, "app"));
    }

    @Test
    void aRedirectToAnotherOriginIsTerminal() {
        assertTrue(Translations.isOutOfScope("https://idp.example.com/realms/app/x", FRONTEND, "app"));
        assertTrue(Translations.isOutOfScope("http://localhost:3001/realms/app/x", FRONTEND, "app"));
    }

    @Test
    void aRealmNameThatPrefixesAnotherIsNotTheSameRealm() {
        assertTrue(Translations.isOutOfScope("/realms/app2/x", FRONTEND, "app"));
        assertTrue(Translations.isOutOfScope("/realms/app/x", FRONTEND, "app2"));
        assertTrue(Translations.isOutOfScope("/realms/appx", FRONTEND, "app"));
        assertFalse(Translations.isOutOfScope("/realms/app2/x", FRONTEND, "app2"));
    }

    @Test
    void aRealmSegmentIsComparedDecoded() {
        assertFalse(Translations.isOutOfScope("/realms/my%20realm/x", FRONTEND, "my realm"));
        assertFalse(Translations.isOutOfScope("/realms/%61pp/x", FRONTEND, "app"));
        assertTrue(Translations.isOutOfScope("/realms/my%20realm/x", FRONTEND, "my%20realm"));
        assertTrue(Translations.isOutOfScope("/realms/a%2Fpp/x", FRONTEND, "a/pp"));
        assertTrue(Translations.isOutOfScope("/realms/up%73tream/x", FRONTEND, "app"));
        assertTrue(Translations.isOutOfScope("/realms/a+b/x", FRONTEND, "a b"));
    }

    @Test
    void theRealmIsJudgedBeneathTheBasePath() {
        URI withBase = URI.create("http://localhost:3000/auth/");
        assertFalse(Translations.isOutOfScope("/auth/realms/app/x", withBase, "app"));
        assertTrue(Translations.isOutOfScope("/auth/realms/other/x", withBase, "app"));
        assertTrue(Translations.isOutOfScope("/realms/app/x", withBase, "app"));
    }

    @Test
    void aRealmNameIsComparedWithItsCase() {
        assertTrue(Translations.isOutOfScope("/realms/App/x", FRONTEND, "app"));
        assertFalse(Translations.isOutOfScope("/realms/App/x", FRONTEND, "App"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"/realms/a;b/x", "/realms/a%5Cb/x", "/realms/a%5cb/x", "/realms/a%00b/x"})
    void aRealmSegmentThatCannotBeTrustedIsTerminalWhateverTheRealm(String location) {
        assertTrue(Translations.isOutOfScope(location, FRONTEND, "a;b"), location);
        assertTrue(Translations.isOutOfScope(location, FRONTEND, "a\\b"), location);
        assertTrue(Translations.isOutOfScope(location, FRONTEND, "a"), location);
    }

    @Test
    void aBareRealmsPathIsTerminalForARealm() {
        assertTrue(Translations.isOutOfScope("/realms/", FRONTEND, "r"));
        assertTrue(Translations.isOutOfScope("/realms//x", FRONTEND, "r"));
    }

    @Test
    void aMalformedEscapeIsTerminal() {
        assertTrue(Translations.isOutOfScope("/realms/a%zz/x", FRONTEND, "a"));
        assertTrue(Translations.isOutOfScope("/realms/a%zz/x", FRONTEND, null));
    }

    @Test
    void aPlusInARealmSegmentIsAPlus() {
        assertFalse(Translations.isOutOfScope("/realms/a+b/x", FRONTEND, "a+b"));
        assertTrue(Translations.isOutOfScope("/realms/a+b/x", FRONTEND, "a b"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "https://evil.example.com/cb?code=1", "//evil.example.com/realms/r/x", "/admin/master/console",
        "http://localhost:3001/realms/r/x", "/realms/../admin", "/realms/r%2F..%2Fadmin", "/realm",
    })
    void withoutARealmEverythingTheOldRuleRewroteIsStillRewritten(String location) {
        assertTrue(Translations.isOutOfScope(location, FRONTEND, null), location);
    }

    @Test
    void withoutARealmAnyRealmsPathIsFollowed() {
        assertFalse(Translations.isOutOfScope("/realms/other/x", FRONTEND, null));
        assertFalse(Translations.isOutOfScope("/auth/realms/other/x", URI.create("http://localhost:3000/auth/"), null));
    }

    @Test
    void underRealmsJudgesAPathBeneathTheBasePath() {
        assertTrue(Translations.underRealms(URI.create("http://h/auth/realms/r/x"), "/auth/"));
        assertFalse(Translations.underRealms(URI.create("http://h/realms/r/x"), "/auth/"));
        assertFalse(Translations.underRealms(URI.create("http://h/realms/%2e%2e/x"), "/"));
    }

    @Test
    void withoutAKnownFrontendARedirectIsLeftAlone() {
        assertFalse(Translations.isOutOfScope("https://evil.example.com/x", null, "r"));
        assertFalse(Translations.isOutOfScope("/admin", null, "r"));
    }

    @Test
    void aRedirectWithoutALocationIsLeftAlone() {
        assertFalse(Translations.isOutOfScope(null, URI.create("https://login.example.com/"), "r"));
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = { "", "login", "//evil.example.com", "///x", "/login?x=1", "/login#a", "/a\\b", "https://evil.example.com/login", "?x",
        "/\t/evil.example.com", "/\n/evil.example.com", "/ /x", "/l\u00f6gin", "/x\u007f", "/%2Fevil.example.com", "/%5cx", "/%2e%2e/x" })
    void handoffUrlRefusesAnythingButASingleSlashPath(String path) {
        assertThrows(IllegalArgumentException.class, () -> Translations.handoffUrl(path, "/realms/r"));
    }
}
