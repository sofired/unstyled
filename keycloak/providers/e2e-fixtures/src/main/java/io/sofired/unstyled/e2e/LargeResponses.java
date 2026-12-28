package io.sofired.unstyled.e2e;

import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Response;
import org.keycloak.Config;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.services.resource.RealmResourceProvider;
import org.keycloak.services.resource.RealmResourceProviderFactory;

/**
 * Large, deterministic responses under {@code /realms/<realm>/unstyled-e2e-large/}, for the
 * pass-through spec (e2e/passthrough.spec.ts): the same bytes whether or not Unstyled's filters
 * run. {@code html/<bytes>} is a {@code text/html} {@code String} entity, the kind the terminal
 * filter reads to look for a form_post page; {@code json/<bytes>} is a JSON string of that size.
 */
public final class LargeResponses implements RealmResourceProviderFactory, RealmResourceProvider {
    public static final String ID = "unstyled-e2e-large";
    private static final int MAX_BYTES = 8 * 1024 * 1024;

    @Override
    public String getId() {
        return ID;
    }

    @Override
    public RealmResourceProvider create(KeycloakSession session) {
        return this;
    }

    @Override
    public Object getResource() {
        return this;
    }

    @Override
    public void init(Config.Scope config) {
    }

    @Override
    public void postInit(KeycloakSessionFactory factory) {
    }

    @Override
    public void close() {
    }

    @GET
    @Path("html/{bytes}")
    @Produces("text/html;charset=UTF-8")
    public Response html(@PathParam("bytes") int bytes) {
        return Response.ok(fill("<!doctype html><title>large</title><p>", "</p>", bytes)).build();
    }

    @GET
    @Path("json/{bytes}")
    @Produces("application/json")
    public Response json(@PathParam("bytes") int bytes) {
        return Response.ok(fill("{\"filler\":\"", "\"}", bytes)).build();
    }

    /** ASCII filler of exactly `bytes` bytes between a prefix and a suffix. */
    private static String fill(String prefix, String suffix, int bytes) {
        if (bytes < prefix.length() + suffix.length() || bytes > MAX_BYTES) {
            throw new jakarta.ws.rs.BadRequestException("bytes must be between " + (prefix.length() + suffix.length()) + " and " + MAX_BYTES);
        }
        StringBuilder out = new StringBuilder(bytes).append(prefix);
        for (int i = prefix.length(); i < bytes - suffix.length(); i++) {
            out.append((char) ('a' + i % 26));
        }
        return out.append(suffix).toString();
    }
}
