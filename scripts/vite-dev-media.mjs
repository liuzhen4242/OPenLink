// @ts-check
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PUBLIC_IMAGES_ROOT = fileURLToPath(new URL('../public/project-images/', import.meta.url));
const CONTENT_ROOT = fileURLToPath(new URL('../src/content/', import.meta.url));
const ATTACHMENT_ROOT = path.join(CONTENT_ROOT, 'attachment');

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
};

function normalize(str) {
  return str.normalize('NFC');
}

/**
 * Dev-only fallback for /project-images/* requests. The media sync script
 * only runs at `npm run dev`/`npm run build` startup, so a file added to a
 * source folder afterwards would 404 until a restart. Instead of making dev
 * watch folders (unreliable with sync tools), serve the ORIGINAL source file
 * straight from src/content when it hasn't been copied to public yet.
 * Production builds are unaffected: they still ship the synced set.
 */
function devSourceMediaFallbackPlugin() {
  return {
    name: 'openlink-dev-source-media',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || '';
        if (!url.startsWith('/project-images/')) return next();

        const after = url.slice('/project-images/'.length).split('?')[0];
        const decodedAfter = normalize(decodeURIComponent(after));
        const publicFile = path.join(PUBLIC_IMAGES_ROOT, decodedAfter);
        if (existsSync(publicFile)) return next();

        const slashIdx = decodedAfter.lastIndexOf('/');
        if (slashIdx === -1) return next();
        const dirPart = decodedAfter.slice(0, slashIdx);
        const requested = decodedAfter.slice(slashIdx + 1);
        if (requested.startsWith('.')) return next();

        const segments = dirPart.split('/').filter(Boolean);
        if (segments[segments.length - 1] !== 'images') return next();

        // Resolve the article behind the existing public URL, then serve its
        // source attachment folder as a dev-only fallback.
        const articleDir = segments.slice(0, -1).join(path.sep);
        const candidates = [
          path.join(CONTENT_ROOT, 'projects', articleDir),
          path.join(CONTENT_ROOT, 'blog', 'public', articleDir),
          path.join(CONTENT_ROOT, 'blog', 'draft', articleDir),
        ];
        let sourceImages = null;
        for (const candidate of candidates) {
          if (!existsSync(candidate)) continue;
          const note = readdirSync(candidate, { withFileTypes: true }).find((entry) => entry.isFile() && /\.md$/i.test(entry.name));
          if (!note) continue;
          const attachmentDir = path.join(ATTACHMENT_ROOT, path.basename(note.name, '.md'));
          if (existsSync(attachmentDir)) {
            sourceImages = attachmentDir;
            break;
          }
        }
        if (!sourceImages) {
          const flatProjectNote = path.join(CONTENT_ROOT, 'projects', `${articleDir}.md`);
          if (existsSync(flatProjectNote)) {
            const attachmentDir = path.join(ATTACHMENT_ROOT, path.basename(flatProjectNote, '.md'));
            if (existsSync(attachmentDir)) sourceImages = attachmentDir;
          }
        }
        if (!sourceImages) {
          const flatPublicNote = path.join(CONTENT_ROOT, 'blog', 'public', `${articleDir}.md`);
          if (existsSync(flatPublicNote)) {
            const attachmentDir = path.join(ATTACHMENT_ROOT, path.basename(flatPublicNote, '.md'));
            if (existsSync(attachmentDir)) sourceImages = attachmentDir;
          }
        }

        // 搜索顺序：文章自己的附件夹 → attachment/ 根目录。
        // Obsidian 有时把粘贴的图片直接落到 attachment/ 根目录（而不是文章子目录），
        // 这类文件同样要能在 dev 下取到，否则页面表现为"图片更新了但仍 404"。
        const searchDirs = [];
        if (sourceImages && existsSync(sourceImages)) searchDirs.push(sourceImages);
        searchDirs.push(ATTACHMENT_ROOT);

        // Strip a "-480w.webp"-style responsive suffix so a variant request
        // can match the original source file (base name, any extension).
        const requestedBase = requested.replace(/-\d+w\.webp$/i, '').replace(/\.[^.]+$/, '');
        let match = null;
        let filePath = null;
        for (const dir of searchDirs) {
          if (!existsSync(dir)) continue;
          const names = readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
            .map((entry) => entry.name);
          const found = names.find((name) => {
            const nameBase = normalize(name).replace(/\.[^.]+$/, '');
            return normalize(name) === requested || nameBase === requestedBase;
          });
          if (found) {
            match = found;
            filePath = path.resolve(dir, found);
            break;
          }
        }
        if (!match || !filePath) return next();
        if (!filePath.startsWith(path.resolve(CONTENT_ROOT) + path.sep)) return next();

        const ext = path.extname(match).toLowerCase();
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(filePath).on('error', () => res.end()).pipe(res);
      });
    },
  };
}

export { devSourceMediaFallbackPlugin };
