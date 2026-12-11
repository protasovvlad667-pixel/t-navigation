#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

stop_stale_project_processes() {
  # Останавливаем прежние локальные процессы Т-Навигации, чтобы не было Errno 48 и рассинхрона версий
  for port in 8000 5173 5174; do
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    for pid in $pids; do
      cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
      if echo "$cmd" | grep -qE "uvicorn app\.main:app|t-navigation|vite"; then
        echo "ℹ️  Останавливаю прежний процесс на порту $port (PID $pid)..."
        kill "$pid" 2>/dev/null || true
      fi
    done
  done
  pkill -f "app\.maintenance worker" 2>/dev/null || true

  for _ in 1 2 3 4 5 6; do
    busy_8000="$(lsof -tiTCP:8000 -sTCP:LISTEN 2>/dev/null || true)"
    busy_5173="$(lsof -tiTCP:5173 -sTCP:LISTEN 2>/dev/null || true)"
    if [ -z "$busy_8000" ] && [ -z "$busy_5173" ]; then
      return 0
    fi
    sleep 0.5
  done

  if [ -n "$(lsof -tiTCP:8000 -sTCP:LISTEN 2>/dev/null || true)" ]; then
    echo "❌ Порт 8000 занят другим процессом. Освободите порт 8000 и повторите запуск."
    exit 1
  fi
  if [ -n "$(lsof -tiTCP:5173 -sTCP:LISTEN 2>/dev/null || true)" ]; then
    echo "❌ Порт 5173 занят другим процессом. Освободите порт 5173 и повторите запуск."
    exit 1
  fi
}

stop_stale_project_processes

(
  cd "$ROOT_DIR/backend"
  .venv/bin/python -m app.maintenance prepare
)

echo "🚀 Запуск «Т-Навигация» (Backend FastAPI + Frontend React/Vite)..."

(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
) &
BACK_PID=$!

(
  cd "$ROOT_DIR/frontend"
  exec npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
) &
FRONT_PID=$!

(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/python -m app.maintenance worker
) &
WORKER_PID=$!

trap 'kill "$BACK_PID" "$FRONT_PID" "$WORKER_PID" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Ждём готовности API, чтобы убедиться, что backend успешно поднялся на :8000
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -sf http://127.0.0.1:8000/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.4
done

echo ""
echo "✅ Сервис запущен:"
echo "   • Веб-приложение:    http://127.0.0.1:5173"
echo "   • API Swagger Docs:  http://127.0.0.1:8000/docs"
echo "   • Синтетический вуз: http://127.0.0.1:8000/synthetic-vuz"
echo ""
echo "Нажмите Ctrl+C для остановки."
wait
