import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const EXPORT_DIR = path.resolve(process.cwd(), 'export');
export const PROJECT_ZIP_PATH = path.join(EXPORT_DIR, 'jingle-studio-ai.zip');
const PROJECT_ZIP_TOKEN_PATH = path.join(EXPORT_DIR, '.zip-token');

const ZIP_README_CONTENT = `JINGLE STUDIO AI — Proyecto minimalista en 2 HTML + .env + Netlify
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
`;

const PYTHON_MINIMAL_ZIP_SCRIPT = `
import json, os, sys, zipfile

root = os.path.abspath(sys.argv[1])
out_zip = os.path.abspath(sys.argv[2])
readme_text = sys.argv[3]

dist_index = os.path.join(root, 'dist', 'index.html')
dist_admin = os.path.join(root, 'dist', 'admin.html')
if not (os.path.exists(dist_index) and os.path.exists(dist_admin)):
    dist_index = os.path.join(root, 'index.html')
    dist_admin = os.path.join(root, 'admin.html')

assets_root = os.path.join(root, 'dist', 'assets')
if not os.path.isdir(assets_root):
    assets_root = os.path.join(root, 'public', 'assets')
if not os.path.isdir(assets_root):
    assets_root = os.path.join(root, 'assets')

env_template_path = os.path.join(root, '.env.example')
with open(env_template_path, 'r', encoding='utf-8') as f:
    env_template = f.read()

with open(os.path.join(root, 'package.json'), 'r', encoding='utf-8') as f:
    pkg = json.load(f)

minimal_pkg = {
    'name': 'jingle-studio-ai',
    'private': True,
    'version': '1.0.0',
    'type': 'module',
    'scripts': {
        'start': 'tsx server.ts',
        'dev': 'tsx server.ts',
    },
    'dependencies': {
        '@google/genai': pkg['dependencies']['@google/genai'],
        'dotenv': pkg['dependencies']['dotenv'],
        'express': pkg['dependencies']['express'],
        'firebase-admin': pkg['dependencies']['firebase-admin'],
        'transbank-sdk': pkg['dependencies']['transbank-sdk'],
        'tsx': pkg['devDependencies']['tsx'],
    },
}

os.makedirs(os.path.dirname(out_zip), exist_ok=True)
tmp_zip = out_zip + '.tmp'

with zipfile.ZipFile(tmp_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
    # 1. Exactamente 2 HTML autocontenidos
    zf.write(dist_index, arcname='jingle-studio-ai/index.html')
    zf.write(dist_admin, arcname='jingle-studio-ai/admin.html')

    # 2. Un archivo .env listo para llenar
    zf.writestr('jingle-studio-ai/.env', env_template)
    zf.writestr('jingle-studio-ai/.env.example', env_template)

    # 3. Assets estáticos (excluyendo capturas de depuración)
    if os.path.isdir(assets_root):
        for dirpath, _dirnames, filenames in os.walk(assets_root):
            for fname in sorted(filenames):
                if fname.startswith('Screenshot_'):
                    continue
                full = os.path.join(dirpath, fname)
                rel = os.path.relpath(full, assets_root)
                zf.write(full, arcname=os.path.join('jingle-studio-ai', 'assets', rel))

    # 4. Backend ligero para leer .env y ejecutar OpenRouter/Kie/Webpay
    zf.write(os.path.join(root, 'server.ts'), arcname='jingle-studio-ai/server.ts')
    server_dir = os.path.join(root, 'server')
    if os.path.isdir(server_dir):
        for fname in sorted(os.listdir(server_dir)):
            if fname.endswith('.ts'):
                zf.write(
                    os.path.join(server_dir, fname),
                    arcname=os.path.join('jingle-studio-ai', 'server', fname),
                )

    for cfg in ('firebase-applet-config.json', 'firestore.rules', 'netlify.toml'):
        cfg_path = os.path.join(root, cfg)
        if os.path.exists(cfg_path):
            zf.write(cfg_path, arcname=os.path.join('jingle-studio-ai', cfg))

    zf.writestr('jingle-studio-ai/package.json', json.dumps(minimal_pkg, indent=2) + '\\n')
    zf.writestr('jingle-studio-ai/README.txt', readme_text)

os.replace(tmp_zip, out_zip)
`;

export function getOrCreateProjectZipToken(): string {
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  if (fs.existsSync(PROJECT_ZIP_TOKEN_PATH)) {
    const existing = fs.readFileSync(PROJECT_ZIP_TOKEN_PATH, 'utf8').trim();
    if (/^[a-f0-9]{48,128}$/i.test(existing)) {
      return existing;
    }
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(PROJECT_ZIP_TOKEN_PATH, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

export async function buildProjectExportZip(): Promise<string> {
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  await execFileAsync(
    'python3',
    ['-c', PYTHON_MINIMAL_ZIP_SCRIPT, process.cwd(), PROJECT_ZIP_PATH, ZIP_README_CONTENT],
    { timeout: 60_000 },
  );
  return PROJECT_ZIP_PATH;
}
