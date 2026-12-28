# Installing, swapping and rolling back a release

A release is one provider JAR per supported Keycloak minor, which you add to
your own Keycloak, and the [client helper](../packages/client/README.md) on npm
at the same version, which a login SPA can use. The steps below are for the JAR;
the SPA's are in [The client helper](#the-client-helper). What changed in each
release is in the [changelog](../CHANGELOG.md).

## Install or upgrade

When you upgrade, deploy any login SPA changes the release needs before the JAR
or with it, as
[The client helper and the provider](versioning.md#the-client-helper-and-the-provider)
explains.

1. Download the JAR for your Keycloak's minor from the GitHub release
   (`unstyled-keycloak-26.7-<version>.jar` for Keycloak 26.7.x), and the release's
   `SHA256SUMS`. Check the JAR with `sha256sum --ignore-missing -c SHA256SUMS`.
   The JAR for another minor is not supported.
2. Put it in Keycloak's `providers/` directory. When upgrading, remove the
   previous Unstyled JAR in the same step, so only one is installed.
3. Run `kc.sh build`, then restart Keycloak.
4. Check it worked: `unstyled` is in the realm's **Login theme** list, and,
   for a realm using that theme, an authorization request
   (`GET /realms/<realm>/protocol/openid-connect/auth?client_id=<client>&response_type=code&redirect_uri=<uri>`)
   with `Accept: application/json` answers with a payload that carries
   `"contractVersion": "json-login-v1"`.

The build is not optional for `start --optimized`: Keycloak refuses to start
when a provider JAR was added after the last build. A plain `start` rebuilds on
its own, at the cost of a slower start. `kc.sh build` must use the same
build-time options as the start that follows it. In a container, copy the JAR
and run the build in the image build, not in a running container. Both are in
Keycloak's guide to
[optimizing the startup](https://www.keycloak.org/server/configuration#_optimize_the_keycloak_startup)
and its [container guide](https://www.keycloak.org/server/containers#_building_the_container_image).

The first time, also select the `unstyled` login theme on each realm that
should serve JSON, and set the SPA address: the realm attribute
`unstyled.loginUiUrl`, or the environment variable `UNSTYLED_LOGIN_UI_URL`
(`UNSTYLED_LOGIN_UI_URL_<REALM>` for one realm). The page fallback is the realm
attribute `unstyled.pageFallback`, or `UNSTYLED_PAGE_FALLBACK`
(`UNSTYLED_PAGE_FALLBACK_<REALM>` for one realm).

A restart is an outage for a single node. In a cluster, swap one node at a time
and expect both JAR versions to run side by side until the last one is done.

## Roll back

1. Get the previous release's JAR for your minor, from its GitHub release or
   from your own copy, and check it as in step 1 of Install or upgrade. When you
   upgrade, keep the JAR you are replacing.
2. Remove the current Unstyled JAR from `providers/`.
3. Copy in the previous JAR.
4. Run `kc.sh build`, then restart Keycloak, and check it as in step 4 above.

A rollback leaves Unstyled's settings in place: the realm's theme, its realm
attributes (`unstyled.loginUiUrl`, `unstyled.pageFallback`) and any
`UNSTYLED_*` environment variables on the server.

## The client helper

The client helper is part of your login SPA, not of Keycloak. Install, upgrade
or roll it back with npm, then build and deploy the SPA:

```bash
npm install @sofired/unstyled-keycloak-client@<version>
```

It doesn't have to be the same version as the provider JAR. When you upgrade
both, deploy the SPA first or together with the JAR, not after it; when you roll
both back, roll the JAR back first, so an older SPA never meets a newer provider.
[The client helper and the provider](versioning.md#the-client-helper-and-the-provider)
says why.

## Turn Unstyled off

Your login SPA can no longer sign anyone in once Unstyled is off, because
Keycloak serves its own HTML pages again.

Unstyled acts for a request whose login theme sets the theme property
`unstyledJson=true`, which the `unstyled` theme sets and a child theme inherits.
Keycloak picks the theme from the client's **Login theme** override first, then
the realm's, then the server default. So switch the realm and every client that
overrides it to a theme without that property, such as one of Keycloak's own.
The gate reads the theme on each request, so no restart is needed. The
action-token filter does not know the client and judges by the realm's theme
alone.

## Upgrading Keycloak

Install the new Keycloak and the JAR for its minor together; never run a new
Keycloak with another minor's JAR. A Keycloak minor upgrade migrates the
database, and that is one-way: restoring the backup is the only way back, and
it loses everything written since, users, sessions and events included. Back up
the database before you start. Keycloak's own steps are in its
[upgrading guide](https://www.keycloak.org/docs/latest/upgrading/index.html),
and the checks Unstyled itself makes for a new minor are in the
[Keycloak upgrade checklist](keycloak-upgrade-checklist.md).
