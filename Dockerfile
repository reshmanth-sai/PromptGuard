FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production LEDGER_PATH=/data/ledger.json

COPY package.json package-lock.json ./
# Leaves out the GPU, macOS and Windows files of ONNX Runtime.
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=dev \
  && rm -rf node_modules/onnxruntime-node/bin/*/darwin node_modules/onnxruntime-node/bin/*/win32

# The local attack model, about 300 MB. Copied early so code changes don't download it again.
COPY src/model src/model
COPY scripts/get-model.ts scripts/
RUN node --import tsx scripts/get-model.ts

COPY src src
COPY web web
RUN mkdir /data && chown node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://localhost:${process.env.PORT || 3000}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--import", "tsx", "src/server.ts"]
