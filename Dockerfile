FROM node:22-alpine
ENV NODE_ENV=production TZ=Australia/Brisbane PORT=3000 DB_DIR=/data/pgdata
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
# Without DATABASE_URL the app keeps its data in /data, so mount a volume there.
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
