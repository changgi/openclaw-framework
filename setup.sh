#!/usr/bin/env bash
# ================================================================
# NARA-CLAW 설치 및 배포 스크립트
# 국가기록원 기록관리교육센터 AI 에이전트 시스템
# 사용법: bash setup.sh
# ================================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; GOLD='\033[0;33m'; NC='\033[0m'

echo -e "${GOLD}"
echo "🦞 =================================================="
echo "   NARA-CLAW 설치 스크립트 v1.0.0"
echo "   국가기록원 기록관리교육센터 AI 에이전트"
echo "   Soli Deo Gloria"
echo "==================================================${NC}"
echo ""

# ── 1. Node.js 버전 확인 ──────────────────────────────────────
echo -e "${CYAN}[1/6] Node.js 버전 확인...${NC}"
NODE_VERSION=$(node --version 2>/dev/null | cut -d'v' -f2 | cut -d'.' -f1 || echo "0")
if [ "$NODE_VERSION" -lt 22 ]; then
  echo -e "${RED}❌ Node.js 22+ 필요. 현재: $(node --version 2>/dev/null || echo '미설치')${NC}"
  echo "   설치: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -"
  echo "         sudo apt-get install -y nodejs"
  exit 1
fi
echo -e "${GREEN}  ✓ Node.js $(node --version) 확인됨${NC}"

# ── 2. 의존성 설치 ────────────────────────────────────────────
echo -e "${CYAN}[2/6] npm 패키지 설치...${NC}"
npm install --production
echo -e "${GREEN}  ✓ 패키지 설치 완료${NC}"

# ── 3. 디렉터리 구조 생성 ────────────────────────────────────
echo -e "${CYAN}[3/6] 디렉터리 구조 생성...${NC}"
mkdir -p workspace logs sessions skills/nara-records-management
echo -e "${GREEN}  ✓ 디렉터리 생성 완료${NC}"

# ── 4. 설정 파일 ────────────────────────────────────────────
echo -e "${CYAN}[4/6] 설정 파일 확인...${NC}"
if [ ! -f "config.json" ]; then
  cp config.json.example config.json
  echo -e "${YELLOW}  ⚠️  config.json을 생성했습니다."
  echo "     아래 값을 직접 편집하세요:${NC}"
  echo "     • anthropic.apiKey: Anthropic API 키"
  echo "     • telegram.token:   BotFather에서 발급받은 봇 토큰"
  echo "     • telegram.chatId:  본인 Telegram chat ID"
  echo "     • webhook.token:    임의의 강력한 비밀 토큰"
  echo ""
  echo "     편집 후 다시 실행: bash setup.sh"
  echo ""
  read -p "  지금 바로 설정하시겠습니까? (y/N): " CONFIGURE
  if [[ "$CONFIGURE" == "y" || "$CONFIGURE" == "Y" ]]; then
    read -p "  Anthropic API Key: " ANTHROPIC_KEY
    read -p "  Telegram Bot Token: " TG_TOKEN
    read -p "  Telegram Chat ID: " TG_CHAT
    WEBHOOK_TOKEN=$(openssl rand -hex 32)

    # macOS와 Linux 모두 지원
    if [[ "$OSTYPE" == "darwin"* ]]; then
      sed -i '' "s/sk-ant-YOUR_API_KEY_HERE/$ANTHROPIC_KEY/" config.json
      sed -i '' "s/YOUR_BOT_TOKEN_HERE/$TG_TOKEN/" config.json
      sed -i '' "s/YOUR_CHAT_ID_HERE/$TG_CHAT/" config.json
      sed -i '' "s/your-super-secret-webhook-token-change-this/$WEBHOOK_TOKEN/" config.json
    else
      sed -i "s/sk-ant-YOUR_API_KEY_HERE/$ANTHROPIC_KEY/" config.json
      sed -i "s/YOUR_BOT_TOKEN_HERE/$TG_TOKEN/" config.json
      sed -i "s/YOUR_CHAT_ID_HERE/$TG_CHAT/" config.json
      sed -i "s/your-super-secret-webhook-token-change-this/$WEBHOOK_TOKEN/" config.json
    fi
    echo -e "${GREEN}  ✓ 설정 완료. 웹훅 토큰: $WEBHOOK_TOKEN${NC}"
  fi
else
  echo -e "${GREEN}  ✓ config.json 존재 확인${NC}"
fi

# ── 5. MEMORY.md 초기 생성 ───────────────────────────────────
echo -e "${CYAN}[5/6] 워크스페이스 파일 초기화...${NC}"
if [ ! -f "workspace/MEMORY.md" ]; then
cat > workspace/MEMORY.md << 'EOF'
# MEMORY.md — NARA-CLAW 에이전트 장기 메모리

## 진행 중인 프로젝트
(아직 없음 — 대화를 통해 자동으로 업데이트됩니다)

## 최근 주요 결정
- NARA-CLAW v1.0.0 설치 완료

## 선호하는 작업 방식
- 코드: Python 우선, Node.js 보조
- 문서: HWPX 생성 후 PDF 변환
- 보고: Markdown → Telegram 발송

## 메모
(에이전트가 중요 내용을 자동으로 기록합니다)
EOF
  echo -e "${GREEN}  ✓ MEMORY.md 초기 생성${NC}"
fi
echo -e "${GREEN}  ✓ 워크스페이스 파일 준비 완료${NC}"

# ── 6. PM2 데몬 설정 (선택) ──────────────────────────────────
echo -e "${CYAN}[6/6] PM2 데몬 설정 (선택)...${NC}"
if command -v pm2 &> /dev/null; then
  echo -e "${GREEN}  PM2 감지됨. 서비스로 등록하시겠습니까?${NC}"
  read -p "  PM2로 등록? (y/N): " USE_PM2
  if [[ "$USE_PM2" == "y" || "$USE_PM2" == "Y" ]]; then
    pm2 start server.js --name "nara-claw" --watch false
    pm2 save
    echo -e "${GREEN}  ✓ PM2 서비스 등록 완료${NC}"
    echo "  관리 명령:"
    echo "    pm2 status nara-claw   # 상태 확인"
    echo "    pm2 logs nara-claw     # 로그 확인"
    echo "    pm2 restart nara-claw  # 재시작"
    echo "    pm2 stop nara-claw     # 중지"
  fi
else
  echo -e "${YELLOW}  PM2 미설치. 수동 실행: node server.js${NC}"
  echo "  PM2 설치: npm install -g pm2"
fi

# ── 완료 ─────────────────────────────────────────────────────
echo ""
echo -e "${GOLD}🦞 =================================================="
echo "   NARA-CLAW 설치 완료!"
echo "==================================================${NC}"
echo ""
echo -e "${GREEN}실행 방법:${NC}"
echo "  node server.js          # 직접 실행"
echo "  npm start               # npm 스크립트"
echo "  npm run dev             # 개발 모드 (nodemon)"
echo ""
echo -e "${GREEN}API 테스트:${NC}"
echo "  curl http://localhost:18789/health"
echo "  curl http://localhost:18789/"
echo ""
echo -e "${GREEN}웹훅 테스트:${NC}"
echo "  curl -X POST http://localhost:18789/hooks/agent \\"
echo "    -H 'Authorization: Bearer \$(cat config.json | grep token | head-1)' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"message\":\"안녕하세요\",\"deliver\":false}'"
echo ""
echo -e "${CYAN}문서: README.md | 설정: config.json${NC}"
echo -e "${GOLD}Soli Deo Gloria 🙏${NC}"
