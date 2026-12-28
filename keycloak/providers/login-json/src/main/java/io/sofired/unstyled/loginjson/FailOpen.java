package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.container.ContainerResponseContext;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.MultivaluedHashMap;
import jakarta.ws.rs.core.MultivaluedMap;
import java.lang.annotation.Annotation;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;
import java.util.Locale;
import java.util.logging.Level;

/**
 * Lets Keycloak's own response through when one of Unstyled's filters fails.
 * A filter that breaks must not turn a working login into an error, so every
 * filter runs its work through here: on any {@link Throwable} but a
 * {@link VirtualMachineError} the failure is logged once and the response is
 * put back as Keycloak built it. A {@code VirtualMachineError} (out of memory,
 * stack overflow) is rethrown: the JVM is in no state to carry on quietly.
 *
 * <p>The response is copied before the work starts, and the copy is what is
 * put back, so the work may change its status and headers freely. The entity
 * is kept by reference, not copied: the work must replace it (with
 * {@code setEntity}), never mutate or consume it, or there is nothing to put
 * back. Fetch the header map after calling {@code setEntity}, not before:
 * Keycloak's RESTEasy Reactive builds a new response in {@code setEntity}, and
 * edits to a map fetched earlier are lost. State kept outside
 * the JAX-RS response (the session's own {@code HttpResponse}, for instance)
 * is not part of the copy: the work registers an undo for it with
 * {@link Undo#onFailure}.
 *
 * <p>The provider emits no {@code X-Unstyled-*} header. As defence in depth,
 * whatever happens, none is left on a response this class handles, after a
 * failure (restore and undo included): should a header of that name ever
 * appear, it must not reach a client even when the response goes out
 * untranslated.
 *
 * <p>The log line names the filter's job and the exception's class and first
 * stack frame, never its message: messages quote URLs.
 */
final class FailOpen {
    private FailOpen() {
    }

    /** Work that may fail. */
    @FunctionalInterface
    interface Work {
        void run() throws Exception;
    }

    /** Work on a response that may fail, and can register how to undo what it changes elsewhere. */
    @FunctionalInterface
    interface ResponseWork {
        void run(Undo undo) throws Exception;
    }

    /** Collects what to undo, outside the JAX-RS response, if the work fails. */
    static final class Undo {
        private final List<Runnable> actions = new ArrayList<>();

        void onFailure(Runnable action) {
            actions.add(action);
        }

        private void run(BoundedLog log, String what) {
            for (int i = actions.size() - 1; i >= 0; i--) {
                try {
                    actions.get(i).run();
                } catch (Throwable t) {
                    rethrowFatal(t);
                    safeLog(log, what + ": undoing a change failed " + describe(t));
                }
            }
        }
    }

    /** Runs request-side work, which changes nothing until it aborts the request as its last step. */
    static void request(BoundedLog log, String what, Work work) {
        try {
            work.run();
        } catch (Throwable t) {
            rethrowFatal(t);
            keepInterrupt(t);
            safeLog(log, what + " failed " + describe(t) + "; the request goes to Keycloak unchanged");
        }
    }

    /**
     * Runs a step that follows a successful {@code abortWith}. After an abort the request is not Keycloak's
     * to answer, so a failure here must not claim it is: the log says what went out instead.
     * The aborted response still goes out. For the action-token hand-off that means a 303 with
     * Keycloak's own single Cache-Control line rather than {@code no-store}: the guarantee holds
     * unless this replacement fails, and that failure is logged.
     */
    static void afterAbort(BoundedLog log, String what, String outcome, Work work) {
        try {
            work.run();
        } catch (Throwable t) {
            rethrowFatal(t);
            keepInterrupt(t);
            safeLog(log, what + " failed " + describe(t) + "; " + outcome);
        }
    }

    /**
     * Runs response-side work, putting the response back as it was if the work
     * fails. Whatever the outcome (success, failure or no change) no
     * {@code X-Unstyled-*} header is left on the response. The provider emits
     * none; this is the defence in depth, should one ever appear.
     */
    static void response(BoundedLog log, String what, ContainerResponseContext response, ResponseWork work) {
        Snapshot snapshot = null;
        Undo undo = new Undo();
        String failure = null;
        try {
            snapshot = Snapshot.of(response);
            work.run(undo);
        } catch (Throwable t) {
            rethrowFatal(t);
            keepInterrupt(t);
            failure = what + " failed " + describe(t) + "; Keycloak's response goes out unchanged";
            // Put things back and strip first: a logger that throws must not skip them.
            if (snapshot != null) {
                snapshot.restore(response, log, what);
            }
            undo.run(log, what);
        }
        stripMarkers(response, log, what);
        if (failure != null) {
            safeLog(log, failure);
        }
    }

    /**
     * Runs provider-side work that builds a replacement response, and answers
     * {@code fallback} (Keycloak's own response) if it fails. Nothing the work
     * does may change state outside the value it returns until its last step.
     */
    static <T> T supply(BoundedLog log, String what, Supplier<T> work, T fallback) {
        try {
            return work.get();
        } catch (Throwable t) {
            rethrowFatal(t);
            keepInterrupt(t);
            safeLog(log, what + " failed " + describe(t) + "; Keycloak's response goes out unchanged");
            return fallback;
        }
    }

    /** A log call that cannot throw: a broken logger must not decide what a client gets. */
    private static void safeLog(BoundedLog log, String message) {
        try {
            log.log(Level.WARNING, message);
        } catch (Throwable t) {
            rethrowFatal(t);
        }
    }

    /** Nothing named X-Unstyled-* leaves on a response handled here, whatever else went wrong. */
    static void stripMarkers(ContainerResponseContext response, BoundedLog log, String what) {
        try {
            response.getHeaders().keySet().removeIf(name -> name.toLowerCase(Locale.ROOT).startsWith("x-unstyled-"));
        } catch (Throwable t) {
            rethrowFatal(t);
            safeLog(log, what + ": removing the markers failed " + describe(t));
        }
    }

    private static void keepInterrupt(Throwable t) {
        if (t instanceof InterruptedException) {
            Thread.currentThread().interrupt();
        }
    }

    static void rethrowFatal(Throwable t) {
        if (t instanceof VirtualMachineError error) {
            throw error;
        }
    }

    /** "(IllegalStateException at io.sofired.Foo.bar:12)": where, never why. */
    static String describe(Throwable t) {
        StackTraceElement[] stack = t.getStackTrace();
        String where = stack.length == 0 ? "" : " at " + stack[0].getClassName() + "." + stack[0].getMethodName() + ":" + stack[0].getLineNumber();
        return "(" + t.getClass().getName() + where + ")";
    }

    /** Everything a translation can change in the response. */
    private record Snapshot(int status, Object entity, Annotation[] annotations, MediaType type,
        MultivaluedMap<String, Object> headers) {
        static Snapshot of(ContainerResponseContext response) {
            return new Snapshot(response.getStatus(), response.getEntity(), response.getEntityAnnotations(),
                response.getMediaType(), new MultivaluedHashMap<>(response.getHeaders()));
        }

        /** Each part in its own try: one that cannot be put back does not stop the others. Entity first, then headers, then status. */
        void restore(ContainerResponseContext response, BoundedLog log, String what) {
            attempt(log, what, "the entity", () -> response.setEntity(entity, annotations, type));
            attempt(log, what, "the headers", () -> {
                response.getHeaders().clear();
                response.getHeaders().putAll(new MultivaluedHashMap<>(headers));
            });
            attempt(log, what, "the status", () -> response.setStatus(status));
        }

        private static void attempt(BoundedLog log, String what, String part, Runnable restore) {
            try {
                restore.run();
            } catch (Throwable t) {
                rethrowFatal(t);
                safeLog(log, what + ": restoring " + part + " failed " + describe(t));
            }
        }
    }
}
