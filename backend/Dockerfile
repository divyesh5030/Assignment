FROM node:22-bookworm-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json vitest.config.ts openapi.yaml ./
COPY migrations ./migrations
COPY src ./src
COPY tests ./tests

RUN npm run build

EXPOSE 3000

CMD ["node", "dist/server.js"]
