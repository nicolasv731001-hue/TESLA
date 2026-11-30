FROM node:22-alpine
# ffmpeg : convertit l'audio (AC-3, DTS…) en AAC et refait les conteneurs mkv/avi pour le navigateur
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY server.js index.html package.json ./
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
