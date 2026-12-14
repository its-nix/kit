FROM node:24.22.1-alpine
WORKDIR /app
COPY server.mjs app.json ./
ARG VERSION
ENV APP_VERSION=$VERSION
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
