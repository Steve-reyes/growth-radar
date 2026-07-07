FROM node:20-alpine AS builder
RUN apk add --no-cache python3 make g++

WORKDIR /app
COPY backend/package*.json ./
RUN npm install

FROM node:20-alpine
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY backend/*.js ./
COPY frontend/dist /app/frontend/dist

ENV PORT=4000
ENV DATA_DIR=/app/data
EXPOSE 4000

CMD ["node", "server.js"]
