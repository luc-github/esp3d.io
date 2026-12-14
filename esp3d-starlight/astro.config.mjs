import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightThemeGalaxy from 'starlight-theme-galaxy';
import astroRehypeMermaid from './integrations/astro-rehype-mermaid.js';
import remarkRelativeMdLinks from './integrations/remark-relative-md-links.js';
import { locales } from './src/utils/i18n.mjs';
import icon from 'astro-icon';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  site: 'https://esp3d.io',
  base: '/',

  redirects: {
    '/esp3d/version-3x/documentation/otg/': '/esp3d/version-3x/documentation/usb/',
  },

  vite: {
    resolve: {
      alias: {
        /** Windows: `'/src'` resolves to `C:\\src`, not this project — breaks `~/…` imports in dev. */
        '~': path.resolve(__dirname, 'src'),
      },
    },
  },

  markdown: {
    syntaxHighlight: {
      type: 'shiki',
      excludeLangs: ['mermaid'],
    },
    /** Relative `*.md` links of copied pages (ESP3D-X codewiki) → site URLs. */
    remarkPlugins: [
      [remarkRelativeMdLinks, { docsDir: path.resolve(__dirname, 'src/content/docs') }],
    ],
  },

  integrations: [
    icon(),
    astroRehypeMermaid({
      strategy: 'inline-svg',
      dark: true,
    }),
    starlight({
      plugins: [starlightThemeGalaxy()],
      title: 'ESP3D Ecosystem',
      description: 'Official documentation of the ESP3D Ecosystem',

      // i18n (docs/roadmap/multilingual_i18n_plan.md): English stays at the root,
      // other locales get a URL prefix. POC (decisions D1/D3): `fr` only for now.
      // The locales live in `src/utils/i18n.mjs` (single source of truth, also
      // imported by the i18n-aware components); add one locale at a time
      // (entry there + translated pages + sidebar `translations`).
      defaultLocale: 'root',
      locales,

      logo: {
        src: './src/assets/logo.png',
        alt: 'ESP3D Logo',
        replacesTitle: true,
      },

      components: {
        /** Prev/next aussi sous la TOC (footer inchangé). */
        Banner: './src/components/Banner.astro',
        Footer: './src/components/Footer.astro',
        MarkdownContent: './src/components/MarkdownContent.astro',
        PageTitle: './src/components/PageTitle.astro',
        Sidebar: './src/components/Sidebar.astro',
        PageSidebar: './src/components/PageSidebar.astro',
        Pagination: './src/components/Pagination.astro',
      },

      sidebar: [
        { label: 'ESP3D Ecosystem', translations: { fr: 'Écosystème ESP3D' }, link: '/', attrs: { class: 'sidebar-ecosystem-root' } },
        {
          label: 'ESP3D',
          collapsed: true,
          items: [
            { label: 'What Is ESP3D?', translations: { fr: "Qu'est-ce qu'ESP3D ?" }, link: '/esp3d/' },
            {
              label: 'ESP3D Version 2.1.X', translations: { fr: 'ESP3D version 2.1.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-21x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d/version-21x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d/version-21x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-21x/hardware/' },
                    {
                      label: 'ESP Boards', translations: { fr: 'Cartes ESP' },
                      collapsed: true,
                      items: [
                        {
                          label: 'ESP32',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-21x/hardware/esp_boards/esp32' },
                        },
                        {
                          label: 'ESP8266',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-21x/hardware/esp_boards/esp8266' },
                        },
                        {
                          label: 'ESP8285',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-21x/hardware/esp_boards/esp8285' },
                        },
                      ],
                    },
                    {
                      label: 'System Boards', translations: { fr: 'Cartes système' },
                      collapsed: true,
                      items: [
                        {
                          label: 'Main boards', translations: { fr: 'Cartes mères' },
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-21x/hardware/system_boards/main_boards' },
                        },
                        {
                          label: 'TFT',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-21x/hardware/system_boards/tft' },
                        },
                      ],
                    },
                  ],
                },
                {
                  label: 'Installation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-21x/installation/' },
                    { label: 'Arduino IDE', link: '/esp3d/version-21x/installation/arduino/' },
                    { label: 'PlatformIO', link: '/esp3d/version-21x/installation/vscode-platformio/' },
                    { label: 'Configuration', link: '/esp3d/version-21x/installation/configuration/' },
                  ],
                },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3d/version-21x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-21x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3d/version-21x/documentation/commands/' },
                    { label: 'API', link: '/esp3d/version-21x/documentation/api/' },
                    { label: 'Notifications', link: '/esp3d/version-21x/documentation/notifications/' },
                    { label: 'SD transfer', translations: { fr: 'Transfert SD' }, link: '/esp3d/version-21x/documentation/sdtransfert/' },
                  ],
                },
              ],
            },
            {
              label: 'ESP3D Version 3.X', translations: { fr: 'ESP3D version 3.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d/version-3x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/hardware/' },
                    {
                      label: 'ESP Boards', translations: { fr: 'Cartes ESP' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/hardware/esp_boards/' }, 
                        {
                          label: 'ESP8285',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp8285' },
                        },
                        {
                          label: 'ESP8266',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp8266' },
                        },
                       
                        {
                          label: 'ESP32',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32' },
                        },
                        {
                          label: 'ESP32-PICO',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32-pico' },
                        },
                        {
                          label: 'ESP32-C3',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32-c3' },
                        },
                        {
                          label: 'ESP32-C6',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32-c6' },
                        },
                        {
                          label: 'ESP32-S2',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32-s2' },
                        },
                        {
                          label: 'ESP32-S3',
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/esp_boards/esp32-s3' },
                        },
                      ],
                    },
                    {
                      label: 'System Boards', translations: { fr: 'Cartes système' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/hardware/system_boards/' },
                        {
                          label: 'Main boards', translations: { fr: 'Cartes mères' },
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/system_boards/main_boards' },
                        },
                        {
                          label: 'TFT',
                          collapsed: true,
                          items: [
                            { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/hardware/system_boards/tft/' },
                            {
                              label: 'Bigtreetech',
                              collapsed: true,
                              autogenerate: { directory: 'ESP3D/version-3x/hardware/system_boards/tft/bigtreetech' },
                            },
                            {
                              label: 'Makerbase',
                              collapsed: true,
                              autogenerate: { directory: 'ESP3D/version-3x/hardware/system_boards/tft/makerbase' },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  label: 'Installation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/installation/' },
                    { label: 'Arduino IDE', link: '/esp3d/version-3x/installation/arduino/' },
                    { label: 'PlatformIO', link: '/esp3d/version-3x/installation/vscode-platformio/' },
                    { label: 'Configuration', link: '/esp3d/version-3x/installation/configuration/' },
                  ],
                },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3d/version-3x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3d/version-3x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification' }, link: '/esp3d/version-3x/documentation/authentication/' },
                    {
                      label: 'Notifications',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/documentation/notifications/' },
                        { label: 'Pushover', link: '/esp3d/version-3x/documentation/notifications/pushover/' },
                        { label: 'WhatsApp', link: '/esp3d/version-3x/documentation/notifications/whatsapp/' },
                        { label: 'Email & SMTP', translations: { fr: 'E-mail & SMTP' }, link: '/esp3d/version-3x/documentation/notifications/email_and_smtp/' },
                        { label: 'IFTTT', link: '/esp3d/version-3x/documentation/notifications/ifttt/' },
                        { label: 'Telegram', link: '/esp3d/version-3x/documentation/notifications/telegram/' },
                        { label: 'Home Assistant', link: '/esp3d/version-3x/documentation/notifications/home-assistant/' },
                      ],
                    },
                    { label: 'Camera', translations: { fr: 'Caméra' }, link: '/esp3d/version-3x/documentation/camera/' },
                    { label: 'Update', translations: { fr: 'Mise à jour' }, link: '/esp3d/version-3x/documentation/update/' },
                    { label: 'SD transfer', translations: { fr: 'Transfert SD' }, link: '/esp3d/version-3x/documentation/sdtransfer/' },
                    { label: 'FTP', link: '/esp3d/version-3x/documentation/ftp/' },
                    { label: 'WebDAV', link: '/esp3d/version-3x/documentation/webdav/' },
                    { label: 'Telnet', link: '/esp3d/version-3x/documentation/telnet/' },
                    { label: 'mDNS', link: '/esp3d/version-3x/documentation/mdns/' },
                    { label: 'SSDP', link: '/esp3d/version-3x/documentation/ssdp/' },
                    { label: 'USB', link: '/esp3d/version-3x/documentation/usb/' },
                    { label: 'Lua', link: '/esp3d/version-3x/documentation/lua/' },
                    { label: 'Compilation', link: '/esp3d/version-3x/documentation/compilation/' },
                    { label: 'FAQ', link: '/esp3d/version-3x/documentation/faq/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d/version-3x/documentation/api/' },
                        { label: 'Hooks', link: '/esp3d/version-3x/documentation/api/hooks/' },
                        { label: 'Web handlers', translations: { fr: 'Handlers web' }, link: '/esp3d/version-3x/documentation/api/webhandlers/' },
                        { label: 'Web sockets', translations: { fr: 'WebSockets' }, link: '/esp3d/version-3x/documentation/api/websockets/' },
                        { label: 'Variables', link: '/esp3d/version-3x/documentation/api/variables/' },
                      ],
                    },
                  ],
                },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d/version-3x/credits/' },
              ],
            },

          ],
        },
        {
          label: 'ESP3DLib',
          collapsed: true,
          items: [
            { label: 'What Is ESP3DLib?', translations: { fr: "Qu'est-ce qu'ESP3DLib ?" }, link: '/esp3dlib/' },
            {
              label: 'Version 1.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_1x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3dlib/version_1x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3dlib/version_1x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_1x/hardware/' },
                    { label: 'ESP32 Controller', translations: { fr: 'Contrôleur ESP32' }, link: '/esp3dlib/version_1x/hardware/esp32-controller/' },
                    { label: 'FYSETC-E4', link: '/esp3dlib/version_1x/hardware/fysetc-e4/' },
                    { label: 'MKS Tinybee V1', link: '/esp3dlib/version_1x/hardware/mks-tinybee-v1/' },
                    { label: 'MRR-ESPA', link: '/esp3dlib/version_1x/hardware/mrr-espa/' },
                    { label: 'MRR-ESPE', link: '/esp3dlib/version_1x/hardware/mrr-espe/' },
                    { label: 'Panda Zhu/M4', link: '/esp3dlib/version_1x/hardware/panda-zhu-m4/' },
                  ],
                },
                { label: 'Installation', link: '/esp3dlib/version_1x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3dlib/version_1x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_1x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3dlib/version_1x/documentation/commands/' },
                  ],
                },
              ],
            },
            {
              label: 'Version 3.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_3x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3dlib/version_3x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3dlib/version_3x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_3x/hardware/' },
                    { label: 'FYSETC-E4', link: '/esp3dlib/version_3x/hardware/fysetc-e4/' },
                    { label: 'MKS Tinybee V1', link: '/esp3dlib/version_3x/hardware/mks-tinybee-v1/' },
                    { label: 'MRR-ESPA', link: '/esp3dlib/version_3x/hardware/mrr-espa/' },
                    { label: 'MRR-ESPE', link: '/esp3dlib/version_3x/hardware/mrr-espe/' },
                    { label: 'Panda Zhu/M4', link: '/esp3dlib/version_3x/hardware/panda-zhu-m4/' },
                  ],
                },
                { label: 'Installation', link: '/esp3dlib/version_3x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3dlib/version_3x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_3x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3dlib/version_3x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification' }, link: '/esp3dlib/version_3x/documentation/authentication/' },
                    {
                      label: 'Notifications',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3dlib/version_3x/documentation/notifications/' },
                        { label: 'Pushover', link: '/esp3dlib/version_3x/documentation/notifications/pushover/' },
                        { label: 'WhatsApp', link: '/esp3dlib/version_3x/documentation/notifications/whatsapp/' },
                        { label: 'Email & SMTP', translations: { fr: 'E-mail & SMTP' }, link: '/esp3dlib/version_3x/documentation/notifications/email_and_smtp/' },
                        { label: 'IFTTT', link: '/esp3dlib/version_3x/documentation/notifications/ifttt/' },
                        { label: 'Telegram', link: '/esp3dlib/version_3x/documentation/notifications/telegram/' },
                        { label: 'Home Assistant', link: '/esp3dlib/version_3x/documentation/notifications/home-assistant/' },
                      ],
                    },
                    { label: 'FTP', link: '/esp3dlib/version_3x/documentation/ftp/' },
                    { label: 'WebDAV', link: '/esp3dlib/version_3x/documentation/webdav/' },
                    { label: 'Update', translations: { fr: 'Mise à jour' }, link: '/esp3dlib/version_3x/documentation/update/' },
                    { label: 'Compilation', link: '/esp3dlib/version_3x/documentation/compilation/' },
                    { label: 'FAQ', link: '/esp3dlib/version_3x/documentation/faq/' },
                    { label: 'API', link: '/esp3dlib/version_3x/documentation/api/' },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: 'ESP3D-TFT',
          collapsed: true,
          items: [
            { label: 'What Is ESP3D-TFT?', translations: { fr: "Qu'est-ce qu'ESP3D-TFT ?" }, link: '/esp3d-tft/' },
            {
              label: 'Version 1.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-tft/version_1x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d-tft/version_1x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d-tft/version_1x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-tft/version_1x/hardware/' },
                    { label: 'ESP32', link: '/esp3d-tft/version_1x/hardware/esp32/' },
                    { label: 'ESP32-S3', link: '/esp3d-tft/version_1x/hardware/esp32-s3/' },
                  ],
                },
                { label: 'Installation', link: '/esp3d-tft/version_1x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3d-tft/version_1x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-tft/version_1x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3d-tft/version_1x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification' }, link: '/esp3d-tft/version_1x/documentation/authentication/' },
                    { label: 'Camera', translations: { fr: 'Caméra' }, link: '/esp3d-tft/version_1x/documentation/camera/' },
                    { label: 'Notifications', link: '/esp3d-tft/version_1x/documentation/notifications/' },
                    { label: 'FTP', link: '/esp3d-tft/version_1x/documentation/ftp/' },
                    { label: 'WebDAV Service', translations: { fr: 'Service WebDAV' }, link: '/esp3d-tft/version_1x/documentation/webdavservice/' },
                    { label: 'Update', translations: { fr: 'Mise à jour' }, link: '/esp3d-tft/version_1x/documentation/update/' },
                    { label: 'Compilation', link: '/esp3d-tft/version_1x/documentation/compilation/' },
                    { label: 'FAQ', link: '/esp3d-tft/version_1x/documentation/faq/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-tft/version_1x/documentation/api/' },
                        { label: 'Conventions', link: '/esp3d-tft/version_1x/documentation/api/conventions/' },
                        { label: 'Variables', link: '/esp3d-tft/version_1x/documentation/api/variables/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web' }, link: '/esp3d-tft/version_1x/documentation/api/webhandlers/' },
                        { label: 'Web Sockets', translations: { fr: 'WebSockets' }, link: '/esp3d-tft/version_1x/documentation/api/websockets/' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: 'ESP3D-X',
          collapsed: true,
          items: [
            { label: 'What Is ESP3D-X?', translations: { fr: "Qu'est-ce qu'ESP3D-X ?" }, link: '/esp3d-x/' },
            {
              label: 'Version 2.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-x/version_2x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d-x/version_2x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d-x/version_2x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-x/version_2x/hardware/' },
                    { label: 'PiBot Pendant V1', link: '/esp3d-x/version_2x/hardware/pibot-pendant-v1/' },
                    { label: "2.8' ESP32-2432S028R", link: '/esp3d-x/version_2x/hardware/esp32-2432s028r/' },
                    { label: "3.5' ESP32-3248S035R/C", link: '/esp3d-x/version_2x/hardware/esp32-3248s035r/' },
                    { label: "3.5' DLC32 MAX LCD", link: '/esp3d-x/version_2x/hardware/dlc32-max-lcd/' },
                    { label: "3.5' BZM-V1", link: '/esp3d-x/version_2x/hardware/esp32s3-bzm-tft35-gt911/' },
                    { label: "3.5' ZX3D50CE02S-USRC-4832", link: '/esp3d-x/version_2x/hardware/esp32s3-zx3d50ce02s-usrc-4832/' },
                    { label: "4.3' ESP32-4827S043C", link: '/esp3d-x/version_2x/hardware/esp32s3-4827s043c/' },
                    { label: "4.3' HMI-V3", link: '/esp3d-x/version_2x/hardware/esp32s3-hmi43v3/' },
                    { label: "4.3' ESP32-8048S043C", link: '/esp3d-x/version_2x/hardware/esp32s3-8048s043c/' },
                    { label: "5.0' ESP32-8048S050C", link: '/esp3d-x/version_2x/hardware/esp32s3-8048s050c/' },
                    { label: "7.0' ESP32-8048S070C", link: '/esp3d-x/version_2x/hardware/esp32s3-8048s070c/' },
                    { label: "7.0' Waveshare Touch-LCD-7", link: '/esp3d-x/version_2x/hardware/esp32s3-8048-touch-lcd-7/' },
                    { label: "1.47' Waveshare Touch-LCD-1.47", link: '/esp3d-x/version_2x/hardware/esp32-s3-touch-lcd-1-47/' },
                    { label: "1.47' Waveshare LCD-1.47B", link: '/esp3d-x/version_2x/hardware/esp32-s3-lcd-1-47b/' },
                  ],
                },
                { label: 'Installation', link: '/esp3d-x/version_2x/installation/' },
                { label: 'User Guide', translations: { fr: 'Guide utilisateur' }, link: '/esp3d-x/version_2x/user-guide/' },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3d-x/version_2x/showcase/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-x/version_2x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes' }, link: '/esp3d-x/version_2x/documentation/commands/' },
                    { label: 'Lua Scripting', translations: { fr: 'Scripting Lua' }, link: '/esp3d-x/version_2x/documentation/lua-scripting/' },
                    { label: 'Authentication', translations: { fr: 'Authentification' }, link: '/esp3d-x/version_2x/documentation/authentication/' },
                    { label: 'Camera', translations: { fr: 'Caméra' }, link: '/esp3d-x/version_2x/documentation/camera/' },
                    { label: 'Notifications', link: '/esp3d-x/version_2x/documentation/notifications/' },
                    { label: 'WebDAV Service', translations: { fr: 'Service WebDAV' }, link: '/esp3d-x/version_2x/documentation/webdavservice/' },
                    { label: 'File Transfer', translations: { fr: 'Transfert de fichiers' }, link: '/esp3d-x/version_2x/documentation/file-transfer/' },
                    { label: 'Update', translations: { fr: 'Mise à jour' }, link: '/esp3d-x/version_2x/documentation/update/' },
                    { label: 'Customization', translations: { fr: 'Personnalisation' }, link: '/esp3d-x/version_2x/documentation/customization/' },
                    { label: 'Compilation', link: '/esp3d-x/version_2x/documentation/compilation/' },
                    { label: 'Porting', translations: { fr: 'Portage' }, link: '/esp3d-x/version_2x/documentation/porting/' },
                    { label: 'FAQ', link: '/esp3d-x/version_2x/documentation/faq/' },
                    {
                      label: 'Code Reference (CodeWiki)', translations: { fr: 'Référence du code (CodeWiki)' },
                      collapsed: true,
                      autogenerate: { directory: 'ESP3D-X/Version_2X/documentation/codewiki' },
                    },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-x/version_2x/documentation/api/' },
                        { label: 'Conventions', link: '/esp3d-x/version_2x/documentation/api/conventions/' },
                        { label: 'Variables', link: '/esp3d-x/version_2x/documentation/api/variables/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web' }, link: '/esp3d-x/version_2x/documentation/api/webhandlers/' },
                        { label: 'WebSockets', link: '/esp3d-x/version_2x/documentation/api/websockets/' },
                        { label: 'WebDAV Service', translations: { fr: 'Service WebDAV' }, link: '/esp3d-x/version_2x/documentation/api/webdavservice/' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: 'ESP3D-WebUI',
          collapsed: true,
          items: [
            { label: 'What Is ESP3D-WebUI?', translations: { fr: "Qu'est-ce qu'ESP3D-WebUI ?" }, link: '/esp3d-webui/' },
            {
              label: 'Version 2.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-webui/version_2x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d-webui/version_2x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d-webui/version_2x/features/' },
                { label: 'Installation', link: '/esp3d-webui/version_2x/installation/' },
                { label: 'Documentation', link: '/esp3d-webui/version_2x/documentation/' },
                { label: 'Showcase', translations: { fr: 'Galerie' }, link: '/esp3d-webui/version_2x/showcase/' },
              ],
            },
            {
              label: 'Version 3.X',
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-webui/version_3x/' },
                { label: 'Credits', translations: { fr: 'Crédits' }, link: '/esp3d-webui/version_3x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités' }, link: '/esp3d-webui/version_3x/features/' },
                { label: 'Installation', link: '/esp3d-webui/version_3x/installation/' },
                {
                  label: 'Documentation',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-webui/version_3x/documentation/' },
                    { label: 'Themes', translations: { fr: 'Thèmes' }, link: '/esp3d-webui/version_3x/documentation/themes/' },
                    { label: 'Polling', translations: { fr: 'Interrogation' }, link: '/esp3d-webui/version_3x/documentation/polling/' },
                    { label: 'Extensions', link: '/esp3d-webui/version_3x/documentation/extensions/' },
                    { label: 'Camera', translations: { fr: 'Caméra' }, link: '/esp3d-webui/version_3x/documentation/camera/' },
                    { label: 'Extra Content', translations: { fr: 'Contenu supplémentaire' }, link: '/esp3d-webui/version_3x/documentation/extra/' },
                    { label: 'Macros', link: '/esp3d-webui/version_3x/documentation/macros/' },
                    { label: 'Translation', translations: { fr: 'Traduction' }, link: '/esp3d-webui/version_3x/documentation/translation/' },
                    { label: 'Update', translations: { fr: 'Mise à jour' }, link: '/esp3d-webui/version_3x/documentation/update/' },
                    { label: 'Compilation', link: '/esp3d-webui/version_3x/documentation/compilation/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-webui/version_3x/documentation/api/' },
                        { label: 'Conventions', link: '/esp3d-webui/version_3x/documentation/api/conventions/' },
                        { label: 'File Upload', translations: { fr: 'Envoi de fichiers' }, link: '/esp3d-webui/version_3x/documentation/api/fileupload/' },
                        { label: 'Real-Time Commands', translations: { fr: 'Commandes en temps réel' }, link: '/esp3d-webui/version_3x/documentation/api/realtimecmd/' },
                        { label: 'Variables List', translations: { fr: 'Liste des variables' }, link: '/esp3d-webui/version_3x/documentation/api/variableslist/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web' }, link: '/esp3d-webui/version_3x/documentation/api/webhandlers/' },
                        { label: 'Web Sockets', translations: { fr: 'WebSockets' }, link: '/esp3d-webui/version_3x/documentation/api/websockets/' },
                        { label: 'Extensions API', translations: { fr: "API d'extensions" }, link: '/esp3d-webui/version_3x/documentation/api/extensions/' },
                      ],
                    },
                  ],
                },
                {
                  label: 'Showcase', translations: { fr: 'Galerie' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/esp3d-webui/version_3x/showcase/' },
                    { label: 'UI', translations: { fr: 'Interface' }, link: '/esp3d-webui/version_3x/showcase/ui/' },
                    { label: 'Themes', translations: { fr: 'Thèmes' }, link: '/esp3d-webui/version_3x/showcase/themes/' },
                    { label: 'Extensions', link: '/esp3d-webui/version_3x/showcase/extensions/' },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: 'Extra Tools', translations: { fr: 'Outils supplémentaires' },
          collapsed: true,
          items: [
            { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/tools/' },
            { label: 'SD Tools', translations: { fr: 'Outils SD' }, link: '/tools/sdtools/' },
            {
              label: 'Discovery Tools', translations: { fr: 'Outils de découverte' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu' }, link: '/tools/discovery/' },
                { label: 'SSDP', link: '/tools/discovery/ssdp/' },
                { label: 'mDNS', link: '/tools/discovery/mdns/' },
                { label: 'NetNeighbor', link: '/tools/discovery/netneighbor/' },
              ],
            },
          ],
        },
        { label: 'Sponsoring', link: '/sponsoring/', attrs: { class: 'sidebar-toplink' } },
      ],

      /** MkDocs-style ` ```Text ` fences → Shiki `txt` (avoids EC warnings). */
      expressiveCode: {
        shiki: {
          langAlias: {
            Text: 'txt',
            text: 'txt',
          },
        },
      },

      customCss: [
        './src/styles/custom.css',
      ],

      head: [
        {
          tag: 'script',
          attrs: { defer: true, src: '/sidebar-accordion.js' },
        },
        {
          tag: 'script',
          attrs: { defer: true, src: '/toc-scroll-spy-fix.js' },
        },
        {
          tag: 'script',
          attrs: { defer: true, src: '/image-lightbox.js' },
        },
        {
          tag: 'script',
          attrs: {
            async: true,
            src: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7000738315770053',
            crossorigin: 'anonymous',
          },
        },

        // === 2. Script Google Analytics (gtag) ===
        {
          tag: 'script',
          attrs: {
            async: true,
            src: 'https://www.googletagmanager.com/gtag/js?id=G-7YYLL9PTPV',
          },
        },

        // === 3. Configuration de gtag (le script inline) ===
        {
          tag: 'script',
          content: `
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', 'G-7YYLL9PTPV');
          `,
        },
      ],

      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/luc-github/esp3d.io',
        },
        {
          icon: 'discord',
          label: 'Discord',
          href: 'https://discord.gg/2VPtHqafBm',
        },
      ],

      editLink: {
        baseUrl: 'https://github.com/luc-github/esp3d.io/edit/main/esp3d-starlight/'
      },
    })
  ],

  sitemap: true,
});
