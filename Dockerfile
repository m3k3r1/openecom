# One image for the app: the server, the built web app, the migrations and the
# command-line scripts. `docker compose up -d --build` builds and starts it.
# See docs/self-hosting.md.
#
# The base is Debian 12. The database driver ships its Linux binary built
# against glibc 2.34, which an older Debian does not have.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Corepack runs pnpm in the version that package.json names.
RUN corepack enable
WORKDIR /app

# Builds dist/web and dist/server with every dependency installed.
FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build

# Installs what the server needs at run time, and nothing a build or a test
# needs. The install runs in the image, on the image's own platform. The
# database driver brings a binary for each platform and picks one when it
# loads. The last step loads it, so a platform without a binary fails the
# build here and not the first start of a container.
FROM base AS runtime-modules
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
RUN node -e "new (require('better-sqlite3'))(':memory:').close()"

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data
WORKDIR /app

COPY --from=runtime-modules /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The server looks for dist/web and for the migrations in drizzle/ in the
# folder it starts in.
COPY drizzle ./drizzle
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./

# The server writes to the data folder and nowhere else. A new volume mounted
# here takes over the owner set on this folder.
RUN mkdir /app/data && chown node:node /app/data
USER node
VOLUME /app/data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((answer) => process.exit(answer.ok ? 0 : 1), () => process.exit(1))"]

# Node runs as the first process and gets the stop signal itself. The server
# closes the database on it.
CMD ["node", "dist/server/main.js"]
