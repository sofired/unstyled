package io.sofired.unstyled.loginjson;

import io.sofired.unstyled.loginjson.PageFallbackPolicy.Mode;
import io.sofired.unstyled.loginjson.PageFallbackPolicy.Resolution;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.keycloak.common.Profile;
import org.keycloak.component.ComponentModel;
import org.keycloak.component.ComponentValidationException;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.RealmModel;
import org.keycloak.models.utils.KeycloakModelUtils;
import org.keycloak.models.utils.PostMigrationEvent;
import org.keycloak.provider.EnvironmentDependentProviderFactory;
import org.keycloak.provider.ProviderConfigProperty;
import org.keycloak.provider.ProviderEvent;
import org.keycloak.services.ui.extend.UiTabProvider;
import org.keycloak.services.ui.extend.UiTabProviderFactory;
import org.keycloak.storage.StoreSyncEvent;

/**
 * An "Unstyled" tab in the admin console's realm settings, for the
 * per-realm page fallback. It rides on Keycloak's admin console
 * extension SPI ({@code UiTabProvider}), which exists only with the
 * {@code declarative-ui} feature (experimental, off by default): with the
 * feature off this factory reports itself unsupported ({@link #isSupported}),
 * Keycloak does not register it, and nothing here runs.
 *
 * <p>The console stores a tab's form as a realm <em>component</em> of this
 * provider, not as realm attributes, and the provider cannot change that. So
 * the realm attribute {@value PageFallbackPolicy#REALM_ATTRIBUTE}, the one
 * {@link PageFallbackPolicy} reads, stays the single source of truth, and the
 * component is kept in step with it both ways:
 * <ul>
 *   <li>saving the tab ({@link #onCreate}, {@link #onUpdate}) writes the
 *   attribute;</li>
 *   <li>a realm update through the admin REST API ({@code kcadm.sh}, other
 *   tools), a realm import or creation, or a server start updates the
 *   component ({@link #reconcile}), so the tab shows what the provider
 *   applies and which setting is in force.</li>
 * </ul>
 * A realm gets a component only when it needs one: it has the attribute, the
 * component already exists, or an environment variable applies to it.
 *
 * <p>The tab has two fields. {@value #PAGE_FALLBACK} is editable: {@code
 * unset}, {@code none} or {@code keycloak-html}. {@value #STATUS} is a
 * read-only field the provider fills in. It says which setting is in force,
 * and so when an environment variable overrides the realm's. The console's
 * form does not enforce read-only, so every save replaces what it holds.
 */
public final class PageFallbackTabProviderFactory implements UiTabProviderFactory<Object>, EnvironmentDependentProviderFactory {
    private static final Logger LOGGER = Logger.getLogger(PageFallbackTabProviderFactory.class.getName());

    /** The provider id; the console uses it as the tab's title. */
    public static final String ID = "Unstyled";

    /** The tab's route segment under {@code /:realm/realm-settings/}. */
    static final String TAB = "unstyled";

    static final String PAGE_FALLBACK = "pageFallback";
    static final String STATUS = "status";

    /** The tab's value for "no realm attribute"; the environment variable, or the default, applies. */
    static final String UNSET = "unset";

    /** Session attribute set while {@link #reconcile} writes the component. */
    private static final String RECONCILING = PageFallbackTabProviderFactory.class.getName() + ".reconciling";

    private static final List<String> OPTIONS = List.of(UNSET, Mode.NONE.value(), Mode.KEYCLOAK_HTML.value());

    private static final List<ProviderConfigProperty> PROPERTIES = List.of(
        property(PAGE_FALLBACK, "Page fallback", ProviderConfigProperty.LIST_TYPE,
            "What a JSON client gets for a page the JSON login contract cannot render. "
                + "none fails closed with an unavailable error. keycloak-html hands the page to Keycloak's own HTML. "
                + "unset stores no realm setting, so the server-wide variable UNSTYLED_PAGE_FALLBACK or the default (none) applies. "
                + "This is the realm attribute " + PageFallbackPolicy.REALM_ATTRIBUTE + ".",
            UNSET, OPTIONS),
        property(STATUS, "Effective setting", ProviderConfigProperty.TEXT_TYPE,
            "Which setting is in force for this realm, including an environment variable that overrides the realm setting. "
                + "Kept by the provider: anything typed here is replaced when you save.",
            null, null));

    private static ProviderConfigProperty property(String name, String label, String type, String help, String defaultValue,
        List<String> options) {
        ProviderConfigProperty property = new ProviderConfigProperty();
        property.setName(name);
        property.setLabel(label);
        property.setType(type);
        property.setHelpText(help);
        property.setDefaultValue(defaultValue);
        property.setOptions(options);
        property.setReadOnly(STATUS.equals(name));
        return property;
    }

    private final Function<String, String> environment;
    private final BooleanSupplier featureEnabled;
    private final BiConsumer<KeycloakSessionFactory, Consumer<KeycloakSession>> jobRunner;

    public PageFallbackTabProviderFactory() {
        this(System::getenv, () -> Profile.isFeatureEnabled(Profile.Feature.DECLARATIVE_UI),
            (factory, job) -> KeycloakModelUtils.runJobInTransaction(factory, job::accept));
    }

    PageFallbackTabProviderFactory(Function<String, String> environment, BooleanSupplier featureEnabled) {
        this(environment, featureEnabled, (factory, job) -> KeycloakModelUtils.runJobInTransaction(factory, job::accept));
    }

    /**
     * @param jobRunner runs a job in a session of its own, in a transaction
     *     ({@link KeycloakModelUtils#runJobInTransaction}); tests pass one that runs it on a fake session
     */
    PageFallbackTabProviderFactory(Function<String, String> environment, BooleanSupplier featureEnabled,
        BiConsumer<KeycloakSessionFactory, Consumer<KeycloakSession>> jobRunner) {
        this.environment = environment;
        this.featureEnabled = featureEnabled;
        this.jobRunner = jobRunner;
    }

    /**
     * Keycloak registers this factory only with {@code declarative-ui} on.
     * The SPI's own switch is not enough: Keycloak still loads and registers a
     * custom factory of a disabled SPI, which would put the tab's component
     * type and its event listener on every server, whatever the feature.
     */
    @Override
    public boolean isSupported(org.keycloak.Config.Scope config) {
        return featureEnabled.getAsBoolean();
    }

    @Override
    public String getId() {
        return ID;
    }

    @Override
    public String getHelpText() {
        return "Unstyled's per-realm settings.";
    }

    @Override
    public List<ProviderConfigProperty> getConfigProperties() {
        return PROPERTIES;
    }

    @Override
    public String getPath() {
        return "/:realm/realm-settings/:tab";
    }

    @Override
    public Map<String, String> getParams() {
        return Map.of("tab", TAB);
    }

    @Override
    public void init(org.keycloak.Config.Scope config) {
        // No factory-level configuration.
    }

    @Override
    public void postInit(KeycloakSessionFactory factory) {
        factory.register(this::onEvent);
    }

    @Override
    public void close() {
        // Nothing to close.
    }

    // ---- saving the tab: component -> realm attribute ----

    @Override
    public void validateConfiguration(KeycloakSession session, RealmModel realm, ComponentModel model)
        throws ComponentValidationException {
        String requested = requested(model);
        if (!OPTIONS.contains(requested)) {
            throw new ComponentValidationException("Page fallback must be one of " + String.join(", ", OPTIONS) + ".");
        }
        // Normalise what is stored, and fill in the read-only status for the value being saved.
        model.getConfig().putSingle(PAGE_FALLBACK, requested);
        model.getConfig().putSingle(STATUS,
            status(environment, realm.getName(),
                attributeAfterSaving(session, requested, realm.getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE))));
    }

    @Override
    public void onCreate(KeycloakSession session, RealmModel realm, ComponentModel model) {
        writeAttribute(session, realm, requested(model));
    }

    @Override
    public void onUpdate(KeycloakSession session, RealmModel realm, ComponentModel oldModel, ComponentModel newModel) {
        writeAttribute(session, realm, requested(newModel));
    }

    private static void writeAttribute(KeycloakSession session, RealmModel realm, String requested) {
        String current = realm.getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE);
        String after = attributeAfterSaving(session, requested, current);
        if (after == null) {
            if (current != null) {
                realm.removeAttribute(PageFallbackPolicy.REALM_ATTRIBUTE);
            }
        } else if (!after.equals(current)) {
            realm.setAttribute(PageFallbackPolicy.REALM_ATTRIBUTE, after);
        }
    }

    // ---- everything else: realm attribute (and environment) -> component ----

    private void onEvent(ProviderEvent event) {
        try {
            if (event instanceof PostMigrationEvent migrated) {
                reconcileAll(migrated.getFactory());
            } else if (event instanceof RealmModel.RealmPostCreateEvent created) {
                reconcile(created.getKeycloakSession(), created.getCreatedRealm());
            } else if (event instanceof StoreSyncEvent updated && updated.getModel() == null && !updated.getRemoved()) {
                // Published on every admin REST realm update (the admin console's, kcadm.sh's), in its transaction,
                // on every supported release. RealmModel.RealmAttributeUpdateEvent is not the hook: 26.6 and 26.7
                // publish it only for admin permissions. (A realm import publishes this event too, after its
                // transaction completed; its post-create event has already done the work by then.)
                reconcile(updated.getSession(), updated.getRealm());
            }
        } catch (RuntimeException e) {
            // The tab is a convenience, so an error here (a bug in this class, say) is logged rather than thrown,
            // and does not fail the realm operation or the server's start. It cannot undo everything, though: a
            // persistence failure may already have marked the surrounding transaction rollback-only, and then
            // that transaction still fails when it commits.
            LOGGER.log(Level.WARNING, "Could not update the Unstyled settings tab", e);
        }
    }

    void reconcileAll(KeycloakSessionFactory factory) {
        jobRunner.accept(factory, session ->
            new ArrayList<>(session.realms().getRealmsStream().toList()).forEach(realm -> {
                try {
                    reconcile(session, realm);
                } catch (RuntimeException e) {
                    LOGGER.log(Level.WARNING, "Could not update the Unstyled settings tab of realm " + realm.getName(), e);
                }
            }));
    }

    /**
     * Brings the realm's tab component in line with the realm attribute and
     * the environment, creating it when the realm needs one.
     */
    void reconcile(KeycloakSession session, RealmModel realm) {
        String attribute = realm.getAttribute(PageFallbackPolicy.REALM_ATTRIBUTE);
        List<ComponentModel> own = realm.getComponentsStream(realm.getId(), UiTabProvider.class.getName())
            .filter(component -> ID.equals(component.getProviderId()))
            .toList();
        // A realm should have at most one, but two nodes of a cluster starting together (each reconciling every
        // realm on start) or two concurrent realm updates can each create one. Keep the first and remove the rest,
        // so the console shows a single tab.
        for (ComponentModel duplicate : own.subList(Math.min(1, own.size()), own.size())) {
            realm.removeComponent(duplicate);
        }
        ComponentModel existing = own.isEmpty() ? null : own.get(0);
        if (existing == null && !needsComponent(realm.getName(), attribute)) {
            return;
        }
        String value = view(attribute);
        String status = status(environment, realm.getName(), attribute);
        // Keycloak calls this factory's onCreate or onUpdate for the write below; the mark tells them the
        // component was filled in from the attribute, so they leave the attribute alone.
        session.setAttribute(RECONCILING, Boolean.TRUE);
        try {
            write(realm, existing, value, status);
        } finally {
            session.removeAttribute(RECONCILING);
        }
    }

    private static void write(RealmModel realm, ComponentModel existing, String value, String status) {
        if (existing == null) {
            ComponentModel model = new ComponentModel();
            model.setName(ID);
            model.setProviderId(ID);
            model.setProviderType(UiTabProvider.class.getName());
            model.setParentId(realm.getId());
            model.getConfig().putSingle(PAGE_FALLBACK, value);
            model.getConfig().putSingle(STATUS, status);
            realm.addComponentModel(model);
        } else if (!value.equals(existing.get(PAGE_FALLBACK)) || !status.equals(existing.get(STATUS))) {
            // A copy (the constructor copies the config map too): the model the realm returned may be the one a
            // cache holds, which must change only through updateComponent.
            ComponentModel updated = new ComponentModel(existing);
            updated.getConfig().putSingle(PAGE_FALLBACK, value);
            updated.getConfig().putSingle(STATUS, status);
            realm.updateComponent(updated);
        }
    }

    private boolean needsComponent(String realmName, String attribute) {
        // A stored attribute gets a tab even when unrecognised, so the tab can report and clear it. An
        // environment variable does only when it applies: PageFallbackPolicy ignores an unrecognised one.
        return !isBlank(attribute)
            || Mode.of(environment.apply(PageFallbackPolicy.VARIABLE)) != null
            || Mode.of(environment.apply(PageFallbackPolicy.VARIABLE + "_" + PageFallbackPolicy.realmKey(realmName))) != null;
    }

    // ---- values ----

    /** The tab value the attribute shows as: a recognised mode, else {@code unset}. */
    static String view(String attribute) {
        Mode mode = Mode.of(attribute);
        return mode == null ? UNSET : mode.value();
    }

    /**
     * The attribute a save of {@code requested} leaves. A component filled in
     * from the attribute ({@link #reconcile}) leaves it as it is, whatever it
     * holds. A save in the console of {@code unset} removes it, including an
     * unrecognised value, which shows as {@code unset}. A save of a mode keeps
     * an attribute that already reads as that mode, else stores the mode.
     */
    static String attributeAfterSaving(KeycloakSession session, String requested, String current) {
        if (session.getAttribute(RECONCILING) != null) {
            return current;
        }
        if (UNSET.equals(requested)) {
            return null;
        }
        return requested.equals(view(current)) ? current : requested;
    }

    private static String requested(ComponentModel model) {
        String value = model.getConfig().getFirst(PAGE_FALLBACK);
        return isBlank(value) ? UNSET : value.trim().toLowerCase(Locale.ROOT);
    }

    /** What the tab says about the setting in force for a realm; plain text, no markup. */
    static String status(Function<String, String> environment, String realmName, String attribute) {
        Resolution resolution = PageFallbackPolicy.resolutionQuietly(environment, realmName, key -> attribute(attribute, key));
        String mode = resolution.mode().value();
        boolean unrecognised = !isBlank(attribute) && Mode.of(attribute) == null;
        // What the realm setting amounts to when it does not supply the mode: nothing stored, or a value that is ignored.
        String noRealmSetting = unrecognised ? "no valid realm setting" : "no realm setting is stored";
        String text = switch (resolution.source()) {
            case REALM_VARIABLE -> isBlank(attribute) || unrecognised
                ? "In force: " + mode + ", set by the environment variable " + resolution.variable()
                    + " (" + noRealmSetting + ")."
                : "In force: " + mode + ". The environment variable " + resolution.variable()
                    + " overrides the realm setting, so the setting here has no effect while it is set.";
            case REALM_ATTRIBUTE -> "In force: " + mode + ", from the realm setting.";
            case VARIABLE -> "In force: " + mode + ", from the server-wide environment variable " + resolution.variable()
                + " (" + noRealmSetting + ").";
            case DEFAULT -> "In force: " + mode + (unrecognised ? " (the default; no valid realm setting)." : " (the default; nothing is set).");
        };
        if (unrecognised) {
            text += " The realm attribute " + PageFallbackPolicy.REALM_ATTRIBUTE + " holds a value that is not recognised, which is ignored. Save unset to remove it.";
        }
        return text;
    }

    private static String attribute(String value, String key) {
        return PageFallbackPolicy.REALM_ATTRIBUTE.equals(key) ? value : null;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
