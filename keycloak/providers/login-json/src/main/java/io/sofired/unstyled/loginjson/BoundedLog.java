package io.sofired.unstyled.loginjson;

import java.util.HashSet;
import java.util.Set;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * The log of Unstyled's request and response filters. Each distinct message is
 * written once, and after {@value #MAX_MESSAGES} distinct messages nothing
 * more is written (one line says so), so a stream of hostile requests cannot
 * flood the server log.
 *
 * <p>The bound is per JVM and permanent: there is no reset, so a server that
 * has logged 100 distinct messages logs nothing more from the filters until it
 * restarts. The check and the add are one atomic step, so the bound holds
 * under concurrent requests.
 *
 * <p>A filter handles URLs that carry action tokens and flow values, so no
 * line may carry a query string, a {@code flow} value or a token. The real
 * guarantee is that callers describe a problem with fixed text and, at most, a
 * class name. As a backstop only, a message that still contains {@code ?},
 * {@code flow=} or {@code key=} is replaced by {@link #WITHHELD}. Control
 * characters, line and paragraph separators are replaced, so a request cannot
 * forge a log line.
 */
final class BoundedLog {
    static final int MAX_MESSAGES = 100;
    static final String WITHHELD = "A log message was withheld because it contained a query string, a flow value or a token.";
    static final String FULL = "The Unstyled filters have logged " + MAX_MESSAGES + " distinct messages; no more will be logged.";
    private static final int MAX_LENGTH = 300;
    /** What a query string, a flow value or a token looks like once its "?" is gone (or encoded). */
    private static final java.util.List<String> BACKSTOP =
        java.util.List.of("flow=", "key=", "%3f", "token=", "session_code=", "execution=");

    /** The log every filter shares. */
    static final BoundedLog FILTERS = new BoundedLog(Logger.getLogger("io.sofired.unstyled.loginjson.filters"), MAX_MESSAGES);

    private final Logger logger;
    private final int limit;
    private final Set<String> seen = new HashSet<>();
    private boolean fullReported;

    BoundedLog(Logger logger, int limit) {
        this.logger = logger;
        this.limit = limit;
    }

    Logger logger() {
        return logger;
    }

    void log(Level level, String message) {
        String line = clean(message);
        String write = null;
        Level writeLevel = level;
        synchronized (this) {
            if (seen.size() >= limit) {
                if (!seen.contains(line) && !fullReported) {
                    fullReported = true;
                    write = FULL;
                    writeLevel = Level.WARNING;
                }
            } else if (seen.add(line)) {
                write = line;
            }
        }
        if (write != null) {
            logger.log(writeLevel, write);
        }
    }

    private static String clean(String message) {
        String lower = message.toLowerCase(java.util.Locale.ROOT);
        if (message.indexOf('?') >= 0 || BACKSTOP.stream().anyMatch(lower::contains)) {
            return WITHHELD;
        }
        StringBuilder out = new StringBuilder(Math.min(message.length(), MAX_LENGTH));
        for (int i = 0; i < message.length() && i < MAX_LENGTH; i++) {
            char c = message.charAt(i);
            out.append(unsafe(c) ? '_' : c);
        }
        return out.toString();
    }

    /** A control character (C0, DEL, C1 such as U+0085), a format character (such as U+202E, which reverses text) or a line or paragraph separator (U+2028, U+2029). */
    private static boolean unsafe(char c) {
        int type = Character.getType(c);
        return type == Character.CONTROL || type == Character.FORMAT || type == Character.LINE_SEPARATOR
            || type == Character.PARAGRAPH_SEPARATOR;
    }
}
