package io.sofired.unstyled.loginjson;

import jakarta.ws.rs.core.MultivaluedMap;
import jakarta.ws.rs.core.Response;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.Map;
import org.keycloak.models.ClientModel;
import org.keycloak.models.RealmModel;

final class JsonProviderContext {
    private final String execution;
    private final boolean detachedAuthSession;
    private final String accessCode;
    private final RealmModel realm;
    private final ClientModel client;
    private final URI actionUri;
    private final MultivaluedMap<String, String> formData;
    private final Map<String, Object> attributes;
    private final Response.StatusType status;
    private final Map<String, String> httpResponseHeaders;

    JsonProviderContext(
        String execution,
        boolean detachedAuthSession,
        String accessCode,
        RealmModel realm,
        ClientModel client,
        URI actionUri,
        MultivaluedMap<String, String> formData,
        Map<String, Object> attributes,
        Response.StatusType status,
        Map<String, String> httpResponseHeaders
    ) {
        this.execution = execution;
        this.detachedAuthSession = detachedAuthSession;
        this.accessCode = accessCode;
        this.realm = realm;
        this.client = client;
        this.actionUri = actionUri;
        this.formData = formData;
        this.attributes = new LinkedHashMap<>(attributes);
        this.status = status;
        this.httpResponseHeaders = new LinkedHashMap<>(httpResponseHeaders);
    }

    String execution() {
        return execution;
    }

    boolean detachedAuthSession() {
        return detachedAuthSession;
    }

    String accessCode() {
        return accessCode;
    }

    RealmModel realm() {
        return realm;
    }

    ClientModel client() {
        return client;
    }

    URI actionUri() {
        return actionUri;
    }

    MultivaluedMap<String, String> formData() {
        return formData;
    }

    Map<String, Object> attributes() {
        return attributes;
    }

    Response.StatusType status() {
        return status;
    }

    Map<String, String> httpResponseHeaders() {
        return httpResponseHeaders;
    }

    <T> T findAttributeValue(Class<T> type) {
        for (Object value : attributes.values()) {
            if (type.isInstance(value)) {
                return type.cast(value);
            }
        }
        return null;
    }
}
