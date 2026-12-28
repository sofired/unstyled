package io.sofired.unstyled.loginjson;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import org.keycloak.Config;

/**
 * Stands in for Keycloak's configuration, which a running server fills from
 * its options. Keycloak's {@code Config} is static: always {@link #reset()}
 * after a test that sets it. It mutates that static, so every test that uses
 * it must run sequentially (JUnit's default; do not enable parallel execution).
 */
final class ConfigStub {
    private ConfigStub() {
    }

    /** Makes {@code Config.scope(scope...).get(key)} answer {@code value} (null for unset). */
    static void set(String key, String value, String... scope) {
        Config.Scope configScope = mock(Config.Scope.class);
        when(configScope.get(key)).thenReturn(value);
        Config.ConfigProvider provider = mock(Config.ConfigProvider.class);
        when(provider.scope(scope)).thenReturn(configScope);
        Config.init(provider);
    }

    /** Back to no configuration at all, as before the server has started. */
    static void reset() {
        try {
            var field = Config.class.getDeclaredField("configProvider");
            field.setAccessible(true);
            field.set(null, null);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
    }
}
