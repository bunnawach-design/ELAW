const http = require('http');
const fs = require('fs');
const path = require('path');
const { generateAiCoachReply } = require('./api/ai-coach');

// โหลดค่าจากไฟล์ .env ในเครื่อง (ถ้ามี) โดยไม่เขียนทับ Environment Variable หลัก
try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
        fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line => {
            const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
            if (match && process.env[match[1]] === undefined) {
                process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
            }
        });
    }
} catch (e) { }

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT_DIR = path.resolve(__dirname);

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp'
};

// ไฟล์ที่ห้ามเปิดให้เข้าถึงผ่าน HTTP โดยตรง
const BLOCKED_FILENAMES = new Set([
    'server.js',
    'ai-coach.js',
    'supabase_schema.sql',
    'readme.md',
    'package.json',
    'package-lock.json',
    '.gitignore',
    '.env',
    '.env.example'
]);

const ALLOWED_EXTENSIONS = new Set(Object.keys(MIME_TYPES));

const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
        "font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com data:",
        "img-src 'self' data: https: blob:",
        "frame-src https://www.youtube.com https://youtube.com https://www.youtube-nocookie.com https://youtu.be",
        "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://cdn.jsdelivr.net",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'"
    ].join('; ')
};

function sendError(res, statusCode, message) {
    res.writeHead(statusCode, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(message);
}

const server = http.createServer((req, res) => {
    const cleanUrlPath = (req.url || '/').split('?')[0];

    // Endpoint สำหรับ ELaw AI Coach
    if (cleanUrlPath === '/api/ai-coach') {
        if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            sendError(res, 405, '405 Method Not Allowed');
            return;
        }
        let body = '';
        let aborted = false;
        req.on('data', chunk => {
            body += chunk;
            if (body.length > 65536) {
                aborted = true;
                sendError(res, 413, '413 Payload Too Large');
                req.destroy();
            }
        });
        req.on('end', async () => {
            if (aborted) return;
            try {
                const parsed = body ? JSON.parse(body) : {};
                const result = await generateAiCoachReply(parsed.messages);
                res.writeHead(200, {
                    ...SECURITY_HEADERS,
                    'Content-Type': 'application/json; charset=utf-8',
                    'Cache-Control': 'no-store'
                });
                res.end(JSON.stringify(result));
            } catch (err) {
                res.writeHead(400, {
                    ...SECURITY_HEADERS,
                    'Content-Type': 'application/json; charset=utf-8',
                    'Cache-Control': 'no-store'
                });
                res.end(JSON.stringify({ error: 'Invalid JSON payload' }));
            }
        });
        return;
    }

    // อนุญาตเฉพาะ GET และ HEAD สำหรับไฟล์ Static
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendError(res, 405, '405 Method Not Allowed');
        return;
    }

    let decodedPath;
    try {
        const rawPath = (req.url || '/').split('?')[0];
        decodedPath = decodeURIComponent(rawPath);
    } catch (e) {
        sendError(res, 400, '400 Bad Request');
        return;
    }

    // ป้องกัน Null Byte Injection และ Path Traversal
    if (decodedPath.includes('\0') || decodedPath.includes('..')) {
        sendError(res, 403, '403 Forbidden');
        return;
    }

    const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');

    // บล็อกโฟลเดอร์/ไฟล์ที่ขึ้นต้นด้วยจุด (.git, .env, .vscode), โฟลเดอร์ api/ หรือไฟล์ชั่วคราว (~$)
    const segments = relativePath.split(/[\\/]+/);
    if (segments[0] === 'api' || segments.some(seg => seg.startsWith('.') || seg.startsWith('~$'))) {
        sendError(res, 403, '403 Forbidden');
        return;
    }

    const filePath = path.resolve(ROOT_DIR, relativePath);
    if (filePath !== ROOT_DIR && !filePath.startsWith(ROOT_DIR + path.sep)) {
        sendError(res, 403, '403 Forbidden');
        return;
    }

    const baseName = path.basename(filePath).toLowerCase();
    const ext = path.extname(filePath).toLowerCase();
    if (BLOCKED_FILENAMES.has(baseName) || !ALLOWED_EXTENSIONS.has(ext)) {
        sendError(res, 403, '403 Forbidden');
        return;
    }

    fs.stat(filePath, (statErr, stats) => {
        if (statErr || !stats.isFile()) {
            sendError(res, 404, '404 Not Found');
            return;
        }

        fs.readFile(filePath, (readErr, content) => {
            if (readErr) {
                sendError(res, 500, '500 Internal Server Error');
                return;
            }
            const contentType = MIME_TYPES[ext] || 'application/octet-stream';
            res.writeHead(200, {
                ...SECURITY_HEADERS,
                'Content-Type': contentType,
                'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
                'Pragma': 'no-cache',
                'Expires': '0'
            });
            res.end(req.method === 'HEAD' ? undefined : content);
        });
    });
});

server.listen(PORT, HOST, () => {
    console.log(`ELaw Server running at http://localhost:${PORT}`);
});
