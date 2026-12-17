# AI使用与实际需求调查平台（零依赖 Node.js 服务）
# 用于 CloudBase 云托管 / 任意容器平台
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "server.js"]
