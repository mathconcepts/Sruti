# Sruti — single Docker image
# Bun runtime + Node native deps (better-sqlite3 needs node-gyp)
FROM oven/bun:1.1-alpine AS base

# Install build deps for better-sqlite3
RUN apk add --no-cache python3 make g++ sqlite-dev

WORKDIR /app

# Install dependencies
COPY package.json bun.lockb* ./
RUN bun install --frozen-lockfile 2>/dev/null || bun install

# Copy source
COPY tsconfig.json ./
COPY src ./src
COPY schools ./schools

# Build web viewer if present
COPY web/package.json web/bun.lockb* ./web/ 2>/dev/null || true
RUN if [ -f web/package.json ]; then cd web && bun install && bun run build; fi

# Production stage
FROM oven/bun:1.1-alpine

RUN apk add --no-cache sqlite-libs

WORKDIR /app

COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/src ./src
COPY --from=base /app/schools ./schools
COPY --from=base /app/package.json ./
COPY --from=base /app/tsconfig.json ./

# If web was built, copy the export
COPY --from=base /app/web/out ./web/out 2>/dev/null || true

# Data dir will be mounted as a volume
VOLUME /app/data

EXPOSE 3001

ENV NODE_ENV=production
ENV DATA_DIR=/app/data
ENV SCHOOLS_DIR=/app/schools
ENV PORT=3001

CMD ["bun", "run", "src/index.ts"]
