package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.keycloak.component.ComponentModel;
import org.keycloak.component.ComponentValidationException;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.RealmModel;
import org.keycloak.provider.ProviderConfigProperty;
import org.keycloak.provider.ProviderEventListener;
import org.keycloak.services.ui.extend.UiTabProvider;
import org.keycloak.storage.StoreSyncEvent;

final class PageFallbackTabProviderFactoryTest {
    private static final String ATTRIBUTE = "unstyled.pageFallback";

    private final Map<String, String> environment = new HashMap<>();
    private final Map<String, String> attributes = new HashMap<>();
    private final KeycloakSession session = mock(KeycloakSession.class);
    private final RealmModel realm = mock(RealmModel.class);
    private final List<ComponentModel> components = new java.util.ArrayList<>();
    private PageFallbackTabProviderFactory factory;

    /** The jobs the factory handed to its job runner, which {@link #setUp} runs on {@link #session}. */
    private final List<KeycloakSessionFactory> jobs = new java.util.ArrayList<>();

    @BeforeEach
    void setUp() {
        factory = new PageFallbackTabProviderFactory(environment::get, () -> true, (sessionFactory, job) -> {
            jobs.add(sessionFactory);
            job.accept(session);
        });
        Map<String, Object> sessionAttributes = new HashMap<>();
        when(session.getAttribute(anyString())).thenAnswer(invocation -> sessionAttributes.get((String) invocation.getArgument(0)));
        org.mockito.Mockito.doAnswer(invocation -> sessionAttributes.put(invocation.getArgument(0), invocation.getArgument(1)))
            .when(session).setAttribute(anyString(), any());
        when(session.removeAttribute(anyString())).thenAnswer(invocation -> sessionAttributes.remove((String) invocation.getArgument(0)));
        when(realm.getId()).thenReturn("realm-id");
        when(realm.getName()).thenReturn("test-realm");
        when(realm.getAttribute(ATTRIBUTE)).thenAnswer(invocation -> attributes.get(ATTRIBUTE));
        org.mockito.Mockito.doAnswer(invocation -> attributes.put(invocation.getArgument(0), invocation.getArgument(1)))
            .when(realm).setAttribute(anyString(), anyString());
        org.mockito.Mockito.doAnswer(invocation -> attributes.remove((String) invocation.getArgument(0)))
            .when(realm).removeAttribute(anyString());
        // The component store mirrors RealmAdapter's lifecycle: adding a component runs the factory's
        // validateConfiguration and then onCreate; updating one runs validateConfiguration, stores the new model in
        // place of the old (by id) and then runs onUpdate; removing one drops it. The stream hands out the stored
        // models themselves, as a cache can, so a test can see whether the factory changed one in place.
        when(realm.getComponentsStream("realm-id", UiTabProvider.class.getName())).thenAnswer(invocation -> List.copyOf(components).stream());
        when(realm.addComponentModel(any())).thenAnswer(invocation -> {
            ComponentModel model = invocation.getArgument(0);
            if (model.getId() == null) {
                model.setId(UUID.randomUUID().toString());
            }
            factory.validateConfiguration(session, realm, model);
            components.add(model);
            factory.onCreate(session, realm, model);
            return model;
        });
        org.mockito.Mockito.doAnswer(invocation -> {
            ComponentModel model = invocation.getArgument(0);
            int index = indexOf(model.getId());
            ComponentModel old = components.get(index);
            factory.validateConfiguration(session, realm, model);
            components.set(index, model);
            factory.onUpdate(session, realm, old, model);
            return null;
        }).when(realm).updateComponent(any());
        org.mockito.Mockito.doAnswer(invocation -> components.remove(indexOf(((ComponentModel) invocation.getArgument(0)).getId())))
            .when(realm).removeComponent(any());
    }

    private int indexOf(String id) {
        for (int i = 0; i < components.size(); i++) {
            if (components.get(i).getId().equals(id)) {
                return i;
            }
        }
        throw new IllegalArgumentException("No component " + id);
    }

    private ComponentModel tab(String value) {
        ComponentModel model = new ComponentModel();
        model.setId(UUID.randomUUID().toString());
        model.setProviderId(PageFallbackTabProviderFactory.ID);
        model.setProviderType(UiTabProvider.class.getName());
        if (value != null) {
            model.getConfig().putSingle("pageFallback", value);
        }
        return model;
    }

    @Test
    void isRegisteredOnlyWithTheDeclarativeUiFeature() {
        assertTrue(factory.isSupported(null));
        assertFalse(new PageFallbackTabProviderFactory(environment::get, () -> false).isSupported(null));
    }

    @Test
    void describesTheTabForTheRealmSettingsPage() {
        assertEquals("Unstyled", factory.getId());
        assertEquals("/:realm/realm-settings/:tab", factory.getPath());
        assertEquals(Map.of("tab", "unstyled"), factory.getParams());
        assertEquals(Map.of("path", "/:realm/realm-settings/:tab", "params", Map.of("tab", "unstyled")),
            factory.getTypeMetadata());
        List<ProviderConfigProperty> properties = factory.getConfigProperties();
        assertEquals(List.of("pageFallback", "status"), properties.stream().map(ProviderConfigProperty::getName).toList());
        assertEquals(List.of("unset", "none", "keycloak-html"), properties.get(0).getOptions());
        assertEquals("unset", properties.get(0).getDefaultValue());
        assertFalse(properties.get(0).isReadOnly());
        assertTrue(properties.get(1).isReadOnly());
    }

    @Test
    void savingTheTabWritesTheRealmAttribute() {
        ComponentModel model = tab("keycloak-html");
        factory.validateConfiguration(session, realm, model);
        factory.onCreate(session, realm, model);
        assertEquals("keycloak-html", attributes.get(ATTRIBUTE));
        assertEquals("In force: keycloak-html, from the realm setting.", model.getConfig().getFirst("status"));

        // The console does not enforce the status field's read-only flag: a typed value never survives a save.
        ComponentModel typed = tab("keycloak-html");
        typed.getConfig().putSingle("status", "In force: whatever I like");
        factory.validateConfiguration(session, realm, typed);
        assertEquals("In force: keycloak-html, from the realm setting.", typed.getConfig().getFirst("status"));

        ComponentModel update = tab("none");
        factory.validateConfiguration(session, realm, update);
        factory.onUpdate(session, realm, model, update);
        assertEquals("none", attributes.get(ATTRIBUTE));
    }

    @Test
    void unsetRemovesTheRealmAttribute() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        ComponentModel model = tab("unset");
        factory.validateConfiguration(session, realm, model);
        factory.onUpdate(session, realm, model, model);
        assertNull(attributes.get(ATTRIBUTE));
        assertEquals("In force: none (the default; nothing is set).", model.getConfig().getFirst("status"));
    }

    @Test
    void aBlankValueIsUnsetAndAnythingElseIsRejected() {
        ComponentModel blank = tab("  ");
        factory.validateConfiguration(session, realm, blank);
        assertEquals("unset", blank.getConfig().getFirst("pageFallback"));
        ComponentModel loud = tab(" Keycloak-HTML ");
        factory.validateConfiguration(session, realm, loud);
        assertEquals("keycloak-html", loud.getConfig().getFirst("pageFallback"));
        assertThrows(ComponentValidationException.class, () -> factory.validateConfiguration(session, realm, tab("yes please")));
    }

    @Test
    void theStatusSaysWhenAnEnvironmentVariableOverridesTheRealmSetting() {
        environment.put("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "none");
        ComponentModel model = tab("keycloak-html");
        factory.validateConfiguration(session, realm, model);
        String status = model.getConfig().getFirst("status");
        assertTrue(status.startsWith("In force: none. The environment variable UNSTYLED_PAGE_FALLBACK_TEST_REALM overrides the realm setting"), status);

        attributes.clear();
        assertEquals("In force: none, set by the environment variable UNSTYLED_PAGE_FALLBACK_TEST_REALM (no realm setting is stored).",
            PageFallbackTabProviderFactory.status(environment::get, "test-realm", null));
    }

    @Test
    void theServerWideVariableIsOnlyAFallbackBehindTheRealmSetting() {
        environment.put("UNSTYLED_PAGE_FALLBACK", "keycloak-html");
        assertEquals("In force: keycloak-html, from the server-wide environment variable UNSTYLED_PAGE_FALLBACK (no realm setting is stored).",
            PageFallbackTabProviderFactory.status(environment::get, "test-realm", null));
        assertEquals("In force: none, from the realm setting.",
            PageFallbackTabProviderFactory.status(environment::get, "test-realm", "none"));
    }

    @Test
    void anUnrecognisedAttributeIsReportedAndIgnored() {
        String status = PageFallbackTabProviderFactory.status(environment::get, "test-realm", "yes please");
        assertTrue(status.startsWith("In force: none (the default; no valid realm setting)."), status);
        assertFalse(status.contains("nothing is set"), status);
        assertTrue(status.contains("not recognised"), status);

        environment.put("UNSTYLED_PAGE_FALLBACK", "keycloak-html");
        status = PageFallbackTabProviderFactory.status(environment::get, "test-realm", "yes please");
        assertTrue(status.startsWith("In force: keycloak-html, from the server-wide environment variable UNSTYLED_PAGE_FALLBACK "
            + "(no valid realm setting)."), status);
        assertTrue(status.contains("not recognised"), status);

        environment.put("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "none");
        status = PageFallbackTabProviderFactory.status(environment::get, "test-realm", "yes please");
        assertTrue(status.startsWith("In force: none, set by the environment variable UNSTYLED_PAGE_FALLBACK_TEST_REALM "
            + "(no valid realm setting)."), status);

        assertEquals("unset", PageFallbackTabProviderFactory.view("yes please"));
        assertEquals("keycloak-html", PageFallbackTabProviderFactory.view(" Keycloak-HTML "));
    }

    @Test
    void reconcileCreatesNothingForARealmThatNeedsNoTab() {
        factory.reconcile(session, realm);
        verify(realm, never()).addComponentModel(any());
        assertTrue(components.isEmpty());
    }

    @Test
    void reconcileCreatesTheTabWhenTheAttributeIsSetOutsideTheConsole() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        factory.reconcile(session, realm);
        assertEquals(1, components.size());
        ComponentModel model = components.get(0);
        assertEquals("Unstyled", model.getProviderId());
        assertEquals("keycloak-html", model.getConfig().getFirst("pageFallback"));
        assertEquals("realm-id", model.getParentId());
        assertEquals("keycloak-html", attributes.get(ATTRIBUTE));
    }

    @Test
    void anUnrecognisedEnvironmentValueAppliesToNothingSoGivesNoRealmATab() {
        environment.put("UNSTYLED_PAGE_FALLBACK", "keyclok-html");
        environment.put("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "yes please");
        factory.reconcile(session, realm);
        assertTrue(components.isEmpty());
    }

    @Test
    void reconcileCreatesTheTabWhenAnEnvironmentVariableAppliesAndNeverTouchesTheAttribute() {
        environment.put("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "keycloak-html");
        factory.reconcile(session, realm);
        assertEquals(1, components.size());
        assertEquals("unset", components.get(0).getConfig().getFirst("pageFallback"));
        assertTrue(components.get(0).getConfig().getFirst("status").contains("UNSTYLED_PAGE_FALLBACK_TEST_REALM"));
        assertNull(attributes.get(ATTRIBUTE));
    }

    @Test
    void reconcileFollowsAnAttributeChangeAndNeverWritesAnUnrecognisedValueBack() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        factory.reconcile(session, realm);
        attributes.put(ATTRIBUTE, "none");
        factory.reconcile(session, realm);
        assertEquals(1, components.size());
        assertEquals("none", components.get(0).getConfig().getFirst("pageFallback"));

        attributes.put(ATTRIBUTE, "yes please");
        factory.reconcile(session, realm);
        assertEquals("unset", components.get(0).getConfig().getFirst("pageFallback"));
        assertEquals("yes please", attributes.get(ATTRIBUTE));
        assertNotNull(components.get(0).getConfig().getFirst("status"));

        attributes.remove(ATTRIBUTE);
        factory.reconcile(session, realm);
        assertEquals("unset", components.get(0).getConfig().getFirst("pageFallback"));
    }

    @Test
    void savingUnsetInTheConsoleClearsAnUnrecognisedValue() {
        attributes.put(ATTRIBUTE, "yes please");
        factory.reconcile(session, realm);
        assertEquals("yes please", attributes.get(ATTRIBUTE));
        ComponentModel model = components.get(0);
        assertEquals("unset", model.getConfig().getFirst("pageFallback"));

        // The same value saved by a person, not filled in by reconcile.
        factory.validateConfiguration(session, realm, model);
        assertFalse(model.getConfig().getFirst("status").contains("not recognised"), model.getConfig().getFirst("status"));
        factory.onUpdate(session, realm, model, model);
        assertNull(attributes.get(ATTRIBUTE));
    }

    @Test
    void reconcileUpdatesACopyNotTheModelTheRealmHandedOut() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        factory.reconcile(session, realm);
        ComponentModel stored = components.get(0);
        attributes.put(ATTRIBUTE, "none");
        factory.reconcile(session, realm);
        assertEquals("keycloak-html", stored.getConfig().getFirst("pageFallback"));
        assertEquals(1, components.size());
        assertEquals(stored.getId(), components.get(0).getId());
        assertEquals("none", components.get(0).getConfig().getFirst("pageFallback"));
        assertEquals("Unstyled", components.get(0).getName());
        assertEquals("realm-id", components.get(0).getParentId());
    }

    @Test
    void reconcileRemovesDuplicateTabs() {
        ComponentModel first = tab("none");
        first.setParentId("realm-id");
        ComponentModel second = tab("keycloak-html");
        second.setParentId("realm-id");
        components.add(first);
        components.add(second);
        attributes.put(ATTRIBUTE, "keycloak-html");
        factory.reconcile(session, realm);
        assertEquals(1, components.size());
        assertEquals(first.getId(), components.get(0).getId());
        assertEquals("keycloak-html", components.get(0).getConfig().getFirst("pageFallback"));
        assertEquals("keycloak-html", attributes.get(ATTRIBUTE));
        verify(realm).removeComponent(second);
    }

    @Test
    void theReconcilingMarkIsClearedWhenTheWriteFails() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        doThrow(new IllegalStateException("boom")).when(realm).addComponentModel(any());
        assertThrows(IllegalStateException.class, () -> factory.reconcile(session, realm));
        assertNull(session.getAttribute(PageFallbackTabProviderFactory.class.getName() + ".reconciling"));

        // A later save in the console is a person's, so it writes the attribute.
        ComponentModel model = tab("none");
        factory.validateConfiguration(session, realm, model);
        factory.onCreate(session, realm, model);
        assertEquals("none", attributes.get(ATTRIBUTE));
    }

    @Test
    void reconcileLeavesAnUpToDateTabAlone() {
        attributes.put(ATTRIBUTE, "keycloak-html");
        factory.reconcile(session, realm);
        factory.reconcile(session, realm);
        verify(realm, never()).updateComponent(any());
    }

    @Test
    void reconcileOnlyConsidersItsOwnComponents() {
        ComponentModel other = new ComponentModel();
        other.setProviderId("something-else");
        other.setProviderType(UiTabProvider.class.getName());
        components.add(other);
        attributes.put(ATTRIBUTE, "none");
        factory.reconcile(session, realm);
        assertEquals(2, components.size());
        assertNull(other.getConfig().getFirst("pageFallback"));
        assertEquals(Stream.of("something-else", "Unstyled").toList(), components.stream().map(ComponentModel::getProviderId).toList());
    }

    private ProviderEventListener listener() {
        KeycloakSessionFactory sessionFactory = mock(KeycloakSessionFactory.class);
        factory.postInit(sessionFactory);
        ArgumentCaptor<ProviderEventListener> captor = ArgumentCaptor.forClass(ProviderEventListener.class);
        verify(sessionFactory).register(captor.capture());
        return captor.getValue();
    }

    @Test
    void anAdminRealmUpdateRefreshesTheTab() {
        ProviderEventListener listener = listener();
        attributes.put(ATTRIBUTE, "keycloak-html");
        listener.onEvent(new StoreSyncEvent(session, realm, false));
        assertEquals(1, components.size());
        assertEquals("keycloak-html", components.get(0).getConfig().getFirst("pageFallback"));

        attributes.put(ATTRIBUTE, "none");
        listener.onEvent(new StoreSyncEvent(session, realm, false));
        assertEquals("none", components.get(0).getConfig().getFirst("pageFallback"));
    }

    @Test
    void storageSyncEventsForOtherThingsAreIgnored() {
        ProviderEventListener listener = listener();
        attributes.put(ATTRIBUTE, "keycloak-html");
        listener.onEvent(new StoreSyncEvent(session, realm, true));
        listener.onEvent(new StoreSyncEvent(session, realm, new ComponentModel(), false));
        assertTrue(components.isEmpty());
    }

    @Test
    void aNewRealmGetsATabWhenAnEnvironmentVariableAppliesToIt() {
        ProviderEventListener listener = listener();
        environment.put("UNSTYLED_PAGE_FALLBACK_TEST_REALM", "none");
        RealmModel.RealmPostCreateEvent created = mock(RealmModel.RealmPostCreateEvent.class);
        when(created.getKeycloakSession()).thenReturn(session);
        when(created.getCreatedRealm()).thenReturn(realm);
        listener.onEvent(created);
        assertEquals(1, components.size());
    }

    @Test
    void aNewRealmThatAlreadyHasTheAttributeGetsATabWithIt() {
        ProviderEventListener listener = listener();
        attributes.put(ATTRIBUTE, "keycloak-html");
        RealmModel.RealmPostCreateEvent created = mock(RealmModel.RealmPostCreateEvent.class);
        when(created.getKeycloakSession()).thenReturn(session);
        when(created.getCreatedRealm()).thenReturn(realm);
        listener.onEvent(created);
        assertEquals(1, components.size());
        assertEquals("keycloak-html", components.get(0).getConfig().getFirst("pageFallback"));
        assertEquals("In force: keycloak-html, from the realm setting.", components.get(0).getConfig().getFirst("status"));
        assertEquals("keycloak-html", attributes.get(ATTRIBUTE));
    }

    @Test
    void aFailureUpdatingTheTabNeverFailsTheRealmOperation() {
        ProviderEventListener listener = listener();
        attributes.put(ATTRIBUTE, "keycloak-html");
        when(realm.getComponentsStream("realm-id", UiTabProvider.class.getName()))
            .thenThrow(new IllegalStateException("boom"))
            .thenAnswer(invocation -> List.copyOf(components).stream());
        listener.onEvent(new StoreSyncEvent(session, realm, false));
        assertTrue(components.isEmpty());

        // The listener is still in working order: the next event does the work.
        listener.onEvent(new StoreSyncEvent(session, realm, false));
        assertEquals(1, components.size());
        assertEquals("keycloak-html", components.get(0).getConfig().getFirst("pageFallback"));
    }

    @Test
    void aServerStartReconcilesEveryRealmInAJobAndOneFailureDoesNotStopTheOthers() {
        RealmModel broken = mock(RealmModel.class);
        when(broken.getName()).thenReturn("broken");
        when(broken.getId()).thenReturn("broken-id");
        when(broken.getAttribute(ATTRIBUTE)).thenThrow(new IllegalStateException("boom"));
        org.keycloak.models.RealmProvider realms = mock(org.keycloak.models.RealmProvider.class);
        when(realms.getRealmsStream()).thenAnswer(invocation -> Stream.of(broken, realm));
        when(session.realms()).thenReturn(realms);
        attributes.put(ATTRIBUTE, "keycloak-html");

        KeycloakSessionFactory sessionFactory = mock(KeycloakSessionFactory.class);
        factory.postInit(sessionFactory);
        ArgumentCaptor<ProviderEventListener> captor = ArgumentCaptor.forClass(ProviderEventListener.class);
        verify(sessionFactory).register(captor.capture());
        captor.getValue().onEvent(new org.keycloak.models.utils.PostMigrationEvent(sessionFactory));

        assertEquals(List.of(sessionFactory), jobs);
        verify(broken, times(1)).getAttribute(ATTRIBUTE);
        assertEquals(1, components.size());
        assertEquals("keycloak-html", components.get(0).getConfig().getFirst("pageFallback"));
    }
}
