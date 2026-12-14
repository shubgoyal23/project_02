FROM node:24-alpine AS build

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci

COPY tsconfig*.json ./
COPY ui ./ui
COPY src ./src
RUN npm run build

FROM node:24-alpine

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=build /usr/src/app/dist ./dist
COPY public ./public
COPY --from=build /usr/src/app/public/js ./public/js

USER node

EXPOSE 4000

# /ping reports 503 while PostgreSQL is unreachable, so this also catches a lost database.
HEALTHCHECK --start-period=30s --start-interval=2s --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/ping`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
