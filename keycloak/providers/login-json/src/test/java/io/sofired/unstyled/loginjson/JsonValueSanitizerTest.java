package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.MultivaluedHashMap;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class JsonValueSanitizerTest {
    @Test
    void sanitizeFormDataRedactsSensitiveFields() {
        MultivaluedHashMap<String, String> formData = new MultivaluedHashMap<>();
        formData.add("username", "flowuser");
        formData.add("password", "secret");
        formData.add("apiToken", "hidden");
        formData.add("credentialId", "hidden");
        formData.add("clientSecret", "hidden");
        formData.add("TOTPSECRET", "hidden");
        formData.add("note", "keep");

        Map<String, Object> sanitized = JsonValueSanitizer.sanitizeFormData(formData);

        assertEquals("flowuser", sanitized.get("username"));
        assertEquals("keep", sanitized.get("note"));
        assertFalse(sanitized.containsKey("password"));
        assertFalse(sanitized.containsKey("apiToken"));
        assertFalse(sanitized.containsKey("credentialId"));
        assertFalse(sanitized.containsKey("clientSecret"));
        assertFalse(sanitized.containsKey("TOTPSECRET"));
    }

    @Test
    void simplifyHandlesNestedMapsCollectionsArraysAndUris() {
        Object simplified = JsonValueSanitizer.simplify(Map.of(
            "uri", URI.create("http://localhost/test"),
            "items", List.of("alpha", List.of("beta")),
            "numbers", new int[] { 1, 2, 3 }
        ), 0);

        assertInstanceOf(Map.class, simplified);
        @SuppressWarnings("unchecked")
        Map<String, Object> result = (Map<String, Object>) simplified;
        assertEquals("http://localhost/test", result.get("uri"));
        assertEquals(List.of("alpha", List.of("beta")), result.get("items"));
        assertEquals(List.of(1, 2, 3), result.get("numbers"));
    }

    @Test
    void simplifyFallsBackToStringForJakartaTypes() {
        assertEquals("application/json", JsonValueSanitizer.simplify(MediaType.APPLICATION_JSON_TYPE, 0));
    }

    @Test
    void simplifyRespectsMaxDepth() {
        Object simplified = JsonValueSanitizer.simplify(List.of(List.of(List.of(List.of(List.of("deep"))))), 0);

        assertEquals(List.of(List.of(List.of(List.of("[deep]")))), simplified);
    }

    @Test
    void simplifyMultivaluedMapHandlesSingleMultipleAndEmptyValues() {
        MultivaluedHashMap<String, Object> values = new MultivaluedHashMap<>();
        values.add("single", "value");
        values.add("multi", "one");
        values.add("multi", "two");
        values.put("empty", List.of());

        Map<String, Object> simplified = JsonValueSanitizer.simplifyMultivaluedMap(values);

        assertEquals("value", simplified.get("single"));
        assertEquals(List.of("one", "two"), simplified.get("multi"));
        assertTrue(simplified.containsKey("empty"));
        assertNull(simplified.get("empty"));
    }
}
