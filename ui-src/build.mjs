import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.join(__dirname, 'index.html');
const entryPath = path.join(__dirname, 'app.ts');
const outDir = path.resolve(__dirname, '..', 'ui');
const outHtmlPath = path.join(outDir, 'app.html');

const result = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2022'],
  minify: true,
  write: false,
});

const jsCode = result.outputFiles[0].text;
const template = fs.readFileSync(templatePath, 'utf8');
const safeJs = jsCode.replace(/<\/script>/gi, '<\\/script>');
// Use a function replacer so literal $` / $' / $& in bundled JS are never expanded!
const finalHtml = template.replace(
  '<!-- INLINE_SCRIPT -->',
  () => `<script>${safeJs}</script>`,
);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outHtmlPath, finalHtml, 'utf8');
console.log(`Built ${outHtmlPath} (${Buffer.byteLength(finalHtml, 'utf8')} bytes)`);
