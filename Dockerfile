FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Shanghai

# 先装依赖，利用 Docker 层缓存
COPY package*.json ./
RUN npm ci --omit=dev

# 再拷业务代码（.env / node_modules / demo 等由 .dockerignore 排除）
COPY . .

ENV PORT=3000
EXPOSE 3000

CMD ["node", "app.js"]
