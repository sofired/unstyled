package io.sofired.unstyled.e2e;

import org.keycloak.Config;
import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.authentication.RequiredActionFactory;
import org.keycloak.authentication.RequiredActionProvider;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

/**
 * A custom required action, as a realm might add, that renders its own
 * template ({@code unstyled-e2e-custom.ftl}). The JSON contract has no form for it,
 * so it exercises the page fallback policy. Its form posts {@code confirm}.
 */
public final class CustomTemplateAction implements RequiredActionProvider, RequiredActionFactory {
    public static final String ID = "unstyled-e2e-custom-action";
    static final String TEMPLATE = "unstyled-e2e-custom.ftl";

    @Override
    public void evaluateTriggers(RequiredActionContext context) {
    }

    @Override
    public void requiredActionChallenge(RequiredActionContext context) {
        context.challenge(context.form().createForm(TEMPLATE));
    }

    @Override
    public void processAction(RequiredActionContext context) {
        if (context.getHttpRequest().getDecodedFormParameters().containsKey("confirm")) {
            context.success();
        } else {
            context.challenge(context.form().createForm(TEMPLATE));
        }
    }

    @Override
    public String getDisplayText() {
        return "Unstyled e2e custom step";
    }

    @Override
    public RequiredActionProvider create(KeycloakSession session) {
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

    @Override
    public String getId() {
        return ID;
    }
}
