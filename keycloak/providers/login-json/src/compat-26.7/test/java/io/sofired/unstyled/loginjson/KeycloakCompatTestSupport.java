package io.sofired.unstyled.loginjson;

import static org.mockito.Mockito.when;

import org.keycloak.forms.login.freemarker.model.OAuthGrantBean;

/** Test stubs for the calls KeycloakCompat covers, in this Keycloak line's shape. */
final class KeycloakCompatTestSupport {
    private KeycloakCompatTestSupport() {
    }

    /** Stubs a mocked scope entry's dynamic-scope parameter. */
    static void stubScopeParameter(OAuthGrantBean.ClientScopeEntry scope, String parameter) {
        when(scope.getParameterizedScopeParameter()).thenReturn(parameter);
    }
}
