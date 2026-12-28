package io.sofired.unstyled.loginjson;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.networknt.schema.Schema;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SpecificationVersion;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;

/**
 * Validates a value against a {@code $defs} entry of the published json-login-v1 schema with a
 * JSON Schema 2020-12 engine. The entry is validated as the root of a schema that carries the
 * published {@code $defs}, so the {@code #/$defs/...} references inside the schema resolve.
 * {@link #validatePayload} validates a whole page payload against the schema itself.
 */
final class TerminalStepSchema {
    // packages/contract/schema is a test resource directory (see the provider build).
    private static final String SCHEMA = "json-login-v1.schema.json";
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final SchemaRegistry REGISTRY = SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12);

    private final JsonNode document;
    private final JsonNode defs;

    TerminalStepSchema() throws IOException {
        try (InputStream in = TerminalStepSchema.class.getClassLoader().getResourceAsStream(SCHEMA)) {
            if (in == null) {
                throw new IOException(SCHEMA + " is not on the test classpath");
            }
            this.document = JSON.readTree(in);
            this.defs = document.path("$defs");
        }
    }

    /** The error messages of {@code value} against {@code $defs/<name>}; empty when it is valid. */
    List<String> validate(String name, Object value) {
        if (!defs.has(name)) {
            throw new IllegalArgumentException("The schema has no $defs/" + name);
        }
        ObjectNode root = JSON.createObjectNode();
        root.put("$schema", "https://json-schema.org/draft/2020-12/schema");
        root.put("$ref", "#/$defs/" + name);
        root.set("$defs", defs);
        Schema schema = REGISTRY.getSchema(root);
        return schema.validate(JSON.valueToTree(value)).stream().map(error -> error.getMessage()).toList();
    }

    /** The error messages of {@code payload} against the whole schema, a page payload; empty when it is valid. */
    List<String> validatePayload(Object payload) {
        Schema schema = REGISTRY.getSchema(document);
        return schema.validate(JSON.valueToTree(payload)).stream().map(error -> error.getMessage()).toList();
    }
}
