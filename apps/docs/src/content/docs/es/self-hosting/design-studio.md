---
title: Design Studio autoalojado
description: Ejecuta Design Studio en tu propio servidor Virvi, con tus propias claves de IA, workers en Docker y sin pagos.
sidebar:
  order: 5
---

Tu servidor autoalojado puede ejecutar [Design Studio](/docs/es/dashboard/studio/) de forma gratuita (sin pagos: las finalizaciones se aprueban al instante), usando tus propias claves de Anthropic, OpenAI o xAI. Configura un límite de gasto directamente con tu proveedor de IA.

## Requisitos

- Una máquina con Docker con al menos **4 CPUs y 8 GB de RAM** por diseño activo (cada worker se detiene automáticamente tras 10 minutos inactivo) y **~5 GB de disco** para la imagen del worker con Blender.
- Al menos una clave: `ANTHROPIC_API_KEY` (Claude), `OPENAI_API_KEY` (Codex) o `XAI_API_KEY` (Grok).

## Instalación

1. Compila la imagen del worker desde el repositorio:
   ```bash
   docker build -t virvi-studio-worker:local apps/studio-worker
   ```
2. Agrega tus claves de IA en `.env` (por ejemplo `ANTHROPIC_API_KEY=sk-ant-...`).
3. Arranca Virvi con el complemento de Studio:
   ```bash
   docker compose -f docker-compose.single.yml -f docker-compose.studio.yml up -d
   ```
4. Abre **Studio** en el panel y crea un diseño.

:::caution
El complemento monta el socket de Docker (`/var/run/docker.sock`) dentro del servidor Virvi para lanzar contenedores worker. Ejecútalo solo en una máquina dedicada a Virvi.
:::

## Ajustes principales

Configura `STUDIO_MACHINES=docker`, `STUDIO_WORKER_IMAGE`, `STUDIO_S3_URI`, `STUDIO_DOCKER_MAX` (2 por defecto), `STUDIO_PROMPTS_PER_DAY` (50 por defecto) y opcionalmente `STUDIO_DAILY_COST_USD` para controlar el gasto diario por cuenta.
