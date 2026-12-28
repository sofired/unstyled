package io.sofired.unstyled.e2e;

import jakarta.annotation.Priority;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ContainerRequestFilter;
import jakarta.ws.rs.container.ContainerResponseContext;
import jakarta.ws.rs.container.ContainerResponseFilter;
import jakarta.ws.rs.ext.Provider;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.keycloak.http.HttpResponse;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.utils.KeycloakSessionUtil;

/**
 * Makes one of Unstyled's filters fail inside its fail-open boundary, on a request that asks for it.
 * The e2e stack mounts this JAR; the provider JAR has no such switch.
 *
 * <p>A request carrying {@value #HEADER} names the filter to break, {@value #TERMINAL} or
 * {@value #ACTION_TOKEN}, and a run marker: {@code terminal;run=<id>}. A header that does not read
 * that way (another filter name, no marker, a marker with other characters than letters, digits and
 * hyphens) is ignored. A Keycloak object the filter calls is replaced in the session's context by
 * a proxy that behaves as the real one, except that a call made from that filter's own frames throws
 * a {@link NoSuchMethodError}, which is what a Keycloak release that changes a method the filter
 * calls would cause. Keycloak's own code and the other filter see the real object.
 *
 * <p>Unstyled logs a failure once per distinct message per Keycloak run, and the message names the
 * exception's class and first stack frame, never its message. The error's single stack frame is
 * therefore named after the run marker, so each run's failure is a distinct message that logs once,
 * and a test can find its own line among those of earlier runs.
 * <ul>
 *   <li>{@value #TERMINAL}: the session's {@code HttpResponse}. The terminal filter has already
 *   changed the status, entity and headers when it sets {@code Cache-Control} there, so this fails
 *   it after its work, and Keycloak's response has to be put back.</li>
 *   <li>{@value #ACTION_TOKEN}: the context's realm. The action-token filter reads the realm
 *   before it answers, so this fails it before it changes anything.</li>
 * </ul>
 *
 * <p>Unstyled's filters have priority 100. Request filters run in ascending priority order and
 * response filters in descending order, so this request filter has priority 50 and the response
 * filter ({@link OnResponse}) 200: each runs just before the Unstyled filter of its phase.
 */
@Provider
@Priority(50)
public final class FilterFailure implements ContainerRequestFilter {
    public static final String HEADER = "X-E2E-Fail-Filter";
    public static final String TERMINAL = "terminal";
    public static final String ACTION_TOKEN = "action-token";

    private static final String TERMINAL_FILTER = "io.sofired.unstyled.loginjson.TerminalResponseFilter";
    private static final String ACTION_TOKEN_FILTER = "io.sofired.unstyled.loginjson.ActionTokenRequestFilter";
    /** The calls that put a header on the session's response. */
    private static final Set<String> HEADER_WRITES = Set.of("setHeader", "addHeader");

    @Override
    public void filter(ContainerRequestContext request) {
        String marker = markerFor(ACTION_TOKEN, request.getHeaderString(HEADER));
        if (marker != null) {
            KeycloakContext context = context();
            RealmModel realm = context == null ? null : context.getRealm();
            if (realm != null) {
                context.setRealm(failing(RealmModel.class, realm, ACTION_TOKEN_FILTER, name -> true, marker));
            }
        }
    }

    /** The response phase, ordered to run before Unstyled's response filter. */
    @Provider
    @Priority(200)
    public static final class OnResponse implements ContainerResponseFilter {
        @Override
        public void filter(ContainerRequestContext request, ContainerResponseContext response) {
            String marker = markerFor(TERMINAL, request.getHeaderString(HEADER));
            if (marker != null) {
                KeycloakContext context = context();
                HttpResponse httpResponse = context == null ? null : context.getHttpResponse();
                if (httpResponse != null) {
                    context.setHttpResponse(failing(HttpResponse.class, httpResponse, TERMINAL_FILTER, HEADER_WRITES::contains, marker));
                }
            }
        }
    }

    private static KeycloakContext context() {
        KeycloakSession session = KeycloakSessionUtil.getKeycloakSession();
        return session == null ? null : session.getContext();
    }

    private static final Pattern REQUEST = Pattern.compile("([a-z-]+);run=([A-Za-z0-9-]{1,64})");

    /** The run marker when the header asks for `filter`, else null: any other or malformed header is ignored. */
    static String markerFor(String filter, String header) {
        if (header == null) {
            return null;
        }
        Matcher matcher = REQUEST.matcher(header.trim());
        return matcher.matches() && matcher.group(1).equals(filter) ? matcher.group(2) : null;
    }

    private static <T> T failing(Class<T> type, T target, String filterClass, Predicate<String> methods, String marker) {
        InvocationHandler handler = (proxy, method, args) -> {
            if (method.getDeclaringClass() != Object.class && methods.test(method.getName()) && calledFrom(filterClass)) {
                NoSuchMethodError error = new NoSuchMethodError("e2e: " + method.getName() + " is not there");
                // The log names the first frame, so the marker goes there.
                error.setStackTrace(new StackTraceElement[] {
                    new StackTraceElement(FilterFailure.class.getName(), "failed-run-" + marker, "FilterFailure.java", 1)});
                throw error;
            }
            try {
                return method.invoke(target, args);
            } catch (InvocationTargetException e) {
                throw e.getCause();
            }
        };
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, handler));
    }

    private static boolean calledFrom(String className) {
        return StackWalker.getInstance().walk(frames -> frames.anyMatch(frame -> frame.getClassName().equals(className)));
    }
}
