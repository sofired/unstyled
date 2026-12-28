package io.sofired.unstyled.loginjson;

import java.util.ArrayList;
import java.util.List;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;

/** A {@link BoundedLog} on a logger of its own, and what it wrote. */
final class LogCapture {
    private final List<LogRecord> records = java.util.Collections.synchronizedList(new ArrayList<>());
    private final Logger logger = Logger.getAnonymousLogger();
    private final BoundedLog log;

    LogCapture() {
        this(BoundedLog.MAX_MESSAGES);
    }

    LogCapture(int limit) {
        logger.setUseParentHandlers(false);
        logger.setLevel(Level.ALL);
        logger.addHandler(new Handler() {
            @Override
            public void publish(LogRecord record) {
                records.add(record);
            }

            @Override
            public void flush() {
            }

            @Override
            public void close() {
            }
        });
        log = new BoundedLog(logger, limit);
    }

    BoundedLog log() {
        return log;
    }

    List<LogRecord> records() {
        return records;
    }

    List<String> messages() {
        return records.stream().map(LogRecord::getMessage).toList();
    }

    List<Level> levels() {
        return records.stream().map(LogRecord::getLevel).toList();
    }
}
