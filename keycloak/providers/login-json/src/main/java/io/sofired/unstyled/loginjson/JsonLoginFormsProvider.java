package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriBuilder;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.time.Clock;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.stream.Collectors;
import org.keycloak.authentication.authenticators.browser.RecoveryAuthnCodesFormAuthenticator;
import org.keycloak.broker.provider.BrokeredIdentityContext;
import org.keycloak.common.util.ObjectUtil;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.forms.login.MessageType;
import org.keycloak.forms.login.freemarker.FreeMarkerLoginFormsProvider;
import org.keycloak.authentication.requiredactions.util.UpdateProfileContext;
import org.keycloak.forms.login.freemarker.model.CodeBean;
import org.keycloak.forms.login.freemarker.model.EmailBean;
import org.keycloak.forms.login.freemarker.model.FrontChannelLogoutBean;
import org.keycloak.forms.login.freemarker.model.IdpReviewProfileBean;
import org.keycloak.forms.login.freemarker.model.LogoutConfirmBean;
import org.keycloak.forms.login.freemarker.model.UrlBean;
import org.keycloak.forms.login.freemarker.model.X509ConfirmBean;
import org.keycloak.forms.login.freemarker.model.VerifyProfileBean;
import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodeInputLoginBean;
import org.keycloak.forms.login.freemarker.model.RegisterBean;
import org.keycloak.forms.login.freemarker.model.RecoveryAuthnCodesBean;
import org.keycloak.forms.login.freemarker.model.TotpBean;
import org.keycloak.forms.login.freemarker.model.TotpLoginBean;
import org.keycloak.models.Constants;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.utils.FormMessage;
import org.keycloak.theme.Theme;

/**
 * Custom LoginFormsProvider that emits JSON when the request accepts
 * {@code application/json}, while preserving the default HTML behavior for
 * browser-oriented requests.
 *
 * <p>Both behaviors are gated on the resolved login theme: only realms (or
 * clients) whose login theme sets {@code unstyledJson=true} — the bundled
 * {@code unstyled} theme or a child of it — participate. Everyone else gets stock
 * Keycloak responses. No response carries an {@code X-Unstyled-*} header. A browser
 * GET of a page the SPA can complete is answered here with the 303 to the login UI
 * when one is set ({@link BrowserHandoff}); every other page is Keycloak's own HTML,
 * or the JSON payload for a client that asks for it.
 *
 * <p>Thread confinement: the factory creates one instance per {@link KeycloakSession},
 * and a session serves one request on one thread, so the per-render fields
 * ({@code renderTheme}, {@code carried}) are never shared. The only state shared across
 * requests is static and concurrent ({@code THEME_FAILURE_WARNED}, {@link BoundedLog}).
 * The auth-session note a hand-off saves is Keycloak's to store: two fetches of the same
 * step at once may each read it before either removes it, so the SPA renders from its
 * first response.
 */
public final class JsonLoginFormsProvider extends FreeMarkerLoginFormsProvider {
    private static final Logger LOGGER = Logger.getLogger(JsonLoginFormsProvider.class.getName());

    static final String THEME_JSON_FLAG = "unstyledJson";
    /** Emitted in every payload so a client can detect a contract change at runtime. */
    static final String CONTRACT_VERSION = "json-login-v1";

    public JsonLoginFormsProvider(KeycloakSession session) {
        super(session);
    }

    @Override
    protected Response createResponse(LoginFormsPages page) {
        renderTheme = null;
        carried = null;
        if (!unstyledThemeActive()) {
            return super.createResponse(page);
        }

        String pageAlias = JsonPageAliases.pageAlias(page);
        boolean spaRenderable = JsonPageRouter.isSpaRenderable(page);
        if (!wantsJson()) {
            // Failing closed, a page the SPA cannot render is still handed to
            // it, and the SPA's JSON fetch gets the "unavailable" error.
            Response html = super.createResponse(page);
            Response handoff = browserHandoff(html, pageAlias, spaRenderable, page, null);
            return handoff != null ? handoff : html;
        }

        try {
            populateCommonAttributes(page);
            addPageModel(page);
            carried = takeCarriedMessages(pageAlias);
            return buildJsonResponse(page, pageAlias, null, spaRenderable);
        } catch (IOException e) {
            LOGGER.log(Level.WARNING, "Failed to render login form JSON", e);
            return Response.serverError()
                .type(MediaType.APPLICATION_JSON_TYPE)
                .entity(renderFailedPayload())
                .build();
        }
    }

    @Override
    public Response createForm(String form) {
        renderTheme = null;
        carried = null;
        if (!unstyledThemeActive()) {
            return super.createForm(form);
        }

        String pageAlias = JsonPageAliases.templateAlias(form);
        boolean spaRenderable = JsonPageRouter.isSpaRenderableTemplate(form);
        if (!wantsJson()) {
            Response html = super.createForm(form);
            Response handoff = browserHandoff(html, pageAlias, spaRenderable, null, form);
            return handoff != null ? handoff : html;
        }

        try {
            populateCommonAttributes(null);
            addTemplateModel(form);
            carried = takeCarriedMessages(pageAlias);
            return buildJsonResponse(null, pageAlias, form, spaRenderable);
        } catch (IOException e) {
            LOGGER.log(Level.WARNING, "Failed to render login form JSON template", e);
            return Response.serverError()
                .type(MediaType.APPLICATION_JSON_TYPE)
                .entity(renderFailedPayload())
                .build();
        }
    }

    /**
     * The JSON contract and the browser hand-off apply only when the resolved login
     * theme opts in via {@code unstyledJson=true}. Failure to resolve the theme
     * means stock behavior — never a hard error on the login path.
     */
    private boolean unstyledThemeActive() {
        try {
            Theme theme = getTheme();
            if (theme == null) {
                return false;
            }
            Properties properties = theme.getProperties();
            return ThemeGate.optsIn(properties);
        } catch (IOException | RuntimeException e) {
            // The realm silently falls back to stock HTML, which an operator
            // needs to know about: warn once per realm, not on every request.
            String realmName = realm != null ? realm.getName() : "(unknown realm)";
            if (firstThemeFailureFor(realmName)) {
                LOGGER.log(Level.WARNING, "Unable to resolve the login theme for realm " + realmName
                    + "; the json-login-v1 contract is inactive and Keycloak renders HTML", e);
            } else {
                LOGGER.log(Level.FINE, "Unable to resolve login theme; json-login-v1 contract inactive", e);
            }
            return false;
        }
    }

    /**
     * The login theme for the render in progress. unstyledThemeActive and the
     * attribute set-up both need it, so it is resolved once per render; it is
     * reset at the start of each createResponse/createForm because the client,
     * and with it the theme, can change between renders on one provider.
     */
    private Theme renderTheme;

    /**
     * The messages a hand-off saved for the JSON render in progress; null when there are none for
     * it. Reset at the start of each render.
     */
    private CarriedMessages.Saved carried;

    /** The time a saved note is stamped with and checked against; tests fix it. */
    private Clock clock = Clock.systemUTC();

    @Override
    protected Theme getTheme() throws IOException {
        if (renderTheme == null) {
            renderTheme = super.getTheme();
        }
        return renderTheme;
    }

    /** Realms already warned about a theme-resolution failure. */
    private static final Set<String> THEME_FAILURE_WARNED = ConcurrentHashMap.newKeySet();

    /** True the first time a theme-resolution failure is seen for a realm. */
    static boolean firstThemeFailureFor(String realmName) {
        return THEME_FAILURE_WARNED.add(realmName);
    }

    /** Keycloak's selected OTP credential attribute, if it is a string. */
    static String selectedOtpCredentialId(Map<String, Object> attributes) {
        return attributes.get("selectedOtpCredentialId") instanceof String id ? id : null;
    }

    /**
     * The 303 to the SPA for a browser navigation to a page it can complete, or
     * null to leave the page as Keycloak rendered it (see {@link BrowserHandoff}).
     * Only called once the login theme has opted in, which is
     * {@link ThemeGate}'s test on the theme selected for this client. The 303
     * is a bare redirect with no body.
     */
    private Response browserHandoff(Response html, String pageAlias, boolean spaRenderable, LoginFormsPages page, String form) {
        return FailOpen.supply(BoundedLog.FILTERS, "The browser hand-off", () -> {
            var context = session.getContext();
            var request = context == null ? null : context.getHttpRequest();
            var headers = context == null ? null : context.getRequestHeaders();
            if (request == null || headers == null || !BrowserHandoff.isCandidate(request.getHttpMethod(),
                headers.getHeaderString(HttpHeaders.ACCEPT), html.getStatus())) {
                return null;
            }
            // Result pages and pages the SPA cannot complete are never handed off.
            boolean renderable = spaRenderable || failsClosed();
            if (!renderable || !JsonPageRouter.isResumable(pageAlias)) {
                return null;
            }
            String resume = resumeUrl(pageAlias);
            if (resume == null) {
                return null;
            }
            URI base = context.getUri() == null ? null : context.getUri().getBaseUri();
            URI frontend = FrontendOrigin.resolve(session, base == null ? "/" : Translations.basePathOf(base));
            // The target first, which is cheap and renders nothing: with no SPA URL, an invalid one or a
            // resume URL off the frontend origin there is no hand-off and no second render.
            Response redirect = BrowserHandoff.redirect(resume, frontend, System::getenv, realm, BoundedLog.FILTERS,
                BrowserHandoff.MISSING_URL_LOG);
            if (redirect == null) {
                return null;
            }
            // A page that carries an error is handed off like any other. The SPA resumes with a
            // fresh render of the step, not the response being replaced, so an error the step
            // recomputes survives (idp-link-confirm: "account already exists"). A one-off error
            // set only on this GET (a verify-email resend inside the cooldown, a login page after
            // an IdP error) is saved in an auth note below and shown once by the SPA's own fetch.
            // The page the SPA would be sent back from must be one the JSON path serves as "spa": a
            // page its builder downgrades to "browser" (a reCAPTCHA register, a WebAuthn step with no
            // challenge, ...) would be handed straight back here and loop. The JSON path's own decision.
            // That render writes auth notes (TOTP secret, recovery codes) that must stay what the page
            // Keycloak rendered shows, so unless this ends in a hand-off they are put back.
            Map<String, String> notes = snapshotAuthNotes();
            boolean handedOff = false;
            try {
                if (!jsonPathServesSpa(page, pageAlias, form, spaRenderable)) {
                    return null;
                }
                // Last step, so a failure above leaves Keycloak's own line in place.
                var httpResponse = context.getHttpResponse();
                Response result;
                if (httpResponse == null) {
                    result = Response.fromResponse(redirect).header(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE).build();
                } else {
                    httpResponse.setHeader(HttpHeaders.CACHE_CONTROL, Translations.NO_STORE);
                    result = redirect;
                }
                // After the last decision, and apart from it: a note that cannot be written
                // leaves the hand-off unchanged; the 303 goes out without the message.
                saveMessagesForSpa(pageAlias);
                session.setAttribute(BrowserHandoff.SESSION_ATTRIBUTE, Boolean.TRUE);
                handedOff = true;
                return result;
            } finally {
                if (!handedOff) {
                    restoreAuthNotes(notes);
                }
            }
        }, null);
    }

    /**
     * Saves the messages of the page being handed off, for the SPA's fetch of the same step
     * ({@link CarriedMessages}). A page with none, or one over a bound, removes any note an earlier
     * hand-off left, so a note never outlives the page it came from. Never fails the hand-off.
     */
    private void saveMessagesForSpa(String pageAlias) {
        FailOpen.afterAbort(BoundedLog.FILTERS, "Saving a page's messages for the login UI", "the hand-off goes out without them", () -> {
            if (authenticationSession == null) {
                return;
            }
            String value = CarriedMessages.encode(pageAlias, execution, messageType, messages, clock.instant().getEpochSecond());
            if (value == null) {
                if (CarriedMessages.hasUnsupportedParameter(messages)) {
                    BoundedLog.FILTERS.log(Level.WARNING,
                        "A page's message has a parameter of an unsupported type, so it is not carried to the login UI");
                }
                // Only when there is one: removing an absent note still writes the auth session.
                if (authenticationSession.getAuthNote(CarriedMessages.NOTE) != null) {
                    authenticationSession.removeAuthNote(CarriedMessages.NOTE);
                }
            } else {
                authenticationSession.setAuthNote(CarriedMessages.NOTE, value);
            }
        });
    }

    /**
     * Reads and clears the note a hand-off left, on a JSON render, and answers what it holds when it
     * is for this step. The note is consumed whatever the outcome, so it is seen at most once; a note
     * for another step is dropped. Where the messages go in the payload is {@link #buildJsonResponse}'s
     * call. A note that cannot be read or parsed is the same as none.
     */
    private CarriedMessages.Saved takeCarriedMessages(String pageAlias) {
        CarriedMessages.Saved[] saved = new CarriedMessages.Saved[1];
        FailOpen.afterAbort(BoundedLog.FILTERS, "Reading a page's saved messages", "the step renders without them", () -> {
            if (authenticationSession == null) {
                return;
            }
            String value = authenticationSession.getAuthNote(CarriedMessages.NOTE);
            if (value == null) {
                return;
            }
            // Cleared first, so a note that fails to parse below is gone too.
            authenticationSession.removeAuthNote(CarriedMessages.NOTE);
            saved[0] = CarriedMessages.decode(value, clock.instant().getEpochSecond());
        });
        return saved[0] != null && saved[0].isFor(pageAlias, execution) ? saved[0] : null;
    }

    /** The auth notes {@link #addPageModel} writes; null where there is no auth session. */
    private static final List<String> MODEL_AUTH_NOTES = List.of("TOTP_SECRET_KEY",
        RecoveryAuthnCodesFormAuthenticator.GENERATED_RECOVERY_AUTHN_CODES_NOTE, RecoveryAuthnCodesFormAuthenticator.GENERATED_AT_NOTE);

    private Map<String, String> snapshotAuthNotes() {
        Map<String, String> notes = new LinkedHashMap<>();
        if (authenticationSession != null) {
            for (String name : MODEL_AUTH_NOTES) {
                notes.put(name, authenticationSession.getAuthNote(name));
            }
        }
        return notes;
    }

    private void restoreAuthNotes(Map<String, String> notes) {
        for (Map.Entry<String, String> note : notes.entrySet()) {
            try {
                if (note.getValue() == null) {
                    authenticationSession.removeAuthNote(note.getKey());
                } else {
                    authenticationSession.setAuthNote(note.getKey(), note.getValue());
                }
            } catch (RuntimeException e) {
                BoundedLog.FILTERS.log(Level.WARNING, "Restoring an auth note failed " + FailOpen.describe(e));
            }
        }
    }

    /**
     * Whether the JSON render of this page ends in {@code handoff: "spa"}: the one decision
     * {@link #buildJsonResponse} makes (builder downgrade, then the realm's fallback policy),
     * asked of the same code. A page that reports an error is handed off like any other: only
     * a GET is a candidate, and Keycloak's own error on one is the page's message, as on the
     * first-broker-login "account already exists" step and a verification mail's resend
     * cooldown. Renders the model a second time, only for a request that is otherwise about to
     * be handed off.
     */
    boolean jsonPathServesSpa(LoginFormsPages page, String pageAlias, String form, boolean spaRenderable) {
        try {
            populateCommonAttributes(page);
            if (page != null) {
                addPageModel(page);
            } else {
                addTemplateModel(form);
            }
            Response json = buildJsonResponse(page, pageAlias, form, spaRenderable);
            return json.getEntity() instanceof Map<?, ?> payload && "spa".equals(payload.get("handoff"));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /**
     * The URL that re-renders the page on GET. Device-code entry has no
     * authentication step and no form action of its own; the realm's
     * {@code /device} endpoint renders it again on a GET without a code.
     */
    private String resumeUrl(String pageAlias) {
        if ("logout-confirm".equals(pageAlias)) {
            String logout = logoutRequestUrl();
            if (logout != null) {
                return logout;
            }
        }
        if (!"device-verify-user-code".equals(pageAlias)) {
            return reRenderUrl();
        }
        if (!(attributes.get("url") instanceof UrlBean url) || url.getOauth2DeviceVerificationAction() == null) {
            return null;
        }
        String device = absoluteOrNull(url.getOauth2DeviceVerificationAction());
        return device != null && isKeycloakRealmUrl(URI.create(device)) ? device : null;
    }

    /**
     * Whether this render belongs to an email action link: the request is the
     * action-token endpoint, or the auth session holds the {@code key} note
     * Keycloak keeps the action token in after it handled one. Keycloak copies
     * that token into its language-menu links, so the {@code locale} block
     * then carries none (see {@link JsonLocaleBlock}).
     */
    private boolean onActionTokenFlow() {
        if (authenticationSession != null && authenticationSession.getAuthNote(JsonLocaleBlock.ACTION_TOKEN_NOTE) != null) {
            return true;
        }
        var context = session.getContext();
        var uriInfo = context == null ? null : context.getUri();
        URI request = uriInfo == null ? null : uriInfo.getRequestUri();
        URI base = uriInfo == null ? null : uriInfo.getBaseUri();
        return request != null && ActionTokenPath.matches(request.getRawPath(), base == null ? null : Translations.basePathOf(base));
    }

    /**
     * The logout request itself, when it is a navigation to the realm's RP-initiated logout
     * endpoint ({@link BrowserHandoff#isLogoutEndpoint}): Keycloak's confirmation has no form
     * action to resume at, and a GET of the same URL renders the confirmation again (the logout
     * is the confirmation's POST). Null for any other request.
     */
    private String logoutRequestUrl() {
        var context = session.getContext();
        var uriInfo = context == null ? null : context.getUri();
        URI request = uriInfo == null ? null : uriInfo.getRequestUri();
        URI base = uriInfo == null ? null : uriInfo.getBaseUri();
        if (realm == null || !BrowserHandoff.isLogoutEndpoint(request, base, realm.getName()) || !isKeycloakRealmUrl(request)) {
            return null;
        }
        return request.toString();
    }

    /**
     * A URL that re-renders the current authentication step on GET: the form
     * action, which carries the session_code/execution/tab_id binding. There
     * is deliberately no fallback to the request URI — that could be a
     * one-time action-token link, which must never be replayed. The consent
     * action is POST-only, so it never qualifies.
     *
     * <p>The resume URL never carries {@code session_code} or {@code execution}.
     * On a GET under {@code /login-actions/}, Keycloak treats the pair
     * as a submission of the current step: the authenticator's
     * {@code action()} or the required action's {@code processAction} runs on
     * an empty form. A hand-off would arrive pre-submitted ("Invalid
     * username or password" on the login page, "Please specify username" on
     * reset-password, a validation error on TOTP setup, a 400 on passwordless
     * WebAuthn sign-in, a 500 on WebAuthn registration), and the registration
     * action answers such a GET with a 400. Without the two parameters
     * Keycloak renders the current step of the tab's auth session. The form's
     * actionUrl keeps them, since the POST needs them.
     */
    private String reRenderUrl() {
        URI action = absoluteActionUri();
        if (action == null || !isKeycloakRealmUrl(action)) {
            return null;
        }
        String path = action.getPath();
        if (path != null && path.endsWith("/login-actions/consent")) {
            return null;
        }
        if (path != null && path.contains("/login-actions/")) {
            return JsonContractSupport.withoutStepSubmission(action.toString());
        }
        return action.toString();
    }

    /** A GET of the active password update using only the browser's authentication session. */
    private String passwordRecoveryResumeUrl(URI action) {
        if (authenticationSession == null || action == null || action.getRawQuery() == null
            || action.getRawFragment() != null || !isKeycloakRealmUrl(action)
            || !action.getRawPath().endsWith("/login-actions/required-action")) {
            return null;
        }
        // Allowlist the routing parameters. Never hand back the email token,
        // POST code, execution, or a signed authentication-session cookie substitute.
        Set<String> retained = Set.of("client_id", "tab_id", "client_data");
        String query = Arrays.stream(action.getRawQuery().split("&"))
            .filter(part -> retained.contains(part.split("=", 2)[0]))
            .collect(Collectors.joining("&"));
        if (query.isEmpty()) {
            return null;
        }
        String url = action.toString();
        return url.substring(0, url.indexOf('?')) + "?" + query;
    }

    /**
     * Only a URL under Keycloak's own realms path on the request's own origin
     * can re-render a Keycloak step. A form action pointing anywhere else (the
     * SAML POST page's service-provider ACS, for instance) is never a resume
     * target. The realms path follows Keycloak's base URI, so a relative path
     * ({@code http-relative-path}) is honoured.
     */
    private boolean isKeycloakRealmUrl(URI uri) {
        String path = uri.getPath();
        if (path == null) {
            return false;
        }
        var context = session.getContext();
        var uriInfo = context != null ? context.getUri() : null;
        URI base = uriInfo != null ? uriInfo.getBaseUri() : null;
        if (base == null) {
            return path.startsWith("/realms/");
        }
        String basePath = base.getPath() == null || base.getPath().isEmpty() ? "/" : base.getPath();
        String realmsPath = (basePath.endsWith("/") ? basePath : basePath + "/") + "realms/";
        return path.startsWith(realmsPath)
            && base.getScheme() != null
            && base.getScheme().equalsIgnoreCase(uri.getScheme())
            && base.getRawAuthority() != null
            && base.getRawAuthority().equalsIgnoreCase(uri.getRawAuthority());
    }

    /**
     * Keycloak builds some link targets relative to the server (UrlBean's
     * restart URL, a client's relative base URL); the contract's links are
     * absolute, like its actionUrl. A target that is not a valid URI is
     * dropped rather than failing the page.
     */
    private void absolutizeLinks(Map<String, Object> payload) {
        if (payload.get("links") instanceof List<?> links) {
            List<Map<String, Object>> absolute = new ArrayList<>();
            for (Object entry : links) {
                if (entry instanceof Map<?, ?> link && link.get("url") instanceof String url) {
                    String resolved = absoluteOrNull(url);
                    if (resolved != null) {
                        Map<String, Object> copy = new LinkedHashMap<>();
                        link.forEach((key, value) -> copy.put(String.valueOf(key), value));
                        copy.put("url", resolved);
                        absolute.add(copy);
                    }
                }
            }
            payload.put("links", absolute);
        }
        if (payload.get("restartPath") instanceof String restart) {
            payload.put("restartPath", absoluteOrNull(restart));
        }
    }

    private String absoluteOrNull(String url) {
        try {
            return absolute(URI.create(url)).toString();
        } catch (IllegalArgumentException e) {
            LOGGER.log(Level.WARNING, "Dropping login page link that is not a valid URI", e);
            return null;
        }
    }

    /** The form action as an absolute URI (see {@link #absolute(URI)}). */
    private URI absoluteActionUri() {
        return absolute(actionUri);
    }

    /**
     * Keycloak's HTML templates rely on the browser to resolve relative URLs
     * (the consent page's action, built by UrlBean, is relative); the JSON
     * contract always carries absolute ones. The request base URI already
     * reflects the frontend origin.
     */
    private URI absolute(URI uri) {
        if (uri == null || uri.isAbsolute()) {
            return uri;
        }
        var context = session.getContext();
        var uriInfo = context != null ? context.getUri() : null;
        URI base = uriInfo != null ? uriInfo.getBaseUri() : null;
        return base != null ? base.resolve(uri) : uri;
    }

    /**
     * Keycloak builds each page's model beans inside
     * {@code FreeMarkerLoginFormsProvider.createResponse}, between the common
     * attributes and the template render that the JSON path skips. Mirror
     * that construction, including any auth notes it sets, for every page whose
     * JSON builder reads a bean, so the JSON sees what the template would and
     * the step's action accepts what it posts. Re-check it against each
     * supported Keycloak release (docs/keycloak-upgrade-checklist.md, step 4).
     */
    private void addPageModel(LoginFormsPages page) {
        switch (page) {
            case OAUTH_GRANT -> attributes.put("oauth", new OAuthGrantBean(accessCode, client, clientScopesRequested));
            case LOGIN_CONFIG_TOTP -> {
                // The secret lives in an auth note so it survives re-renders;
                // UpdateTotp removes the note once the device is configured.
                TotpBean totp = new TotpBean(session, realm, user, totpUriBuilder(),
                    authenticationSession.getAuthNote("TOTP_SECRET_KEY"));
                authenticationSession.setAuthNote("TOTP_SECRET_KEY", totp.getTotpSecret());
                attributes.put("totp", totp);
            }
            case LOGIN_TOTP -> attributes.put("otpLogin",
                new TotpLoginBean(session, realm, user, selectedOtpCredentialId(attributes)));
            case LOGIN_RESET_OTP -> attributes.put("configuredOtpCredentials",
                new TotpLoginBean(session, realm, user, selectedOtpCredentialId(attributes)));
            case LOGIN_RECOVERY_AUTHN_CODES_INPUT -> attributes.put("recoveryAuthnCodesInputBean",
                new RecoveryAuthnCodeInputLoginBean(session, realm, user));
            case LOGIN_RECOVERY_AUTHN_CODES_CONFIG -> {
                // Keycloak stores the codes it shows in the auth session, and its
                // required action accepts only those back.
                RecoveryAuthnCodesBean recoveryCodes = new RecoveryAuthnCodesBean();
                attributes.put("recoveryAuthnCodesConfigBean", recoveryCodes);
                authenticationSession.setAuthNote(RecoveryAuthnCodesFormAuthenticator.GENERATED_RECOVERY_AUTHN_CODES_NOTE,
                    recoveryCodes.getGeneratedRecoveryAuthnCodesAsString());
                authenticationSession.setAuthNote(RecoveryAuthnCodesFormAuthenticator.GENERATED_AT_NOTE,
                    Long.toString(recoveryCodes.getGeneratedAt()));
            }
            // The certificate the authenticator read, as createResponse's X509_CONFIRM case builds it.
            case X509_CONFIRM -> attributes.put("x509", new X509ConfirmBean(formData));
            case LOGOUT_CONFIRM -> attributes.put("logoutConfirm", new LogoutConfirmBean(accessCode, authenticationSession));
            case FRONTCHANNEL_LOGOUT -> attributes.put("logout", new FrontChannelLogoutBean(session));
            case CODE -> attributes.put("code",
                new CodeBean(accessCode, messageType == MessageType.ERROR ? getFirstMessageUnformatted() : null));
            // login-verify-email.ftl reads user.email.
            case LOGIN_VERIFY_EMAIL -> {
                if (user != null && user.getEmail() != null) {
                    attributes.put(JsonBasicPageBuilder.VERIFY_EMAIL_ADDRESS, user.getEmail());
                }
            }
            // The IdP-linking pages read the brokered identity and the
            // provider's display name, which createResponse derives from the
            // authenticator's identityProviderBrokerCtx attribute.
            case LOGIN_IDP_LINK_CONFIRM, LOGIN_IDP_LINK_CONFIRM_OVERRIDE, LOGIN_IDP_LINK_EMAIL -> addBrokerModel();
            // The user-profile pages, as createResponse builds them.
            case REGISTER -> attributes.put("profile", new RegisterBean(formData, session));
            case LOGIN_UPDATE_PROFILE -> attributes.put("profile", new VerifyProfileBean(user, formData, session));
            case UPDATE_EMAIL -> attributes.put("profile", new EmailBean(user, formData, session));
            case IDP_REVIEW_USER_PROFILE -> {
                if (attributes.get("updateProfileCtx") instanceof UpdateProfileContext updateProfileContext) {
                    attributes.put("profile", new IdpReviewProfileBean(updateProfileContext, formData, session));
                }
            }
            default -> {
            }
        }
    }

    /**
     * The model a template's JSON builder reads that its caller does not set
     * as a form attribute. {@code link-idp-action.ftl}: the {@code idp_link}
     * action keeps the identity provider's alias as the action's parameter, a
     * client note on the auth session.
     */
    private void addTemplateModel(String form) {
        if ("link-idp-action.ftl".equals(form) && authenticationSession != null) {
            String alias = authenticationSession.getClientNote(Constants.KC_ACTION_PARAMETER);
            if (alias != null) {
                attributes.put(JsonBasicPageBuilder.LINK_IDP_ALIAS, alias);
            }
        }
    }

    /**
     * {@code createResponse}'s model for the IdP-linking pages:
     * {@code brokerContext}, {@code idpAlias} (the capitalized alias) and
     * {@code idpDisplayName} (the provider's display name, else that alias).
     */
    private void addBrokerModel() {
        if (!(attributes.get("identityProviderBrokerCtx") instanceof BrokeredIdentityContext broker)
            || broker.getIdpConfig() == null) {
            return;
        }
        String alias = ObjectUtil.capitalize(broker.getIdpConfig().getAlias());
        String displayName = ObjectUtil.isBlank(broker.getIdpConfig().getDisplayName())
            ? alias
            : broker.getIdpConfig().getDisplayName();
        attributes.put(JsonBasicPageBuilder.BROKER_CONTEXT, broker);
        attributes.put("idpAlias", alias);
        attributes.put(JsonBasicPageBuilder.IDP_DISPLAY_NAME, displayName);
    }

    /** Keycloak's private getTotpUriBuilder: the current request path and query. */
    private UriBuilder totpUriBuilder() {
        return uriInfo.getBaseUriBuilder()
            .path(uriInfo.getPath())
            .replaceQuery(uriInfo.getRequestUri().getQuery());
    }

    /**
     * The one definition of "wants JSON", shared with the response filter:
     * {@link Translations#wantsJson}, which treats {@code q=0} as not acceptable
     * (JAX-RS's {@code getAcceptableMediaTypes} does not).
     */
    private boolean wantsJson() {
        HttpHeaders headers = session.getContext().getRequestHeaders();
        return headers != null && Translations.wantsJson(headers.getHeaderString(HttpHeaders.ACCEPT));
    }

    private void populateCommonAttributes(LoginFormsPages page) throws IOException {
        Locale locale = session.getContext().resolveLocale(user);
        Theme theme = getTheme();
        Properties messagesBundle = handleThemeResources(theme, locale);
        handleMessages(locale, messagesBundle);

        UriBuilder baseUriBuilder = prepareBaseUriBuilder(detachedAuthSession);
        createCommonAttributes(theme, locale, messagesBundle, baseUriBuilder, page);
    }

    private Response buildJsonResponse(LoginFormsPages page, String pageAlias, String template, boolean spaRenderable) {
        Locale messageLocale = session.getContext().resolveLocale(user);
        Properties bundle = messageBundle(messageLocale);
        Function<FormMessage, String> formatter = message -> super.formatMessage(message, bundle, messageLocale);
        JsonPagePayloadBuilder builder = new JsonPagePayloadBuilder(snapshot(), formatter, bundle::containsKey);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("page", pageAlias);
        payload.put("contractVersion", CONTRACT_VERSION);
        URI action = absoluteActionUri();
        payload.put("actionUrl", action != null ? action.toString() : null);
        payload.put("messages", List.of());
        payload.put("fieldErrors", Map.of());
        payload.putAll(builder.build(page, template));
        Map<String, Object> withLocale = payload;
        FailOpen.afterAbort(BoundedLog.FILTERS, "Adding the locale block", "the page goes out without it", () -> {
            Map<String, Object> locale = JsonLocaleBlock.from(attributes.get(JsonLocaleBlock.ATTRIBUTE),
                JsonPageRouter.isResumable(pageAlias) && !onActionTokenFlow(), this::absoluteOrNull);
            if (locale != null) {
                withLocale.put("locale", locale);
            }
        });
        List<PageMessages.PageMessage> pageMessages = PageMessages.read(messages, messageType, formatter, bundle::containsKey);
        if ("info".equals(pageAlias) && !payload.containsKey("title")) {
            PageMessages.putTitle(payload, pageMessages);
        }
        if (carried != null) {
            FailOpen.afterAbort(BoundedLog.FILTERS, "Adding a page's saved messages", "the step renders without them", () ->
                PageMessages.addSaved(pageMessages, PageMessages.read(carried.messages(), carried.type(), formatter, bundle::containsKey)));
        }
        if (payload.get("actionUrl") instanceof String builderAction && !builderAction.isBlank()) {
            try {
                payload.put("actionUrl", absolute(URI.create(builderAction)).toString());
            } catch (IllegalArgumentException e) {
                // An action that is not a valid URI cannot be posted to; drop
                // it rather than turn the whole page into a raw 500.
                LOGGER.log(Level.WARNING, "Dropping login form action that is not a valid URI", e);
                payload.put("actionUrl", null);
            }
        }
        absolutizeLinks(payload);
        // Tell the SPA whether it can render this step. If not, browserUrl is
        // where to send the top-level browser so Keycloak renders it as HTML
        // (null when no safe re-render URL exists; show the messages instead).
        // A builder that finds the page cannot be completed after all (for
        // example a missing hidden code) downgrades it to "browser".
        boolean renderable = spaRenderable && !"browser".equals(payload.get("handoff"));
        if (!renderable && failsClosed()) {
            // No fallback to Keycloak's HTML: the client gets a
            // structured error instead of a page it cannot complete.
            payload = unavailablePayload(payload, pageAlias, spaRenderable ? "incomplete_page" : "unsupported_page");
            renderable = true;
        }
        PageMessages.place(payload, page, pageMessages);
        payload.put("handoff", renderable ? "spa" : "browser");
        payload.put("browserUrl", renderable ? null : reRenderUrl());
        if (renderable && "update-password".equals(pageAlias) && onActionTokenFlow()) {
            String resume = passwordRecoveryResumeUrl(action);
            if (resume != null) {
                payload.put("resumeUrl", resume);
            }
        }

        Response.ResponseBuilder responseBuilder = Response
            .status(status != null ? status : Response.Status.OK)
            .type(MediaType.APPLICATION_JSON_TYPE)
            .entity(payload);

        for (Map.Entry<String, String> entry : httpResponseHeaders.entrySet()) {
            responseBuilder.header(entry.getKey(), entry.getValue());
        }

        return responseBuilder.build();
    }

    /** Whether this realm fails closed on a page the JSON contract cannot complete ({@link PageFallbackPolicy}). */
    private boolean failsClosed() {
        String realmName = realm != null ? realm.getName() : null;
        return PageFallbackPolicy.resolve(realmName, realm != null ? realm::getAttribute : null) == PageFallbackPolicy.Mode.NONE;
    }

    /**
     * The {@code unavailable} page: the common envelope of the page that could
     * not be completed, its alias as {@code pageAlias}, and an error code.
     * {@code unsupported_page}: the contract has no form for the page.
     * {@code incomplete_page}: a contract page lacks something it needs in
     * this render. The {@code locale} block is kept; {@link PageMessages#place} adds Keycloak's messages.
     */
    static Map<String, Object> unavailablePayload(Map<String, Object> page, String pageAlias, String error) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("page", "unavailable");
        payload.put("contractVersion", CONTRACT_VERSION);
        payload.put("error", error);
        payload.put("pageAlias", pageAlias);
        for (String key : List.of("pageId", "template", "execution",
            "detachedAuthSession", "realm", "clientId", "locale")) {
            if (page.containsKey(key)) {
                payload.put(key, page.get(key));
            }
        }
        payload.put("messages", List.of());
        payload.put("fieldErrors", Map.of());
        payload.putIfAbsent("detachedAuthSession", false);
        return payload;
    }

    /** The body of the provider's own 5xx: an {@code unavailable} page with {@code render_failed}, valid against the schema. */
    static Map<String, Object> renderFailedPayload() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("page", "unavailable");
        payload.put("contractVersion", CONTRACT_VERSION);
        payload.put("error", "render_failed");
        payload.put("messages", List.of(Map.of("type", "error", "text", "Failed to render login form JSON.")));
        payload.put("fieldErrors", Map.of());
        payload.put("detachedAuthSession", false);
        payload.put("handoff", "spa");
        return payload;
    }

    /** The theme's messages with the realm's own, as Keycloak's {@code formatMessage(FormMessage)} loads them; once for the page. */
    private Properties messageBundle(Locale locale) {
        try {
            return handleThemeResources(getTheme(), locale);
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to load the login theme", e);
        }
    }

    private JsonProviderContext snapshot() {
        return new JsonProviderContext(
            execution,
            detachedAuthSession,
            accessCode,
            realm,
            client,
            absoluteActionUri(),
            formData,
            attributes,
            status,
            httpResponseHeaders
        );
    }
}
