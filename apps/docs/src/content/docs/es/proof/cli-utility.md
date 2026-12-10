---
title: Utilidad CLI sin conexión de firma y verificación (Fase 2)
description: Utilidad local de línea de comandos sin red para generar claves NIST FIPS 204 ML-DSA, firmar archivos locales y verificar artefactos de Virvi Proof v1/v2 y Fase 2 sin conexión.
sidebar:
  order: 9
---

`@virvixr/proof-verify` incluye la utilidad CLI local **`virvi-proof`** (`LIV-274`). Funciona en Node 20+ (macOS, Linux, Windows) con **cero solicitudes de red**, permitiendo generar claves en entornos aislados, firmar autenticidad de contenido local con SHA-256 y verificar sin conexión en pipelines de CI o flujos de escritorio.

## Comandos

### 1. Generar una clave post-cuántica sin conexión (`keygen`)

Crea un par de claves NIST FIPS 204 `ML-DSA-65` o `ML-DSA-87`, guarda el JSON con permisos POSIX `0600` y limpia de inmediato el búfer de clave secreta en memoria tras escribirlo.

```bash
virvi-proof keygen --alg ML-DSA-65 --label "Clave de lanzamiento" --out ./release.key.json
```

### 2. Calcular hash de un archivo local (`hash-file`)

Calcula localmente el resumen SHA-256 en 64 caracteres hexadecimales minúsculas y la longitud exacta en bytes sin subir ningún dato.

```bash
virvi-proof hash-file ./dist/my-wearable.glb
```

### 3. Firmar contenido local sin conexión (`sign-content`)

Calcula el hash SHA-256 de un archivo local (o `--text`) y firma un artefacto independiente de autenticidad de contenido Virvi Proof v2 ML-DSA (`.virviproof.json`) con `requiredSignatures` comprometido dentro de la carga canónica firmada.

```bash
virvi-proof sign-content \
  --key ./release.key.json \
  --identity urn:virvi:identity:11111111-1111-4111-8111-111111111111 \
  --file ./dist/my-wearable.glb \
  --out ./dist/my-wearable.glb.virviproof.json
```

### 4. Verificar sin conexión (`verify`)

Detecta y verifica automáticamente:
- **Virvi Proof v1 y v2** (WebAuthn, híbrido PQ o ML-DSA independiente), con verificación opcional de archivo `--file <ruta>` y `--require-pq`
- **Declaraciones delegadas de agentes de IA** (`agent_delegated_statement`)
- **Atestaciones comunitarias entre pares** (`peer_attestation`)
- **Declaraciones de miembros organizacionales** (`org_signed_statement`)

Termina con código `0` cuando es criptográficamente válido y `1` ante cualquier fallo de firma, revocación, vencimiento o diferencia de hash (`--json` emite el reporte completo legible por máquina).

```bash
virvi-proof verify \
  --proof ./dist/my-wearable.glb.virviproof.json \
  --manifest ./alice-manifest.json \
  --file ./dist/my-wearable.glb \
  --require-pq
```
