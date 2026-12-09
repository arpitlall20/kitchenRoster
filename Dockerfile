FROM node:22-alpine
ENV NODE_ENV=production TZ=Australia/Brisbane DB_PATH=/data/roster.db PORT=3000
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
