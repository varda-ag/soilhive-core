ARG NODE_VERSION=24-alpine3.23@sha256:9b69af715c7f9d038150b54ccccbaeffa9064bbc93e2904c29591ca097316af1

FROM public.ecr.aws/docker/library/node:${NODE_VERSION} AS base

# Set working directory
WORKDIR /app

# Create non-root user for security
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001 -G nodejs && \
    chown -R nodejs:nodejs /app

# Install system dependencies needed for building native modules
RUN apk update && apk add --no-cache \
    python3 \
    py3-pip \
    make \
    g++ \
    && ln -sf /usr/bin/python3 /usr/bin/python

# ========================================
# Dependencies Stage
# ========================================
FROM base AS deps

# Copy package files
COPY package*.json ./

# Install production dependencies
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --omit=dev && \
    npm cache clean --force

# Set proper ownership
RUN chown -R nodejs:nodejs /app

# ========================================
# Build Dependencies Stage
# ========================================
FROM base AS build-deps

# Copy package files
COPY package*.json ./

# Install all dependencies with build optimizations
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --no-audit --no-fund && \
    npm cache clean --force

# Create necessary directories and set permissions
RUN mkdir -p /app/node_modules/.vite && \
    chown -R nodejs:nodejs /app

# ========================================
# Build Stage
# ========================================
FROM build-deps AS build

# Copy only necessary files for building (respects .dockerignore)
COPY --chown=nodejs:nodejs . .

# Build the application
RUN npm run build

# Set proper ownership
RUN chown -R nodejs:nodejs /app

# ========================================
# raster2pgsql Stage
# ========================================
# Alpine ships raster2pgsql only in postgis, which pulls a whole PostgreSQL server
FROM public.ecr.aws/docker/library/node:${NODE_VERSION} AS raster2pgsql

RUN apk add --no-cache postgis

# ========================================
# Final Stage
# ========================================
FROM public.ecr.aws/docker/library/node:${NODE_VERSION}

# Set working directory
WORKDIR /app

# Create non-root user for security
# /app/storage: LOCAL_STORAGE_ROOT_FOLDER for a named volume, which takes this owner on first mount
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001 -G nodejs && \
    mkdir -p /app/storage && \
    chown -R nodejs:nodejs /app

# Set optimized environment variables
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=256 --no-warnings" \
    NPM_CONFIG_LOGLEVEL=silent

# gdal-driver-libkml replaces GDAL built-in driver to support ExtendedData fields and .kmz
# postgresql17-client provides psql to run raster2pgsql output
# py3-gdal and py3-numpy: gdal_calc.py runs conversion formulas as numpy expressions. gdal-tools
# pulls both in today, but they are named here and checked below with the Python that gdal_calc's
# shebang names, so a missing or broken numpy fails the build instead of a raster job.
RUN apk add --no-cache gdal gdal-tools gdal-driver-pg gdal-driver-libkml postgresql17-client \
      py3-gdal py3-numpy \
 && GDAL_PY="$(head -1 /usr/bin/gdal_calc.py | cut -c3-)" \
 && "$GDAL_PY" -c "import numpy; from osgeo import gdal_array; \
      assert numpy.__version__.split('.')[0] == '2', numpy.__version__; \
      print('gdal_calc python:', '$GDAL_PY', 'numpy', numpy.__version__, numpy.__file__)" \
 && gdal_create -of GTiff -outsize 2 2 -bands 1 -burn 1 /tmp/a.tif \
 && gdal_calc.py -A /tmp/a.tif --calc="numpy.log10(A.astype(numpy.float64))" --outfile=/tmp/b.tif --quiet \
 && rm /tmp/a.tif /tmp/b.tif

# Links only GDAL, GEOS and PROJ, all installed above
COPY --from=raster2pgsql /usr/bin/raster2pgsql /usr/bin/raster2pgsql

# Copy production dependencies from deps stage
COPY --from=deps --chown=nodejs:nodejs /app/node_modules ./node_modules
COPY --from=deps --chown=nodejs:nodejs /app/package*.json ./
# Copy built application from build stage
COPY --from=build --chown=nodejs:nodejs /app/dist ./dist

# Copy static assets
# The API spec and every file it $refs. They stay under src/ rather than moving into dist/
# because the refs are written as ../src/<name>.yaml, which resolves from src/openapi.yaml in
# development and from dist/openapi.yaml here - so a new fragment needs no change to this line.
COPY src/*.yaml ./src/
COPY src/assets ./src/assets
# Copy vocabulary CSVs read by --sync-vocabularies (see src/scripts/syncVocabularies.ts)
COPY docs/data-model ./docs/data-model

# Switch to non-root user for security
USER nodejs

# Expose port
EXPOSE 3000

# Start production server
ENV PORT=3000
CMD ["node", "dist/app.js"]
