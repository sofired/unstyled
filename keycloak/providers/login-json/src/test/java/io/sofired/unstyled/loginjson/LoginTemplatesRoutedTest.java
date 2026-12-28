package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.JarURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.jar.JarEntry;
import org.junit.jupiter.api.Test;
import org.keycloak.common.Version;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.freemarker.Templates;

/**
 * Every {@code *.ftl} in Keycloak's base login theme, for the Keycloak this
 * module builds against, is one of three things: the template of a
 * {@link LoginFormsPages} constant (decided by {@link LoginFormsPagesCoverageTest}),
 * a template the router hands to the SPA ({@link JsonPageRouter#isSpaRenderableTemplate}),
 * or a template named below with the reason it is not routed. A template that
 * is none of these is one Keycloak renders by name that the provider would
 * report as {@code custom-form} by accident. A template that has a page alias
 * but is not SPA-renderable, or the reverse, is reported too, because
 * {@link JsonLoginFormsProvider#createForm} names the page by the alias and
 * the router decides the hand-off. See docs/keycloak-upgrade-checklist.md.
 */
final class LoginTemplatesRoutedTest {
    private static final String LOGIN_THEME = "theme/base/login/";

    /**
     * A list entry: why it is listed, the first Keycloak release whose theme has it
     * ("" for every release) and the first one whose theme no longer does ("" for none).
     */
    record Entry(String reason, String since, String until) {
        Entry(String reason) {
            this(reason, "", "");
        }

        boolean expectedIn(String keycloakVersion) {
            return (since.isEmpty() || compareVersions(keycloakVersion, since) >= 0)
                && (until.isEmpty() || compareVersions(keycloakVersion, until) < 0);
        }
    }

    /** Templates left to {@code custom-form} on purpose, each with its reason. */
    static final Map<String, Entry> LEFT_TO_CUSTOM_FORM = Map.of(
        "login-passkeys-conditional-authenticate.ftl", new Entry("Rendered by name by the deprecated conditional-UI passkey authenticator, off by default. "
            + "The contract lists it as unsupported, and it follows the page fallback "
            + "(docs/contracts/json-login-v1.md, \"Unsupported: the separate conditional-UI passkey authenticator\").")
    );

    /** Theme files that are never rendered as a page: imported macros, fragments and banners. */
    static final Map<String, Entry> NOT_PAGES = Map.ofEntries(
        Map.entry("template.ftl", new Entry("the layout every page imports")),
        Map.entry("theme-resources.ftl", new Entry("a macro file that template.ftl imports", "26.7.0", "26.8.3")),
        Map.entry("footer.ftl", new Entry("a fragment that template.ftl imports")),
        Map.entry("passkeys.ftl", new Entry("a macro file that the login pages import")),
        Map.entry("password-commons.ftl", new Entry("a macro file that the credential and update pages import")),
        Map.entry("register-commons.ftl", new Entry("a macro file that register.ftl imports")),
        Map.entry("user-profile-commons.ftl", new Entry("a macro file that profile pages import")),
        Map.entry("cli_splash.ftl", new Entry("an ASCII-art banner, not a page"))
    );

    /** What the check needs from the provider and the theme, so it can be pointed at doubles. */
    record Routing(Set<String> themeTemplates, Set<String> pageTemplates, Function<String, String> templateAlias,
                   Predicate<String> spaRenderable, String keycloakVersion) {
    }

    /** Compares major, minor and patch, 0 when left out; a qualifier such as {@code -SNAPSHOT} is ignored. */
    private static int compareVersions(String left, String right) {
        return Arrays.compare(parseVersion(left), parseVersion(right));
    }

    private static int[] parseVersion(String version) {
        return Arrays.copyOf(Arrays.stream(version.split("-", 2)[0].split("\\.")).limit(3).mapToInt(Integer::parseInt).toArray(), 3);
    }

    static List<String> problems(Routing routing) {
        List<String> problems = new ArrayList<>();
        for (String template : routing.themeTemplates()) {
            boolean page = routing.pageTemplates().contains(template);
            boolean spa = routing.spaRenderable().test(template);
            boolean aliased = !"custom-form".equals(routing.templateAlias().apply(template));
            boolean listed = LEFT_TO_CUSTOM_FORM.containsKey(template) || NOT_PAGES.containsKey(template);
            boolean routed = page || spa;
            if (!routed && !listed && !aliased) {
                problems.add(template + ": not routed and not on the custom-form or not-a-page list");
            } else if (routed && listed) {
                problems.add(template + ": routed, but still on the custom-form or not-a-page list");
            } else if ((!page || aliased || spa) && aliased != spa) {
                problems.add(template + ": " + (aliased
                    ? "has a page alias but is not SPA-renderable"
                    : "is SPA-renderable but has no page alias"));
            } else if (listed && aliased) {
                problems.add(template + ": has a page alias but is on the custom-form or not-a-page list");
            }
        }
        Map<String, Entry> all = new java.util.TreeMap<>(LEFT_TO_CUSTOM_FORM);
        all.putAll(NOT_PAGES);
        all.forEach((template, entry) -> {
            if (!routing.themeTemplates().contains(template) && entry.expectedIn(routing.keycloakVersion())) {
                problems.add(template + ": listed, but not in the base login theme");
            }
        });
        return problems;
    }

    private static Set<String> baseLoginTemplates() throws IOException {
        URL marker = LoginTemplatesRoutedTest.class.getClassLoader().getResource(LOGIN_THEME + "template.ftl");
        assertNotNull(marker, "keycloak-themes is not on the test classpath");
        assertEquals("jar", marker.getProtocol(), "the base login theme is expected in the keycloak-themes JAR, found " + marker);
        Set<String> templates = new TreeSet<>();
        JarURLConnection connection = (JarURLConnection) marker.openConnection();
        connection.setUseCaches(false);
        try (var jar = connection.getJarFile()) {
            jar.stream().map(JarEntry::getName)
                .filter(name -> name.startsWith(LOGIN_THEME) && name.endsWith(".ftl"))
                .map(name -> name.substring(LOGIN_THEME.length()))
                .filter(name -> name.indexOf('/') < 0)
                .forEach(templates::add);
        }
        assertTrue(templates.contains("login.ftl") && templates.size() >= 40, "base login theme listing looks truncated: " + templates);
        return templates;
    }

    private static Set<String> pageTemplates() {
        Set<String> templates = new TreeSet<>();
        for (LoginFormsPages page : LoginFormsPages.values()) {
            templates.add(Templates.getTemplate(page));
        }
        return templates;
    }

    @Test
    void everyBaseLoginTemplateIsRoutedOrListed() throws IOException {
        List<String> problems = problems(new Routing(baseLoginTemplates(), pageTemplates(),
            JsonPageAliases::templateAlias, JsonPageRouter::isSpaRenderableTemplate, Version.VERSION));
        assertTrue(problems.isEmpty(),
            "Base login templates of Keycloak " + Version.VERSION
                + " the provider has not decided on (see docs/keycloak-upgrade-checklist.md): " + problems);
    }

    private static Routing routing(Set<String> theme, Set<String> pages, Function<String, String> alias,
                                   Predicate<String> spa, String version) {
        return new Routing(theme, pages, alias, spa, version);
    }

    /** The doubles' themes are tiny, so the stale-entry reports for the real lists are left out. */
    private static List<String> withoutStale(List<String> problems) {
        return problems.stream().filter(problem -> !problem.endsWith("listed, but not in the base login theme")).toList();
    }

    @Test
    void anUnroutedTemplateIsReported() {
        List<String> problems = problems(routing(
            Set.of("login.ftl", "brand-new.ftl", "login-passkeys-conditional-authenticate.ftl", "template.ftl"),
            Set.of("login.ftl"), template -> "custom-form", template -> false, "26.8.4"));
        assertEquals(List.of("brand-new.ftl: not routed and not on the custom-form or not-a-page list"), withoutStale(problems));
    }

    @Test
    void aListedTemplateThatIsRoutedIsReported() {
        List<String> problems = problems(routing(
            Set.of("login-passkeys-conditional-authenticate.ftl"), Set.of(), template -> "login-passkeys-conditional-authenticate", template -> true, "26.8.4"));
        assertTrue(problems.contains("login-passkeys-conditional-authenticate.ftl: routed, but still on the custom-form or not-a-page list"), problems.toString());
    }

    @Test
    void anAliasedTemplateThatIsNotSpaRenderableIsReported() {
        List<String> problems = problems(routing(
            Set.of("terms.ftl"), Set.of(), template -> "terms", template -> false, "26.8.4"));
        assertTrue(problems.contains("terms.ftl: has a page alias but is not SPA-renderable"), problems.toString());
    }

    @Test
    void aPageTemplateWithAnAliasButNoSpaStatusIsReported() {
        List<String> problems = problems(routing(
            Set.of("info.ftl"), Set.of("info.ftl"), template -> "info", template -> false, "26.8.4"));
        assertTrue(problems.contains("info.ftl: has a page alias but is not SPA-renderable"), problems.toString());
    }

    @Test
    void aSpaRenderableTemplateWithoutAnAliasIsReported() {
        List<String> problems = problems(routing(
            Set.of("terms.ftl"), Set.of(), template -> "custom-form", template -> true, "26.8.4"));
        assertTrue(problems.contains("terms.ftl: is SPA-renderable but has no page alias"), problems.toString());
    }

    @Test
    void aListedTemplateMissingFromTheThemeIsReportedOnlyForReleasesThatShouldHaveIt() {
        String stale = "theme-resources.ftl: listed, but not in the base login theme";
        for (String version : List.of("26.7", "26.7.0", "26.7.5", "26.8.0", "26.8.2")) {
            assertTrue(problemsWithoutThemeResources(version).contains(stale), version);
        }
        for (String version : List.of("26.6.4", "26.8.3", "26.8.4", "26.8.10", "26.10.0", "999.0.0-SNAPSHOT")) {
            assertFalse(problemsWithoutThemeResources(version).contains(stale), version);
        }
    }

    private static List<String> problemsWithoutThemeResources(String version) {
        return problems(routing(Set.of("login-passkeys-conditional-authenticate.ftl"), Set.of(),
            template -> "custom-form", template -> false, version));
    }
}
