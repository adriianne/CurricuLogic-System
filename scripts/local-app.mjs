// local-app.mjs
//
// Runs the pages on this computer, with "Scan a transcript" working, and nothing deployed:
//
//   node scripts/local-app.mjs            -> http://localhost:8123   read by Windows itself: no key, nothing uploaded
//   node scripts/local-app.mjs --gemini   -> the same, read by Gemini, as the real scan does
//
// Gemini needs an API key in the file .env.local in the repository folder (Git ignores it):
//   GEMINI_API_KEY=...
// Without a key the pages still run and the Gemini scan stays off. The key is never sent to the browser.
//
// THE PAGES STILL USE THE LIVE DATABASE: whatever is saved in them is real. This program itself does not use it.
// It answers this computer only, so it does not check who is signed in. supabase/functions/analyze-tor does, and must:
// it is public. Apart from that check, the Gemini scan does what that function does; keep the two the same.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSY_MESSAGE, callGeminiHedged, DEFAULT_MODELS } from '../supabase/functions/_shared/geminicall.mjs';
import { checkFiles, cleanPassed, cleanSubjects, failureMessage, MAX_BASE64_CHARS, promptFor, readAnswer, textOf, worth } from '../supabase/functions/_shared/torjudge.mjs';
import { readWithWindows, WORDING } from './localreader/windowsreader.mjs';

const GEMINI = process.argv.includes('--gemini');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8123;
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const SCAN = '/local/analyze-tor';
const PUBLISH = ['index.html', 'assets', 'cura', 'features', 'shared'];       // the same as scripts/build-static.mjs
const MODELS = ['gemini-flash-latest', ...DEFAULT_MODELS.filter((m) => m !== 'gemini-flash-latest')];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

// Read each time, so a key can be added without a restart.
async function apiKey() {
    const text = await readFile(join(ROOT, '.env.local'), 'utf8').catch(() => '');
    return (/^\s*GEMINI_API_KEY\s*=\s*["']?([^"'\s]+)/m.exec(text)?.[1] ?? process.env.GEMINI_API_KEY ?? '').trim();
}

async function scan(req) {
    const key = GEMINI ? await apiKey() : '';
    if (GEMINI && !key) return [500, { error: 'Add GEMINI_API_KEY to .env.local first.' }];
    const parts = []; let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BASE64_CHARS + 500_000) return [413, { error: 'Those files are too large together. Send fewer pages at a time.' }];
        parts.push(chunk);
    }
    const { files, subjects, passed } = JSON.parse(Buffer.concat(parts).toString('utf8'));
    const bad = checkFiles(files);
    if (bad) return [400, { error: bad }];
    const list = cleanSubjects(subjects);
    const had = cleanPassed(passed);
    if (!list.length) return [400, { error: 'This student has no subjects left to credit.' }];
    if (!GEMINI) {
        const [status, answer] = await readWithWindows(files, list);
        console.log(`Scan read by Windows; lines: ${answer.lines?.length ?? 0}`);       // never what was read
        return [status, answer];
    }
    const call = await callGeminiHedged({
        apiKey: key, models: MODELS, deadlineMs: 140_000, accept: (data) => worth(data, list, had),
        body: {
            contents: [{ parts: [...files.flatMap((f, i) => [{ text: `File ${i + 1}:` }, { inline_data: { mime_type: f.mimeType, data: f.data } }]), { text: promptFor(list, had) }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 32768 },
        },
    });
    if (!call.ok) {
        console.error('Scan failed:', call.detail);
        return [call.busy ? 503 : 502, { error: failureMessage(call, BUSY_MESSAGE) }];
    }
    const { ok, ...answer } = readAnswer(textOf(call.data), list, had);
    console.log(`Scan answered by ${call.model}; lines: ${answer.lines?.length ?? 0}`);       // never what was read
    return [ok ? 200 : 422, answer];
}

async function page(path) {
    const file = resolve(ROOT, '.' + (path.endsWith('/') ? path + 'index.html' : path));
    const rel = relative(ROOT, file);
    if (isAbsolute(rel) || !PUBLISH.includes(rel.split(sep)[0]) || rel.split(sep).some((s) => s.startsWith('.'))) return null;
    const data = await readFile(file).catch(() => null);
    if (!data) return null;
    const extra = path === '/shared/js/app/config.js' && (!GEMINI || await apiKey())
        ? `\n;window.CURRICULOGIC.TOR_SCAN = true; window.CURRICULOGIC.TOR_SCAN_URL = '${SCAN}';   // added by scripts/local-app.mjs\n` : '';
    let text = extra ? data + extra : data;
    if (!GEMINI && path === '/shared/js/records/torscan.js') {
        text = data.toString('utf8');
        for (const [from, to] of WORDING) text = text.replace(from, () => to);
    }
    return { type: TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', data: text };
}

http.createServer(async (req, res) => {
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    let path = '';
    try {
        if (!HOSTS.includes(req.headers.host)) return json(403, { error: 'Not allowed.' });
        path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (path === SCAN) {
            // Another website open in the same browser must not use the key.
            if (req.method !== 'POST' || !HOSTS.some((h) => req.headers.origin === 'http://' + h)) return json(403, { error: 'Not allowed.' });
            return json(...await scan(req));
        }
        const found = await page(path);
        if (!found) return res.writeHead(404).end('Not found');
        res.writeHead(200, { 'Content-Type': found.type, 'Cache-Control': 'no-store' }).end(found.data);
    } catch (err) {
        console.error('Error:', err?.name);
        if (!res.headersSent) json(500, { error: 'Something went wrong while reading the transcript.' });
    }
}).listen(PORT, '127.0.0.1', async () => console.log(`Ready: http://localhost:${PORT}  Scan a transcript: ${!GEMINI ? 'on, read by Windows on this computer' : await apiKey() ? 'on, read by Gemini' : 'off (no key in .env.local)'}`));
