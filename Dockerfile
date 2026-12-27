FROM node:24-bookworm-slim AS build
WORKDIR /srv
COPY . .
RUN npm ci --ignore-scripts --no-audit
ARG VITE_OIDC_AUTHORITY
ARG VITE_OIDC_CLIENT_ID
ARG VITE_OIDC_AUDIENCE
ARG VITE_OIDC_RESOURCE
RUN test -n "$VITE_OIDC_AUTHORITY" && test -n "$VITE_OIDC_CLIENT_ID" && npm run build
RUN npm prune --omit=dev --ignore-scripts --no-audit

FROM node:24-bookworm-slim AS runtime
WORKDIR /srv
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build /srv/package*.json ./
COPY --from=build /srv/node_modules node_modules
COPY --from=build /srv/backend/package.json backend/package.json
COPY --from=build /srv/backend/dist backend/dist
COPY --from=build /srv/backend/migrations backend/migrations
COPY --from=build /srv/frontend/dist frontend/dist
COPY --from=build /srv/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /srv/packages/contracts/dist packages/contracts/dist
COPY --from=build /srv/packages/agent-sdk/package.json packages/agent-sdk/package.json
COPY --from=build /srv/packages/agent-sdk/dist packages/agent-sdk/dist
USER node
RUN node backend/dist/entrypoints/release.js digest
CMD ["node","backend/dist/entrypoints/api.js"]
