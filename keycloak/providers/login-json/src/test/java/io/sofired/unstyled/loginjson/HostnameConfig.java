package io.sofired.unstyled.loginjson;

/** {@link ConfigStub} for Keycloak's {@code hostname} option ({@code kc.spi-hostname--v2--hostname}). */
final class HostnameConfig {
    private HostnameConfig() {
    }

    /** Makes {@code scope("hostname", "v2").get("hostname")} answer {@code hostname} (null for unset). */
    static void set(String hostname) {
        ConfigStub.set("hostname", hostname, "hostname", "v2");
    }

    static void reset() {
        ConfigStub.reset();
    }
}
