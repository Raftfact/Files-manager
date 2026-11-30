FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY public/ ./public/

RUN mkdir -p /data/uploads && chown -R node:node /app /data
USER node

EXPOSE 3000
CMD ["node", "server.js"]
