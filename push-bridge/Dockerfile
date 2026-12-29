FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir /data && chown node:node /data
COPY bridge.mjs server.mjs ./
USER node
ENV DEVICE_DB=/data/devices.sqlite
CMD ["node", "server.mjs"]
