import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightThemeGalaxy from 'starlight-theme-galaxy';
import astroRehypeMermaid from './integrations/astro-rehype-mermaid.js';
import remarkRelativeMdLinks from './integrations/remark-relative-md-links.js';
import remarkSiteLinks from './integrations/remark-site-links.js';
import { locales, localeKeys } from './src/utils/i18n.mjs';
import { siteMeta, siteTitles } from './src/utils/site_meta.mjs';
import icon from 'astro-icon';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** ESP3D-X documents hosted on the site: repository path → page name. */
const esp3dxDocPages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'integrations/esp3dx-doc-pages.json'), 'utf8')
);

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
      /** GitHub links of ESP3D-X docs hosted here → site pages; locale prefix on translated pages. */
      [remarkSiteLinks, {
        docsDir: path.resolve(__dirname, 'src/content/docs'),
        localeKeys,
        githubPages: esp3dxDocPages,
        githubBase: 'https://github.com/luc-github/ESP3D-X/blob/main/',
        siteBase: '/esp3d-x/version_2x/documentation/reference-docs/',
      }],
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
      // Per language: src/utils/site_meta.mjs (the description through the route middleware).
      title: siteTitles,
      description: siteMeta.en.description,
      routeMiddleware: './src/starlightRouteData.ts',

      // i18n (docs/roadmap/multilingual_i18n_plan.md): English stays at the root,
      // other locales get a URL prefix (`fr`, `zh-tw`).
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
        { label: 'ESP3D Ecosystem', translations: { fr: 'Écosystème ESP3D', 'zh-TW': 'ESP3D 生態系統', 'zh-CN': 'ESP3D 生态系统', es: 'Ecosistema ESP3D', it: 'Ecosistema ESP3D', de: 'ESP3D-Ökosystem' }, link: '/', attrs: { class: 'sidebar-ecosystem-root' } },
        {
          label: 'ESP3D',
          collapsed: true,
          items: [
            { label: 'What Is ESP3D?', translations: { fr: "Qu'est-ce qu'ESP3D ?", 'zh-TW': '什麼是 ESP3D？', 'zh-CN': '什么是 ESP3D？', es: '¿Qué es ESP3D?', it: 'Che cos\'è ESP3D?', de: 'Was ist ESP3D?' }, link: '/esp3d/' },
            {
              label: 'ESP3D Version 2.1.X', translations: { fr: 'ESP3D version 2.1.X', 'zh-TW': 'ESP3D 版本 2.1.X', 'zh-CN': 'ESP3D 版本 2.1.X', es: 'ESP3D versión 2.1.X', it: 'ESP3D Versione 2.1.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-21x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d/version-21x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d/version-21x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-21x/hardware/' },
                    {
                      label: 'ESP Boards', translations: { fr: 'Cartes ESP', 'zh-TW': 'ESP 開發板', 'zh-CN': 'ESP 开发板', es: 'Placas ESP', it: 'Schede ESP', de: 'ESP-Boards' },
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
                      label: 'System Boards', translations: { fr: 'Cartes système', 'zh-TW': '系統開發板', 'zh-CN': '系统板', es: 'Placas de sistema', it: 'Schede di sistema', de: 'Systemboards' },
                      collapsed: true,
                      items: [
                        {
                          label: 'Main boards', translations: { fr: 'Cartes mères', 'zh-TW': '主要開發板', 'zh-CN': '主板', es: 'Placas principales', it: 'Schede principali', de: 'Hauptboards' },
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
                  label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-21x/installation/' },
                    { label: 'Arduino IDE', link: '/esp3d/version-21x/installation/arduino/' },
                    { label: 'PlatformIO', link: '/esp3d/version-21x/installation/vscode-platformio/' },
                    { label: 'Configuration', translations: { 'zh-TW': '設定', 'zh-CN': '配置', es: 'Configuración', it: 'Configurazione', de: 'Konfiguration' }, link: '/esp3d/version-21x/installation/configuration/' },
                  ],
                },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3d/version-21x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-21x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3d/version-21x/documentation/commands/' },
                    { label: 'API', link: '/esp3d/version-21x/documentation/api/' },
                    { label: 'Notifications', translations: { 'zh-TW': '通知', 'zh-CN': '通知', es: 'Notificaciones', it: 'Notifiche', de: 'Benachrichtigungen' }, link: '/esp3d/version-21x/documentation/notifications/' },
                    { label: 'SD transfer', translations: { fr: 'Transfert SD', 'zh-TW': 'SD 傳輸', 'zh-CN': 'SD 传输', es: 'Transferencia por SD', it: 'Trasferimento SD', de: 'SD-Übertragung' }, link: '/esp3d/version-21x/documentation/sdtransfert/' },
                  ],
                },
              ],
            },
            {
              label: 'ESP3D Version 3.X', translations: { fr: 'ESP3D version 3.X', 'zh-TW': 'ESP3D 版本 3.X', 'zh-CN': 'ESP3D 版本 3.X', es: 'ESP3D versión 3.X', it: 'ESP3D Versione 3.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d/version-3x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/hardware/' },
                    {
                      label: 'ESP Boards', translations: { fr: 'Cartes ESP', 'zh-TW': 'ESP 開發板', 'zh-CN': 'ESP 开发板', es: 'Placas ESP', it: 'Schede ESP', de: 'ESP-Boards' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/hardware/esp_boards/' }, 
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
                      label: 'System Boards', translations: { fr: 'Cartes système', 'zh-TW': '系統開發板', 'zh-CN': '系统板', es: 'Placas de sistema', it: 'Schede di sistema', de: 'Systemboards' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/hardware/system_boards/' },
                        {
                          label: 'Main boards', translations: { fr: 'Cartes mères', 'zh-TW': '主要開發板', 'zh-CN': '主板', es: 'Placas principales', it: 'Schede principali', de: 'Hauptboards' },
                          collapsed: true,
                          autogenerate: { directory: 'ESP3D/version-3x/hardware/system_boards/main_boards' },
                        },
                        {
                          label: 'TFT',
                          collapsed: true,
                          items: [
                            { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/hardware/system_boards/tft/' },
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
                  label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/installation/' },
                    { label: 'Arduino IDE', link: '/esp3d/version-3x/installation/arduino/' },
                    { label: 'PlatformIO', link: '/esp3d/version-3x/installation/vscode-platformio/' },
                    { label: 'Configuration', translations: { 'zh-TW': '設定', 'zh-CN': '配置', es: 'Configuración', it: 'Configurazione', de: 'Konfiguration' }, link: '/esp3d/version-3x/installation/configuration/' },
                  ],
                },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3d/version-3x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3d/version-3x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification', 'zh-TW': '身分驗證', 'zh-CN': '认证', es: 'Autenticación', it: 'Autenticazione', de: 'Authentifizierung' }, link: '/esp3d/version-3x/documentation/authentication/' },
                    {
                      label: 'Notifications', translations: { 'zh-TW': '通知', 'zh-CN': '通知', es: 'Notificaciones', it: 'Notifiche', de: 'Benachrichtigungen' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/documentation/notifications/' },
                        { label: 'Pushover', link: '/esp3d/version-3x/documentation/notifications/pushover/' },
                        { label: 'WhatsApp', link: '/esp3d/version-3x/documentation/notifications/whatsapp/' },
                        { label: 'Email & SMTP', translations: { fr: 'E-mail & SMTP', 'zh-TW': '電子郵件與 SMTP', 'zh-CN': '邮件与 SMTP', es: 'Correo y SMTP', it: 'Email e SMTP', de: 'E-Mail & SMTP' }, link: '/esp3d/version-3x/documentation/notifications/email_and_smtp/' },
                        { label: 'IFTTT', link: '/esp3d/version-3x/documentation/notifications/ifttt/' },
                        { label: 'Telegram', link: '/esp3d/version-3x/documentation/notifications/telegram/' },
                        { label: 'Home Assistant', link: '/esp3d/version-3x/documentation/notifications/home-assistant/' },
                      ],
                    },
                    { label: 'Camera', translations: { fr: 'Caméra', 'zh-TW': '攝影機', 'zh-CN': '摄像头', es: 'Cámara', it: 'Telecamera', de: 'Kamera' }, link: '/esp3d/version-3x/documentation/camera/' },
                    { label: 'Update', translations: { fr: 'Mise à jour', 'zh-TW': '更新', 'zh-CN': '更新', es: 'Actualización', it: 'Aggiornamento' }, link: '/esp3d/version-3x/documentation/update/' },
                    { label: 'SD transfer', translations: { fr: 'Transfert SD', 'zh-TW': 'SD 傳輸', 'zh-CN': 'SD 传输', es: 'Transferencia por SD', it: 'Trasferimento SD', de: 'SD-Übertragung' }, link: '/esp3d/version-3x/documentation/sdtransfer/' },
                    { label: 'FTP', link: '/esp3d/version-3x/documentation/ftp/' },
                    { label: 'WebDAV', link: '/esp3d/version-3x/documentation/webdav/' },
                    { label: 'Telnet', link: '/esp3d/version-3x/documentation/telnet/' },
                    { label: 'mDNS', link: '/esp3d/version-3x/documentation/mdns/' },
                    { label: 'SSDP', link: '/esp3d/version-3x/documentation/ssdp/' },
                    { label: 'USB', link: '/esp3d/version-3x/documentation/usb/' },
                    { label: 'Lua', link: '/esp3d/version-3x/documentation/lua/' },
                    { label: 'Compilation', translations: { 'zh-TW': '編譯', 'zh-CN': '编译', es: 'Compilación', it: 'Compilazione', de: 'Kompilierung' }, link: '/esp3d/version-3x/documentation/compilation/' },
                    { label: 'FAQ', translations: { 'zh-TW': '常見問題', 'zh-CN': '常见问题', es: 'Preguntas frecuentes', it: 'Domande frequenti', de: 'Häufig gestellte Fragen' }, link: '/esp3d/version-3x/documentation/faq/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d/version-3x/documentation/api/' },
                        { label: 'Hooks', translations: { 'zh-TW': '掛鉤', 'zh-CN': '钩子', it: 'Hook' }, link: '/esp3d/version-3x/documentation/api/hooks/' },
                        { label: 'Web handlers', translations: { fr: 'Handlers web', 'zh-TW': 'Web 處理常式', 'zh-CN': 'Web 处理程序', es: 'Manejadores web', it: 'Handler web', de: 'Web-Handler' }, link: '/esp3d/version-3x/documentation/api/webhandlers/' },
                        { label: 'Web sockets', translations: { fr: 'WebSockets', 'zh-TW': 'WebSockets', 'zh-CN': 'Web 套接字', es: 'WebSockets', de: 'Web-Sockets' }, link: '/esp3d/version-3x/documentation/api/websockets/' },
                        { label: 'Variables', translations: { 'zh-TW': '變數', 'zh-CN': '变量', it: 'Variabili', de: 'Variablen' }, link: '/esp3d/version-3x/documentation/api/variables/' },
                      ],
                    },
                  ],
                },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d/version-3x/credits/' },
              ],
            },

          ],
        },
        {
          label: 'ESP3DLib',
          collapsed: true,
          items: [
            { label: 'What Is ESP3DLib?', translations: { fr: "Qu'est-ce qu'ESP3DLib ?", 'zh-TW': '什麼是 ESP3DLib？', 'zh-CN': '什么是 ESP3DLib？', es: '¿Qué es ESP3DLib?', it: 'Che cos\'è ESP3DLib?', de: 'Was ist ESP3DLib?' }, link: '/esp3dlib/' },
            {
              label: 'Version 1.X', translations: { 'zh-TW': '版本 1.X', 'zh-CN': '版本 1.X', es: 'Versión 1.X', it: 'Versione 1.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_1x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3dlib/version_1x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3dlib/version_1x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_1x/hardware/' },
                    { label: 'ESP32 Controller', translations: { fr: 'Contrôleur ESP32', 'zh-TW': 'ESP32 控制器', 'zh-CN': 'ESP32 控制器', de: 'ESP32-Controller' }, link: '/esp3dlib/version_1x/hardware/esp32-controller/' },
                    { label: 'FYSETC-E4', link: '/esp3dlib/version_1x/hardware/fysetc-e4/' },
                    { label: 'MKS Tinybee V1', link: '/esp3dlib/version_1x/hardware/mks-tinybee-v1/' },
                    { label: 'MRR-ESPA', link: '/esp3dlib/version_1x/hardware/mrr-espa/' },
                    { label: 'MRR-ESPE', link: '/esp3dlib/version_1x/hardware/mrr-espe/' },
                    { label: 'Panda Zhu/M4', link: '/esp3dlib/version_1x/hardware/panda-zhu-m4/' },
                  ],
                },
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3dlib/version_1x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3dlib/version_1x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_1x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3dlib/version_1x/documentation/commands/' },
                  ],
                },
              ],
            },
            {
              label: 'Version 3.X', translations: { 'zh-TW': '版本 3.X', 'zh-CN': '版本 3.X', es: 'Versión 3.X', it: 'Versione 3.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_3x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3dlib/version_3x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3dlib/version_3x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_3x/hardware/' },
                    { label: 'FYSETC-E4', link: '/esp3dlib/version_3x/hardware/fysetc-e4/' },
                    { label: 'MKS Tinybee V1', link: '/esp3dlib/version_3x/hardware/mks-tinybee-v1/' },
                    { label: 'MRR-ESPA', link: '/esp3dlib/version_3x/hardware/mrr-espa/' },
                    { label: 'MRR-ESPE', link: '/esp3dlib/version_3x/hardware/mrr-espe/' },
                    { label: 'Panda Zhu/M4', link: '/esp3dlib/version_3x/hardware/panda-zhu-m4/' },
                  ],
                },
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3dlib/version_3x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3dlib/version_3x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_3x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3dlib/version_3x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification', 'zh-TW': '身分驗證', 'zh-CN': '认证', es: 'Autenticación', it: 'Autenticazione', de: 'Authentifizierung' }, link: '/esp3dlib/version_3x/documentation/authentication/' },
                    {
                      label: 'Notifications', translations: { 'zh-TW': '通知', 'zh-CN': '通知', es: 'Notificaciones', it: 'Notifiche', de: 'Benachrichtigungen' },
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3dlib/version_3x/documentation/notifications/' },
                        { label: 'Pushover', link: '/esp3dlib/version_3x/documentation/notifications/pushover/' },
                        { label: 'WhatsApp', link: '/esp3dlib/version_3x/documentation/notifications/whatsapp/' },
                        { label: 'Email & SMTP', translations: { fr: 'E-mail & SMTP', 'zh-TW': '電子郵件與 SMTP', 'zh-CN': '邮件与 SMTP', es: 'Correo y SMTP', it: 'Email e SMTP', de: 'E-Mail & SMTP' }, link: '/esp3dlib/version_3x/documentation/notifications/email_and_smtp/' },
                        { label: 'IFTTT', link: '/esp3dlib/version_3x/documentation/notifications/ifttt/' },
                        { label: 'Telegram', link: '/esp3dlib/version_3x/documentation/notifications/telegram/' },
                        { label: 'Home Assistant', link: '/esp3dlib/version_3x/documentation/notifications/home-assistant/' },
                      ],
                    },
                    { label: 'FTP', link: '/esp3dlib/version_3x/documentation/ftp/' },
                    { label: 'WebDAV', link: '/esp3dlib/version_3x/documentation/webdav/' },
                    { label: 'Update', translations: { fr: 'Mise à jour', 'zh-TW': '更新', 'zh-CN': '更新', es: 'Actualización', it: 'Aggiornamento' }, link: '/esp3dlib/version_3x/documentation/update/' },
                    { label: 'Compilation', translations: { 'zh-TW': '編譯', 'zh-CN': '编译', es: 'Compilación', it: 'Compilazione', de: 'Kompilierung' }, link: '/esp3dlib/version_3x/documentation/compilation/' },
                    { label: 'FAQ', translations: { 'zh-TW': '常見問題', 'zh-CN': '常见问题', es: 'Preguntas frecuentes', it: 'Domande frequenti', de: 'Häufig gestellte Fragen' }, link: '/esp3dlib/version_3x/documentation/faq/' },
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
            { label: 'What Is ESP3D-TFT?', translations: { fr: "Qu'est-ce qu'ESP3D-TFT ?", 'zh-TW': '什麼是 ESP3D-TFT？', 'zh-CN': '什么是 ESP3D-TFT？', es: '¿Qué es ESP3D-TFT?', it: 'Che cos\'è ESP3D-TFT?', de: 'Was ist ESP3D-TFT?' }, link: '/esp3d-tft/' },
            {
              label: 'Version 1.X', translations: { 'zh-TW': '版本 1.X', 'zh-CN': '版本 1.X', es: 'Versión 1.X', it: 'Versione 1.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-tft/version_1x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d-tft/version_1x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d-tft/version_1x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-tft/version_1x/hardware/' },
                    { label: 'ESP32', link: '/esp3d-tft/version_1x/hardware/esp32/' },
                    { label: 'ESP32-S3', link: '/esp3d-tft/version_1x/hardware/esp32-s3/' },
                  ],
                },
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3d-tft/version_1x/installation/' },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3d-tft/version_1x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-tft/version_1x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3d-tft/version_1x/documentation/commands/' },
                    { label: 'Authentication', translations: { fr: 'Authentification', 'zh-TW': '身分驗證', 'zh-CN': '认证', es: 'Autenticación', it: 'Autenticazione', de: 'Authentifizierung' }, link: '/esp3d-tft/version_1x/documentation/authentication/' },
                    { label: 'Camera', translations: { fr: 'Caméra', 'zh-TW': '攝影機', 'zh-CN': '摄像头', es: 'Cámara', it: 'Telecamera', de: 'Kamera' }, link: '/esp3d-tft/version_1x/documentation/camera/' },
                    { label: 'Notifications', translations: { 'zh-TW': '通知', 'zh-CN': '通知', es: 'Notificaciones', it: 'Notifiche', de: 'Benachrichtigungen' }, link: '/esp3d-tft/version_1x/documentation/notifications/' },
                    { label: 'FTP', link: '/esp3d-tft/version_1x/documentation/ftp/' },
                    { label: 'WebDAV Service', translations: { fr: 'Service WebDAV', 'zh-TW': 'WebDAV 服務', 'zh-CN': 'WebDAV 服务', es: 'Servicio WebDAV', it: 'Servizio WebDAV', de: 'WebDAV-Dienst' }, link: '/esp3d-tft/version_1x/documentation/webdavservice/' },
                    { label: 'Update', translations: { fr: 'Mise à jour', 'zh-TW': '更新', 'zh-CN': '更新', es: 'Actualización', it: 'Aggiornamento' }, link: '/esp3d-tft/version_1x/documentation/update/' },
                    { label: 'Compilation', translations: { 'zh-TW': '編譯', 'zh-CN': '编译', es: 'Compilación', it: 'Compilazione', de: 'Kompilierung' }, link: '/esp3d-tft/version_1x/documentation/compilation/' },
                    { label: 'FAQ', translations: { 'zh-TW': '常見問題', 'zh-CN': '常见问题', es: 'Preguntas frecuentes', it: 'Domande frequenti', de: 'Häufig gestellte Fragen' }, link: '/esp3d-tft/version_1x/documentation/faq/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-tft/version_1x/documentation/api/' },
                        { label: 'Conventions', translations: { 'zh-TW': '慣例', 'zh-CN': '约定', es: 'Convenciones', it: 'Convenzioni', de: 'Konventionen' }, link: '/esp3d-tft/version_1x/documentation/api/conventions/' },
                        { label: 'Variables', translations: { 'zh-TW': '變數', 'zh-CN': '变量', it: 'Variabili', de: 'Variablen' }, link: '/esp3d-tft/version_1x/documentation/api/variables/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web', 'zh-TW': 'Web 處理常式', 'zh-CN': 'Web 处理程序', es: 'Manejadores web', it: 'Handler web', de: 'Web-Handler' }, link: '/esp3d-tft/version_1x/documentation/api/webhandlers/' },
                        { label: 'Web Sockets', translations: { fr: 'WebSockets', 'zh-TW': 'WebSockets', 'zh-CN': 'Web 套接字', es: 'WebSockets', de: 'Web-Sockets' }, link: '/esp3d-tft/version_1x/documentation/api/websockets/' },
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
            { label: 'What Is ESP3D-X?', translations: { fr: "Qu'est-ce qu'ESP3D-X ?", 'zh-TW': '什麼是 ESP3D-X？', 'zh-CN': '什么是 ESP3D-X？', es: '¿Qué es ESP3D-X?', it: 'Che cos\'è ESP3D-X?', de: 'Was ist ESP3D-X?' }, link: '/esp3d-x/' },
            {
              label: 'Version 2.X', translations: { 'zh-TW': '版本 2.X', 'zh-CN': '版本 2.X', es: 'Versión 2.X', it: 'Versione 2.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-x/version_2x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d-x/version_2x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d-x/version_2x/features/' },
                {
                  label: 'Hardware', translations: { fr: 'Matériel', 'zh-TW': '硬體', 'zh-CN': '硬件' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-x/version_2x/hardware/' },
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
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3d-x/version_2x/installation/' },
                { label: 'User Guide', translations: { fr: 'Guide utilisateur', 'zh-TW': '使用指南', 'zh-CN': '用户指南', es: 'Guía del usuario', it: 'Guida utente', de: 'Benutzerhandbuch' }, link: '/esp3d-x/version_2x/user-guide/' },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3d-x/version_2x/showcase/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-x/version_2x/documentation/' },
                    { label: 'Commands', translations: { fr: 'Commandes', 'zh-TW': '指令', 'zh-CN': '命令', es: 'Comandos', it: 'Comandi', de: 'Befehle' }, link: '/esp3d-x/version_2x/documentation/commands/' },
                    { label: 'Lua Scripting', translations: { fr: 'Scripting Lua', 'zh-TW': 'Lua 腳本', 'zh-CN': 'Lua 脚本', es: 'Programación en Lua', it: 'Scripting Lua', de: 'Lua-Skripting' }, link: '/esp3d-x/version_2x/documentation/lua-scripting/' },
                    { label: 'Authentication', translations: { fr: 'Authentification', 'zh-TW': '身分驗證', 'zh-CN': '认证', es: 'Autenticación', it: 'Autenticazione', de: 'Authentifizierung' }, link: '/esp3d-x/version_2x/documentation/authentication/' },
                    { label: 'Camera', translations: { fr: 'Caméra', 'zh-TW': '攝影機', 'zh-CN': '摄像头', es: 'Cámara', it: 'Telecamera', de: 'Kamera' }, link: '/esp3d-x/version_2x/documentation/camera/' },
                    { label: 'Notifications', translations: { 'zh-TW': '通知', 'zh-CN': '通知', es: 'Notificaciones', it: 'Notifiche', de: 'Benachrichtigungen' }, link: '/esp3d-x/version_2x/documentation/notifications/' },
                    { label: 'WebDAV Service', translations: { fr: 'Service WebDAV', 'zh-TW': 'WebDAV 服務', 'zh-CN': 'WebDAV 服务', es: 'Servicio WebDAV', it: 'Servizio WebDAV', de: 'WebDAV-Dienst' }, link: '/esp3d-x/version_2x/documentation/webdavservice/' },
                    { label: 'File Transfer', translations: { fr: 'Transfert de fichiers', 'zh-TW': '檔案傳輸', 'zh-CN': '文件传输', es: 'Transferencia de archivos', it: 'Trasferimento file', de: 'Dateiübertragung' }, link: '/esp3d-x/version_2x/documentation/file-transfer/' },
                    { label: 'Update', translations: { fr: 'Mise à jour', 'zh-TW': '更新', 'zh-CN': '更新', es: 'Actualización', it: 'Aggiornamento' }, link: '/esp3d-x/version_2x/documentation/update/' },
                    { label: 'Customization', translations: { fr: 'Personnalisation', 'zh-TW': '自訂', 'zh-CN': '自定义', es: 'Personalización', it: 'Personalizzazione', de: 'Anpassung' }, link: '/esp3d-x/version_2x/documentation/customization/' },
                    { label: 'Compilation', translations: { 'zh-TW': '編譯', 'zh-CN': '编译', es: 'Compilación', it: 'Compilazione', de: 'Kompilierung' }, link: '/esp3d-x/version_2x/documentation/compilation/' },
                    { label: 'Porting', translations: { fr: 'Portage', 'zh-TW': '移植', 'zh-CN': '移植', es: 'Portaje', de: 'Portierung' }, link: '/esp3d-x/version_2x/documentation/porting/' },
                    { label: 'FAQ', translations: { 'zh-TW': '常見問題', 'zh-CN': '常见问题', es: 'Preguntas frecuentes', it: 'Domande frequenti', de: 'Häufig gestellte Fragen' }, link: '/esp3d-x/version_2x/documentation/faq/' },
                    {
                      label: 'Reference Documents', translations: { fr: 'Documents de référence', 'zh-TW': '參考文件', 'zh-CN': '参考文档', es: 'Documentos de referencia', it: 'Documenti di riferimento', de: 'Referenzdokumente' },
                      collapsed: true,
                      autogenerate: { directory: 'ESP3D-X/Version_2X/documentation/reference-docs' },
                    },
                    {
                      label: 'Code Reference (CodeWiki)', translations: { fr: 'Référence du code (CodeWiki)', 'zh-TW': '程式碼參考 (CodeWiki)', 'zh-CN': '代码参考（CodeWiki）', es: 'Referencia de código (CodeWiki)', it: 'Riferimento al codice (CodeWiki)', de: 'Code-Referenz (CodeWiki)' },
                      collapsed: true,
                      autogenerate: { directory: 'ESP3D-X/Version_2X/documentation/codewiki' },
                    },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-x/version_2x/documentation/api/' },
                        { label: 'Conventions', translations: { 'zh-TW': '慣例', 'zh-CN': '约定', es: 'Convenciones', it: 'Convenzioni', de: 'Konventionen' }, link: '/esp3d-x/version_2x/documentation/api/conventions/' },
                        { label: 'Variables', translations: { 'zh-TW': '變數', 'zh-CN': '变量', it: 'Variabili', de: 'Variablen' }, link: '/esp3d-x/version_2x/documentation/api/variables/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web', 'zh-TW': 'Web 處理常式', 'zh-CN': 'Web 处理程序', es: 'Manejadores web', it: 'Handler web', de: 'Web-Handler' }, link: '/esp3d-x/version_2x/documentation/api/webhandlers/' },
                        { label: 'WebSockets', translations: { de: 'Web-Sockets' }, link: '/esp3d-x/version_2x/documentation/api/websockets/' },
                        { label: 'WebDAV Service', translations: { fr: 'Service WebDAV', 'zh-TW': 'WebDAV 服務', 'zh-CN': 'WebDAV 服务', es: 'Servicio WebDAV', it: 'Servizio WebDAV', de: 'WebDAV-Dienst' }, link: '/esp3d-x/version_2x/documentation/api/webdavservice/' },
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
            { label: 'What Is ESP3D-WebUI?', translations: { fr: "Qu'est-ce qu'ESP3D-WebUI ?", 'zh-TW': '什麼是 ESP3D-WebUI？', 'zh-CN': '什么是 ESP3D-WebUI？', es: '¿Qué es ESP3D-WebUI?', it: 'Che cos\'è ESP3D-WebUI?', de: 'Was ist ESP3D-WebUI?' }, link: '/esp3d-webui/' },
            {
              label: 'Version 2.X', translations: { 'zh-TW': '版本 2.X', 'zh-CN': '版本 2.X', es: 'Versión 2.X', it: 'Versione 2.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-webui/version_2x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d-webui/version_2x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d-webui/version_2x/features/' },
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3d-webui/version_2x/installation/' },
                { label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' }, link: '/esp3d-webui/version_2x/documentation/' },
                { label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' }, link: '/esp3d-webui/version_2x/showcase/' },
              ],
            },
            {
              label: 'Version 3.X', translations: { 'zh-TW': '版本 3.X', 'zh-CN': '版本 3.X', es: 'Versión 3.X', it: 'Versione 3.X' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-webui/version_3x/' },
                { label: 'Credits', translations: { fr: 'Crédits', 'zh-TW': '致謝', 'zh-CN': '致谢', es: 'Créditos', it: 'Riconoscimenti', de: 'Danksagungen' }, link: '/esp3d-webui/version_3x/credits/' },
                { label: 'Features', translations: { fr: 'Fonctionnalités', 'zh-TW': '功能', 'zh-CN': '功能特性', es: 'Características', it: 'Funzionalità', de: 'Funktionen' }, link: '/esp3d-webui/version_3x/features/' },
                { label: 'Installation', translations: { 'zh-TW': '安裝', 'zh-CN': '安装', es: 'Instalación', it: 'Installazione' }, link: '/esp3d-webui/version_3x/installation/' },
                {
                  label: 'Documentation', translations: { 'zh-TW': '文件', 'zh-CN': '文档', es: 'Documentación', it: 'Documentazione', de: 'Dokumentation' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-webui/version_3x/documentation/' },
                    { label: 'Themes', translations: { fr: 'Thèmes', 'zh-TW': '主題', 'zh-CN': '主题', es: 'Temas', it: 'Temi', de: 'Designs' }, link: '/esp3d-webui/version_3x/documentation/themes/' },
                    { label: 'Polling', translations: { fr: 'Interrogation', 'zh-TW': '輪詢', 'zh-CN': '轮询', es: 'Sondeo', de: 'Abfrage' }, link: '/esp3d-webui/version_3x/documentation/polling/' },
                    { label: 'Extensions', translations: { 'zh-TW': '擴充功能', 'zh-CN': '扩展', es: 'Extensiones', it: 'Estensioni', de: 'Erweiterungen' }, link: '/esp3d-webui/version_3x/documentation/extensions/' },
                    { label: 'Camera', translations: { fr: 'Caméra', 'zh-TW': '攝影機', 'zh-CN': '摄像头', es: 'Cámara', it: 'Telecamera', de: 'Kamera' }, link: '/esp3d-webui/version_3x/documentation/camera/' },
                    { label: 'Extra Content', translations: { fr: 'Contenu supplémentaire', 'zh-TW': '額外內容', 'zh-CN': '附加内容', es: 'Contenido adicional', it: 'Contenuti extra', de: 'Zusatzinhalte' }, link: '/esp3d-webui/version_3x/documentation/extra/' },
                    { label: 'Macros', translations: { 'zh-TW': '巨集', 'zh-CN': '宏', it: 'Macro', de: 'Makros' }, link: '/esp3d-webui/version_3x/documentation/macros/' },
                    { label: 'Translation', translations: { fr: 'Traduction', 'zh-TW': '翻譯', 'zh-CN': '翻译', es: 'Traducción', it: 'Traduzione', de: 'Übersetzung' }, link: '/esp3d-webui/version_3x/documentation/translation/' },
                    { label: 'Update', translations: { fr: 'Mise à jour', 'zh-TW': '更新', 'zh-CN': '更新', es: 'Actualización', it: 'Aggiornamento' }, link: '/esp3d-webui/version_3x/documentation/update/' },
                    { label: 'Compilation', translations: { 'zh-TW': '編譯', 'zh-CN': '编译', es: 'Compilación', it: 'Compilazione', de: 'Kompilierung' }, link: '/esp3d-webui/version_3x/documentation/compilation/' },
                    {
                      label: 'API',
                      collapsed: true,
                      items: [
                        { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-webui/version_3x/documentation/api/' },
                        { label: 'Conventions', translations: { 'zh-TW': '慣例', 'zh-CN': '约定', es: 'Convenciones', it: 'Convenzioni', de: 'Konventionen' }, link: '/esp3d-webui/version_3x/documentation/api/conventions/' },
                        { label: 'File Upload', translations: { fr: 'Envoi de fichiers', 'zh-TW': '檔案上傳', 'zh-CN': '文件上传', es: 'Subida de archivos', it: 'Caricamento file', de: 'Datei-Upload' }, link: '/esp3d-webui/version_3x/documentation/api/fileupload/' },
                        { label: 'Real-Time Commands', translations: { fr: 'Commandes en temps réel', 'zh-TW': '即時指令', 'zh-CN': '实时命令', es: 'Comandos en tiempo real', it: 'Comandi in tempo reale', de: 'Echtzeitbefehle' }, link: '/esp3d-webui/version_3x/documentation/api/realtimecmd/' },
                        { label: 'Variables List', translations: { fr: 'Liste des variables', 'zh-TW': '變數清單', 'zh-CN': '变量列表', es: 'Lista de variables', it: 'Elenco variabili', de: 'Variablenliste' }, link: '/esp3d-webui/version_3x/documentation/api/variableslist/' },
                        { label: 'Web Handlers', translations: { fr: 'Handlers web', 'zh-TW': 'Web 處理常式', 'zh-CN': 'Web 处理程序', es: 'Manejadores web', it: 'Handler web', de: 'Web-Handler' }, link: '/esp3d-webui/version_3x/documentation/api/webhandlers/' },
                        { label: 'Web Sockets', translations: { fr: 'WebSockets', 'zh-TW': 'WebSockets', 'zh-CN': 'Web 套接字', es: 'WebSockets', de: 'Web-Sockets' }, link: '/esp3d-webui/version_3x/documentation/api/websockets/' },
                        { label: 'Extensions API', translations: { fr: "API d'extensions", 'zh-TW': '擴充功能 API', 'zh-CN': '扩展 API', es: 'API de extensiones', it: 'API delle estensioni', de: 'Erweiterungs-API' }, link: '/esp3d-webui/version_3x/documentation/api/extensions/' },
                      ],
                    },
                  ],
                },
                {
                  label: 'Showcase', translations: { fr: 'Galerie', 'zh-TW': '展示案例', 'zh-CN': '作品展示', es: 'Galería', it: 'Galleria', de: 'Galerie' },
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/esp3d-webui/version_3x/showcase/' },
                    { label: 'UI', translations: { fr: 'Interface', 'zh-TW': '介面', 'zh-CN': '界面', es: 'Interfaz', it: 'Interfaccia utente', de: 'Benutzeroberfläche' }, link: '/esp3d-webui/version_3x/showcase/ui/' },
                    { label: 'Themes', translations: { fr: 'Thèmes', 'zh-TW': '主題', 'zh-CN': '主题', es: 'Temas', it: 'Temi', de: 'Designs' }, link: '/esp3d-webui/version_3x/showcase/themes/' },
                    { label: 'Extensions', translations: { 'zh-TW': '擴充功能', 'zh-CN': '扩展', es: 'Extensiones', it: 'Estensioni', de: 'Erweiterungen' }, link: '/esp3d-webui/version_3x/showcase/extensions/' },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: 'Extra Tools', translations: { fr: 'Outils supplémentaires', 'zh-TW': '其他工具', 'zh-CN': '附加工具', es: 'Herramientas adicionales', it: 'Strumenti extra', de: 'Zusatzwerkzeuge' },
          collapsed: true,
          items: [
            { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/tools/' },
            { label: 'SD Tools', translations: { fr: 'Outils SD', 'zh-TW': 'SD 工具', 'zh-CN': 'SD 工具', es: 'Herramientas SD', it: 'Strumenti SD', de: 'SD-Werkzeuge' }, link: '/tools/sdtools/' },
            {
              label: 'Discovery Tools', translations: { fr: 'Outils de découverte', 'zh-TW': '探索工具', 'zh-CN': '发现工具', es: 'Herramientas de descubrimiento', it: 'Strumenti di rilevamento', de: 'Discovery-Werkzeuge' },
              collapsed: true,
              items: [
                { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/tools/discovery/' },
                { label: 'SSDP', link: '/tools/discovery/ssdp/' },
                { label: 'mDNS', link: '/tools/discovery/mdns/' },
                {
                  label: 'NetNeighbor',
                  collapsed: true,
                  items: [
                    { label: 'Overview', translations: { fr: 'Aperçu', 'zh-TW': '總覽', 'zh-CN': '概述', es: 'Descripción general', it: 'Panoramica', de: 'Übersicht' }, link: '/tools/discovery/netneighbor/' },
                    { label: 'User Guide', translations: { fr: 'Guide utilisateur', 'zh-TW': '使用指南', 'zh-CN': '用户指南', es: 'Guía del usuario', it: 'Guida utente', de: 'Benutzerhandbuch' }, link: '/tools/discovery/netneighbor/user-guide/' },
                  ],
                },
              ],
            },
          ],
        },
        { label: 'Sponsoring', translations: { 'zh-TW': '贊助', 'zh-CN': '赞助', es: 'Patrocinio', it: 'Sponsorizzazione' }, link: '/sponsoring/', attrs: { class: 'sidebar-toplink' } },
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
            // Read by SupportNotice.astro (ad blocker notice)
            onload: "window.bannerState='loaded'",
            onerror: "window.bannerState='failed'",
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
