JINGLE STUDIO AI — Proyecto minimalista en 2 HTML + .env + Netlify
===================================================================

Contenido incluido:
- index.html        -> Plataforma completa de clientes en UN solo archivo HTML autocontenido.
- admin.html        -> Panel de administración APARTE en otro archivo HTML autocontenido.
- .env              -> Archivo de claves listo para completar (OpenRouter, Kie.ai, Gemini, Webpay).
- netlify.toml      -> Configuración lista para Netlify (protege .env/server y rutea /admin y /api/*).
- assets/           -> Logo, video de fondo y audios de muestra.
- server.ts/server/ -> Servidor Express que protege tus claves del .env y procesa video/audio IA + FFmpeg.
- package.json      -> Dependencias necesarias para ejecutar el servidor.

Opción A — Hosting en Netlify (Frontend) + Backend Node (Render/Railway/VPS con FFmpeg):
1. Sube el backend (server.ts, server/, package.json, firebase-applet-config.json) a tu servidor Node
   con FFmpeg instalado y carga allí las variables de ".env" (con APP_URL="https://tu-sitio.netlify.app").
2. En "netlify.toml", descomenta el bloque [[redirects]] de "/api/*" con la URL de tu backend.
3. Sube la carpeta a Netlify (los archivos .env y server/* quedan bloqueados por netlify.toml).
   - Recuerda agregar tu dominio .netlify.app en Firebase Auth -> Authorized domains.

Opción B — Todo junto en servidor Node (local o VPS):
1. Completa ".env" con tus claves reales y APP_URL.
2. Instala dependencias: npm install
3. Inicia la plataforma: npm start
   - Cliente: http://localhost:3000/
   - Admin:   http://localhost:3000/admin.html
