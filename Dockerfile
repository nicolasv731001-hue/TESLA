FROM node:22-alpine
WORKDIR /app
COPY server.js index.html package.json ./
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
