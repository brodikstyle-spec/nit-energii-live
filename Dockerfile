FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ./
ENV PORT=3000 DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.mjs"]
