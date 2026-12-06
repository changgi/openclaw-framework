# ================================================================
# NARA-CLAW Dockerfile v1.0.0
# 국가기록원 기록관리교육센터 AI 에이전트 시스템
# ================================================================
FROM node:22-slim

LABEL maintainer="Kyle / 국가기록원 기록관리교육센터"
LABEL description="NARA-CLAW AI Agent Gateway"
LABEL version="1.0.0"

WORKDIR /app

# 의존성 먼저 (레이어 캐시 활용)
COPY package*.json ./
RUN npm ci --production

# 소스 전체 복사
COPY server.js telegram-bot.js start-all.js ./
COPY lib/        ./lib/
COPY mcp/        ./mcp/
COPY hooks/      ./hooks/
COPY workspace/  ./workspace/
COPY skills/     ./skills/
COPY dashboard.html ./

# 런타임 디렉터리 생성 (data/ 는 볼륨으로 마운트 권장)
RUN mkdir -p logs sessions data data/wal output certificates

# 비루트 사용자
RUN addgroup --system naraclaw && adduser --system --ingroup naraclaw naraclaw
RUN chown -R naraclaw:naraclaw /app
USER naraclaw

EXPOSE 18789

# 헬스체크
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:18789/health',r=>process.exit(r.statusCode===200?0:1))"

# data/ 볼륨 (DB 영속성)
VOLUME ["/app/data", "/app/logs"]

CMD ["node", "server.js"]
