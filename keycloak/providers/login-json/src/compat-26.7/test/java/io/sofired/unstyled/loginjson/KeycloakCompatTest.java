package io.sofired.unstyled.loginjson;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.mock;

import org.junit.jupiter.api.Test;
import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;

/** KeycloakCompat for this Keycloak line. */
class KeycloakCompatTest {

    @Test
    void readsTheDynamicScopeParameterThroughThisLinesAccessor() {
        OAuthGrantBean.ClientScopeEntry scope = mock(OAuthGrantBean.ClientScopeEntry.class);
        KeycloakCompatTestSupport.stubScopeParameter(scope, "order-42");
        assertEquals("order-42", KeycloakCompat.scopeParameter(scope));
    }

    @Test
    void aPlainScopeHasNoParameter() {
        assertNull(KeycloakCompat.scopeParameter(mock(OAuthGrantBean.ClientScopeEntry.class)));
    }
}
