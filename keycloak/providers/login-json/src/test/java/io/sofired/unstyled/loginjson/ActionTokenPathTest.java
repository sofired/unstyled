package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ActionTokenPathTest {
    @Test
    void theEndpointIsMatched() {
        assertTrue(ActionTokenPath.matches("/realms/test-realm/login-actions/action-token", "/"));
        assertTrue(ActionTokenPath.matches("/realms/r/login-actions/action-token", null));
    }

    /**
     * The plain spelling and one trailing slash are what Keycloak routes (26.6.4, 26.7.5 and 26.8.2); the rest
     * get a 400 or 404 before the filter. They are matched anyway, as defence in depth, and this is the
     * only place that is exercised.
     */
    @ParameterizedTest
    @ValueSource(strings = {
        "/realms/r/login-actions/action%2Dtoken",
        "/realms/r/login-actions/%61ction-token",
        "/realms/r/login-actions/action-token/",
        "/realms/r/login-actions/action-token;a=b",
        "/realms/r/login-actions/action-token/;a=b",
        "/realms/r;x=1/login-actions/action-token",
        "/realms/r/login-actions;x/action-token",
        "/%72ealms/r/login-actions/action-token",
        "/realms/r/login-actions/action-token;",
    })
    void spellingsOfTheEndpointMatch(String spelling) {
        assertTrue(ActionTokenPath.matches(spelling, "/"), spelling);
    }

    /** A decoded slash, backslash or dot segment is ambiguous: left to Keycloak, which rejects it. */
    @ParameterizedTest
    @ValueSource(strings = {
        "/realms/r/login-actions/action-token%2Fx",
        "/realms/r%2Flogin-actions/action-token",
        "/realms/r/login-actions/action-token%5Cx",
        "/realms/r/login-actions/%2e%2e/action-token",
        "/realms/r/login-actions/%2E/action-token",
        "/realms/r/login-actions/../login-actions/action-token",
        "/realms/r/login-actions/./action-token",
        "/realms/r/login-actions/action-token%00",
        "/realms/%00/login-actions/action-token",
        "/realms/%00r/login-actions/action-token",
        "/realms/r/login-actions/action-token/%zz",
        "/realms/r/login-actions/action-token\\",
        "/realms/r/login-actions/action-token%3Bx",
        "/realms/r/login-actions/action-token%3b",
    })
    void ambiguousSpellingsAreNotMatched(String spelling) {
        assertFalse(ActionTokenPath.matches(spelling, "/"), spelling);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "/realms/r/login-actions/authenticate",
        "/realms/r/login-actions/action-token/extra",
        "/realms/r/login-actions/action-token//",
        "/realms/r/login-actions/action-tokens",
        "/realms//login-actions/action-token",
        "/realms/r//login-actions/action-token",
        "/realms/r/login-actions//action-token",
        "//realms/r/login-actions/action-token",
        "/realms/r/protocol/openid-connect/auth",
        "/other/realms/r/login-actions/action-token",
        "/realms/r/x/login-actions/action-token",
        "realms/r/login-actions/action-token",
        "",
        "/",
    })
    void otherPathsAreNotMatched(String path) {
        assertFalse(ActionTokenPath.matches(path, "/"), path);
    }

    @Test
    void theEndpointIsMatchedUnderAnHttpRelativePathOnly() {
        assertTrue(ActionTokenPath.matches("/auth/realms/r/login-actions/action-token", "/auth/"));
        assertTrue(ActionTokenPath.matches("/auth/realms/r/login-actions/action-token/", "/auth"));
        assertTrue(ActionTokenPath.matches("/%61uth/realms/r/login-actions/action-token", "/auth/"));
        assertFalse(ActionTokenPath.matches("/realms/r/login-actions/action-token", "/auth/"));
        assertFalse(ActionTokenPath.matches("/authx/realms/r/login-actions/action-token", "/auth/"));
    }

    @Test
    void nullAndRelativePathsAreNotMatched() {
        assertFalse(ActionTokenPath.matches(null, "/"));
        assertFalse(ActionTokenPath.matches("realms/r/login-actions/action-token", "/"));
    }
}
