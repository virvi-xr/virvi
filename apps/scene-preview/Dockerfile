# Scene code previews (LIV-256): Decentraland's preview server serving already-built files. Node 22: the preview
# server needs fs.globSync. Packages come from npm with install scripts off; it runs as a user with no privileges.
FROM node:22-slim
RUN useradd -m -u 10001 preview && mkdir -p /scene/src && chown -R preview /scene
WORKDIR /scene
COPY --chown=preview package.json tsconfig.json ./
RUN npm install --no-audit --no-fund --ignore-scripts && chown -R preview /scene && echo "export {}" > src/index.ts
COPY entrypoint.mjs /app/entrypoint.mjs
USER preview
ENV HOME=/home/preview
EXPOSE 8080
CMD ["node", "/app/entrypoint.mjs"]
