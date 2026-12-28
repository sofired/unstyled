package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.core.MultivaluedMap;
import java.lang.reflect.Array;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;

final class JsonValueSanitizer {
    private static final int MAX_SERIALIZATION_DEPTH = 4;

    private JsonValueSanitizer() {
    }

    static Map<String, Object> sanitizeFormData(MultivaluedMap<String, String> data) {
        Map<String, Object> raw = simplifyMultivaluedMap(data);
        Map<String, Object> sanitized = new LinkedHashMap<>();

        for (Map.Entry<String, Object> entry : raw.entrySet()) {
            if (entry.getKey() == null) {
                continue;
            }

            if (isSensitiveField(entry.getKey())) {
                continue;
            }

            sanitized.put(entry.getKey(), entry.getValue());
        }

        return sanitized;
    }

    static Object simplify(Object value, int depth) {
        if (value == null) {
            return null;
        }
        if (depth >= MAX_SERIALIZATION_DEPTH) {
            return String.valueOf(value);
        }
        if (value instanceof String || value instanceof Number || value instanceof Boolean) {
            return value;
        }
        if (value instanceof URI uri) {
            return uri.toString();
        }
        if (value instanceof Enum<?> enumValue) {
            return enumValue.name();
        }
        if (value instanceof MultivaluedMap<?, ?> multivaluedMap) {
            return simplifyMultivaluedMap(multivaluedMap);
        }
        if (value instanceof Map<?, ?> mapValue) {
            Map<String, Object> result = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : mapValue.entrySet()) {
                if (entry.getKey() == null) {
                    continue;
                }
                Object simplified = simplify(entry.getValue(), depth + 1);
                if (simplified != null) {
                    result.put(String.valueOf(entry.getKey()), simplified);
                }
            }
            return result;
        }
        if (value instanceof Collection<?> collection) {
            List<Object> result = new ArrayList<>();
            for (Object item : collection) {
                Object simplified = simplify(item, depth + 1);
                if (simplified != null) {
                    result.add(simplified);
                }
            }
            return result;
        }
        if (value.getClass().isArray()) {
            int length = Array.getLength(value);
            List<Object> result = new ArrayList<>(length);
            for (int i = 0; i < length; i++) {
                Object simplified = simplify(Array.get(value, i), depth + 1);
                if (simplified != null) {
                    result.add(simplified);
                }
            }
            return result;
        }

        Package objectPackage = value.getClass().getPackage();
        if (objectPackage != null) {
            String packageName = objectPackage.getName();
            if (packageName.startsWith("org.keycloak.") || packageName.startsWith("jakarta.")) {
                return value.toString();
            }
        }

        return Objects.toString(value);
    }

    static Map<String, Object> simplifyMultivaluedMap(MultivaluedMap<?, ?> multivaluedMap) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (Map.Entry<?, ? extends List<?>> entry : multivaluedMap.entrySet()) {
            if (entry.getKey() == null) {
                continue;
            }

            List<?> values = entry.getValue();
            if (values == null || values.isEmpty()) {
                result.put(String.valueOf(entry.getKey()), null);
                continue;
            }

            if (values.size() == 1) {
                result.put(String.valueOf(entry.getKey()), simplify(values.get(0), 1));
            } else {
                List<Object> simplifiedValues = new ArrayList<>();
                for (Object value : values) {
                    simplifiedValues.add(simplify(value, 1));
                }
                result.put(String.valueOf(entry.getKey()), simplifiedValues);
            }
        }

        return result;
    }

    private static boolean isSensitiveField(String key) {
        String normalized = key.toLowerCase(Locale.ROOT);
        return normalized.contains("password")
            || normalized.contains("secret")
            || normalized.contains("token")
            || normalized.contains("credential");
    }
}
