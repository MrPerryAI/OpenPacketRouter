# OpenPacketRouter Studio as a container: build the app, serve it with nginx.
# Build from the repository root (Studio imports engine/ and cli/ and ships examples/ and docs/labs/):
#   docker compose -f studio/compose.yaml up --build -d     then open http://<this machine>:8640/
FROM node:22-alpine AS build
WORKDIR /repo
COPY studio/package.json studio/package-lock.json studio/
RUN npm ci --prefix studio --no-audit --no-fund
COPY engine engine
COPY cli cli
COPY examples examples
COPY docs/labs docs/labs
COPY studio studio
RUN npm run build --prefix studio

FROM nginx:1.27-alpine
COPY studio/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/studio/dist /usr/share/nginx/html
EXPOSE 8640
