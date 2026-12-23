#!/usr/bin/env sh
# One-command local setup: creates .env with a random API key on the first run, builds the image,
# starts the API and PostgreSQL/pgvector, and waits until both are healthy.
set -eu
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "quickstart: Docker is required (https://docs.docker.com/get-docker/)" >&2
  exit 1
fi

if [ ! -f .env ]; then
  key=$(head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
  {
    echo "# Created by scripts/quickstart.sh. Never commit this file."
    echo "API_KEYS=$key"
    echo "AI_PROVIDER=fake"
  } > .env
  echo "quickstart: created .env with a new API key"
fi

docker compose up -d --build --wait

api_key=$(sed -n 's/^API_KEYS=\([^,]*\).*/\1/p' .env)
port=$(sed -n 's/^API_PORT=//p' .env)
port=${port:-3000}
cat <<MSG

API ready on http://localhost:$port (key in .env). Try it with the fictitious compressor manual:

  curl -H "Authorization: Bearer $api_key" -F file=@data/corpus/ventura-vx30-compressor.pdf http://localhost:$port/documents
  curl -H "Authorization: Bearer $api_key" -H 'content-type: application/json' \\
    -d '{"question": "Quando trocar o óleo lubrificante?"}' http://localhost:$port/questions

Stop with: docker compose down   (add -v to also delete the database volume)
MSG
