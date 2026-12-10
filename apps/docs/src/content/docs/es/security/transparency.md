---
title: Verificar qué ejecuta Virvi
description: Cómo comprobar que virvi.io ejecuta exactamente el código del repositorio público en GitHub, por tu cuenta o con un agente de IA.
---

El código de Virvi es público en [github.com/virvi-xr/virvi](https://github.com/virvi-xr/virvi). La [página de Transparencia](/transparency/) muestra qué commit ejecuta producción y cómo verificarlo.

## Cómo se construye cada lanzamiento

1. Un commit llega a `main`.
2. GitHub Actions ([`.github/workflows/release.yml`](https://github.com/virvi-xr/virvi/blob/main/.github/workflows/release.yml)) construye la imagen Docker desde ese commit y la publica en `ghcr.io/virvi-xr/virvi:<commit>`.
3. Firma una atestación de procedencia (build provenance attestation) y vuelve a compilar el sitio web desde cero para verificar que ambas compilaciones produzcan archivos idénticos byte por byte.
4. Producción despliega esa imagen verificada.

La imagen incluye `build-info.json` y el manifiesto `release-manifest.json` (con el SHA-256 de cada archivo del sitio web), ambos expuestos en `GET /api/transparency`.

## Verifícalo por tu cuenta

Con Git, Docker, Node y [GitHub CLI](https://cli.github.com/) instalados:

```bash
git clone https://github.com/virvi-xr/virvi.git && cd virvi
bash scripts/verify-release.sh
```

El script consulta el commit en vivo, ejecuta `gh attestation verify` sobre la imagen, recompila el sitio web desde ese commit con los mismos ajustes públicos y compara cada archivo contra el manifiesto servido en vivo. Imprime `PASS` o lista cualquier archivo distinto.

## Contratos inteligentes y verificación con agente de IA

`GET /api/transparency` lista también cada contrato público de [BEATs](/docs/es/dashboard/beats/) con su red, dirección, enlace en Polygonscan (`explorerUrl`), commit de despliegue y código fuente (`sourceUrl`). La página de Transparencia incluye además un prompt listo para pegar en un agente de IA para auditar firmas de billetera, contratos, privacidad y el commit activo.

## Reportar un problema de seguridad

Escribe a `support@virvi.io` o consulta [`/.well-known/security.txt`](/.well-known/security.txt).
