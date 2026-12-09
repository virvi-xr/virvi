import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'

// Served by virvi-server at <site>/docs (apps/server/src/app.ts). A self-hosted install can build with its own DOCS_SITE.
export default defineConfig({
  site: process.env.DOCS_SITE || 'https://virvi.io',
  base: '/docs',
  integrations: [
    starlight({
      title: {
        en: 'Virvi Docs',
        es: 'Documentación de Virvi',
      },
      description: 'Virvi documentation: run Virvi, build scenes with it, and extend it. Agents: start at /docs/llms.txt.',
      defaultLocale: 'root',
      locales: {
        root: {
          label: 'English',
          lang: 'en',
        },
        es: {
          label: 'Español',
          lang: 'es',
        },
      },
      // The navy wordmark on the light theme, the white one on the dark theme.
      logo: { light: './src/assets/virvi-logo-dark.svg', dark: './src/assets/virvi-logo-light.svg', alt: 'Virvi', replacesTitle: true },
      favicon: '/favicon.svg',
      social: {
        github: 'https://github.com/virvi-xr/virvi',
      },
      editLink: {
        baseUrl: 'https://github.com/virvi-xr/virvi/edit/main/apps/docs/',
      },
      sidebar: [
        {
          label: 'Getting Started',
          translations: { es: 'Primeros pasos' },
          autogenerate: { directory: 'getting-started' },
        },
        {
          label: 'Using Virvi with an AI agent',
          translations: { es: 'Usar Virvi con un agente de IA' },
          autogenerate: { directory: 'agents' },
        },
        {
          label: 'Dashboard',
          translations: { es: 'Panel de control' },
          autogenerate: { directory: 'dashboard' },
        },
        {
          label: 'SDK',
          translations: { es: 'SDK' },
          autogenerate: { directory: 'sdk' },
        },
        {
          label: 'Custom Features',
          translations: { es: 'Funciones personalizadas' },
          autogenerate: { directory: 'custom-features' },
        },
        {
          label: 'API',
          translations: { es: 'API' },
          autogenerate: { directory: 'api' },
        },
        {
          label: 'Security',
          translations: { es: 'Seguridad' },
          autogenerate: { directory: 'security' },
        },
        {
          label: 'Virvi Proof',
          translations: { es: 'Virvi Proof' },
          autogenerate: { directory: 'proof' },
        },
        {
          label: 'Self-Hosting',
          translations: { es: 'Autoalojamiento' },
          autogenerate: { directory: 'self-hosting' },
        },
        {
          label: 'Continuity & Exit Policy',
          translations: { es: 'Política de continuidad y salida' },
          link: '/continuity/',
        },
        {
          label: 'Privacy',
          translations: { es: 'Privacidad' },
          link: '/privacy/',
        },
        {
          label: 'Terms of Service',
          translations: { es: 'Términos de servicio' },
          link: '/terms/',
        },
      ],
    }),
  ],
})
