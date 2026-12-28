package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.keycloak.models.KeycloakContext;
import org.keycloak.models.KeycloakSession;

final class JsonLoginFormsProviderFactoryTest {
    @Test
    void exposesFreemarkerIdAndHigherOrder() {
        JsonLoginFormsProviderFactory factory = new JsonLoginFormsProviderFactory();

        assertEquals("freemarker", factory.getId());
        assertEquals(1, factory.order());
    }

    @Test
    void createsJsonLoginFormsProvider() {
        JsonLoginFormsProviderFactory factory = new JsonLoginFormsProviderFactory();
        KeycloakSession session = mock(KeycloakSession.class);
        when(session.getContext()).thenReturn(mock(KeycloakContext.class));

        assertInstanceOf(JsonLoginFormsProvider.class, factory.create(session));
    }
}
