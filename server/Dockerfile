FROM node:22-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends android-tools-adb aapt ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public

EXPOSE 8787
ENV PORT=8787
CMD ["npm", "start"]
