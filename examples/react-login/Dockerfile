# The example, built from a clean checkout and served by the edge. The build
# context is the repository root (compose.yml and compose/docker-compose.react-login.yml
# set it); Dockerfile.dockerignore keeps the context to what the build reads.
#
# Stage "build" installs the workspace, builds the client, then the example.
# Stage "edge" is the stock nginx image of compose/docker-compose.yml (a test in
# e2e/scripts/edge-image.test.ts keeps the two tags equal), with the built
# files at /srv/login-ui, where the edge's nginx.conf serves /login from.
FROM node:22.24.0 AS build
WORKDIR /w
COPY package.json package-lock.json ./
COPY e2e/package.json e2e/
COPY packages/contract/package.json packages/contract/
COPY packages/client/package.json packages/client/
COPY examples/react-login/package.json examples/react-login/
RUN npm ci --ignore-scripts
COPY packages packages
COPY examples examples
RUN npm run build --workspace @sofired/unstyled-react-login-example

FROM nginx:1.31.11-alpine AS edge
COPY --from=build /w/examples/react-login/dist /srv/login-ui
