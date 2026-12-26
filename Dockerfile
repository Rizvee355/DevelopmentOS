# DevelopmentOS — Control Plane CLI & Host Agent Container Image
# Published to GitHub Container Registry: ghcr.io/rizvee355/developmentos
#
# Use cases:
#   1. Run zero-install workflow validation, configuration, and n8n bootstrapping:
#        docker run --rm ghcr.io/rizvee355/developmentos:latest validate
#        docker run --rm -v "$PWD:/work" -w /work ghcr.io/rizvee355/developmentos:latest configure --telegram-user-id 123456789
#   2. Run the Host Execution Agent in an isolated Linux container (with POSIX termination support):
#        docker run --rm -p 127.0.0.1:7477:7477 \
#          -v "$PWD/execution/host-agent/config.json:/app/execution/host-agent/config.json:ro" \
#          -v "$PWD/workspace:/workspace" \
#          ghcr.io/rizvee355/developmentos:latest agent

FROM node:26-alpine

ARG VERSION=0.5.1
ARG VCS_REF=main

LABEL org.opencontainers.image.title="DevelopmentOS" \
      org.opencontainers.image.description="Self-hosted open-source AI development workflow control plane (n8n workflows, setup/bootstrap CLI, and zero-dependency Host Execution Agent)." \
      org.opencontainers.image.url="https://assistant.dev-os.tech/" \
      org.opencontainers.image.source="https://github.com/Rizvee355/DevelopmentOS" \
      org.opencontainers.image.documentation="https://github.com/Rizvee355/DevelopmentOS#readme" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}"

WORKDIR /app

# Copy only the clean runtime, canonical workflows, scripts, CLI, and offline tests
COPY package.json LICENSE README.md .env.example ./
COPY bin/ ./bin/
COPY execution/host-agent/agent.js execution/host-agent/worker-supervisor.js execution/host-agent/config.example.json execution/host-agent/launch-profiles.json execution/host-agent/test_exec_log_name.js ./execution/host-agent/
COPY scripts/ ./scripts/
COPY workflows/wf_main_v2.json workflows/wf_queue_processor.json workflows/wf_decision_engine.json workflows/wf_ai_reasoning_service.json workflows/wf_mission_heartbeat.json workflows/wf_job_scheduler.json workflows/wf_auto_reports.json workflows/wf_daily_compaction.json workflows/wf_error_handler.json workflows/wf_setup_utilities.json ./workflows/
COPY migrations/test_2026-09-27-worker-lifecycle.js ./migrations/
COPY tests/ ./tests/
COPY telegram/allowed-users.example.json telegram/command-schema.json ./telegram/

RUN mkdir -p /app/execution/host-agent/logs /app/execution/host-agent/state /app/workflows/configured \
    && chown -R node:node /app

USER node

EXPOSE 7477

ENTRYPOINT ["node", "/app/bin/developmentos.js"]
CMD ["help"]
