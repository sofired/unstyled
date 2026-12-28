package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.sofired.unstyled.loginjson.LoginUiUrl.Problem;
import java.net.URI;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class LoginUiUrlTest {
    private static final URI FRONTEND = URI.create("https://login.example.com/");
    private static final URI FRONTEND_WITH_BASE = URI.create("https://login.example.com/auth/");

    private static String path(String value, URI frontend) {
        LoginUiUrl.Result result = LoginUiUrl.validate(value, frontend);
        assertTrue(result.valid(), value + " refused: " + result.problem());
        assertNull(result.problem());
        return result.path();
    }

    private static Problem refused(String value, URI frontend) {
        LoginUiUrl.Result result = LoginUiUrl.validate(value, frontend);
        assertNull(result.path(), value + " was accepted");
        return result.problem();
    }

    @Test
    void aPathIsAccepted() {
        assertEquals("/login", path("/login", FRONTEND));
        assertEquals("/login", path("  /login  ", FRONTEND));
        assertEquals("/", path("/", FRONTEND));
        assertEquals("/app/sign-in/", path("/app/sign-in/", FRONTEND));
        assertEquals("/login", path("/login", null));
    }

    @Test
    void anAbsoluteUrlOnTheFrontendOriginBecomesItsPath() {
        assertEquals("/login", path("https://login.example.com/login", FRONTEND));
        assertEquals("/login", path("https://login.example.com:443/login", FRONTEND));
        assertEquals("/login", path("HTTPS://LOGIN.Example.COM/login", FRONTEND));
        assertEquals("/", path("https://login.example.com", FRONTEND));
        assertEquals("/login", path("http://localhost:80/login", URI.create("http://localhost/")));
        assertEquals("/login", path("http://localhost/login", URI.create("http://LOCALHOST:80/realms")));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "https://other.example.com/login|OTHER_ORIGIN",
        "http://login.example.com/login|OTHER_ORIGIN",
        "https://login.example.com:8443/login|OTHER_ORIGIN",
        "https://login.example.com.evil.net/login|OTHER_ORIGIN",
        "https://login.example.com@evil.net/login|USER_INFO",
        "https://user@login.example.com/login|USER_INFO",
        "https://user:pw@login.example.com/login|USER_INFO",
        "//evil.net/login|NOT_A_PATH",
        "//login.example.com/login|NOT_A_PATH",
        "login|NOT_A_PATH",
        "ftp://login.example.com/login|NOT_HTTP",
        "javascript:alert(1)|NOT_HTTP",
        "https:/login|NOT_A_URL",
        "https:login|NOT_A_URL",
        "https:///login|NOT_A_URL",
        "https://bad_host/login|NOT_A_URL",
        "https://login.example.com/lo gin|CONTROL",
        "/login%zz|NOT_A_URL",
        "/lögin|CONTROL",
        "/login#top|FRAGMENT",
        "https://login.example.com/login#top|FRAGMENT",
        "/login?x=1|QUERY",
        "/login?|QUERY",
        "https://login.example.com/login?flow=/x|QUERY",
        "/a/../login|DOT_SEGMENT",
        "/a/./login|DOT_SEGMENT",
        "/..|DOT_SEGMENT",
        "/login/.|DOT_SEGMENT",
        "https://login.example.com/a/../login|DOT_SEGMENT",
        "/a\\login|BACKSLASH",
        "\\\\evil.net\\login|BACKSLASH",
        "/%2e%2e/login|ENCODED_DOT",
        "/%2E/login|ENCODED_DOT",
        "/.%2e/login|ENCODED_DOT",
        "/a%2Flogin|ENCODED_SLASH",
        "/a%2flogin|ENCODED_SLASH",
        "/a%5Clogin|ENCODED_SLASH",
        "/a%5clogin|ENCODED_SLASH",
        "/a%00login|NUL",
        "https://login.example.com:443//evil.com|EMPTY_SEGMENT",
        "https://login.example.com//evil.com/login|EMPTY_SEGMENT",
        "/a//b|EMPTY_SEGMENT",
        "https://login.example.com//|EMPTY_SEGMENT",
        "/a/b//|EMPTY_SEGMENT",
        "/realms;x=1/test|MATRIX_PARAMETER",
        "/admin;a=b/master|MATRIX_PARAMETER",
        "/resources;x/abc|MATRIX_PARAMETER",
        "/login;jsessionid=1|MATRIX_PARAMETER",
        "/login%3Bx|MATRIX_PARAMETER",
        "/login%3bx|MATRIX_PARAMETER",
        "/realms/test/login|RESERVED_PATH",
        "/realms|RESERVED_PATH",
        "/REALMS/test|RESERVED_PATH",
        "/%72ealms/test|RESERVED_PATH",
        "/admin/master/console|RESERVED_PATH",
        "/admin|RESERVED_PATH",
        "/resources/abc/login|RESERVED_PATH",
        "/.well-known/openid-configuration|RESERVED_PATH",
        "https://login.example.com/realms/test|RESERVED_PATH",
    })
    void everyRefusedFormHasItsOwnProblem(String value, Problem problem) {
        assertEquals(problem, refused(value, FRONTEND), value);
    }

    @Test
    void controlCharactersAndNulAreRefused() {
        assertEquals(Problem.NUL, refused("/a\0b", FRONTEND));
        assertEquals(Problem.CONTROL, refused("/a\tb", FRONTEND));
        assertEquals(Problem.CONTROL, refused("/a\nb", FRONTEND));
        assertEquals(Problem.CONTROL, refused("/a\u007fb", FRONTEND));
    }

    @Test
    void nothingIsNotAUrl() {
        assertEquals(Problem.NOT_A_URL, refused(null, FRONTEND));
        assertEquals(Problem.NOT_A_URL, refused("", FRONTEND));
        assertEquals(Problem.NOT_A_URL, refused("   ", FRONTEND));
    }

    @Test
    void theReservedTreesAreAlsoRefusedUnderKeycloaksBasePath() {
        assertEquals(Problem.RESERVED_PATH, refused("/auth/realms/test", FRONTEND_WITH_BASE));
        assertEquals(Problem.RESERVED_PATH, refused("/auth/admin/master/console", FRONTEND_WITH_BASE));
        assertEquals(Problem.RESERVED_PATH, refused("/AUTH/Resources/x", FRONTEND_WITH_BASE));
        assertEquals(Problem.RESERVED_PATH, refused("/auth/admin", FRONTEND_WITH_BASE));
        assertEquals(Problem.RESERVED_PATH, refused("https://login.example.com/auth/realms/x", FRONTEND_WITH_BASE));
        assertEquals("/auth/login", path("/auth/login", FRONTEND_WITH_BASE));
        assertEquals("/authors", path("/authors", FRONTEND_WITH_BASE));
        assertEquals("/login", path("/login", FRONTEND_WITH_BASE));
        // Only a tree's own name is reserved, not a longer one that starts with it.
        assertEquals("/realmsx", path("/realmsx", FRONTEND));
        assertEquals("/administrators", path("/administrators", FRONTEND));
    }

    @Test
    void anEmptySegmentIsRefusedWhateverTheBasePathIsAndOneTrailingSlashIsFine() {
        assertEquals(Problem.EMPTY_SEGMENT, refused("/auth//realms/x", FRONTEND_WITH_BASE));
        assertEquals(Problem.NOT_A_PATH, refused("//evil.com", FRONTEND_WITH_BASE));
        assertEquals(Problem.EMPTY_SEGMENT, refused("https://login.example.com:443//evil.com", URI.create("https://login.example.com/")));
        assertEquals("/login/", path("/login/", FRONTEND_WITH_BASE));
        assertEquals("/", path("https://login.example.com/", URI.create("https://login.example.com/")));
    }

    @Test
    void matrixParametersCannotHideAReservedTreeUnderABasePathEither() {
        assertEquals(Problem.MATRIX_PARAMETER, refused("/auth/realms;x=1/test", FRONTEND_WITH_BASE));
        assertEquals(Problem.MATRIX_PARAMETER, refused("/auth;x/admin/master", FRONTEND_WITH_BASE));
        assertEquals(Problem.MATRIX_PARAMETER, refused("/auth/resources;x/abc", FRONTEND_WITH_BASE));
        assertEquals(Problem.MATRIX_PARAMETER, refused("https://login.example.com/auth/admin;a=b/x", FRONTEND_WITH_BASE));
    }

    @Test
    void withoutAKnownBasePathAReservedNameIsRefusedAsAnySegment() {
        assertEquals("/login", path("/login", null));
        assertEquals(Problem.RESERVED_PATH, refused("/auth/realms/x", null));
        assertEquals(Problem.RESERVED_PATH, refused("/a/b/admin", null));
        assertEquals(Problem.RESERVED_PATH, refused("/x/.well-known/y", null));
        assertEquals(Problem.RESERVED_PATH, refused("/x/%52esources/y", null));
        assertEquals("/realmsx/administrators", path("/realmsx/administrators", null));
    }

    @Test
    void anAbsoluteUrlNeedsAKnownFrontendOrigin() {
        assertEquals(Problem.ORIGIN_UNKNOWN, refused("https://login.example.com/login", null));
        assertEquals(Problem.ORIGIN_UNKNOWN, refused("https://login.example.com/login", URI.create("/just-a-path")));
    }

    @Test
    void everyProblemHasText() {
        for (Problem problem : Problem.values()) {
            assertTrue(!problem.text().isBlank());
            assertTrue(problem.text().indexOf('?') < 0 && !problem.text().contains("flow=") && !problem.text().contains("key="));
        }
    }
}
