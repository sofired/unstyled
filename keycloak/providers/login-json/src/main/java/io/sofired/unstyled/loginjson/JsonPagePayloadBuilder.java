package io.sofired.unstyled.loginjson;

import java.util.Map;
import java.util.function.Function;
import java.util.function.Predicate;
import org.keycloak.forms.login.LoginFormsPages;
import org.keycloak.models.utils.FormMessage;

final class JsonPagePayloadBuilder {
    private final JsonContractSupport support;
    private final JsonPageRouter router;

    JsonPagePayloadBuilder(JsonProviderContext context, Function<FormMessage, String> messageFormatter, Predicate<String> isKey) {
        this.support = new JsonContractSupport(context, messageFormatter, isKey);
        JsonBasicPageBuilder basicPages = new JsonBasicPageBuilder(context, support);
        JsonAuthenticatorPageBuilder authenticatorPages = new JsonAuthenticatorPageBuilder(context, support);
        this.router = new JsonPageRouter(basicPages, authenticatorPages);
    }

    /** The page's own part of the payload; {@link PageMessages} adds its messages. */
    Map<String, Object> build(LoginFormsPages page, String template) {
        return page == null ? router.buildTemplateDetails(template) : router.buildPageDetails(page);
    }
}
