FROM node:20-alpine

# Install build tools needed for native modules (e.g. secp256k1)
RUN apk add --no-cache git python3 make g++

WORKDIR /app

# Copy dependency manifests first to leverage Docker layer caching
COPY package.json package-lock.json* ./

# Install all dependencies (including devDependencies for Hardhat)
RUN npm install

# Copy the full project source
COPY . .

# Compile contracts at build time to catch any compilation errors early
RUN npx hardhat compile

# Entry point is provided by docker-compose via the entrypoint.sh script
CMD ["sh", "./docker/entrypoint.sh"]
