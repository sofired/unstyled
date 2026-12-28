package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Predicate;
import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.LoginFormsPages;

/**
 * Guards against a Keycloak upgrade adding a {@link LoginFormsPages} constant
 * the provider has not dealt with. The provider is compiled against one
 * Keycloak but runs on another, and an exhaustive switch only guards at
 * compile time of the version it was built with. Each constant must have an
 * alias, an explicit SPA-or-browser decision, and a place in the schema's
 * {@code page} enum.
 *
 * <p>The check runs over any set of constants, so the real enum is tested for
 * the build version and a test double proves each failure mode is caught.
 */
final class LoginFormsPagesCoverageTest {
    private static final String SCHEMA = "json-login-v1.schema.json";

    /** What the check needs from the provider, so it can be pointed at a double. */
    record Decisions<E extends Enum<E>>(
        Function<E, String> alias,
        Predicate<E> spaRenderable,
        Predicate<E> browserHandled,
        Set<String> schemaPageEnum
    ) {
    }

    static <E extends Enum<E>> List<String> problems(Iterable<E> constants, Decisions<E> decisions) {
        List<String> problems = new ArrayList<>();
        for (E constant : constants) {
            String alias = null;
            try {
                alias = decisions.alias().apply(constant);
            } catch (RuntimeException | IncompatibleClassChangeError e) {
                // An exhaustive switch compiled before the constant existed
                // throws at run time instead of failing the build.
                problems.add(constant + ": no page alias (" + e.getClass().getSimpleName() + ")");
            }
            if (alias != null && !decisions.schemaPageEnum().contains(alias)) {
                problems.add(constant + ": alias '" + alias + "' is not in the schema's page enum");
            }
            boolean spa = decisions.spaRenderable().test(constant);
            boolean browser = decisions.browserHandled().test(constant);
            if (!spa && !browser) {
                problems.add(constant + ": no SPA-or-browser decision");
            } else if (spa && browser) {
                problems.add(constant + ": marked both SPA-renderable and browser-handled");
            }
        }
        return problems;
    }

    private static Set<String> schemaPageEnum() throws IOException {
        Set<String> pageEnum = new TreeSet<>();
        try (InputStream in = LoginFormsPagesCoverageTest.class.getClassLoader().getResourceAsStream(SCHEMA)) {
            assertNotNull(in, SCHEMA + " is not on the test classpath");
            new ObjectMapper().readTree(in)
                .path("properties").path("page").path("enum")
                .forEach(value -> pageEnum.add(value.asText()));
        }
        assertTrue(!pageEnum.isEmpty(), "page enum not found in " + SCHEMA);
        return pageEnum;
    }

    private static Decisions<LoginFormsPages> providerDecisions() throws IOException {
        return new Decisions<>(
            JsonPageAliases::pageAlias,
            JsonPageRouter::isSpaRenderable,
            JsonPageRouter::isBrowserHandled,
            schemaPageEnum()
        );
    }

    @Test
    void everyKeycloakLoginFormsPageIsFullyDecided() throws IOException {
        List<String> problems = problems(List.of(LoginFormsPages.values()), providerDecisions());
        assertTrue(problems.isEmpty(),
            "LoginFormsPages constants the provider has not fully handled (see docs/keycloak-upgrade-checklist.md): " + problems);
    }

    /** The doubles' own schema enum, so these cases do not move when the real schema does. */
    private static final Set<String> DOUBLE_SCHEMA_PAGES = Set.of("login", "x509-confirm");

    /** A constant a newer Keycloak might add, which the provider knows nothing about. */
    enum DoubleWithNewConstant {
        LOGIN, X509_CONFIRM, BRAND_NEW_PAGE
    }

    /** Provider behaviour for the double: real answers for known names, as the switch would be for a known constant. */
    private static Decisions<DoubleWithNewConstant> doubleDecisions(Function<DoubleWithNewConstant, String> alias,
                                                                      Set<DoubleWithNewConstant> spa,
                                                                      Set<DoubleWithNewConstant> browser,
                                                                      Set<String> pageEnum) {
        return new Decisions<>(alias, spa::contains, browser::contains, pageEnum);
    }

    private static String knownAlias(DoubleWithNewConstant constant) {
        return switch (constant) {
            case LOGIN -> "login";
            case X509_CONFIRM -> "x509-confirm";
            default -> throw new IncompatibleClassChangeError("unhandled " + constant);
        };
    }

    @Test
    void aConstantAddedToATestDoubleIsReportedForItsMissingAliasAndDecision() throws IOException {
        List<String> problems = problems(List.of(DoubleWithNewConstant.values()), doubleDecisions(
            LoginFormsPagesCoverageTest::knownAlias,
            Set.of(DoubleWithNewConstant.LOGIN),
            Set.of(DoubleWithNewConstant.X509_CONFIRM),
            DOUBLE_SCHEMA_PAGES));
        assertEquals(List.of(
            "BRAND_NEW_PAGE: no page alias (IncompatibleClassChangeError)",
            "BRAND_NEW_PAGE: no SPA-or-browser decision"
        ), problems);
    }

    @Test
    void anAliasMissingFromTheSchemaEnumIsReported() throws IOException {
        List<String> problems = problems(List.of(DoubleWithNewConstant.BRAND_NEW_PAGE), doubleDecisions(
            constant -> "brand-new",
            Set.of(DoubleWithNewConstant.BRAND_NEW_PAGE),
            Set.of(),
            DOUBLE_SCHEMA_PAGES));
        assertEquals(List.of("BRAND_NEW_PAGE: alias 'brand-new' is not in the schema's page enum"), problems);
    }

    @Test
    void aConstantInBothSetsIsReported() throws IOException {
        List<String> problems = problems(List.of(DoubleWithNewConstant.LOGIN), doubleDecisions(
            LoginFormsPagesCoverageTest::knownAlias,
            Set.of(DoubleWithNewConstant.LOGIN),
            Set.of(DoubleWithNewConstant.LOGIN),
            DOUBLE_SCHEMA_PAGES));
        assertEquals(List.of("LOGIN: marked both SPA-renderable and browser-handled"), problems);
    }

    @Test
    void aFullyDecidedDoubleHasNoProblems() throws IOException {
        List<String> problems = problems(List.of(DoubleWithNewConstant.LOGIN, DoubleWithNewConstant.X509_CONFIRM),
            doubleDecisions(LoginFormsPagesCoverageTest::knownAlias,
                Set.of(DoubleWithNewConstant.LOGIN), Set.of(DoubleWithNewConstant.X509_CONFIRM), DOUBLE_SCHEMA_PAGES));
        assertTrue(problems.isEmpty(), problems.toString());
    }
}
