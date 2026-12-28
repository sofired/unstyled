package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.logging.Level;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class BoundedLogTest {
    @Test
    void aMessageIsLoggedOnce() {
        LogCapture capture = new LogCapture();
        for (int i = 0; i < 5; i++) {
            capture.log().log(Level.SEVERE, "same");
        }
        assertEquals(List.of("same"), capture.messages());
        assertEquals(List.of(Level.SEVERE), capture.levels());
    }

    @Test
    void afterTheBoundNothingIsLoggedExceptOneLineSayingSo() {
        LogCapture capture = new LogCapture();
        for (int i = 0; i < BoundedLog.MAX_MESSAGES * 3; i++) {
            capture.log().log(Level.WARNING, "message " + i);
        }
        // A message already logged stays quiet; a new one is dropped.
        capture.log().log(Level.WARNING, "message 0");
        capture.log().log(Level.WARNING, "message new");
        assertEquals(BoundedLog.MAX_MESSAGES + 1, capture.messages().size());
        assertEquals("message 0", capture.messages().get(0));
        assertEquals("message " + (BoundedLog.MAX_MESSAGES - 1), capture.messages().get(BoundedLog.MAX_MESSAGES - 1));
        assertEquals(BoundedLog.FULL, capture.messages().get(BoundedLog.MAX_MESSAGES));
    }

    @Test
    void theBoundIsHundred() {
        assertEquals(100, BoundedLog.MAX_MESSAGES);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "redirect to /realms/r/login-actions/action-token?key=abc",
        "the flow=%2Frealms%2Fr was refused",
        "token key=eyJ.abc",
        "what?",
        "the FLOW=x was refused",
        "Key=abc",
        "a %3F b",
        "a %3f b",
        "access_token=abc",
        "Token=abc",
        "session_code=abc",
        "EXECUTION=abc",
    })
    void aMessageWithAQueryAFlowOrATokenIsNeverWritten(String message) {
        LogCapture capture = new LogCapture();
        capture.log().log(Level.WARNING, message);
        assertEquals(List.of(BoundedLog.WITHHELD), capture.messages());
        assertFalse(capture.messages().get(0).contains("?"));
        assertFalse(capture.messages().get(0).contains("flow="));
        assertFalse(capture.messages().get(0).contains("key="));
    }

    @Test
    void controlCharactersCannotForgeALine() {
        LogCapture capture = new LogCapture();
        capture.log().log(Level.WARNING, "a\nSEVERE: forged\r\tline\0");
        assertEquals("a_SEVERE: forged__line_", capture.messages().get(0));
    }

    @Test
    void aLongMessageIsCutAndDistinctLongMessagesStillCountOnce() {
        LogCapture capture = new LogCapture();
        capture.log().log(Level.WARNING, "x".repeat(10_000));
        capture.log().log(Level.WARNING, "x".repeat(10_001));
        assertEquals(1, capture.messages().size());
        assertTrue(capture.messages().get(0).length() <= 300);
    }

    @Test
    void lineAndParagraphSeparatorsAndEveryKindOfControlAreReplaced() {
        LogCapture capture = new LogCapture();
        capture.log().log(Level.WARNING, "a\u2028b\u2029c\u007fd\u0085e\u0000f");
        assertEquals("a_b_c_d_e_f", capture.messages().get(0));
        LogCapture formatted = new LogCapture();
        formatted.log().log(Level.WARNING, "a\u202eb");
        assertEquals("a_b", formatted.messages().get(0));
    }

    @Test
    void theBoundHoldsWhenManyThreadsLogDistinctMessagesAtOnce() throws Exception {
        int limit = 10;
        LogCapture capture = new LogCapture(limit);
        int threads = 16;
        java.util.concurrent.CountDownLatch go = new java.util.concurrent.CountDownLatch(1);
        List<Thread> started = new java.util.ArrayList<>();
        for (int t = 0; t < threads; t++) {
            int id = t;
            Thread thread = new Thread(() -> {
                try {
                    go.await();
                } catch (InterruptedException e) {
                    return;
                }
                for (int i = 0; i < 50; i++) {
                    capture.log().log(Level.WARNING, "message " + id + "/" + i);
                }
            });
            started.add(thread);
            thread.start();
        }
        go.countDown();
        for (Thread thread : started) {
            thread.join();
        }
        synchronized (capture.records()) {
            assertEquals(limit + 1, capture.messages().size());
        }
        assertEquals(1, capture.messages().stream().filter(BoundedLog.FULL::equals).count());
    }
}
