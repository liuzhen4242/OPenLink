import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';

const contentRoot = fileURLToPath(new URL('../src/content/', import.meta.url));
const projectsRoot = path.join(contentRoot, 'projects');
const blogRoot = path.join(contentRoot, 'blog');
const attachmentRoot = path.join(contentRoot, 'attachment');
const publicRoot = fileURLToPath(new URL('../public/project-images/', import.meta.url));

// Each compressible image gets re-encoded at every one of these widths
// (skipping any that would upscale the source). The browser picks whichever
// one best matches the visitor's actual screen via the <img srcset> it's
// given — phones download the small ones, large monitors get the big ones.
const RESPONSIVE_WIDTHS = [480, 800, 1200, 1600, 2000];
const WEBP_QUALITY = 78;

// How many encode jobs run at once. libvips already uses its own thread pool,
// so a small amount of job-level parallelism keeps cores busy without thrashing.
const CONCURRENCY = 4;

const COMPRESSIBLE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tiff', '.avif', '.heic', '.heif']);

// macOS（及部分同步工具）会在真实文件旁生成 AppleDouble 元数据（"._filename"）
// 与 .DS_Store；Windows 会生成 Thumbs.db 缩略图缓存。它们都不是图片：
// 跳过以免污染输出或中断同步。
function isJunk(name) {
  return (
    name.startsWith('._') ||
    name === '.DS_Store' ||
    name === 'Thumbs.db' ||
    name === 'desktop.ini'
  );
}

// sharp refuses to touch images above ~268 million pixels by default, as a
// safety guard against decompression-bomb attacks from untrusted uploads.
// These are our own photos/scans, so it's safe to lift that ceiling.
const SHARP_OPTIONS = { limitInputPixels: false };

let sourceImageCount = 0;
let generatedVariantCount = 0;
let skippedVariantCount = 0;
let passthroughCount = 0;

// Every output file that should exist after this run (relative to publicRoot).
// Collected across all image sets, then used once at the end to remove orphans.
const globalExpected = new Set();

/** All real image files directly inside dir (no recursion). */
function listImageFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && !isJunk(f.name))
    .map((f) => path.join(dir, f.name));
}

/**
 * Compress/convert the given source files into imagesDest.
 * The destination is public/project-images/<ArticleDir>/images, so page URLs
 * stay stable; each source is keyed by its file name.
 *
 * Incremental: an output that already exists and is newer than its source is
 * left untouched, so a dev restart with no new images finishes in milliseconds.
 * Only missing or stale variants are re-encoded, in parallel.
 */
async function processImageFiles(filePaths, imagesDest, label) {
  if (filePaths.length === 0) return;

  mkdirSync(imagesDest, { recursive: true });

  const jobs = []; // { srcPath, destPath, width }
  const tempDirs = [];

  for (const srcPath of filePaths) {
    const name = path.basename(srcPath);
    const ext = path.extname(name).toLowerCase();
    const srcStat = statSync(srcPath);

    // 0 字节空文件（如 Obsidian 粘贴失败的占位）不是有效媒体：
    // sharp 读不了、复制也白费，跳过以免中断整个同步。
    if (srcStat.size === 0) {
      console.warn(`[sync-project-images] skipping empty file ${name}`);
      continue;
    }
    const srcMtime = srcStat.mtimeMs;

    if (!COMPRESSIBLE_EXTENSIONS.has(ext)) {
      // GIF (would lose animation on re-encode), SVG (already tiny), and
      // anything else unrecognized: copy through untouched.
      const destPath = path.join(imagesDest, name);
      globalExpected.add(path.relative(publicRoot, destPath));
      if (existsSync(destPath) && statSync(destPath).mtimeMs >= srcMtime) {
        passthroughCount++; // already up to date
      } else {
        try {
          cpSync(srcPath, destPath);
          passthroughCount++;
        } catch (err) {
          // Windows may temporarily lock a GIF/video that is open in a previewer.
          // One locked passthrough asset must not prevent every later article
          // (and its gallery images) from being synchronized.
          console.warn(
            `[sync-project-images] could not update passthrough ${name}; keeping the existing output and continuing:`,
            err.message
          );
        }
      }
      continue;
    }

    sourceImageCount++;
    const base = name.slice(0, -ext.length);
    let processPath = srcPath;

    // Safari can display HEIC, but Chrome and most deployed browsers cannot.
    // On macOS, use the system decoder first, then let sharp create the same
    // responsive WebP variants as it does for PNG/JPEG sources.
    if (ext === '.heic' || ext === '.heif') {
      if (process.platform !== 'darwin') {
        console.warn(`[sync-project-images] HEIC requires macOS sips: ${name}`);
        continue;
      }
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'openlink-heic-'));
      tempDirs.push(tempDir);
      processPath = path.join(tempDir, `${base}.jpg`);
      try {
        execFileSync('sips', [
          '-s', 'format', 'jpeg',
          '-s', 'formatOptions', '90',
          srcPath,
          '--out', processPath,
        ], { stdio: 'ignore' });
      } catch (err) {
        console.warn(`[sync-project-images] failed to decode ${name}: ${err.message}`);
        continue;
      }
    }

    let originalWidth;
    try {
      const metadata = await sharp(processPath, SHARP_OPTIONS).metadata();
      originalWidth = metadata.width || RESPONSIVE_WIDTHS[RESPONSIVE_WIDTHS.length - 1];
    } catch (err) {
      console.error(
        `[sync-project-images] failed to read ${name}, copying original instead:`,
        err.message
      );
      const destPath = path.join(imagesDest, name);
      globalExpected.add(path.relative(publicRoot, destPath));
      try {
        cpSync(srcPath, destPath);
        passthroughCount++;
      } catch (cpErr) {
        console.error(`[sync-project-images] also failed to copy ${name}:`, cpErr.message);
      }
      continue;
    }

    // Only generate widths that don't upscale the source image.
    let widthsToGenerate = RESPONSIVE_WIDTHS.filter((w) => w <= originalWidth);
    // If the source is smaller than our smallest configured width (e.g.
    // a small icon), still emit exactly one variant at its native size.
    if (widthsToGenerate.length === 0) {
      widthsToGenerate = [originalWidth];
    }

    for (const width of widthsToGenerate) {
      const destPath = path.join(imagesDest, `${base}-${width}w.webp`);
      globalExpected.add(path.relative(publicRoot, destPath));
      if (ext !== '.heic' && ext !== '.heif' && existsSync(destPath) && statSync(destPath).mtimeMs >= srcMtime) {
        skippedVariantCount++;
        continue;
      }
      jobs.push({ srcPath: processPath, destPath, width });
    }
  }

  // Re-encode everything that is missing or stale, in parallel.
  await runWithConcurrency(jobs, CONCURRENCY, async (job) => {
    try {
      await sharp(job.srcPath, SHARP_OPTIONS)
        .resize({ width: job.width, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toFile(job.destPath);
      generatedVariantCount++;
    } catch (err) {
      console.error(
        `[sync-project-images] failed to process ${path.basename(job.srcPath)} (${job.width}w), copying original instead:`,
        err.message
      );
      cpSync(job.srcPath, job.destPath);
      passthroughCount++;
    }
  });

  tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));

  console.log(`[sync-project-images] ${label} -> public/project-images/`);
}

/** Recursively list all files under dir, as paths relative to dir. */
function listFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const rel of listFiles(full)) out.push(path.join(entry.name, rel));
    } else {
      out.push(entry.name);
    }
  }
  return out;
}

/** Run async jobs with bounded concurrency. */
async function runWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return;
  const limit = Math.min(concurrency, items.length);
  async function next() {
    let i;
    while ((i = nextIndex()) !== undefined) {
      await worker(items[i]);
    }
  }
  let cursor = 0;
  const nextIndex = () => (cursor < items.length ? cursor++ : undefined);
  await Promise.all(Array.from({ length: limit }, () => next()));
}

function markdownFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(full);
    return /\.md$/i.test(entry.name) ? [full] : [];
  });
}

function publicArticleDir(notePath) {
  const relativeProject = path.relative(projectsRoot, path.dirname(notePath));
  if (!relativeProject.startsWith('..') && !path.isAbsolute(relativeProject)) {
    return relativeProject || path.basename(notePath, path.extname(notePath));
  }
  const relativeBlog = path.relative(blogRoot, path.dirname(notePath));
  const parts = relativeBlog.split(path.sep);
  if (parts[0] === 'public' || parts[0] === 'draft') parts.shift();
  return parts.length > 0 ? parts.join(path.sep) : path.basename(notePath, path.extname(notePath));
}

/**
 * 收集一篇文章需要同步的源图，按文件名去重（发布目录里同名文件本就会互相覆盖，
 * 所以"一个文件名只取一处来源"是安全且必要的）。
 *
 * 来源有两类：
 * 1. 正文 / gallery 代码块 / frontmatter 里出现的相对引用，按 Markdown 所在目录
 *    解析成真实文件。这样 `../attachment/xxx.png`（散落在 attachment 根目录）
 *    也能被正确同步 —— 以前只扫 attachment/<文章名>/，导致这类图 404。
 * 2. attachment/<文章名>/ 目录下的全部文件，兼容"素材已放入但正文尚未引用"的情况。
 */
function collectSourceImages(notePath) {
  const noteDir = path.dirname(notePath);
  const seen = new Map(); // 文件名 -> 绝对路径

  const add = (absPath) => {
    if (!absPath) return;
    try {
      if (!existsSync(absPath)) return;
      const st = statSync(absPath);
      if (!st.isFile() || st.size === 0) return;
    } catch {
      return;
    }
    const name = path.basename(absPath);
    if (isJunk(name)) return;
    if (!seen.has(name)) seen.set(name, absPath);
  };

  const resolveRef = (raw) => {
    let ref = String(raw || '').trim().replace(/^<(.*)>$/, '$1');
    if (!ref || /^(?:https?:|data:|mailto:|#|\/\/)/i.test(ref)) return;
    ref = ref.split(/[?#]/)[0];
    try {
      ref = decodeURIComponent(ref);
    } catch {
      // 保留原样：非法转义序列不是我们能修的
    }
    const abs = path.resolve(noteDir, ref);
    // 只接受仓库内的文件，避免 ../ 越界读到项目外
    const rootAbs = path.resolve(contentRoot);
    if (!path.resolve(abs).startsWith(rootAbs + path.sep)) return;
    add(abs);
  };

  const text = readFileSync(notePath, 'utf8');

  // Markdown 正文与 frontmatter（coverImage 等）里的 ![](path) 引用
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) {
    resolveRef(m[1]);
  }
  // Obsidian wiki 语法 ![[path]] / ![[path|别名]]
  for (const m of text.matchAll(/!\[\[([^|\]]+)(?:\|[^\]]*)?\]\]/g)) {
    resolveRef(m[1]);
  }
  // gallery 代码块里可以只写裸路径
  for (const block of text.matchAll(/```gallery[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of block[1].split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || /^["']/.test(trimmed)) continue;
      if (/\.(?:jpe?g|png|webp|avif|heic|heif|tiff?|gif|svg|mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(trimmed)) {
        resolveRef(trimmed);
      }
    }
  }

  // 兜底：文章自己的附件目录
  for (const filePath of listImageFiles(path.join(attachmentRoot, path.basename(notePath, '.md')))) {
    const name = path.basename(filePath);
    if (!seen.has(name)) seen.set(name, filePath);
  }

  return [...seen.values()];
}

if (!existsSync(publicRoot)) {
  mkdirSync(publicRoot, { recursive: true });
}

// 每篇文章的图片 = 正文实际引用的文件 + attachment/<文章名>/ 下的文件，
// 统一以文件名为键同步到 public/project-images/<文章目录>/images/。
// 这样不论图片被 Obsidian 放在文章附件夹还是 attachment 根目录，都不会 404。
for (const notePath of [...markdownFiles(projectsRoot), ...markdownFiles(blogRoot)]) {
  const articleDir = publicArticleDir(notePath);
  if (!articleDir || articleDir.startsWith('..')) continue;
  const sources = collectSourceImages(notePath);
  await processImageFiles(sources, path.join(publicRoot, articleDir, 'images'), `images for ${articleDir}`);
}

// Remove outputs whose source no longer exists (keeps the build dir tidy).
for (const rel of listFiles(publicRoot)) {
  if (!globalExpected.has(rel)) {
    const orphan = path.join(publicRoot, rel);
    try {
      unlinkSync(orphan);
      console.log(`[sync-project-images] removed orphan ${rel}`);
    } catch (err) {
      // 文件可能正被系统/预览进程占用（Windows Thumbs.db 等），跳过不中断
      console.warn(`[sync-project-images] could not remove orphan ${rel}:`, err.message);
    }
  }
}

console.log(
  `[sync-project-images] done. source images=${sourceImageCount}, generated=${generatedVariantCount}, up-to-date=${skippedVariantCount}, passthrough=${passthroughCount}`
);
