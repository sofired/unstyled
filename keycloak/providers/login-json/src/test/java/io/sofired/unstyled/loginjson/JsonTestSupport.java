package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import jakarta.ws.rs.core.MultivaluedHashMap;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.AuthenticationSelectionOption;
import org.keycloak.credential.CredentialTypeMetadata;
import org.keycloak.credential.CredentialTypeMetadata.Category;
import org.keycloak.models.AuthenticationExecutionModel;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;

final class JsonTestSupport {
    private JsonTestSupport() {
    }

    static JsonProviderContext context(
        String execution,
        boolean detachedAuthSession,
        String accessCode,
        RealmModel realm,
        ClientModel client,
        URI actionUri,
        MultivaluedHashMap<String, String> formData,
        Map<String, Object> attributes
    ) {
        return new JsonProviderContext(
            execution,
            detachedAuthSession,
            accessCode,
            realm,
            client,
            actionUri,
            formData,
            attributes,
            null,
            Map.of()
        );
    }

    static RealmModel realm(String name, boolean loginWithEmailAllowed, boolean registrationEmailAsUsername) {
        RealmModel realm = mock(RealmModel.class);
        when(realm.getName()).thenReturn(name);
        when(realm.isLoginWithEmailAllowed()).thenReturn(loginWithEmailAllowed);
        when(realm.isRegistrationEmailAsUsername()).thenReturn(registrationEmailAsUsername);
        when(realm.isRegistrationAllowed()).thenReturn(true);
        when(realm.isRememberMe()).thenReturn(false);
        when(realm.isResetPasswordAllowed()).thenReturn(true);
        when(realm.isVerifyEmail()).thenReturn(false);
        return realm;
    }

    static ClientModel client(String clientId) {
        ClientModel client = mock(ClientModel.class);
        when(client.getClientId()).thenReturn(clientId);
        return client;
    }

    static AuthenticationSelectionOption selection(
        String executionId,
        String displayName,
        String helpText,
        String iconCssClass
    ) throws Exception {
        KeycloakSession session = sessionProxy();
        AuthenticationExecutionModel execution = new AuthenticationExecutionModel();
        execution.setId(executionId);
        execution.setAuthenticator(executionId);

        AuthenticationSelectionOption option = new AuthenticationSelectionOption(session, execution);
        setField(
            option,
            "credentialTypeMetadata",
            CredentialTypeMetadata.builder()
                .type(executionId)
                .displayName(displayName)
                .helpText(helpText)
                .iconCssClass(iconCssClass)
                .removeable(true)
                .category(Category.TWO_FACTOR)
                .build(session)
        );
        return option;
    }

    private static KeycloakSession sessionProxy() {
        KeycloakContext context = mock(KeycloakContext.class);
        return (KeycloakSession) Proxy.newProxyInstance(
            JsonTestSupport.class.getClassLoader(),
            new Class<?>[] { KeycloakSession.class },
            (proxy, method, args) -> switch (method.getName()) {
                case "getContext" -> context;
                case "getProvider" -> mock(Authenticator.class);
                case "close" -> null;
                default -> defaultValue(method.getReturnType());
            }
        );
    }

    private static Object defaultValue(Class<?> returnType) {
        if (!returnType.isPrimitive()) {
            return null;
        }
        if (returnType == boolean.class) {
            return false;
        }
        if (returnType == int.class) {
            return 0;
        }
        if (returnType == long.class) {
            return 0L;
        }
        if (returnType == double.class) {
            return 0d;
        }
        if (returnType == float.class) {
            return 0f;
        }
        if (returnType == short.class) {
            return (short) 0;
        }
        if (returnType == byte.class) {
            return (byte) 0;
        }
        if (returnType == char.class) {
            return (char) 0;
        }
        return null;
    }

    private static void setField(Object target, String fieldName, Object value) throws Exception {
        Field field = findField(target.getClass(), fieldName);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static Field findField(Class<?> type, String fieldName) throws Exception {
        Class<?> current = type;
        while (current != null) {
            try {
                return current.getDeclaredField(fieldName);
            } catch (NoSuchFieldException ignored) {
                current = current.getSuperclass();
            }
        }
        throw new NoSuchFieldException(fieldName);
    }

    /**
     * Asserts that the page has a non-empty {@code secondaryActions} list and that every entry
     * validates against the published schema's {@code $defs/secondaryAction}.
     */
    static void assertSecondaryActionsMatchSchema(Map<String, Object> page) {
        Object actions = page.get("secondaryActions");
        assertTrue(actions instanceof List<?> list && !list.isEmpty(), "the page carries no secondaryActions: " + actions);
        TerminalStepSchema schema;
        try {
            schema = new TerminalStepSchema();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        for (Object entry : (List<?>) actions) {
            assertEquals(List.of(), schema.validate("secondaryAction", entry), "secondaryActions entry " + entry);
        }
    }
}
