---
name: run-local-ollama
description: Use when running agentic-rag (kb-assistant) locally on a Mac with an Ollama model such as qwen3:8b or another 8B model instead of a hosted API, or when the local docker compose stack fails with "database files are incompatible with server", "Restart login cookie not found", "vector index was built with a different embedding model", or a model that answers very slowly inside Docker.
---

# Run agentic-rag locally with Ollama (macOS)

## Core principle

On a Mac the model runs in the **host's Ollama.app**, not in Docker. Docker Desktop
runs a Linux VM with no access to the Apple GPU (Metal), so the compose `ollama`
service (`--profile ollama`) is CPU-only and slow. Docker runs only the app,
Postgres and Keycloak; the app reaches the host's Ollama at `host.docker.internal`.

```
Mac
├── Ollama.app :11434 (GPU)      chat model + nomic-embed-text
└── Docker (compose)
    ├── app       127.0.0.1:8000  API + frontend
    ├── postgres                  data + pgvector index
    └── keycloak  127.0.0.1:8080  sign-in (demo / demo-password)
```

Run every command from the repo root. Shell variables do not survive between Bash
calls, so each numbered block is one call.

## 1. Preflight

```bash
ollama --version && curl -sf localhost:11434/api/version
docker compose version
sysctl -n hw.memsize                               # bytes of RAM; picks the context size in step 2
docker info --format 'docker VM memory: {{.MemTotal}}'
lsof -iTCP:8000 -iTCP:8080 -sTCP:LISTEN            # must be empty, or a stack is already up
docker volume ls --format '{{.Name}}' | grep -E '_pgdata$'
grep -E '^(LLM_|EMBEDDING_|GUARDRAIL_|COMPOSE_PROJECT_NAME)' .env 2>/dev/null
```

- Ollama not listening: `open -a Ollama`, then re-check.
- `.env` already has `LLM_BASE_URL=http://host.docker.internal:11434/v1`: it is
  configured; skip to step 4 (still run step 2's `ollama list` check).

## 2. Models

The chat model must support tool calling. The default is `qwen3:8b`. Ollama's
default context is too small for the app's prompts, so create a variant with a
fixed `num_ctx`, sized to RAM (the docker VM holds ~8 GB of the same memory):

| Mac RAM | num_ctx | model name     | LLM_MAX_CONTEXT_CHARS |
|---------|---------|----------------|-----------------------|
| < 32 GB | 16384   | `qwen3-8b-16k` | 40000                 |
| ≥ 32 GB | 32768   | `qwen3-8b-32k` | 90000                 |

```bash
ollama pull qwen3:8b && ollama pull nomic-embed-text
if [ "$(sysctl -n hw.memsize)" -ge 34359738368 ]; then CTX=32768; else CTX=16384; fi
MF=$(mktemp) && printf 'FROM qwen3:8b\nPARAMETER num_ctx %s\n' "$CTX" > "$MF"
ollama create "qwen3-8b-$((CTX / 1024))k" -f "$MF" && rm "$MF" && ollama list
```

Pulling is ~5.5 GB; run it in the background and continue with step 3.

## 3. `.env`

`.env` is gitignored and may hold the user's own keys: back it up and **append**;
never overwrite it. If it does not exist, `cp .env.example .env` first.

```bash
cp .env "$TMPDIR/agentic-rag.env.backup"
cat >> .env <<'EOF'

# --- Local Ollama on the Mac host (GPU); no API key needed ---
LLM_BASE_URL=http://host.docker.internal:11434/v1
LLM_MODEL=qwen3-8b-16k
EMBEDDING_MODEL=nomic-embed-text
EMBEDDING_DIMENSION=768
LLM_MAX_CONTEXT_CHARS=40000
# qwen3 reasons for longer than the 20 s question check allows (README: turn it off).
GUARDRAIL_INPUT_CHECK=off
EOF
```

On a ≥ 32 GB Mac use `qwen3-8b-32k` and `90000` instead. With a non-reasoning model
(e.g. `llama3.1:8b`) `GUARDRAIL_INPUT_CHECK` can stay at its default, `model`.

## 4. Old database volume

If an `agentic-rag_pgdata` volume exists, check which Postgres made it:

```bash
docker run --rm -v agentic-rag_pgdata:/d pgvector/pgvector:0.8.7-pg17 cat /d/PG_VERSION
```

- `17`: fine, keep the default project.
- Anything else (an older version of this project used Postgres 16): do **not**
  delete the volume; it is the user's data. Give this stack its own volumes:
  ```bash
  grep -q '^COMPOSE_PROJECT_NAME=' .env || printf '\nCOMPOSE_PROJECT_NAME=kb-ollama\n' >> .env
  ```
  Compose reads it from `.env`, so all README commands keep working unchanged.

## 5. Start

```bash
docker compose up -d --build        # no --profile ollama on a Mac
docker compose ps                   # wait until app, postgres, keycloak are healthy
docker compose logs --tail 20 app
```

## 6. Verify like a user

```bash
python3 -I .claude/skills/run-local-ollama/scripts/smoke.py samples
ollama ps                           # chat model shows PROCESSOR "100% GPU"
```

The script signs in as `demo` through Keycloak, uploads `samples/*.md` (skipping
ones already there), waits for `READY`, and streams one question. Pass a second
argument to ask something else. Pass when: a `tool_use` search event, citations,
and an answer; the default question's answer is 10 days of annual leave after 1
year, 15 after 5 years (`samples/company_handbook.md`). On an M1 Pro with 16 GB,
qwen3:8b takes ~45 s per answer, mostly reasoning; slower than that, check `ollama ps`.

Then tell the user: http://localhost:8000, `demo` / `demo-password`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| postgres exits: `database files are incompatible with server` | old Postgres 16 volume | step 4: separate `COMPOSE_PROJECT_NAME` |
| app exits: `vector index was built with a different embedding model` | the index was made with another embedding model | README reindex: `docker compose stop app && docker compose run --rm app python -m kb_assistant.adapters.local.reindex && docker compose up -d app` |
| scripted login returns 400 `Restart login cookie not found` | Python's cookie jar will not send Secure cookies over http://localhost | `smoke.py` already handles this (`LocalhostIsSecure`) |
| `Missing required environment variable: LLM_API_KEY` | `LLM_BASE_URL` is not a local host | use `host.docker.internal` exactly; it is on the app's keyless list |
| answers cut off or ignore retrieved text | the model's context is smaller than the request | use the `num_ctx` variant from step 2 and the matching `LLM_MAX_CONTEXT_CHARS` |
| every question waits ~20 s before searching | the question check timing out on a reasoning model | `GUARDRAIL_INPUT_CHECK=off` |

## Stop

```bash
docker compose down                 # keeps documents and the database
```

`docker compose down -v` also deletes the volumes; only on the user's say-so.
