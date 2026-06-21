const express = require('express');
const cors = require('cors');
const { spawn, exec, execSync } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const path = require('path');
const fs = require('fs');
const os = require('os');
const { extractVideoId, getTranscript } = require('./transcript.cjs');
const { getYtDlpPath, getPythonTrackerPath, getTrackerInfo, verifyPythonTrackerDeps, getEnvWithBinPath, getFfmpegPath } = require('./binpath.cjs');

// Cache dep-verification result (per python path) so we don't spawn a check
// process on every capabilities request. Cleared if server restarts.
const pythonDepCheckCache = new Map();
const { transcribeFile, assemblyAIToAnalysisEvents } = require('./assemblyai.cjs');
const multer = require('multer');
const localStore = require('./localStore.cjs');
const saveStore = require('./saveStore.cjs');
const { COOKIE_FILE, ensureCookieFileForYtDlp, getCookieArg, getBrowserCookieArgs, normalizeCookieFileContent } = require('./cookieUtils.cjs');
const { createYtDlpUserError, classifyYtDlpError, ytDlpErrorResponse } = require('./ytDlpErrors.cjs');

function readServerVersionInfo() {
    const root = path.join(__dirname, '..');
    const readGit = (cmd, fallback) => {
        try {
            return execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || fallback;
        } catch {
            return fallback;
        }
    };

    let version = '0.0.0';
    try {
        version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || version;
    } catch {
        // Keep fallback version.
    }

    return {
        appName: 'VibeCut',
        version,
        commit: readGit('git rev-parse --short HEAD', 'unknown'),
        fullCommit: readGit('git rev-parse HEAD', 'unknown'),
        branch: readGit('git branch --show-current', 'detached'),
        dirty: readGit('git status --short', '') !== '',
        startedAt: new Date().toISOString(),
    };
}

const SERVER_VERSION_INFO = readServerVersionInfo();

// Resolve yt-dlp path once at startup
const YT_DLP = getYtDlpPath();
const childEnv = getEnvWithBinPath();
console.log(`Using yt-dlp: ${YT_DLP}`);

// Newer YouTube player signatures can require yt-dlp's external EJS challenge
// solver. Without this, authenticated cookies may work but only storyboard
// images appear as downloadable formats.
// --js-runtimes node: use the installed Node.js to run the JS challenge solver.
// yt-dlp only enables Deno by default; on machines without Deno (e.g. Germany,
// where YouTube bot-checks are stricter) downloads/caching otherwise fail with
// "No supported JavaScript runtime". Node is always present for VibeCut, and the
// flag is a safe no-op where Deno already exists. (transcript.cjs sets the same
// flag for caption import via YT_DLP_TRANSCRIPT_ARGS.)
const YT_DLP_EJS_ARGS = '--remote-components ejs:github --js-runtimes node --no-progress --retries 20 --fragment-retries 20 --socket-timeout 60';

// Insert extra yt-dlp flags before the final quoted URL argument
function withExtraArgs(cmd, args) {
    return cmd.replace(/("[^"]*")\s*$/, `${args} $1`);
}

// Helper to run yt-dlp commands with multi-stage fallback strategy
async function runYtDlpWithFallback(cmdBuilder, execOptions) {
    const isBotError = (text) => {
        const code = classifyYtDlpError(text).code;
        return code.startsWith('YT_DLP_BOT_PROTECTION') ||
               ['YT_DLP_PRIVATE_VIDEO', 'YT_DLP_AGE_RESTRICTED', 'YT_DLP_VIDEO_UNAVAILABLE'].includes(code);
    };

    const isBrowserCookieUnavailable = (text) => {
        return classifyYtDlpError(text).code === 'YT_DLP_BROWSER_COOKIES_UNAVAILABLE';
    };

    const buildCmd = (useCookies) => withExtraArgs(cmdBuilder(useCookies), YT_DLP_EJS_ARGS);
    const cookieFile = ensureCookieFileForYtDlp();
    let lastYtDlpError = null;

    const errorPriority = (error) => {
        const code = classifyYtDlpError(error, { cookieFileFound: !!cookieFile }).code;
        if (code === 'YT_DLP_ERROR') return 5;
        if (code === 'YT_DLP_BROWSER_COOKIES_UNAVAILABLE') return 10;
        if (code.startsWith('YT_DLP_BOT_PROTECTION')) return 20;
        if (code === 'YT_DLP_COOKIE_FILE_ROTATED') return 30;
        if (code === 'YT_DLP_FORMAT_UNAVAILABLE') return 35;
        if (code === 'YT_DLP_TIMEOUT' || code === 'YT_DLP_MEDIA_BLOCKED') return 50;
        return 40;
    };

    const rememberError = (stage, error) => {
        if (!lastYtDlpError || errorPriority(error) >= errorPriority(lastYtDlpError)) {
            lastYtDlpError = error;
        }
        const details = [error?.stderr, error?.stdout, error?.message].filter(Boolean).join('\n').trim();
        if (details) {
            console.warn(`[yt-dlp] ${stage} failed: ${details.slice(0, 1200)}`);
        }
    };

    // Stage 1: uploaded cookie file. In stricter regions, the media download can
    // fail with a generic yt-dlp error before bot-protection text appears.
    if (cookieFile) {
        try {
            console.log('Running yt-dlp (uploaded cookie file):', buildCmd(true));
            return await execAsync(buildCmd(true), execOptions);
        } catch (cookieError) {
            rememberError('uploaded cookie file', cookieError);
        }
    }

    // Stage 2: no cookies, default client
    const cmdNoCookies = buildCmd(false);
    try {
        console.log('Running yt-dlp (no cookies):', cmdNoCookies);
        return await execAsync(cmdNoCookies, execOptions);
    } catch (error) {
        const stderr = (error.stderr || error.message || '');
        rememberError('no cookies', error);
        if (!isBotError(stderr)) {
            console.log('No-cookie attempt failed. Continuing through remaining yt-dlp fallbacks...');
        } else {
            console.log('Bot protection detected. Trying alternative player clients...');
        }
    }

    // Stage 3: alternative YouTube player clients — these bypass bot checks without cookies
    const PLAYER_CLIENTS = ['ios', 'tv_embedded', 'android', 'mweb'];
    for (const client of PLAYER_CLIENTS) {
        try {
            const clientCmd = withExtraArgs(buildCmd(false), `--extractor-args "youtube:player_client=${client}"`);
            console.log(`Trying player_client=${client}...`);
            const result = await execAsync(clientCmd, execOptions);
            console.log(`Success with player_client=${client}`);
            return result;
        } catch (clientErr) {
            const clientStderr = (clientErr.stderr || clientErr.message || '').toLowerCase();
            rememberError(`player_client=${client}`, clientErr);
            if (isBotError(clientStderr) || clientStderr.includes('requested format')) {
                console.log(`player_client=${client} failed, trying next...`);
                continue;
            }
            throw createYtDlpUserError(clientErr);
        }
    }

    if (!cookieFile) {
        console.log('No uploaded YouTube cookie file found. Trying browser cookies...');
    }

    // Stage 4: --cookies-from-browser for each installed browser
    console.log('Trying browser cookies...');
    for (const { browser, arg } of getBrowserCookieArgs()) {
        try {
            const browserCmd = withExtraArgs(buildCmd(false), arg.trim());
            console.log(`Trying --cookies-from-browser ${browser}...`);
            const result = await execAsync(browserCmd, execOptions);
            console.log(`Success with --cookies-from-browser ${browser}`);
            return result;
        } catch (browserErr) {
            const browserStderr = (browserErr.stderr || browserErr.message || '').toLowerCase();
            rememberError(`--cookies-from-browser ${browser}`, browserErr);
            if (isBrowserCookieUnavailable(browserStderr)) {
                console.log(`Browser ${browser} not available, trying next...`);
                continue;
            }
            if (isBotError(browserStderr)) {
                console.log(`Browser ${browser} cookies didn't resolve bot protection, trying next...`);
                continue;
            }
            continue;
        }
    }

    // All strategies exhausted
    throw createYtDlpUserError(lastYtDlpError || 'sign in to confirm that you are not a bot', { cookieFileFound: !!cookieFile });
}

const app = express();
const PORT = 3001; // Changed to 3001 to match Vite proxy

// Track all spawned child processes for cleanup on shutdown
const activeChildren = new Set();

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// In Electron production mode, serve the built frontend from dist/
const isElectron = process.env.VIBECUT_IS_ELECTRON === '1';
const distPath = path.join(__dirname, '..', 'dist');
if (isElectron && fs.existsSync(distPath)) {
    console.log('[Server] Electron mode: serving static files from dist/');
    app.use(express.static(distPath));
} else {
    app.use(express.static('public'));
}

// Root route to confirm server status
app.get('/', (req, res) => {
    res.send('Vibe Video Editing API Server is running. Access endpoints at /api/...');
});

// Health check endpoint for frontend/Electron to verify server is alive
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        uptime: process.uptime(),
        activeProcesses: activeChildren.size,
        port: PORT,
    });
});

app.get('/api/version', (req, res) => {
    res.json(SERVER_VERSION_INFO);
});

app.post('/api/app/restart', (req, res) => {
    const root = path.join(__dirname, '..');
    const script = process.platform === 'win32'
        ? path.join(root, 'RESTART.bat')
        : path.join(root, 'RESTART.sh');

    if (!fs.existsSync(script)) {
        return res.status(500).json({ success: false, error: `Restart script not found: ${path.basename(script)}` });
    }

    try {
        if (process.platform !== 'win32') {
            try { fs.chmodSync(script, 0o755); } catch {}
        }

        if (process.platform === 'win32') {
            spawn('powershell.exe', [
                '-NoProfile',
                '-ExecutionPolicy', 'Bypass',
                '-Command',
                `Start-Process -FilePath '${script.replace(/'/g, "''")}' -WorkingDirectory '${root.replace(/'/g, "''")}'`
            ], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true }).unref();
        } else {
            spawn('bash', [script], { cwd: root, detached: true, stdio: 'ignore' }).unref();
        }

        res.json({
            success: true,
            message: 'Restart requested. VibeCut will close stale servers, update, and reopen shortly.',
        });
    } catch (err) {
        console.error('[Restart] Failed:', err);
        res.status(500).json({ success: false, error: err.message || 'Could not restart VibeCut.' });
    }
});

const youtubeCacheJobs = new Map();

async function ensureYouTubeVideoCached(videoId) {
    const existing = localStore.hasLocalCache(videoId);
    if (existing.hasVideo) {
        return {
            videoId,
            cached: true,
            cachedPath: existing.videoPath,
            title: `Video ${videoId}`,
            videoSize: existing.videoSize || 0,
        };
    }

    if (youtubeCacheJobs.has(videoId)) {
        console.log(`[YouTubeCache] Joining active download for ${videoId}`);
        return youtubeCacheJobs.get(videoId);
    }

    const job = (async () => {
        const youtubeUrl = `https://www.youtube.com/watch?v=${videoId}`;
        console.log(`[YouTubeCache] Fetching info for: ${videoId}`);

        const infoCmdBuilder = (useCookies) => `"${YT_DLP}" --dump-single-json --no-warnings${useCookies ? getCookieArg() : ''} "${youtubeUrl}"`;
        const { stdout: infoJson } = await runYtDlpWithFallback(infoCmdBuilder, {
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024,
            timeout: 60000,
            env: childEnv
        });
        const info = JSON.parse(infoJson);

        const downloadFormats = [
            { label: 'best MP4 quality', format: 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best' },
            { label: '720p MP4 fallback', format: 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[ext=mp4]/best' },
        ];
        let tempFile = null;
        let lastDownloadError = null;

        try {
            for (const attempt of downloadFormats) {
                tempFile = path.join(os.tmpdir(), `${videoId}_${Date.now()}.mp4`);
                console.log(`[YouTubeCache] Downloading ${videoId} (${attempt.label}) to temp file: ${tempFile}`);

                const downloadCmdBuilder = (useCookies) => `"${YT_DLP}" -f "${attempt.format}" --merge-output-format mp4 -o "${tempFile}"${useCookies ? getCookieArg() : ''} "${youtubeUrl}"`;

                try {
                    await runYtDlpWithFallback(downloadCmdBuilder, {
                        encoding: 'utf8',
                        maxBuffer: 50 * 1024 * 1024,
                        timeout: 1200000,
                        env: childEnv
                    });
                    lastDownloadError = null;
                    break;
                } catch (downloadError) {
                    lastDownloadError = downloadError;
                    const code = classifyYtDlpError(downloadError, { cookieFileFound: !!ensureCookieFileForYtDlp() }).code;
                    console.warn(`[YouTubeCache] ${attempt.label} failed with ${code}: ${downloadError.message}`);
                    try { fs.unlinkSync(tempFile); } catch {}
                    if (!['YT_DLP_TIMEOUT', 'YT_DLP_MEDIA_BLOCKED', 'YT_DLP_FORMAT_UNAVAILABLE'].includes(code)) {
                        break;
                    }
                }
            }

            if (lastDownloadError) {
                throw lastDownloadError;
            }

            if (!tempFile || !fs.existsSync(tempFile)) {
                throw new Error('Downloaded file not found');
            }

            const cachedPath = localStore.saveVideo(videoId, tempFile);
            const stat = fs.statSync(cachedPath);
            return {
                videoId,
                cached: false,
                cachedPath,
                title: info.title || `Video ${videoId}`,
                videoSize: stat.size,
            };
        } finally {
            if (tempFile) fs.unlink(tempFile, () => {});
        }
    })();

    youtubeCacheJobs.set(videoId, job);
    try {
        return await job;
    } finally {
        youtubeCacheJobs.delete(videoId);
    }
}

// Video download endpoint using global yt-dlp
app.get('/api/download', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'Missing YouTube URL' });
    }

    try {
        const videoId = extractVideoId(url);
        if (!videoId) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        const cached = await ensureYouTubeVideoCached(videoId);
        const streamTitle = String(cached.title || `Video ${videoId}`).replace(/[^\w\s-]/g, '').trim() || `Video ${videoId}`;
        const streamStat = fs.statSync(cached.cachedPath);
        console.log(`[Download] Streaming cached file for ${videoId}: ${cached.cachedPath}`);

        res.header('Content-Disposition', `attachment; filename="${streamTitle}.mp4"`);
        res.header('Content-Type', 'video/mp4');
        res.header('Content-Length', streamStat.size);
        res.header('X-Video-Id', videoId);

        const cachedStream = fs.createReadStream(cached.cachedPath);
        cachedStream.pipe(res);

        cachedStream.on('end', () => {
            console.log('Stream complete:', streamTitle);
        });

        cachedStream.on('error', (err) => {
            console.error('Stream error:', err);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to stream video' });
            }
        });

        req.on('close', () => {
            cachedStream.destroy();
        });

        return;

        const youtubeUrl = `https://www.youtube.com/watch?v=${videoId}`;

        console.log(`Getting info for: ${videoId}`);
        const infoCmdBuilder = (useCookies) => `"${YT_DLP}" --dump-single-json --no-warnings${useCookies ? getCookieArg() : ''} "${youtubeUrl}"`;

        const { stdout: infoJson } = await runYtDlpWithFallback(infoCmdBuilder, {
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024,
            timeout: 60000, // 60s — info fetch should be fast
            env: childEnv
        });
        const info = JSON.parse(infoJson);

        const title = info.title.replace(/[^\w\s-]/g, '').trim();
        console.log(`Downloading: ${title} (${info.resolution || info.format_note || 'best quality'})`);

        // Create temp file path
        const tempDir = os.tmpdir();
        const tempFile = path.join(tempDir, `${videoId}_${Date.now()}.mp4`);

        // Download using yt-dlp (async to avoid blocking event loop)
        console.log('Downloading to temp file:', tempFile);

        const downloadCmdBuilder = (useCookies) => `"${YT_DLP}" -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" --merge-output-format mp4 -o "${tempFile}"${useCookies ? getCookieArg() : ''} "${youtubeUrl}"`;

        await runYtDlpWithFallback(downloadCmdBuilder, {
            encoding: 'utf8',
            maxBuffer: 50 * 1024 * 1024,
            timeout: 300000, // 5 minute timeout
            env: childEnv
        });

        console.log('Download complete, streaming to client...');

        // Check file exists
        if (!fs.existsSync(tempFile)) {
            throw new Error('Downloaded file not found');
        }

        // Persist to local cache (non-blocking — don't delay streaming)
        try {
            localStore.saveVideo(videoId, tempFile);
        } catch (cacheErr) {
            console.warn('[Download] Failed to cache locally (continuing):', cacheErr.message);
        }

        const stat = fs.statSync(tempFile);
        res.header('Content-Disposition', `attachment; filename="${title}.mp4"`);
        res.header('Content-Type', 'video/mp4');
        res.header('Content-Length', stat.size);
        res.header('X-Video-Id', videoId);

        // Stream the file to response
        const fileStream = fs.createReadStream(tempFile);
        fileStream.pipe(res);

        fileStream.on('end', () => {
            console.log('Stream complete:', title);
            // Clean up temp file
            fs.unlink(tempFile, (err) => {
                if (err) console.error('Failed to delete temp file:', err);
            });
        });

        fileStream.on('error', (err) => {
            console.error('Stream error:', err);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to stream video' });
            }
            fs.unlink(tempFile, () => { });
        });

        // Handle client disconnect
        req.on('close', () => {
            fileStream.destroy();
            fs.unlink(tempFile, () => { });
        });

    } catch (error) {
        console.error('Download error:', error.message || error);
        // Log full error for debugging
        if (error.stderr) {
            console.error('yt-dlp stderr:', error.stderr);
        }
        if (!res.headersSent) {
            res.status(500).json(ytDlpErrorResponse(error, {
                fallbackMessage: 'Failed to download video from YouTube. Try again with fresh YouTube cookies.'
            }));
        }
    }
});

// Ensure a YouTube video exists in the persistent local cache without streaming
// the full video back through the dev proxy. This is used by export-to-editor.
app.get('/api/ensure-video-cache', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'Missing YouTube URL' });
    }

    try {
        const videoId = extractVideoId(url);
        if (!videoId) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        const cached = await ensureYouTubeVideoCached(videoId);

        res.json({
            success: true,
            videoId,
            cached: cached.cached,
            title: cached.title || '',
            videoSize: cached.videoSize || 0,
        });
    } catch (error) {
        console.error('[EnsureCache] Error:', error.message || error);
        res.status(500).json(ytDlpErrorResponse(error, {
            fallbackMessage: 'Failed to cache this YouTube video. Try again with fresh YouTube cookies.'
        }));
    }
});

// Video info endpoint - fetches metadata without downloading
app.get('/api/video-info', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'Missing YouTube URL' });
    }

    const videoId = extractVideoId(url);
    if (!videoId) {
        return res.status(400).json({ error: 'Invalid YouTube URL' });
    }

    try {
        const youtubeUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const infoCmdBuilder = (useCookies) => `"${YT_DLP}" --dump-single-json --no-warnings${useCookies ? getCookieArg() : ''} "${youtubeUrl}"`;
        console.log('Fetching video info...');

        const { stdout: infoJson } = await runYtDlpWithFallback(infoCmdBuilder, {
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024,
            env: childEnv
        });
        const info = JSON.parse(infoJson);

        res.json({
            id: videoId,
            title: info.title || 'Unknown Title',
            channel: info.channel || info.uploader || 'Unknown Channel',
            thumbnail: info.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
            duration: info.duration || 0,
            uploadDate: info.upload_date || null,
            viewCount: info.view_count || 0,
            description: info.description || ''
        });
    } catch (error) {
        console.error('Video info error:', error.message);
        const classified = ytDlpErrorResponse(error, {
            fallbackMessage: 'Failed to fetch YouTube video details. Try again with fresh YouTube cookies.'
        });
        res.status(500).json({
            ...classified,
            id: videoId,
            thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
        });
    }
});

// Extract audio from a video file via ffmpeg and return as WAV.
// Falls back path for browsers that can't decodeAudioData on YouTube-style MP4s.
const extractAudioUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            const dir = path.join(os.tmpdir(), 'vibecut-audio-extract');
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            cb(null, dir);
        },
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname) || '.mp4';
            cb(null, `extract_${Date.now()}${ext}`);
        },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 },
});
app.post('/api/extract-audio', extractAudioUpload.single('file'), async (req, res) => {
    // Resolve input path: either a YouTube-cached videoId (preferred, no upload)
    // or a multipart file upload.
    let inputPath = null;
    const uploadedPath = req.file?.path;
    const videoIdFromBody = req.body?.videoId;
    const videoIdFromQuery = req.query?.videoId;
    const videoId = videoIdFromBody || videoIdFromQuery;
    let cleanupInput = false;

    if (videoId) {
        try {
            const cached = localStore.getLocalVideoPath(videoId);
            if (cached && fs.existsSync(cached)) {
                inputPath = cached;
            }
        } catch (e) { console.warn('[extract-audio] cache lookup failed:', e.message); }
    }
    if (!inputPath && uploadedPath) {
        inputPath = uploadedPath;
        cleanupInput = true;
    }
    if (!inputPath) {
        return res.status(400).json({ error: 'Provide either ?videoId=… (YouTube cache) or upload a file field.' });
    }

    const outPath = path.join(os.tmpdir(), `extracted_${Date.now()}.wav`);
    try {
        const FFMPEG = getFfmpegPath();
        const sizeMb = (fs.statSync(inputPath).size / 1024 / 1024).toFixed(1);
        console.log(`[extract-audio] Extracting from ${inputPath} (${sizeMb} MB)…`);
        await execAsync(
            `"${FFMPEG}" -i "${inputPath}" -vn -ac 1 -ar 16000 -f wav "${outPath}" -y`,
            { timeout: 180000, env: childEnv, maxBuffer: 50 * 1024 * 1024 }
        );
        if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
            throw new Error('ffmpeg produced no output (no audio stream?)');
        }
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Content-Length', String(fs.statSync(outPath).size));
        const stream = fs.createReadStream(outPath);
        stream.pipe(res);
        stream.on('close', () => {
            if (cleanupInput) { try { fs.unlinkSync(inputPath); } catch {} }
            try { fs.unlinkSync(outPath); } catch {}
        });
    } catch (err) {
        console.error('[extract-audio] error:', err.message);
        if (cleanupInput) { try { fs.unlinkSync(inputPath); } catch {} }
        try { fs.unlinkSync(outPath); } catch {}
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/transcript', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'Missing YouTube URL' });
    }

    const videoId = extractVideoId(url);
    if (!videoId) {
        return res.status(400).json({ error: 'Invalid YouTube URL' });
    }

    try {
        console.log(`Fetching transcript for video: ${videoId}`);
        const data = await getTranscript(videoId);
        res.json(data);
    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: error.message || 'Failed to fetch transcript',
            code: error.code,
            title: error.title || (error.code ? 'YouTube transcript failed' : undefined)
        });
    }
});

// Endpoint to update the YouTube cookie fallback used by yt-dlp.
app.post('/api/update-cookies', (req, res) => {
    try {
        const { content } = req.body;
        if (!content || typeof content !== 'string') {
            return res.status(400).json({ error: 'Missing cookie content' });
        }

        const normalized = normalizeCookieFileContent(content);
        fs.writeFileSync(COOKIE_FILE, normalized.content, 'utf8');

        console.log(`Cookies file updated via API (${normalized.count} cookies${normalized.converted ? ', converted from JSON' : ''})`);
        if (normalized.auth?.warning) console.warn(`[Cookies] ${normalized.auth.warning}`);
        res.json({
            success: true,
            message: normalized.auth?.warning
                ? `Cookies updated (${normalized.count}), but the export may be incomplete for signed-in YouTube access.`
                : `Cookies updated successfully (${normalized.count} cookies).`,
            warning: normalized.auth?.warning || '',
            cookieCount: normalized.count,
            convertedFromJson: !!normalized.converted,
            likelyToWork: !!normalized.auth?.looksComplete,
            strongSessionCookieFound: !!normalized.auth?.strongSession,
            authCookieNamesFound: normalized.auth?.found || [],
        });
    } catch (error) {
        console.error('Update cookies error:', error);
        const status = /empty|invalid|cookie file|json|usable|contains no/i.test(error.message || '') ? 400 : 500;
        res.status(status).json({ error: error.message || 'Failed to save cookies file' });
    }
});

// ==================== AI Endpoints ====================

// Load .env.local manually since we don't have dotenv
// In Electron, check VIBECUT_ENV_PATH (userData) first, then project root
try {
    const envPaths = [
        process.env.VIBECUT_ENV_PATH,           // Electron userData path
        path.join(__dirname, '..', '.env.local') // Project root
    ].filter(Boolean);

    let loaded = false;
    for (const envPath of envPaths) {
        if (fs.existsSync(envPath)) {
            const envConfig = fs.readFileSync(envPath, 'utf8');
            envConfig.split('\n').forEach(line => {
                const match = line.match(/^([^=]+)=(.*)$/);
                if (match) {
                    const key = match[1].trim();
                    const value = match[2].trim().replace(/^["']|["']$/g, '');
                    process.env[key] = value;
                }
            });
            console.log(`Loaded environment variables from ${envPath}`);
            loaded = true;
            break;
        }
    }
    if (!loaded) console.warn('.env.local not found in any location');
} catch (e) {
    console.warn('Failed to load .env.local:', e.message);
}

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const KIMI_API_KEY = process.env.KIMI_API_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const MINIMAX_API_KEY = process.env.MINIMAX_API_KEY;
const ASSEMBLYAI_API_KEY = process.env.ASSEMBLYAI_API_KEY;
const PEXELS_API_KEY = process.env.PEXELS_API_KEY;
// YouTube auto-upload OAuth (personal/Testing-mode use). These are the OAuth
// *client* credentials from the user's own Google Cloud project — not an API key.
const YOUTUBE_CLIENT_ID = process.env.YOUTUBE_CLIENT_ID;
const YOUTUBE_CLIENT_SECRET = process.env.YOUTUBE_CLIENT_SECRET;
const YOUTUBE_REDIRECT_URI = process.env.YOUTUBE_REDIRECT_URI || `http://localhost:${PORT}/api/youtube/oauth-callback`;
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-pro';
const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
const KIMI_BASE_URL = process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/v1';
// Kept for back-compat / explicit override. The two-round auto endpoint uses
// FINALIZE_MODEL below by default. To use Kimi instead, pass
// `finalizeModel: 'moonshot-v1-32k'` (or set the env override) on the request.
const KIMI_MODEL_FINALIZE = process.env.KIMI_MODEL_FINALIZE || 'moonshot-v1-32k';
// Default finalize model. Override with FINALIZE_MODEL=gemini-2.5-flash in
// .env.local if your key/tier does not have access to Gemini 3.5 Flash.
const FINALIZE_MODEL = process.env.FINALIZE_MODEL || 'gemini-3.5-flash';

console.log(`Using Gemini Model: ${GEMINI_MODEL}`);
console.log(`Using Gemini API Key: ${GEMINI_API_KEY ? '******' + GEMINI_API_KEY.slice(-4) : 'Not Set'}`);
console.log(`Using Kimi API Key: ${KIMI_API_KEY ? '******' + KIMI_API_KEY.slice(-4) : 'Not Set'}`);
console.log(`Using OpenAI API Key: ${OPENAI_API_KEY ? '******' + OPENAI_API_KEY.slice(-4) : 'Not Set'}`);
console.log(`Using MiniMax API Key: ${MINIMAX_API_KEY ? '******' + MINIMAX_API_KEY.slice(-4) : 'Not Set'}`);
console.log(`Using DeepSeek API Key: ${DEEPSEEK_API_KEY ? '******' + DEEPSEEK_API_KEY.slice(-4) : 'Not Set'} (model: ${DEEPSEEK_MODEL})`);
console.log(`Two-round defaults: discover=${DEEPSEEK_MODEL}, finalize=${FINALIZE_MODEL}`);

// Helper to call Kimi (Moonshot) API
async function callKimi(prompt, model = 'moonshot-v1-8k', retries = 3) {
    if (!KIMI_API_KEY) throw new Error("KIMI_API_KEY not set in .env.local");

    const url = `${KIMI_BASE_URL.replace(/\/$/, '')}/chat/completions`;
    let attempt = 0;

    while (attempt <= retries) {
        try {
            // K2 reasoning models can take a while; give them up to 4 minutes.
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${KIMI_API_KEY}`
                },
                body: JSON.stringify({
                    model: model,
                    messages: [
                        { role: "system", content: "You are a helpful assistant that outputs only valid JSON." },
                        { role: "user", content: prompt }
                    ],
                    // kimi-k2.5 / kimi-k2.6 reject any temperature except 1; older moonshot-v1 models
                    // accept 0–1. Send 1 for the K2 family, 0.3 otherwise.
                    temperature: /^kimi-k2/i.test(String(model)) ? 1 : 0.3
                }),
                signal: AbortSignal.timeout(240000),
            });

            if (!response.ok) {
                const errorText = await response.text();
                if (response.status === 429) {
                    if (attempt < retries) {
                        const delay = Math.pow(2, attempt) * 2000;
                        console.log(`[Kimi] Rate limited (429). Retrying in ${delay / 1000}s...`);
                        await new Promise(res => setTimeout(res, delay));
                        attempt++;
                        continue;
                    }
                }
                throw new Error(`Kimi API Error ${response.status}: ${errorText}`);
            }

            const data = await response.json();
            const text = data.choices?.[0]?.message?.content || '{}';

            try {
                return JSON.parse(text.replace(/```json|```/g, '').trim());
            } catch (parseError) {
                console.error('[Kimi] JSON Parse Error:', parseError.message);
                console.error('Raw Output:', text);
                throw new Error('Failed to parse Kimi AI response');
            }

        } catch (error) {
            const cause = error?.cause ? ` (cause: ${error.cause.code || error.cause.message || error.cause})` : '';
            console.log(`[Kimi] Error: ${error.message}${cause}. Retrying...`);
            if (attempt >= retries) throw error;
            attempt++;
            await new Promise(res => setTimeout(res, 1000));
        }
    }
}

// Helper to call DeepSeek API (OpenAI-compatible). Returns { json, usage }.
async function callDeepSeek(prompt, model = DEEPSEEK_MODEL, retries = 3, { returnUsage = false } = {}) {
    if (!DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY not set in .env.local");

    const url = `${DEEPSEEK_BASE_URL.replace(/\/$/, '')}/chat/completions`;
    let attempt = 0;

    while (attempt <= retries) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${DEEPSEEK_API_KEY}`
                },
                body: JSON.stringify({
                    model,
                    messages: [
                        { role: "system", content: "You are a helpful assistant that outputs only valid JSON. Do not include explanation or markdown formatting — only raw JSON." },
                        { role: "user", content: prompt }
                    ],
                    temperature: 0.3,
                    response_format: { type: 'json_object' }
                })
            });

            if (!response.ok) {
                const errorText = await response.text();
                if (response.status === 429 || response.status >= 500) {
                    if (attempt < retries) {
                        const delay = Math.pow(2, attempt) * 2000;
                        console.log(`[DeepSeek] Error ${response.status}. Retrying in ${delay / 1000}s...`);
                        await new Promise(res => setTimeout(res, delay));
                        attempt++;
                        continue;
                    }
                }
                throw new Error(`DeepSeek API Error ${response.status}: ${errorText}`);
            }

            const data = await response.json();
            const text = data.choices?.[0]?.message?.content || '{}';
            const usage = data.usage || null;
            try {
                const json = JSON.parse(text.replace(/```json|```/g, '').trim());
                return returnUsage ? { json, usage, model } : json;
            } catch (parseError) {
                console.error('[DeepSeek] JSON Parse Error:', parseError.message);
                console.error('Raw Output:', text.slice(0, 500));
                throw new Error('Failed to parse DeepSeek response');
            }
        } catch (error) {
            if (attempt >= retries) throw error;
            console.log(`[DeepSeek] Error: ${error.message}. Retrying...`);
            attempt++;
            await new Promise(res => setTimeout(res, 1000));
        }
    }
}

// Provider dispatcher — routes by model name prefix. Returns parsed JSON.
// opts can include { maxOutputTokens } — currently only honored by callGemini.
async function callModel(prompt, model, opts = {}) {
    if (!model) throw new Error('Model name required');
    const m = String(model).toLowerCase();
    if (m === 'codex' || m === 'local:codex') return callCodex(prompt);
    if (m.startsWith('deepseek')) return callDeepSeek(prompt, model);
    if (m.startsWith('kimi') || m.startsWith('moonshot')) return callKimi(prompt, model);
    if (m.startsWith('gpt') || m.startsWith('o3') || m.startsWith('o4')) return callOpenAI(prompt, model);
    if (m.startsWith('minimax')) return callMiniMax(prompt, model);
    if (m.startsWith('gemini')) return callGemini(prompt, model, 3, opts);
    throw new Error(`Unknown model provider for: ${model}`);
}

// ============================================================
// Local Codex CLI integration.
// Runs OpenAI's `codex exec` non-interactively using the user's own ChatGPT
// login — no API key, no per-token billing beyond their plan. We spawn it like
// any other local tool (yt-dlp, ffmpeg) and parse JSON out of its final answer.
// ============================================================

// Extract the first complete JSON object/array from arbitrary text output.
function extractJsonFromText(text) {
    if (!text) return null;
    // Strip markdown fences if present.
    let s = text.replace(/```json/gi, '```').trim();
    const fence = s.indexOf('```');
    if (fence !== -1) {
        const end = s.indexOf('```', fence + 3);
        if (end !== -1) s = s.slice(fence + 3, end).trim();
    }
    // Find the first { or [ and scan to its balanced close (string-aware).
    const startObj = s.indexOf('{');
    const startArr = s.indexOf('[');
    let start = -1;
    if (startObj === -1) start = startArr;
    else if (startArr === -1) start = startObj;
    else start = Math.min(startObj, startArr);
    if (start === -1) return null;
    const open = s[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === open) depth++;
        else if (ch === close) { depth--; if (depth === 0) { return s.slice(start, i + 1); } }
    }
    // Unbalanced — let repairTruncatedJson have a go upstream.
    return s.slice(start);
}

function getCodexBin() {
    if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
    // Prefer a PROJECT-LOCAL install (node_modules/.bin/codex). Installing globally
    // on macOS needs sudo (EACCES on /usr/local/lib), so START.sh installs it
    // locally instead — no permissions needed. Fall back to a global 'codex' on PATH.
    const localBin = path.join(
        __dirname, '..', 'node_modules', '.bin',
        process.platform === 'win32' ? 'codex.cmd' : 'codex'
    );
    if (fs.existsSync(localBin)) return localBin;
    return 'codex';
}

// Check whether the Codex CLI is installed and the user is logged in.
// Returns { installed, loggedIn, version, detail }.
function checkCodexStatus() {
    return new Promise((resolve) => {
        const bin = getCodexBin();
        let version = null;
        try {
            version = execSync(`"${bin}" --version`, { encoding: 'utf8', timeout: 8000, env: childEnv }).trim();
        } catch (e) {
            return resolve({ installed: false, loggedIn: false, version: null, detail: 'Codex CLI not found. It installs automatically on the next app update, or run: npm install -g @openai/codex' });
        }
        // `codex login status` exits 0 when authenticated.
        try {
            const out = execSync(`"${bin}" login status`, { encoding: 'utf8', timeout: 8000, env: childEnv });
            const loggedIn = !/not\s+logged|no\s+credentials|please\s+log/i.test(out);
            resolve({ installed: true, loggedIn, version, detail: out.trim() });
        } catch (e) {
            // Non-zero exit usually means "not logged in".
            resolve({ installed: true, loggedIn: false, version, detail: 'Not logged in. Connect your ChatGPT account to use Codex.' });
        }
    });
}

async function callCodex(prompt) {
    const bin = getCodexBin();
    // Write the (potentially large) prompt to a temp file and feed via stdin so we
    // never hit shell arg-length limits.
    const tmpDir = path.join(os.tmpdir(), 'vibecut-codex');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    const promptWithGuard =
        'You are a JSON generator. Do NOT use any tools, do NOT read or write files, ' +
        'do NOT ask questions. Respond with ONLY the JSON object requested — no prose, ' +
        'no markdown fences.\n\n' + prompt;

    return new Promise((resolve, reject) => {
        // `codex exec -` reads the prompt from stdin. Run in the temp dir and skip
        // the git-repo check so it won't try to act on the project.
        const args = ['exec', '--skip-git-repo-check', '--cd', tmpDir, '-'];
        let stdout = '', stderr = '';
        let child;
        try {
            child = spawn(bin, args, { env: childEnv });
        } catch (e) {
            return reject(new Error(`Could not launch Codex CLI: ${e.message}`));
        }
        const killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 240000);
        child.stdout.on('data', d => { stdout += d.toString(); });
        child.stderr.on('data', d => { stderr += d.toString(); });
        child.on('error', (e) => {
            clearTimeout(killTimer);
            if (e && e.code === 'ENOENT') {
                return reject(new Error('CODEX_NOT_INSTALLED'));
            }
            reject(new Error(`Codex CLI error: ${e.message}`));
        });
        child.on('close', (code) => {
            clearTimeout(killTimer);
            const combined = stdout || '';
            // Auth failures surface in stderr — give the frontend a clear signal.
            if (/not\s+logged|please\s+log\s*in|no\s+credentials|unauthor/i.test(stderr)) {
                return reject(new Error('CODEX_NOT_LOGGED_IN'));
            }
            const jsonText = extractJsonFromText(combined);
            if (!jsonText) {
                console.error('[Codex] No JSON in output. code=%s stderr=%s stdout(head)=%s', code, stderr.slice(0, 300), combined.slice(0, 300));
                return reject(new Error(`Codex returned no JSON (exit ${code}). ${stderr.slice(0, 200)}`));
            }
            try {
                resolve(JSON.parse(jsonText));
            } catch (e) {
                const repaired = repairTruncatedJson(jsonText);
                if (repaired) return resolve(repaired);
                reject(new Error('Codex output could not be parsed as JSON.'));
            }
        });
        // Feed the prompt and close stdin.
        child.stdin.write(promptWithGuard);
        child.stdin.end();
    });
}

// Status + login endpoints for the Local Codex option.
app.get('/api/codex/status', async (req, res) => {
    try {
        const status = await checkCodexStatus();
        res.json({ success: true, ...status });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Kick off the interactive browser login. Spawns detached so it doesn't block.
app.post('/api/codex/login', (req, res) => {
    try {
        const bin = getCodexBin();
        const child = spawn(bin, ['login'], { env: childEnv, detached: true, stdio: 'ignore' });
        child.unref();
        res.json({ success: true, message: 'Codex login launched. Complete the sign-in in your browser, then try again.' });
    } catch (e) {
        res.status(500).json({ success: false, error: `Could not start Codex login: ${e.message}` });
    }
});

// Helper to call MiniMax API (OpenAI-compatible)
async function callMiniMax(prompt, model = 'MiniMax-M2', retries = 3) {
    if (!MINIMAX_API_KEY) throw new Error("MINIMAX_API_KEY not set in .env.local");

    // Official MiniMax OpenAI-compatible endpoint
    const url = 'https://api.minimax.io/v1/chat/completions';
    let attempt = 0;

    while (attempt <= retries) {
        try {
            console.log(`[MiniMax] Calling model: ${model}, attempt: ${attempt + 1}`);
            console.log(`[MiniMax] Prompt length: ${prompt.length} chars`);
            console.log(`[MiniMax] Prompt preview:`, prompt.substring(0, 300));

            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${MINIMAX_API_KEY}`
                },
                body: JSON.stringify({
                    model: model,
                    messages: [
                        { role: "system", content: "You are a helpful assistant that outputs only valid JSON. Do not include any thinking, explanation, or markdown formatting — ONLY output the raw JSON object." },
                        { role: "user", content: prompt }
                    ],
                    temperature: 0.1,
                    max_tokens: 8192,
                    stream: false
                })
            });

            if (!response.ok) {
                const errorText = await response.text();
                console.error(`[MiniMax] API Error ${response.status}: ${errorText}`);

                if (response.status === 429) {
                    if (attempt < retries) {
                        const delay = Math.pow(2, attempt) * 2000;
                        console.log(`[MiniMax] Rate limited (429). Retrying in ${delay / 1000}s...`);
                        await new Promise(res => setTimeout(res, delay));
                        attempt++;
                        continue;
                    }
                }
                throw new Error(`MiniMax API Error ${response.status}: ${errorText}`);
            }

            const data = await response.json();
            console.log('[MiniMax] Raw response keys:', Object.keys(data));

            // MiniMax V2 sometimes returns 200 OK even for errors
            if (data.base_resp && data.base_resp.status_code && data.base_resp.status_code !== 0) {
                throw new Error(`MiniMax API Error ${data.base_resp.status_code}: ${data.base_resp.status_msg}`);
            }

            let text = data.choices?.[0]?.message?.content || '{}';
            console.log(`[MiniMax] Response text length: ${text.length}`);
            console.log('[MiniMax] Response preview:', text.substring(0, 300));

            // MiniMax M2/M2.5 are reasoning models that include <think>...</think> tags
            // in the content field. Strip these before parsing JSON.
            text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

            // Strip markdown code blocks if present
            text = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();

            console.log('[MiniMax] Cleaned text preview:', text.substring(0, 300));

            try {
                return JSON.parse(text);
            } catch (parseError) {
                console.error('[MiniMax] JSON Parse Error:', parseError.message);
                console.error('[MiniMax] Cleaned text:', text.substring(0, 500));

                // Try the repair function as fallback
                const repaired = repairTruncatedJson(text);
                if (repaired) {
                    console.log('[MiniMax] Recovered via JSON repair');
                    return repaired;
                }

                throw new Error('Failed to parse (MiniMax) AI response');
            }

        } catch (error) {
            if (attempt >= retries) throw error;
            console.log(`[MiniMax] Error: ${error.message}. Retrying...`);
            attempt++;
            await new Promise(res => setTimeout(res, 1000));
        }
    }
}

// Helper to call OpenAI API
async function callOpenAI(prompt, model = 'gpt-4o', retries = 3) {
    if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY not set in .env.local");

    const url = 'https://api.openai.com/v1/chat/completions';
    let attempt = 0;

    while (attempt <= retries) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${OPENAI_API_KEY}`
                },
                body: (() => {
                    // GPT-5.x and o-series reasoning models reject any temperature except 1.
                    // Older chat models (gpt-4*, gpt-3.5) accept 0–2.
                    const m = String(model).toLowerCase();
                    const isReasoning = m.startsWith('o3') || m.startsWith('o4') || m.startsWith('gpt-5');
                    return JSON.stringify({
                        model,
                        messages: [
                            { role: "system", content: "You are a professional video editor. Output only valid JSON, no markdown." },
                            { role: "user", content: prompt }
                        ],
                        temperature: isReasoning ? 1 : 0.4,
                        response_format: { type: "json_object" }
                    });
                })()
            });

            if (!response.ok) {
                const errorText = await response.text();
                if (response.status === 429) {
                    if (attempt < retries) {
                        const delay = Math.pow(2, attempt) * 2000;
                        console.log(`[OpenAI] Rate limited (429). Retrying in ${delay / 1000}s...`);
                        await new Promise(res => setTimeout(res, delay));
                        attempt++;
                        continue;
                    }
                }
                throw new Error(`OpenAI API Error ${response.status}: ${errorText}`);
            }

            const data = await response.json();
            const text = data.choices?.[0]?.message?.content || '{}';

            try {
                return JSON.parse(text.replace(/```json|```/g, '').trim());
            } catch (parseError) {
                console.error('[OpenAI] JSON Parse Error:', parseError.message);
                console.error('[OpenAI] Raw Output:', text);
                throw new Error('Failed to parse OpenAI response');
            }

        } catch (error) {
            if (attempt >= retries) throw error;
            console.log(`[OpenAI] Error: ${error.message}. Retrying...`);
            attempt++;
            await new Promise(res => setTimeout(res, 1000));
        }
    }
}

// Parse transcript lines from "[start - end] text" format
function parseTranscriptLines(transcript) {
    const lines = transcript.split('\n');
    const parsed = [];
    const regex = /\[(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\]\s*(.*)/;
    for (const line of lines) {
        const match = line.match(regex);
        if (match) {
            parsed.push({
                start: parseFloat(match[1]),
                end: parseFloat(match[2]),
                text: match[3].trim()
            });
        }
    }
    return parsed;
}

// Merge nearby segments into paragraph-level chunks (reduces prompt size for
// AssemblyAI transcripts which produce many short utterance-level segments)
function consolidateSegments(lines, maxGapSec = 1.0) {
    // Filter out empty-text segments first
    const nonEmpty = lines.filter(l => l.text.length > 0);
    if (nonEmpty.length === 0) return [];
    const merged = [{ start: nonEmpty[0].start, end: nonEmpty[0].end, text: nonEmpty[0].text }];
    for (let i = 1; i < nonEmpty.length; i++) {
        const prev = merged[merged.length - 1];
        if (nonEmpty[i].start - prev.end <= maxGapSec) {
            prev.end = nonEmpty[i].end;
            prev.text += ' ' + nonEmpty[i].text;
        } else {
            merged.push({ start: nonEmpty[i].start, end: nonEmpty[i].end, text: nonEmpty[i].text });
        }
    }
    return merged;
}

// Look up transcript text for a given time range
function getTextForTimeRange(transcriptLines, startTime, endTime) {
    const overlapping = transcriptLines.filter(line =>
        line.end > startTime && line.start < endTime
    );
    return overlapping.map(l => l.text).join(' ').trim() || '';
}

/**
 * Snap a clip's endTime forward so the word AT or nearest-before that timestamp
 * is fully included. LLMs typically return the START timestamp of the last word
 * they want, but the clip needs to extend past that word's audio to avoid cutoff.
 *
 * Strategy: find the first word that starts AFTER endTime, and return its END
 * time. This captures both the target word AND allows for natural speech trailing
 * (LLMs are often ~1 word imprecise with end boundaries).
 * Falls back to endTime + 0.5s if no next word.
 */
function snapClipEndTime(transcriptLines, endTime) {
    // Find the first word that starts AFTER endTime
    const nextIdx = transcriptLines.findIndex(line => line.start > endTime + 0.01);

    if (nextIdx >= 0) {
        // Return the end time of the next word — this gives the LLM's target word
        // its full duration and adds a natural ~1 word buffer for speech trailing
        return transcriptLines[nextIdx].end;
    }

    // No next word (end of transcript) — add a buffer
    return endTime + 0.5;
}

/**
 * Snap a clip's startTime backward so it begins at the start of the word
 * AT or nearest-before that timestamp (not mid-word).
 */
function snapClipStartTime(transcriptLines, startTime) {
    // Find the last word that starts at or before the given startTime
    let bestLine = null;
    for (const line of transcriptLines) {
        if (line.start <= startTime + 0.01) {
            bestLine = line;
        } else {
            break;
        }
    }
    return bestLine ? bestLine.start : startTime;
}

/**
 * Match a phrase against word-level transcript to find precise timestamp.
 * mode = 'start' returns the start time of the first matching word.
 * mode = 'end' returns the end time of the last matching word.
 * Returns null if no match found.
 */
function matchPhraseToTimestamp(transcriptLines, phrase, approxTime, mode) {
    if (!phrase || !phrase.trim()) return null;

    const normalizeWord = w => w.toLowerCase().replace(/[.,!?;:'"()\-—]/g, '').trim();
    const phraseWords = phrase.split(/\s+/).map(normalizeWord).filter(w => w.length > 0);
    if (phraseWords.length === 0) return null;

    // Search in a window around the approximate time (±30s)
    const searchWindow = 30;
    const candidates = transcriptLines.filter(l =>
        l.start >= approxTime - searchWindow && l.start <= approxTime + searchWindow
    );
    if (candidates.length === 0) return null;

    const candidateWords = candidates.map(l => normalizeWord(l.text));

    // Exact sequence match
    for (let i = 0; i <= candidateWords.length - phraseWords.length; i++) {
        let match = true;
        for (let j = 0; j < phraseWords.length; j++) {
            if (candidateWords[i + j] !== phraseWords[j]) {
                match = false;
                break;
            }
        }
        if (match) {
            const time = mode === 'start'
                ? candidates[i].start
                : candidates[i + phraseWords.length - 1].end;
            console.log(`[PhraseMatch] Exact match: "${phrase}" → ${time.toFixed(2)}s (${mode})`);
            return time;
        }
    }

    // Fuzzy fallback: find best partial match (≥60% words matching)
    let bestScore = 0;
    let bestIdx = -1;
    for (let i = 0; i <= candidateWords.length - phraseWords.length; i++) {
        let matching = 0;
        for (let j = 0; j < phraseWords.length; j++) {
            if (candidateWords[i + j] === phraseWords[j]) matching++;
        }
        const score = matching / phraseWords.length;
        if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
        }
    }

    if (bestScore >= 0.6 && bestIdx >= 0) {
        const time = mode === 'start'
            ? candidates[bestIdx].start
            : candidates[bestIdx + phraseWords.length - 1].end;
        console.log(`[PhraseMatch] Fuzzy match (${(bestScore * 100).toFixed(0)}%): "${phrase}" → ${time.toFixed(2)}s (${mode})`);
        return time;
    }

    console.log(`[PhraseMatch] No match for "${phrase}" near ${approxTime.toFixed(1)}s`);
    return null;
}

// Filler/preamble words that commonly start clips but shouldn't
const PREAMBLE_STARTERS = new Set(['so', 'and', 'but', 'well', 'now', 'like', 'okay', 'ok', 'alright', 'um', 'uh', 'yeah']);
const PREAMBLE_PHRASES = ['you know', 'i mean', 'as i was saying', 'you know what', 'and i think', 'and so'];
const TRAILER_ENDERS = new Set(['right', 'amen', 'yeah', 'okay', 'ok', 'huh']);
const TRAILER_PHRASES = ['so yeah', 'you know', 'right right', 'you know what i mean'];

/**
 * Trim preamble filler words from the start of a clip.
 * Returns the adjusted startTime or the original if no trimming needed.
 */
function trimPreambleWords(transcriptLines, startTime, endTime) {
    const clipWords = transcriptLines.filter(l => l.start >= startTime - 0.01 && l.end <= endTime + 0.01);
    if (clipWords.length <= 3) return startTime; // Don't trim very short clips

    let trimCount = 0;
    const maxTrim = Math.min(3, Math.floor(clipWords.length * 0.15)); // At most 3 words or 15%

    // Check single-word preambles
    for (let i = 0; i < maxTrim && i < clipWords.length; i++) {
        const word = clipWords[i].text.toLowerCase().replace(/[.,!?;:'"()\-—]/g, '');
        if (PREAMBLE_STARTERS.has(word)) {
            trimCount = i + 1;
        } else {
            break;
        }
    }

    // Check 2-word preamble phrases
    if (trimCount === 0 && clipWords.length >= 2) {
        const twoWords = clipWords.slice(0, 2).map(w =>
            w.text.toLowerCase().replace(/[.,!?;:'"()\-—]/g, '')
        ).join(' ');
        for (const phrase of PREAMBLE_PHRASES) {
            if (twoWords === phrase || twoWords.startsWith(phrase)) {
                trimCount = 2;
                break;
            }
        }
    }

    if (trimCount > 0 && trimCount < clipWords.length) {
        console.log(`[TrimPreamble] Trimming ${trimCount} word(s): "${clipWords.slice(0, trimCount).map(w => w.text).join(' ')}"`);
        return clipWords[trimCount].start;
    }
    return startTime;
}

/**
 * Trim trailing filler words from the end of a clip.
 * Returns the adjusted endTime or the original if no trimming needed.
 */
function trimTrailerWords(transcriptLines, startTime, endTime) {
    const clipWords = transcriptLines.filter(l => l.start >= startTime - 0.01 && l.end <= endTime + 0.01);
    if (clipWords.length <= 3) return endTime;

    let trimCount = 0;
    const maxTrim = Math.min(3, Math.floor(clipWords.length * 0.15));

    // Check single-word trailers (from end)
    for (let i = clipWords.length - 1; i >= clipWords.length - maxTrim && i >= 0; i--) {
        const word = clipWords[i].text.toLowerCase().replace(/[.,!?;:'"()\-—]/g, '');
        if (TRAILER_ENDERS.has(word)) {
            trimCount = clipWords.length - i;
        } else {
            break;
        }
    }

    // Check 2-word trailer phrases
    if (trimCount === 0 && clipWords.length >= 2) {
        const lastTwo = clipWords.slice(-2).map(w =>
            w.text.toLowerCase().replace(/[.,!?;:'"()\-—]/g, '')
        ).join(' ');
        for (const phrase of TRAILER_PHRASES) {
            if (lastTwo === phrase) {
                trimCount = 2;
                break;
            }
        }
    }

    if (trimCount > 0) {
        const lastKeepIdx = clipWords.length - trimCount - 1;
        if (lastKeepIdx >= 0) {
            console.log(`[TrimTrailer] Trimming ${trimCount} word(s): "${clipWords.slice(-trimCount).map(w => w.text).join(' ')}"`);
            return clipWords[lastKeepIdx].end;
        }
    }
    return endTime;
}

// Group granular transcript lines into short passages for AI clip selection
function groupIntoPassages(transcriptLines, targetSeconds = 5) {
    const passages = [];
    let current = { start: 0, end: 0, texts: [] };

    for (const line of transcriptLines) {
        if (current.texts.length === 0) {
            current.start = line.start;
        }
        current.end = line.end;
        current.texts.push(line.text);

        if (current.end - current.start >= targetSeconds) {
            passages.push(`[${current.start.toFixed(1)}s - ${current.end.toFixed(1)}s]\n${current.texts.join(' ')}`);
            current = { start: 0, end: 0, texts: [] };
        }
    }
    // Flush remaining
    if (current.texts.length > 0) {
        passages.push(`[${current.start.toFixed(1)}s - ${current.end.toFixed(1)}s]\n${current.texts.join(' ')}`);
    }
    return passages.join('\n\n');
}

// Repair truncated JSON from AI responses
/**
 * Generic truncated-JSON repair: tries to recover whatever the model started
 * emitting, even if it was cut off mid-array or mid-object. Works for any shape
 * (clips, shorts, candidates…) by tracking open brackets/braces and string state
 * instead of assuming a specific schema.
 */
function repairTruncatedJson(text) {
    let clean = text.replace(/```json|```/g, '').trim();

    // 1. Try standard parse first.
    try { return JSON.parse(clean); } catch { /* continue */ }

    // 2. Walk the string and find the last position where we could safely cut
    //    to leave a balanced (closeable) prefix, then close any open structures.
    const stack = []; // entries: '{' or '['
    let inStr = false;
    let esc = false;
    // Index of the last character that ended a complete object or array element
    // inside an array (a safe point to truncate to).
    let lastSafePos = -1;

    for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        if (inStr) {
            if (esc) { esc = false; continue; }
            if (ch === '\\') { esc = true; continue; }
            if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{' || ch === '[') { stack.push(ch); continue; }
        if (ch === '}' || ch === ']') {
            stack.pop();
            // Track positions where we close an object/array INSIDE another array
            // (i.e. an element boundary in shorts/clips/candidates).
            if (stack.length > 0 && stack[stack.length - 1] === '[') {
                lastSafePos = i;
            }
            // Or where we close the root entirely.
            if (stack.length === 0) lastSafePos = i;
        }
    }

    // 3. If parsing got nowhere useful, give up.
    if (lastSafePos === -1) return null;

    // 4. Re-scan up to lastSafePos to figure out what we need to close.
    const prefix = clean.substring(0, lastSafePos + 1);
    const reStack = [];
    let s = false, e = false;
    for (let i = 0; i < prefix.length; i++) {
        const ch = prefix[i];
        if (s) { if (e) { e = false; continue; } if (ch === '\\') { e = true; continue; } if (ch === '"') s = false; continue; }
        if (ch === '"') { s = true; continue; }
        if (ch === '{' || ch === '[') reStack.push(ch); else if (ch === '}' || ch === ']') reStack.pop();
    }
    let closer = '';
    for (let i = reStack.length - 1; i >= 0; i--) closer += reStack[i] === '{' ? '}' : ']';

    const candidate = prefix + closer;
    try {
        const result = JSON.parse(candidate);
        // Log helpful info about what we recovered.
        const summary =
            Array.isArray(result?.shorts) ? `${result.shorts.length} shorts` :
            Array.isArray(result?.candidates) ? `${result.candidates.length} candidates` :
            Array.isArray(result?.clips) ? `${result.clips.length} clips` :
            'partial object';
        console.log(`[Gemini] Repaired truncated JSON. Recovered ${summary}.`);
        return result;
    } catch (e) {
        return null;
    }
}

// Helper to call Gemini API with retry logic
async function callGemini(prompt, model = GEMINI_MODEL, retries = 3, opts = {}) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
    let attempt = 0;
    const maxOutputTokens = opts.maxOutputTokens || 4096;

    while (attempt <= retries) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        responseMimeType: 'application/json',
                        maxOutputTokens
                    }
                })
            });

            if (!response.ok) {
                const errorText = await response.text();
                let errorJson;
                try {
                    errorJson = JSON.parse(errorText);
                } catch (e) { /* ignore */ }

                // Check for 5xx errors or 429 (rate limit)
                if (response.status === 503 || response.status === 429 || response.status >= 500) {
                    if (attempt < retries) {
                        let delay = Math.pow(2, attempt) * 1000 + (Math.random() * 1000);

                        // Try to extract specific retry delay from Gemini error
                        // Format example: "retryDelay": "56s"
                        if (errorJson && errorJson.error && errorJson.error.details) {
                            const retryInfo = errorJson.error.details.find(d => d['@type'] && d['@type'].includes('RetryInfo'));
                            if (retryInfo && retryInfo.retryDelay) {
                                const seconds = parseFloat(retryInfo.retryDelay.replace('s', ''));
                                if (!isNaN(seconds)) {
                                    delay = (seconds * 1000) + 2000; // Add 2s buffer
                                    console.log(`[Gemini] Hit Rate Limit. API requested wait of ${seconds}s.`);
                                }
                            }
                        }

                        console.log(`[Gemini] Error ${response.status}. Retrying in ${Math.round(delay)}ms...`);
                        await new Promise(res => setTimeout(res, delay));
                        attempt++;
                        continue;
                    }
                }

                throw new Error(errorJson ? JSON.stringify(errorJson) : `Gemini API Error ${response.status}: ${errorText}`);
            }

            const data = await response.json();
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
            const usageMetadata = data.usageMetadata || null;

            // Try clean parse, then repair truncated JSON
            const parsed = repairTruncatedJson(text);
            if (parsed) {
                // Attach usage metadata to result for cost tracking
                if (usageMetadata) parsed._usageMetadata = usageMetadata;
                return parsed;
            }

            console.error('[Gemini] JSON Parse Error (unrecoverable)');
            console.error('[Gemini] Raw Text:', text);
            throw new Error('Failed to parse AI response: JSON was truncated beyond repair.');

        } catch (error) {
            if (attempt >= retries) throw error;

            console.log(`[Gemini] Network/Other Error: ${error.message}. Retrying...`);
            const delay = Math.pow(2, attempt) * 1000 + (Math.random() * 1000);
            await new Promise(res => setTimeout(res, delay));
            attempt++;
        }
    }
}

// Default editing instructions — injected into both generate-short and build-short-prompt.
// Callers can pass editingInstructions to override this entirely.
const DEFAULT_EDITING_INSTRUCTIONS = (duration, count = 10) => `EDITING RULES (apply to EACH of the ${count} short${count === 1 ? '' : 's'}):
1. HOOK (0-3s) — The clip MUST open with a scroll-stopping statement: provocative, emotional, surprising, or counterintuitive. This is the single most important factor. If a viewer wouldn't pause mid-scroll in the first 3 seconds, pick a different moment. Start the clip AT this statement, not before it — cut any preamble ("so", "as I was saying", "you know what", "and I think", throat-clearing).
2. BUILD & CONDENSE (middle) — Connect the strongest thoughts. AGGRESSIVELY cut dead air, tangents, filler, and restatements. Stitch together the speaker's best points to create a dense, fast-paced narrative. If they take 20 seconds to make a point that can be summarised in their own two 4-second sentences, jump-cut those two sentences together.
3. PAYOFF (end) — End on the PEAK: the mic-drop line, the emotional crescendo, the key insight landing. Cut IMMEDIATELY after the strongest statement. Never include trailing filler ("so yeah", "amen", "right?", softening, restating). The last 3 seconds should hit as hard as the first 3.
4. PRECISION TRIMMING — Start each clip at the exact moment compelling content begins. End at the exact peak. Common traps to avoid:
   - Including warm-up sentences before the hook
   - Trailing past the punchline into softening or restating
   - Including "and another thing..." transitions
   When in doubt, shorter and punchier beats longer and complete.
5. EMBRACE JUMP CUTS — To pack maximum value into ${duration} seconds, use 3 to 6 shorter clips stitched together. Do not rely on one long continuous block of speech. Jump cuts are highly engaging in short-form content; use them to skip the boring parts and connect the gold.
6. MINIMUM CLIP LENGTH — Each individual clip can be as short as 3 seconds, as long as it contains a complete, punchy thought or phrase.
7. CHRONOLOGICAL — Clips within each short must appear in the order they occur in the source.
8. TOTAL DURATION — All clips in each short combined ≈ ${duration} seconds.
9. DO NOT return transcript text — only return start/end times. The text will be filled in automatically.
10. KARAOKE TIMINGS (REQUIRED) — For each clip, return karaokeTimings: every spoken word in the clip copied from the timestamped transcript as { "text": word, "start": number, "end": number }. Do not invent, estimate, round to whole seconds, or omit words. startTime must equal the first karaokeTiming.start and endTime must equal the last karaokeTiming.end.
11. PHRASE ANCHORS (REQUIRED) — For each clip, return the VERBATIM first 4-6 words (startPhrase) and last 4-6 words (endPhrase) exactly as they appear in the transcript.
12. KEYWORDS (optional) — If capacity allows, identify 2-4 words per clip that are PIVOTAL to the narrative arc: the turning point, the key insight, the emotional peak. NOT generic words. Lowercase only. Skip if uncertain.
13. B-ROLL SUGGESTIONS — Identify moments where stock footage or still images would enhance the visual storytelling and help mask jump cuts.
    Be generous — suggest B-roll for any concrete noun, action, place, emotion, or concept the speaker references. Aim for at least one suggestion per clip.
    Do NOT suggest B-roll only when the speaker's raw personal emotion or delivery IS the content.
    For each suggestion provide: clipIndex (0-based within that short), offsetInClip (seconds into that clip),
    duration (2-5s), searchQuery (concise Pexels search term, e.g. "sunset ocean waves" or "person praying hands"),
    and rationale (one sentence why this helps).
13. TIMING SELF-CHECK â€” VibeCut imports each clip as a real source range. It does NOT compress, summarize, or retime clips to match totalDuration. Before returning JSON, calculate the sum of all clip durations for each short and set totalDuration to that exact sum rounded to one decimal place. If the sum is outside the requested duration range, revise the clips before returning.

PLATFORM STRATEGY:
Short-form algorithms (TikTok, YouTube Shorts, Reels) rank by retention rate and rewatch ratio. Clips that hook in <3 seconds, maintain tension throughout, and end with impact get promoted. Dead air, slow buildups, and weak endings kill retention. Select moments that are SELF-CONTAINED — a viewer with zero context should immediately understand and be gripped.

GENRE-SPECIFIC STRATEGY:
- Sermons/faith content: emotional crescendos, counterintuitive theology, personal vulnerability, prophetic declarations, conviction
- Podcasts/interviews: hot takes, disagreements, surprising revelations, relatable stories, "I've never told anyone this"
- Lectures/educational: "aha" moments, counterintuitive facts, powerful analogies, myth-busting
- Motivational: universal truths, emotional breakthroughs, call-to-action moments
- General: emotional peaks, humor, controversy, vulnerability, universal relatability`;

function resolveShortEditingInstructions(editingInstructions, duration, count, includeBRoll) {
    let resolvedInstructions = (editingInstructions && editingInstructions.trim())
        ? editingInstructions.trim()
        : DEFAULT_EDITING_INSTRUCTIONS(duration, count);

    if (!includeBRoll) {
        resolvedInstructions = resolvedInstructions.replace(/\n?\d+\.\s*B-ROLL SUGGESTIONS[^\n]*(?:\n\s+[^\n]*)*/gi, '');
    }

    return resolvedInstructions;
}

function buildShortPromptSections(prompt, refinementInstruction, existingShorts) {
    const userPromptSection = prompt?.trim()
        ? `USER'S CREATIVE DIRECTION: "${prompt.trim()}"`
        : `USER'S CREATIVE DIRECTION: None given. Find the most shareable, self-contained moments yourself. Prioritize emotional peaks, counterintuitive lines, personal vulnerability, quotable insight, and clear payoff.`;

    const refinementSection = refinementInstruction?.trim()
        ? `\nREFINEMENT (this overrides the original direction): "${refinementInstruction.trim()}"`
        : '';

    const existingShortsSection = (existingShorts && existingShorts.length > 0 && !refinementInstruction)
        ? `\nALREADY USED (choose different timestamp ranges; do not overlap these):\n${existingShorts.map((s) => `- "${s.title}" (${s.startTime}-${s.endTime}s)`).join('\n')}`
        : '';

    return `${userPromptSection}${refinementSection}${existingShortsSection}`;
}

function truncateTranscriptForPrompt(transcriptText, maxChars) {
    if (!transcriptText || transcriptText.length <= maxChars) return transcriptText || '';
    return `${transcriptText.substring(0, maxChars)}\n\n[Transcript truncated after ${maxChars} characters. Select only from the visible timestamped transcript above.]`;
}

function buildShortGenerationPrompt({
    videoTitle,
    transcriptText,
    transcriptLabel = 'TRANSCRIPT (with timestamps)',
    prompt,
    targetDuration = 60,
    refinementInstruction,
    existingShorts = [],
    editingInstructions,
    bRollEnabled = true,
    shortCount = 10,
    transcriptCharLimit = 50000,
}) {
    const duration = targetDuration || 60;
    const includeBRoll = bRollEnabled !== false;
    const count = Math.max(1, Math.min(20, parseInt(shortCount) || 10));
    const candidateCount = Math.max(count + 4, Math.round(count * 2));
    const minDuration = Math.max(8, Math.round(duration * 0.85));
    const maxDuration = Math.round(duration * 1.12);
    const resolvedInstructions = resolveShortEditingInstructions(editingInstructions, duration, count, includeBRoll);
    const directionSections = buildShortPromptSections(prompt, refinementInstruction, existingShorts);
    const transcriptForPrompt = truncateTranscriptForPrompt(transcriptText, transcriptCharLimit);

    const bRollSchema = includeBRoll ? `
      "bRollSuggestions": [
        { "clipIndex": 0, "offsetInClip": 5.2, "duration": 3, "searchQuery": "descriptive stock footage query", "rationale": "why this helps" }
      ],` : '';

    return `You are an elite short-form video editor, retention strategist, and transcript-based story producer.

Your job is to return edit decisions that VibeCut can import directly. Use only the transcript and timestamps below. Do not invent context, lines, or timestamps.

IMPORTANT COMPATIBILITY CONTRACT:
VibeCut imports each clip as a real source range. It does NOT compress, summarize, or retime clips to fit totalDuration. If you return four 30-second clips, the edit becomes about 120 seconds even if totalDuration says 60. Therefore every short must obey the duration math exactly.

IMPORTANT: Do not try to "fix" messy transcript timing by inventing a missing word timing. VibeCut prefers a slightly shorter clean clip over a perfect-sounding sentence with invalid karaokeTimings.

INTERNAL WORKFLOW - think through this privately, but do not show it:
1. Read the transcript for meaning, not just keywords.
2. Longlist ${candidateCount} non-overlapping candidate moments with strong standalone potential.
3. Score each candidate using this rubric:
   - opens with tension, surprise, emotion, conviction, or a quotable line
   - makes sense to a viewer with zero context
   - has a clear turn, escalation, or payoff
   - is specific rather than generic encouragement or setup
   - can be cut tightly without sounding unnatural
4. Select the top ${count} and rank them strongest to weakest.
5. Build each short with precise cut points and clean chronological jump cuts.
6. Before outputting JSON, run the FINAL JSON SELF-CHECK described below in the KARAOKE TIMINGS section. If any assertion would fail, revise the clip before outputting JSON.

OUTPUT RULE: Return only the final JSON. Do not include notes, explanations, markdown fences, or candidate rankings outside the JSON.

Prefer clean machine-valid timing over editorial perfection. If the strongest phrase has broken or ambiguous word-level timings, choose the nearest clean phrase boundary where every word has valid, non-overlapping start/end values.

CONTENT TASK:
Create exactly ${count} different dense, fast-paced shorts from "${videoTitle}".
Target duration per short: about ${duration}s. Acceptable range: ${minDuration}-${maxDuration}s unless the best moment is naturally shorter.
Each short must use a different source section. Do not reuse or overlap clips across shorts.
Each short should feel like a complete micro-story: hook -> escalation/context -> payoff.
Hard timing requirement: each short's totalDuration must equal the sum of its clip ranges, rounded to one decimal place.

${directionSections}

${transcriptLabel}:
${transcriptForPrompt}

${resolvedInstructions}

KARAOKE TIMINGS — STRICT IMPORT SAFETY RULES

For every clip, karaokeTimings must be copied directly from the visible transcript and must be import-safe.

Each karaokeTiming item MUST follow this exact shape:
{ "text": "word", "start": number, "end": number }

Validation rules:
1. Every item must have all 3 fields: text, start, end.
2. start and end must be numeric seconds, not strings.
3. end must be strictly greater than start.
   - Never create zero-duration words.
   - Invalid example: { "text": "max.", "start": 1130.549, "end": 1130.549 }
4. Karaoke timings inside a clip must be strictly chronological.
5. No overlapping word timings.
   - Each word's start must be greater than or equal to the previous word's end.
   - If transcript timings appear unclear, shorten the clip to avoid the unclear word.
6. Do not invent or estimate word timings.
7. Do not split a transcript phrase differently from the source.
   - If the transcript has "the" from 1128.72-1130.549 and does not provide a separate timing for "max.", do NOT invent a separate "max." timing.
   - Either include only the exact timed words available, or move the clip boundary to a cleaner timestamp.
8. clip.startTime must exactly equal karaokeTimings[0].start.
9. clip.endTime must exactly equal the final karaokeTiming.end.
10. startPhrase must be copied from the first 4-6 visible transcript words inside the clip.
11. endPhrase must be copied from the last 4-6 visible transcript words inside the clip.
12. If a candidate clip ends on a word/phrase with missing, duplicated, overlapping, or suspicious timing, choose a different ending point rather than repairing it manually.

FINAL JSON SELF-CHECK BEFORE OUTPUT:
Before returning the JSON, validate every clip as if running this pseudocode:

for each clip:
  assert clip.karaokeTimings.length > 0
  assert clip.startTime === clip.karaokeTimings[0].start
  assert clip.endTime === clip.karaokeTimings[last].end

  previousEnd = null
  for each word in clip.karaokeTimings:
    assert typeof word.text === "string"
    assert typeof word.start === "number"
    assert typeof word.end === "number"
    assert word.end > word.start
    if previousEnd !== null:
      assert word.start >= previousEnd
    previousEnd = word.end

for each short:
  total = sum(clip.endTime - clip.startTime)
  assert short.totalDuration === round(total, 1)
  assert short.totalDuration >= ${minDuration} && short.totalDuration <= ${maxDuration}

If any assertion would fail, revise the clip before outputting JSON.

SELECTION DO / DO NOT:
- DO choose moments with a strong first sentence, emotional pressure, vivid phrasing, conflict, confession, challenge, revelation, or punchline.
- DO trim to the first compelling word and the last powerful word.
- DO use jump cuts when they preserve the speaker's meaning and improve pace.
- DO keep clips within each short chronological.
- DO make startPhrase and endPhrase exact verbatim transcript text.
- DO include karaokeTimings for every word in every clip, copied from the timestamped transcript.
- DO use numeric seconds for startTime and endTime.
- DO keep totalDuration mathematically consistent with the clips. Example: clips 10.0-18.0 and 25.0-42.5 mean totalDuration is 25.5, not the target duration.
- DO NOT pick intros, greetings, scripture/reference setup, housekeeping, throat-clearing, vague build-up, or context that only matters to the full video.
- DO NOT make unrelated quote montages. Every clip in a short must serve one clear idea.
- DO NOT include transcript text in clips; VibeCut fills that automatically from timestamps.
- DO NOT return clips without karaokeTimings. Missing karaokeTimings makes the JSON unusable.
- DO NOT pad weak optional fields. If unsure, omit optional fields.
- DO NOT return a short whose clip durations add up beyond the acceptable range.

FIELD PRIORITY:
1. Required for every short before anything else:
   - title, totalDuration, clips with startTime, endTime, startPhrase, endPhrase, karaokeTimings
2. Useful if confident:
   - hookTitle, hook, resolution, keywords per clip${includeBRoll ? ', bRollSuggestions' : ''}

JSON SCHEMA:
{
  "shorts": [
    {
      "title": "engaging title, max 60 chars",
      "totalDuration": number,
      "clips": [
        {
          "startTime": number,
          "endTime": number,
          "startPhrase": "first 4-6 verbatim words of clip",
          "endPhrase": "last 4-6 verbatim words of clip",
          "karaokeTimings": [
            { "text": "word", "start": number, "end": number }
          ],
          "keywords": ["word1", "word2"]
        }
      ],${bRollSchema}
      "hookTitle": "max 5 words",
      "hook": "the opening hook line",
      "resolution": "the closing payoff line"
    }
  ]
}

STRICT JSON RULES:
1. Return a single raw JSON object that starts with { and ends with }.
2. Do not wrap the answer in markdown.
3. Escape any double quotes inside string values.
4. Do not use trailing commas.
5. Use normal JSON strings only. If a string needs quotation marks inside it, write them as \\"like this\\".
6. Return exactly ${count} shorts unless the transcript genuinely cannot support that many; in that case return the strongest possible non-overlapping set.
7. Final private check before answering: JSON.parse would succeed, every clip has valid numeric timing and non-empty karaokeTimings, totalDuration equals the clip-duration sum, and every short is inside ${minDuration}-${maxDuration}s.`;
}

// ============================================================
// Discovery result cache (disk-backed).
// Discovery is the slow/expensive round. We hash the inputs that determine its
// output and cache the candidates so a retry (e.g. when the finalize round flakes
// out) can skip Round 1 entirely. Cache lives in ~/.vibecut-cache/discovery-cache.json
// to survive server restarts.
// ============================================================
const _crypto = require('crypto');
const DISCOVERY_CACHE_DIR = path.join(os.homedir(), '.vibecut-cache');
const DISCOVERY_CACHE_FILE = path.join(DISCOVERY_CACHE_DIR, 'discovery-cache.json');
const DISCOVERY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DISCOVERY_CACHE_MAX_ENTRIES = 200;

let discoveryCache = new Map(); // key -> { candidates, ts, model }

function loadDiscoveryCache() {
    try {
        if (fs.existsSync(DISCOVERY_CACHE_FILE)) {
            const raw = JSON.parse(fs.readFileSync(DISCOVERY_CACHE_FILE, 'utf8'));
            const now = Date.now();
            for (const [k, v] of Object.entries(raw)) {
                if (v && typeof v === 'object' && (now - (v.ts || 0)) < DISCOVERY_CACHE_TTL_MS) {
                    discoveryCache.set(k, v);
                }
            }
            console.log(`[discovery-cache] Loaded ${discoveryCache.size} entries`);
        }
    } catch (e) { console.warn('[discovery-cache] load failed:', e.message); }
}
function saveDiscoveryCache() {
    try {
        if (!fs.existsSync(DISCOVERY_CACHE_DIR)) fs.mkdirSync(DISCOVERY_CACHE_DIR, { recursive: true });
        // Trim to most recent N entries
        const entries = Array.from(discoveryCache.entries()).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
        const trimmed = entries.slice(0, DISCOVERY_CACHE_MAX_ENTRIES);
        const obj = Object.fromEntries(trimmed);
        fs.writeFileSync(DISCOVERY_CACHE_FILE, JSON.stringify(obj), 'utf8');
        discoveryCache = new Map(trimmed);
    } catch (e) { console.warn('[discovery-cache] save failed:', e.message); }
}
function discoveryCacheKey({ readableTranscript, sourceTitle, userFocus, targetDuration, candidateCount, editingInstructions, discoveryModel }) {
    const h = _crypto.createHash('sha256');
    h.update(String(readableTranscript || ''));
    h.update('\n||\n');
    h.update(String(sourceTitle || ''));
    h.update('\n||\n');
    h.update(String(userFocus || ''));
    h.update('\n||\n');
    h.update(String(targetDuration));
    h.update('\n||\n');
    h.update(String(candidateCount));
    h.update('\n||\n');
    h.update(String(editingInstructions || ''));
    h.update('\n||\n');
    h.update(String(discoveryModel));
    return h.digest('hex');
}
loadDiscoveryCache();

// ============================================================
// Two-Round Auto Workflow (DeepSeek discovery → Kimi K2 finalize)
// One endpoint that mirrors twoRoundShortWorkflow.ts but runs both rounds
// server-side with no user input between them.
// ============================================================

function tr_extractTimedWords(transcriptSegments) {
    const words = [];
    const errors = [];
    (transcriptSegments || []).forEach((seg, si) => {
        const timings = seg.wordTimings || [];
        timings.forEach((w, wi) => {
            const text = String(w.text ?? '').trim();
            const start = Number(w.start);
            const end = Number(w.end);
            if (!text || !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
                errors.push(`Segment ${si + 1} word ${wi + 1} malformed.`);
                return;
            }
            words.push({ text, start, end, confidence: w.confidence });
        });
    });
    words.sort((a, b) => a.start - b.start || a.end - b.end);
    if (words.length === 0) errors.push('No word-level timings found. Re-transcribe with karaoke timings first.');
    return { words, errors };
}

function tr_buildReadableTranscript(words, chunkSeconds = 20) {
    if (words.length === 0) return '';
    const chunks = [];
    let chunkStart = words[0].start;
    let chunkWords = [];
    const flush = () => {
        if (chunkWords.length === 0) return;
        chunks.push(`[${chunkStart.toFixed(1)}s] ${chunkWords.join(' ')}`);
        chunkWords = [];
    };
    for (const w of words) {
        if (chunkWords.length > 0 && w.start - chunkStart >= chunkSeconds) {
            flush();
            chunkStart = w.start;
        }
        chunkWords.push(w.text);
    }
    flush();
    return chunks.join('\n');
}

function tr_durationRange(targetDuration) {
    const min = Math.max(15, Math.round(targetDuration * 0.85));
    const max = Math.round(targetDuration * 1.15);
    return { min, max };
}
function tr_clipCountRange(targetDuration) {
    if (targetDuration <= 30) return { min: 2, max: 4 };
    if (targetDuration <= 60) return { min: 3, max: 6 };
    return { min: 4, max: 8 };
}

function tr_buildDiscoveryPrompt({ sourceTitle, readableTranscript, userFocus, targetDuration, candidateCount, editingInstructions }) {
    const focus = userFocus?.trim() ? `\nUSER FOCUS\n${userFocus.trim()}\n` : '';
    const guidance = editingInstructions?.trim() ? `\nEDITORIAL GUIDANCE\n${editingInstructions.trim()}\n` : '';
    const range = tr_durationRange(targetDuration);
    return `You are selecting short-form moments from a transcript.

SOURCE TITLE
${sourceTitle}
${focus}${guidance}
TASK
Find the ${candidateCount} strongest non-overlapping candidates for ${targetDuration}-second shorts.

Do NOT create final VibeCut JSON.
Do NOT include karaokeTimings.

Prioritize:
- strong hook
- standalone clarity
- emotional weight
- surprise or tension
- clear payoff
- clean ${range.min}-${range.max} second potential
- TOPICAL & EMOTIONAL DIVERSITY across candidates — different ideas/registers, not different angles on the same moment

Return ONLY valid JSON in this shape:

{
  "candidates": [
    { "rank": 1, "title": "...", "approxStart": 0.0, "approxEnd": 0.0,
      "hookPhrase": "...", "payoffPhrase": "...", "whyItWorks": "..." }
  ]
}

RULES
- Use only the supplied transcript.
- Do not invent context.
- Candidate ranges may be approximate but must use real transcript timestamps.
- Candidates must not overlap.
- Candidates should be TOPICALLY DIVERSE — different ideas, not 6 takes on the same moment.
- Rank strongest to weakest.
- Prefer hook -> escalation -> payoff micro-stories.

TRANSCRIPT:
${readableTranscript}`;
}

function tr_buildCandidateWindows(words, candidates, paddingSeconds = 3) {
    if (words.length === 0) return [];
    const minT = words[0].start;
    const maxT = words[words.length - 1].end;
    return candidates.map(c => {
        const ws = Math.max(minT, c.approxStart - paddingSeconds);
        const we = Math.min(maxT, c.approxEnd + paddingSeconds);
        return {
            candidate: c,
            windowStart: ws,
            windowEnd: we,
            words: words.filter(w => w.start >= ws && w.end <= we),
        };
    });
}

function tr_formatWordWindows(windows) {
    return windows.map((w, i) => {
        const lines = w.words.map(word => `[${word.start.toFixed(3)} - ${word.end.toFixed(3)}] ${JSON.stringify(word.text)}`);
        return [
            `WINDOW ${i + 1}: ${w.windowStart.toFixed(3)}s-${w.windowEnd.toFixed(3)}s`,
            `Candidate rank ${w.candidate.rank}: ${w.candidate.title}`,
            `Approx range: ${w.candidate.approxStart.toFixed(3)}s-${w.candidate.approxEnd.toFixed(3)}s`,
            ...lines
        ].join('\n');
    }).join('\n\n');
}

function tr_buildFinalJsonPrompt({ sourceTitle, selectedCandidates, wordWindowsText, targetDuration, requestedShortCount, editingInstructions }) {
    const range = tr_durationRange(targetDuration);
    const clipRange = tr_clipCountRange(targetDuration);
    const guidance = editingInstructions?.trim() ? `\nEDITING INSTRUCTIONS\n${editingInstructions.trim()}\n` : '';
    return `You are generating short-form video edits from selected transcript windows.

Use ONLY timestamps from the supplied word list. Do not invent timestamps.
${guidance}
SOURCE TITLE: ${sourceTitle}

TASK
Create exactly ${requestedShortCount} different dense ${targetDuration}-second shorts (one per window).

SELECTION RULES
- Each short comes from one window.
- Each short must work as a complete micro-story: hook -> escalation -> payoff.
- Stay within ${range.min}-${range.max} seconds total.

CLIP STRUCTURE
- Each short contains ${clipRange.min}-${clipRange.max} clips, not one continuous span.
- First clip = hook. Middle clip(s) = escalation/context. Last clip = payoff.
- Each clip's startTime/endTime must match an exact word boundary from the supplied window.
- text is the spoken content of the clip (you write this; doesn't need to match transcript verbatim — it's just a label).

DO NOT EMIT karaokeTimings. The importer derives per-word timings from the source
transcript automatically using your startTime/endTime ranges. This saves bandwidth
and prevents per-word timing errors.

OUTPUT JSON SHAPE (note: NO karaokeTimings field):
{
  "shorts": [
    {
      "title": "...",
      "hookTitle": "...",
      "hook": "...",
      "resolution": "...",
      "clips": [
        { "startTime": 0.0, "endTime": 0.0, "text": "..." }
      ],
      "totalDuration": 0.0,
      "reasoning": "..."
    }
  ]
}

SELECTED CANDIDATES:
${selectedCandidates.map(c => `- rank ${c.rank}: ${c.title} (${c.approxStart.toFixed(2)}s-${c.approxEnd.toFixed(2)}s)`).join('\n')}

TRANSCRIPT WINDOWS:
${wordWindowsText}`;
}

// Models with >=200K context — fit the whole word-timed transcript in one prompt.
// For these we skip the discovery round entirely (faster, fewer tokens, same quality).
function tr_isHighContextModel(model) {
    const m = String(model || '').toLowerCase();
    return (
        m.startsWith('gemini-3') ||
        m === 'gemini-2.5-pro' ||
        m === 'gemini-2.5-flash' ||
        m.startsWith('gpt-5') ||
        m.startsWith('kimi-k2') ||
        m.startsWith('moonshot-v1-128k')
    );
}

/**
 * Word-timed transcript chunked into readable lines:
 *   [12.341] I didn't become a Christian in church
 *   [16.892] I wasn't brought up in a Christian family
 * Used by the single-round prompt so the model sees both text AND exact timings.
 */
function tr_buildWordTimedTranscript(words, chunkSeconds = 12) {
    if (words.length === 0) return '';
    const chunks = [];
    let chunkStart = words[0].start;
    let chunkWords = [];
    const flush = () => {
        if (chunkWords.length === 0) return;
        chunks.push(`[${chunkStart.toFixed(3)}] ${chunkWords.join(' ')}`);
        chunkWords = [];
    };
    for (const w of words) {
        if (chunkWords.length > 0 && w.start - chunkStart >= chunkSeconds) { flush(); chunkStart = w.start; }
        chunkWords.push(w.text);
    }
    flush();
    return chunks.join('\n');
}

/**
 * Single-round prompt: gives the model the full word-timed transcript and asks
 * for finished shorts directly. Skip-discovery saves ~50% latency and 100% of
 * the discovery output tokens. Only viable when the model has enough context
 * for a multi-thousand-word transcript (200K+).
 */
function tr_buildSinglePrompt({ sourceTitle, wordTimedTranscript, userFocus, targetDuration, requestedShortCount, editingInstructions }) {
    const focus = userFocus?.trim() ? `\nUSER FOCUS\n${userFocus.trim()}\n` : '';
    const guidance = editingInstructions?.trim() ? `\nEDITORIAL GUIDANCE\n${editingInstructions.trim()}\n` : '';
    const range = tr_durationRange(targetDuration);
    const clipRange = tr_clipCountRange(targetDuration);
    return `You are creating short-form video edits from a sermon transcript.

SOURCE TITLE
${sourceTitle}
${focus}${guidance}
TASK
Produce exactly ${requestedShortCount} different ${targetDuration}-second shorts.

SELECTION RULES
- Pick TOPICALLY AND EMOTIONALLY DIVERSE moments — different ideas, not different angles on the same story.
- Each short is a complete micro-story: hook → escalation/context → payoff.
- Source ranges of different shorts must not overlap.
- Stay within ${range.min}-${range.max} seconds per short.

CLIP STRUCTURE
- Each short contains ${clipRange.min}-${clipRange.max} clips, not one continuous span.
- First clip = hook. Middle clip(s) = escalation/context. Last clip = payoff.
- Each clip's startTime/endTime must match a real timestamp from the transcript.

DO NOT EMIT karaokeTimings. The importer derives per-word timings from the source
transcript using your startTime/endTime ranges.

OUTPUT JSON SHAPE:
{
  "shorts": [
    {
      "title": "...",
      "hookTitle": "...",
      "hook": "...",
      "resolution": "...",
      "clips": [
        { "startTime": 0.0, "endTime": 0.0, "text": "..." }
      ],
      "totalDuration": 0.0,
      "reasoning": "..."
    }
  ]
}

TRANSCRIPT (chunk timestamps in seconds; pick start/end of clips at the boundaries you see):
${wordTimedTranscript}`;
}

/**
 * Per-short regeneration: produce ONE replacement short, avoiding ranges already
 * used by other shorts in the user's preview. ~1/N the cost of regenerating the
 * whole batch. Fully synchronous JSON (no SSE — one short = one call ≈ seconds).
 */
app.post('/api/ai/regenerate-short', async (req, res) => {
    try {
        const {
            transcript,
            sourceTitle,
            userFocus,
            targetDuration = 60,
            editingInstructions,
            model = FINALIZE_MODEL,
            existingShorts = [], // [{ startTime, endTime, title }] in source time
        } = req.body || {};

        if (!Array.isArray(transcript) || transcript.length === 0) return res.status(400).json({ error: 'transcript array required' });
        if (!sourceTitle) return res.status(400).json({ error: 'sourceTitle required' });

        const { words } = tr_extractTimedWords(transcript);
        if (words.length === 0) return res.status(400).json({ error: 'No word-level timings in transcript' });

        const wordTimedTranscript = tr_buildWordTimedTranscript(words);
        const range = tr_durationRange(targetDuration);
        const clipRange = tr_clipCountRange(targetDuration);
        const focus = userFocus?.trim() ? `\nUSER FOCUS\n${userFocus.trim()}\n` : '';
        const guidance = editingInstructions?.trim() ? `\nEDITING INSTRUCTIONS\n${editingInstructions.trim()}\n` : '';
        const exclude = (existingShorts || [])
            .filter(s => Number.isFinite(s.startTime) && Number.isFinite(s.endTime))
            .map(s => `- ${(s.title || 'previous').replace(/\n/g, ' ')}: ${s.startTime.toFixed(2)}s — ${s.endTime.toFixed(2)}s`)
            .join('\n');

        const prompt = `You are creating a SINGLE replacement short-form video edit from a sermon transcript.

SOURCE TITLE
${sourceTitle}
${focus}${guidance}
TASK
Produce EXACTLY ONE ${targetDuration}-second short.

CRITICAL: The source range of your new short MUST NOT OVERLAP these already-used ranges:
${exclude || '(none yet — pick the strongest available moment)'}

SELECTION
- Pick a moment topically and emotionally DIFFERENT from the existing shorts above.
- Complete micro-story: hook → escalation/context → payoff.
- Stay within ${range.min}-${range.max} seconds total.

CLIP STRUCTURE
- ${clipRange.min}-${clipRange.max} clips. Each startTime/endTime matches a real transcript timestamp.

DO NOT EMIT karaokeTimings. The importer derives them automatically.

OUTPUT JSON SHAPE:
{
  "shorts": [
    {
      "title": "...",
      "hookTitle": "...",
      "hook": "...",
      "resolution": "...",
      "clips": [ { "startTime": 0.0, "endTime": 0.0, "text": "..." } ],
      "totalDuration": 0.0,
      "reasoning": "..."
    }
  ]
}

TRANSCRIPT:
${wordTimedTranscript}`;

        console.log(`[regenerate-short] ${model} — excluding ${(existingShorts || []).length} prior range(s)`);
        const t0 = Date.now();
        const resp = await callModel(prompt, model, { maxOutputTokens: 32768 });
        const elapsedMs = Date.now() - t0;
        const shorts = Array.isArray(resp?.shorts) ? resp.shorts : null;
        if (!shorts || shorts.length === 0) {
            return res.status(502).json({ error: 'No short returned', raw: resp });
        }
        // Return just the first one (we asked for exactly one)
        return res.json({ short: shorts[0], model, elapsedMs });
    } catch (err) {
        console.error('[regenerate-short] error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// Single-round endpoint — same shape as /two-round/auto but skips discovery for
// high-context models. Kept under the same URL prefix; frontend uses mode='auto'.
app.post('/api/ai/single-round/auto', async (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    const emit = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 5000);
    const cleanup = () => clearInterval(heartbeat);

    try {
        const {
            transcript,
            sourceTitle,
            userFocus,
            targetDuration = 60,
            requestedShortCount = 3,
            editingInstructions,
            model = FINALIZE_MODEL,
        } = req.body || {};

        if (!Array.isArray(transcript) || transcript.length === 0) {
            emit({ stage: 'error', error: 'transcript array required' }); cleanup(); return res.end();
        }
        if (!sourceTitle) { emit({ stage: 'error', error: 'sourceTitle required' }); cleanup(); return res.end(); }

        emit({ stage: 'extract', message: 'Reading transcript…' });
        const { words } = tr_extractTimedWords(transcript);
        if (words.length === 0) { emit({ stage: 'error', error: 'No word-level timings in transcript' }); cleanup(); return res.end(); }
        emit({ stage: 'extract_done', wordCount: words.length, durationSeconds: words[words.length - 1].end - words[0].start });

        const wordTimedTranscript = tr_buildWordTimedTranscript(words);
        const prompt = tr_buildSinglePrompt({ sourceTitle, wordTimedTranscript, userFocus, targetDuration, requestedShortCount, editingInstructions });

        emit({ stage: 'finalize_start', model, shortCount: requestedShortCount, mode: 'single' });
        console.log(`[single-round/auto] ${model} (single-prompt, ${words.length} words, ~${prompt.length} prompt chars)`);
        const t0 = Date.now();
        const resp = await callModel(prompt, model, { maxOutputTokens: 65536 });
        const t1 = Date.now();
        const shorts = Array.isArray(resp?.shorts) ? resp.shorts : null;
        if (!shorts || shorts.length === 0) {
            emit({ stage: 'error', error: 'No shorts returned', raw: resp }); cleanup(); return res.end();
        }
        emit({ stage: 'finalize_done', elapsedMs: t1 - t0, shortCount: shorts.length });

        emit({
            stage: 'done',
            shorts,
            models: { single: model },
            timing: { totalMs: t1 - t0, mode: 'single' },
            warnings: [],
        });
        cleanup(); res.end();
    } catch (err) {
        console.error('[single-round/auto] error:', err.message);
        try { emit({ stage: 'error', error: err.message }); } catch {}
        cleanup(); try { res.end(); } catch {}
    }
});

app.post('/api/ai/two-round/auto', async (req, res) => {
    // Stream progress via Server-Sent Events. Each event is a JSON object
    // with a `stage` key plus stage-specific fields. Last event has stage="done"
    // or stage="error" and ends the stream.
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    const emit = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    // Send initial heartbeat immediately so proxies see the connection is live,
    // then every 5s during long model calls.
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 5000);
    const cleanup = () => { clearInterval(heartbeat); };

    try {
        const {
            transcript,
            sourceTitle,
            userFocus,
            targetDuration = 60,
            requestedShortCount = 3,
            candidateCount,
            editingInstructions,
            discoveryModel = DEEPSEEK_MODEL,
            finalizeModel = FINALIZE_MODEL,
            windowPaddingSeconds = 3,
        } = req.body || {};

        if (!Array.isArray(transcript) || transcript.length === 0) {
            emit({ stage: 'error', error: 'transcript array required (with wordTimings on each segment)' });
            cleanup(); return res.end();
        }
        if (!sourceTitle) {
            emit({ stage: 'error', error: 'sourceTitle required' });
            cleanup(); return res.end();
        }

        // Stage 1: Extract words
        emit({ stage: 'extract', message: 'Reading transcript…' });
        const { words, errors: extractErrors } = tr_extractTimedWords(transcript);
        if (words.length === 0) {
            emit({ stage: 'error', error: 'No word-level timings in transcript', detail: extractErrors });
            cleanup(); return res.end();
        }
        emit({ stage: 'extract_done', wordCount: words.length, durationSeconds: words[words.length - 1].end - words[0].start });

        const effectiveCandidateCount = Math.max(candidateCount || 0, requestedShortCount * 2, 6);
        const readable = tr_buildReadableTranscript(words);

        // Stage 2: Discovery (with cache)
        const cacheKey = discoveryCacheKey({
            readableTranscript: readable, sourceTitle, userFocus,
            targetDuration, candidateCount: effectiveCandidateCount, editingInstructions, discoveryModel,
        });
        const cached = discoveryCache.get(cacheKey);
        let sortedCandidates;
        let discoveryMs;
        if (cached && Array.isArray(cached.candidates) && cached.candidates.length > 0) {
            console.log(`[two-round/auto] Round 1: using cached discovery (${cached.candidates.length} candidates, age ${Math.round((Date.now() - cached.ts) / 1000)}s)`);
            emit({ stage: 'discovery_start', model: discoveryModel, requestedCandidates: effectiveCandidateCount, cached: true });
            sortedCandidates = cached.candidates;
            discoveryMs = 0;
            emit({ stage: 'discovery_done', elapsedMs: 0, candidates: sortedCandidates, cached: true });
        } else {
            console.log(`[two-round/auto] Round 1: ${discoveryModel} discovering ${effectiveCandidateCount} candidates`);
            emit({ stage: 'discovery_start', model: discoveryModel, requestedCandidates: effectiveCandidateCount, cached: false });
            const discoveryPrompt = tr_buildDiscoveryPrompt({
                sourceTitle, readableTranscript: readable, userFocus,
                targetDuration, candidateCount: effectiveCandidateCount, editingInstructions,
            });
            const t0 = Date.now();
            // 6 candidates × ~250 tokens each + Gemini's internal "thinking" allowance.
            // Default 4096 was truncating the candidate array down to 1 entry.
            const discoveryResp = await callModel(discoveryPrompt, discoveryModel, { maxOutputTokens: 16384 });
            const t1 = Date.now();
            const allCandidates = Array.isArray(discoveryResp?.candidates) ? discoveryResp.candidates : [];
            if (allCandidates.length === 0) {
                emit({ stage: 'error', error: 'Discovery returned no candidates', raw: discoveryResp });
                cleanup(); return res.end();
            }
            sortedCandidates = allCandidates
                .map((c, i) => ({
                    rank: Number(c.rank ?? i + 1),
                    title: String(c.title ?? `Candidate ${i + 1}`),
                    approxStart: Number(c.approxStart),
                    approxEnd: Number(c.approxEnd),
                    hookPhrase: String(c.hookPhrase ?? ''),
                    payoffPhrase: String(c.payoffPhrase ?? ''),
                    whyItWorks: String(c.whyItWorks ?? ''),
                }))
                .filter(c => Number.isFinite(c.approxStart) && Number.isFinite(c.approxEnd) && c.approxEnd > c.approxStart)
                .sort((a, b) => a.rank - b.rank);
            discoveryMs = t1 - t0;
            // Only cache when we got a healthy candidate set. Caching a 1-candidate
            // result (typically a truncated response) poisons every later retry
            // because the cache hits before we'd notice the request asked for more.
            const minToCache = Math.max(2, Math.floor(effectiveCandidateCount * 0.6));
            if (sortedCandidates.length >= minToCache) {
                discoveryCache.set(cacheKey, { candidates: sortedCandidates, ts: Date.now(), model: discoveryModel });
                saveDiscoveryCache();
            } else {
                console.warn(`[two-round/auto] Got only ${sortedCandidates.length} candidates (asked for ${effectiveCandidateCount}). Not caching — likely a truncated response.`);
            }
            emit({ stage: 'discovery_done', elapsedMs: discoveryMs, candidates: sortedCandidates, cached: false });
        }

        const selected = sortedCandidates.slice(0, requestedShortCount);
        if (selected.length === 0) {
            emit({ stage: 'error', error: 'No valid candidates after parsing', raw: discoveryResp });
            cleanup(); return res.end();
        }
        emit({ stage: 'candidates_selected', selectedRanks: selected.map(c => c.rank), count: selected.length });

        // Stage 3: Build windows
        emit({ stage: 'windows', message: `Building ${selected.length} word window(s)…` });
        const windows = tr_buildCandidateWindows(words, selected, windowPaddingSeconds);
        const emptyWindows = windows.filter(w => w.words.length === 0);
        if (emptyWindows.length > 0) {
            console.warn(`[two-round/auto] ${emptyWindows.length} candidate window(s) had no words inside`);
            emit({ stage: 'windows_warning', warning: `${emptyWindows.length} window(s) had no words; results may be unreliable.` });
        }
        const wordWindowsText = tr_formatWordWindows(windows);

        // Stage 4: Finalize
        console.log(`[two-round/auto] Round 2: ${finalizeModel} finalizing ${selected.length} short(s)`);
        emit({ stage: 'finalize_start', model: finalizeModel, shortCount: selected.length });
        const finalPrompt = tr_buildFinalJsonPrompt({
            sourceTitle, selectedCandidates: selected, wordWindowsText,
            targetDuration, requestedShortCount: selected.length, editingInstructions,
        });
        const t2 = Date.now();
        // 3 shorts × ~5 clips × per-word karaoke timings + thinking. 32K was too tight
        // on Gemini 3.5 Flash; bumped to 65K. (Gemini caps at 65536 for Flash variants.)
        const finalResp = await callModel(finalPrompt, finalizeModel, { maxOutputTokens: 65536 });
        const t3 = Date.now();
        const shorts = Array.isArray(finalResp?.shorts) ? finalResp.shorts : null;
        if (!shorts || shorts.length === 0) {
            emit({ stage: 'error', error: 'Finalize returned no shorts', raw: finalResp });
            cleanup(); return res.end();
        }
        emit({ stage: 'finalize_done', elapsedMs: t3 - t2, shortCount: shorts.length });

        // Stage 5: Done — final payload
        emit({
            stage: 'done',
            shorts,
            discoveryCandidates: sortedCandidates,
            selectedRanks: selected.map(c => c.rank),
            models: { discovery: discoveryModel, finalize: finalizeModel },
            timing: { discoveryMs, finalizeMs: t3 - t2, totalMs: discoveryMs + (t3 - t2) },
            warnings: emptyWindows.length > 0 ? [`${emptyWindows.length} candidate window(s) had no words; they may be unreliable.`] : [],
        });
        cleanup(); res.end();

    } catch (err) {
        console.error('[two-round/auto] error:', err.message);
        try { emit({ stage: 'error', error: err.message }); } catch {}
        cleanup(); try { res.end(); } catch {}
    }
});

// Generate Short endpoint
app.post('/api/ai/generate-short', async (req, res) => {
    try {
        const { transcript, videoTitle, prompt, targetDuration, refinementInstruction, existingShorts, model, editingInstructions, bRollEnabled, shortCount } = req.body;
        if (!transcript || !videoTitle) {
            return res.status(400).json({ error: 'Missing transcript or videoTitle' });
        }

        // Parse transcript without consolidating so word-level karaoke timings remain copyable.
        const transcriptLines = parseTranscriptLines(transcript);
        const karaokeTranscript = transcriptLines
            .map(line => `[${line.start.toFixed(3)} - ${line.end.toFixed(3)}] ${line.text}`)
            .join('\n');

        const aiPrompt = buildShortGenerationPrompt({
            videoTitle,
            transcriptText: karaokeTranscript,
            transcriptLabel: 'TRANSCRIPT (word-level karaoke timings)',
            prompt,
            targetDuration,
            refinementInstruction,
            existingShorts,
            editingInstructions,
            bRollEnabled,
            shortCount,
            transcriptCharLimit: 50000,
        });

        // Use a stronger model for creative editorial decisions
        const effectiveModel = model || GEMINI_MODEL;
        console.log('[AI] Generating short for:', videoTitle, '| Model:', effectiveModel);

        let result;
        if (effectiveModel.startsWith('moonshot')) {
            result = await callKimi(aiPrompt, effectiveModel);
        } else if (effectiveModel.startsWith('MiniMax') || effectiveModel.startsWith('abab')) {
            // Force MiniMax-M2 if not specified correctly for coding plan
            const modelToUse = effectiveModel.includes('M2') ? effectiveModel : 'MiniMax-M2';
            result = await callMiniMax(aiPrompt, modelToUse);
        } else if (effectiveModel.startsWith('gpt-') || effectiveModel.startsWith('o')) {
            result = await callOpenAI(aiPrompt, effectiveModel);
        } else {
            result = await callGemini(aiPrompt, effectiveModel);
        }

        // Helper to process clips for a single short
        function processClips(clips) {
            for (const [clipIndex, clip] of clips.entries()) {
                const karaokeTimings = Array.isArray(clip.karaokeTimings) ? clip.karaokeTimings : [];
                if (karaokeTimings.length === 0) {
                    throw new Error(`Clip ${clipIndex + 1} is missing required karaokeTimings.`);
                }
                clip.karaokeTimings = karaokeTimings.map((w, wordIndex) => {
                    const text = String(w.text || w.word || '').trim();
                    const start = Number(w.start ?? w.startTime);
                    const end = Number(w.end ?? w.endTime);
                    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
                        throw new Error(`Clip ${clipIndex + 1} has invalid karaokeTimings at word ${wordIndex + 1}.`);
                    }
                    return { text, start, end };
                }).sort((a, b) => a.start - b.start || a.end - b.end);

                let phraseMatchedStart = false;
                let phraseMatchedEnd = false;

                if (clip.startPhrase) {
                    const matched = matchPhraseToTimestamp(transcriptLines, clip.startPhrase, clip.startTime, 'start');
                    if (matched !== null) {
                        clip.startTime = matched;
                        phraseMatchedStart = true;
                    }
                }
                if (clip.endPhrase) {
                    const matched = matchPhraseToTimestamp(transcriptLines, clip.endPhrase, clip.endTime, 'end');
                    if (matched !== null) {
                        clip.endTime = matched;
                        phraseMatchedEnd = true;
                    }
                }

                if (!phraseMatchedStart) {
                    clip.startTime = snapClipStartTime(transcriptLines, clip.startTime);
                }
                if (!phraseMatchedEnd) {
                    clip.endTime = snapClipEndTime(transcriptLines, clip.endTime);
                }

                clip.startTime = clip.karaokeTimings[0].start;
                clip.endTime = clip.karaokeTimings[clip.karaokeTimings.length - 1].end;
                clip.text = clip.karaokeTimings.map(w => w.text).join(' ');
                if (clip.keywords && Array.isArray(clip.keywords) && clip.text) {
                    const words = clip.text.split(/\s+/);
                    const usedIndices = new Set();
                    clip.keywords = clip.keywords
                        .map(kw => {
                            const kwLower = (typeof kw === 'string' ? kw : '').toLowerCase().replace(/[.,!?;:'"()]/g, '');
                            if (!kwLower) return null;
                            const idx = words.findIndex((w, i) =>
                                !usedIndices.has(i) && w.toLowerCase().replace(/[.,!?;:'"()]/g, '') === kwLower
                            );
                            if (idx >= 0) {
                                usedIndices.add(idx);
                                return { word: typeof kw === 'string' ? kw : '', wordIndex: idx, enabled: true };
                            }
                            return null;
                        })
                        .filter(Boolean);
                } else {
                    clip.keywords = [];
                }
            }
            return clips.reduce((sum, c) => sum + (c.endTime - c.startTime), 0);
        }

        // Handle both multi-short (shorts array) and legacy single-short (clips array) responses
        const duration = targetDuration || 60;
        const minDuration = Math.max(8, Math.round(duration * 0.85));
        const maxDuration = Math.round(duration * 1.12);

        function isUsableShort(short) {
            if (!short || !Array.isArray(short.clips) || short.clips.length === 0) return false;
            if (!Number.isFinite(short.totalDuration)) return false;
            if (short.totalDuration < minDuration || short.totalDuration > maxDuration) {
                console.warn(`[AI] Dropping short "${short.title || 'Untitled'}": duration ${short.totalDuration.toFixed(1)}s outside ${minDuration}-${maxDuration}s.`);
                return false;
            }
            const hasInvalidClip = short.clips.some(clip =>
                !Number.isFinite(clip.startTime) ||
                !Number.isFinite(clip.endTime) ||
                clip.endTime <= clip.startTime
            );
            if (hasInvalidClip) {
                console.warn(`[AI] Dropping short "${short.title || 'Untitled'}": invalid clip timing.`);
                return false;
            }
            return true;
        }

        if (result.shorts && Array.isArray(result.shorts)) {
            for (const short of result.shorts) {
                if (short.clips && Array.isArray(short.clips)) {
                    short.totalDuration = processClips(short.clips);
                }
            }
            result.shorts = result.shorts.filter(isUsableShort);
        } else if (result.clips && Array.isArray(result.clips)) {
            // Legacy single-short response — wrap into shorts array
            result.totalDuration = processClips(result.clips);
            result.shorts = [{
                title: result.title,
                hookTitle: result.hookTitle,
                hook: result.hook,
                resolution: result.resolution,
                clips: result.clips,
                bRollSuggestions: result.bRollSuggestions,
                totalDuration: result.totalDuration
            }];
            result.shorts = result.shorts.filter(isUsableShort);
        }

        if (!result.shorts || result.shorts.length === 0) {
            throw new Error(`AI returned no usable shorts after timing validation. Ask it for clips whose combined durations are ${minDuration}-${maxDuration}s.`);
        }

        res.json(result);

    } catch (error) {
        console.error('[AI] Generate short error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// Build Short Prompt endpoint (for external AI usage)
app.post('/api/ai/build-short-prompt', async (req, res) => {
    try {
        const { transcript, videoTitle, prompt, targetDuration, refinementInstruction, existingShorts, editingInstructions, bRollEnabled, shortCount } = req.body;
        if (!transcript || !videoTitle) {
            return res.status(400).json({ error: 'Missing transcript or videoTitle' });
        }

        const transcriptLines = parseTranscriptLines(transcript);
        const rawTranscript = transcriptLines
            .map(line => `[${line.start.toFixed(3)} - ${line.end.toFixed(3)}] ${line.text}`)
            .join('\n');

        const aiPrompt = buildShortGenerationPrompt({
            videoTitle,
            transcriptText: rawTranscript,
            transcriptLabel: 'TRANSCRIPT (word-level karaoke timings)',
            prompt,
            targetDuration,
            refinementInstruction,
            existingShorts,
            editingInstructions,
            bRollEnabled,
            shortCount,
            transcriptCharLimit: 80000,
        });

        res.json({ prompt: aiPrompt });

    } catch (error) {
        console.error('[AI] Build short prompt error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== Social Media Packages ====================

/**
 * Build the social package prompt string shared by both the in-app generator
 * (/api/ai/generate-social-packages) and the external-AI copy-to-clipboard
 * flow (/api/ai/build-social-packages-prompt). Takes already-generated shorts
 * (title/hookTitle/hook/resolution/clipText) plus brand settings + source
 * video URL and returns a ready-to-send LLM prompt.
 */
function buildSocialPackagesPrompt(shorts, videoTitle, sourceVideoUrl, brandSettings) {
    const bs = brandSettings || {};
    const shortsBlock = (shorts || []).map((s, i) => {
        const hookLine = (s.hook || '').trim();
        const resolutionLine = (s.resolution || '').trim();
        const hookTitleLine = (s.hookTitle || '').trim();
        return `
---
SHORT #${i + 1}
id: ${s.id}
title: "${(s.title || '').replace(/"/g, '\\"')}"
hookTitle (on-screen text, ≤5 words)${hookTitleLine ? '' : ' [not provided — derive from clip]'}: "${hookTitleLine.replace(/"/g, '\\"')}"
spoken hook (opening line)${hookLine ? '' : ' [not provided — derive from clip]'}: "${hookLine.replace(/"/g, '\\"')}"
spoken resolution (closing line)${resolutionLine ? '' : ' [not provided — derive from clip]'}: "${resolutionLine.replace(/"/g, '\\"')}"
full clip transcript:
"""
${(s.clipText || '').substring(0, 4000)}
"""`;
    }).join('\n');

    return `You are a social media growth strategist producing ready-to-paste copy for a batch of short-form videos that were all cut from the same source video.

SOURCE VIDEO: "${videoTitle || 'Unknown'}"
SOURCE VIDEO URL: ${sourceVideoUrl || '(not provided)'}

BRAND PROFILE:
- Instagram: ${bs.instagramHandle || '(none)'}
- TikTok: ${bs.tiktokHandle || '(none)'}
- YouTube channel: ${bs.youtubeChannel || '(none)'}
- Website: ${bs.website || '(none)'}
- Default CTA: ${bs.defaultCta || '(none)'}

RULES:
- Write in a human, punchy tone — never corporate or generic.
- Each short is independent; do not cross-reference other shorts in the batch.
- First line of every caption MUST hook curiosity or emotion.
- Every caption must feel NATIVE to its platform. Do not reuse the same caption across platforms.
- If "spoken hook", "spoken resolution", or "hookTitle" are marked [not provided], extract them yourself from the full clip transcript: hook = the most compelling opening line, resolution = the most powerful closing line, hookTitle = ≤5 word distillation of the core idea.
- Hashtags lowercase, NO '#' prefix in the array values, NO spaces, NO emojis inside hashtags.
- TikTok caption must be under 150 characters.
- YouTube titles must create curiosity or promise value; avoid clickbait.
- Thumbnail text: ≤5 words each.
- If a source video URL is provided, include it naturally in the YouTube description (e.g. "Full sermon: <url>").
- If brand handles are provided, weave them into captions / CTAs where natural (don't force them).
- If a default CTA is provided, use it as the starting point for each platform's CTA and adapt per-platform.
- Do NOT include emojis in hashtags or tags arrays.

SHORTS TO PROCESS:
${shortsBlock}

OUTPUT FORMAT — return ONLY this JSON, no markdown fences, no commentary:
{
  "packages": [
    {
      "id": "<matching short id>",
      "instagram": {
        "hook": "...",
        "caption": "...",
        "cta": "...",
        "hashtags": ["tag1", "tag2"]
      },
      "tiktok": {
        "hook": "...",
        "caption": "...",
        "onScreenText": ["...", "...", "..."],
        "cta": "...",
        "hashtags": ["tag1"]
      },
      "youtube": {
        "titles": ["...", "...", "..."],
        "description": "...",
        "hook": "...",
        "thumbnailText": ["...", "..."],
        "cta": "...",
        "tags": ["keyword1"]
      }
    }
  ]
}

CRITICAL JSON RULES:
1. Return ONLY the raw JSON object. No \`\`\`json fences.
2. Escape all double quotes inside string values.
3. No trailing commas.
4. packages array length MUST equal the number of shorts in SHORTS TO PROCESS.
5. Each package's "id" MUST match its source short's id verbatim.`;
}

/**
 * In-app path — dispatches to the selected model and returns parsed packages.
 */
app.post('/api/ai/generate-social-packages', async (req, res) => {
    try {
        const { shorts, videoTitle, sourceVideoUrl, brandSettings, model } = req.body;

        if (!shorts || !Array.isArray(shorts) || shorts.length === 0) {
            return res.status(400).json({ error: 'Missing shorts array' });
        }

        const aiPrompt = buildSocialPackagesPrompt(shorts, videoTitle, sourceVideoUrl, brandSettings);

        const effectiveModel = model || GEMINI_MODEL;
        console.log('[AI] Generating social packages for', shorts.length, 'shorts | Model:', effectiveModel);

        // Route through the unified dispatcher so EVERY model works here, including
        // the local Codex option, DeepSeek, Kimi K2, etc. (This used to be a
        // hand-rolled if/else that only knew about a few providers.)
        const result = await callModel(aiPrompt, effectiveModel, { maxOutputTokens: 8192 });

        res.json(result);
    } catch (error) {
        console.error('[AI] Generate social packages error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * External-AI path — returns the prompt string for the user to paste into
 * ChatGPT/Claude externally.
 */
app.post('/api/ai/build-social-packages-prompt', async (req, res) => {
    try {
        const { shorts, videoTitle, sourceVideoUrl, brandSettings } = req.body;

        if (!shorts || !Array.isArray(shorts) || shorts.length === 0) {
            return res.status(400).json({ error: 'Missing shorts array' });
        }

        const aiPrompt = buildSocialPackagesPrompt(shorts, videoTitle, sourceVideoUrl, brandSettings);
        res.json({ prompt: aiPrompt });
    } catch (error) {
        console.error('[AI] Build social packages prompt error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// Search transcripts endpoint
app.post('/api/ai/search-transcripts', async (req, res) => {
    try {
        const { query, transcripts } = req.body;

        if (!query || !transcripts || transcripts.length === 0) {
            return res.status(400).json({ error: 'Missing query or transcripts' });
        }

        const aiPrompt = `
You are a sermon content analyst. Search through these sermon transcripts to find content matching the user's query.

USER QUERY: "${query}"

TRANSCRIPTS:
${transcripts.map((t, idx) => `
=== SERMON ${idx} ===
Title: ${t.title}
Video ID: ${t.videoId}
Content:
${t.transcript.substring(0, 10000)}
`).join('\n')}

TASK:
1. Analyze each sermon for relevance to the query.
2. Find specific quotes/passages that match the query.
3. Return ONLY sermons that have relevant content.

Return JSON with this exact structure:
{
  "results": [
    {
      "videoId": "string (the Video ID from above)",
      "relevanceScore": number (0-100, how relevant is this sermon),
      "summary": "string (1-2 sentences explaining why this matches)",
      "matchingQuotes": [
        "string (exact quote from the transcript that matches)"
      ]
    }
  ]
}

Rules:
- Only include sermons with relevanceScore >= 30
- Sort by relevanceScore descending
- Include 1-5 matching quotes per sermon
- If no sermons match, return {"results": []}
`;

        console.log('[AI] Searching', transcripts.length, 'transcripts for:', query);
        const result = await callGemini(aiPrompt);
        res.json(result);

    } catch (error) {
        console.error('[AI] Search error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== Python Tracking Endpoints ====================

// (multer is imported at the top of the file)

const renderExportsDir = path.join(__dirname, '..', 'exports', 'renders');
if (!fs.existsSync(renderExportsDir)) fs.mkdirSync(renderExportsDir, { recursive: true });

function sanitizeExportFilename(name) {
    const base = path.basename(name || `render_${Date.now()}.mp4`);
    const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_');
    return safe || `render_${Date.now()}.mp4`;
}

// ============================================================
// Music Library — durable, on-disk collection of reusable audio tracks.
// Files live in exports/music-library/ with a manifest.json. Survives browser
// clears and grows over time. Any audio can be added (uploads now; generated
// Lyria tracks will feed in later).
// ============================================================
const musicLibraryDir = path.join(__dirname, '..', 'exports', 'music-library');
if (!fs.existsSync(musicLibraryDir)) fs.mkdirSync(musicLibraryDir, { recursive: true });
const musicManifestFile = path.join(musicLibraryDir, 'manifest.json');

function loadMusicManifest() {
    try {
        if (fs.existsSync(musicManifestFile)) {
            const m = JSON.parse(fs.readFileSync(musicManifestFile, 'utf8'));
            if (Array.isArray(m)) return m;
        }
    } catch (e) { console.warn('[Music] manifest load failed:', e.message); }
    return [];
}
function saveMusicManifest(tracks) {
    try { fs.writeFileSync(musicManifestFile, JSON.stringify(tracks, null, 2), 'utf8'); }
    catch (e) { console.warn('[Music] manifest save failed:', e.message); }
}
function sanitizeAudioFilename(name) {
    const base = path.basename(name || `track_${Date.now()}.mp3`);
    const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_');
    return safe || `track_${Date.now()}.mp3`;
}

function parseMusicTags(tags) {
    if (Array.isArray(tags)) return tags.map(t => String(t).trim()).filter(Boolean);
    if (tags) return String(tags).split(',').map(t => t.trim()).filter(Boolean);
    return [];
}

function createMusicTrack({ id, filename, sizeBytes, name, durationSec = null, source = 'upload', tags = [] }) {
    return {
        id,
        name: (name || 'Untitled track').replace(/\.[^.]+$/, ''),
        filename,
        url: `/api/music-library/file/${encodeURIComponent(filename)}`,
        sizeBytes,
        durationSec: durationSec != null && isFinite(Number(durationSec)) ? Number(durationSec) : null,
        source,
        tags: parseMusicTags(tags),
        addedAt: Date.now(),
    };
}

function addMusicTrackToManifest(track) {
    const tracks = loadMusicManifest();
    tracks.unshift(track);
    saveMusicManifest(tracks);
    console.log(`[Music] Added "${track.name}" (${(track.sizeBytes / 1024 / 1024).toFixed(1)}MB)`);
    return track;
}

function chooseLyriaModel(lengthSec) {
    return lengthSec <= 30 ? 'lyria-3-clip-preview' : 'lyria-3-pro-preview';
}

function buildLyriaPrompt(prompt, lengthSec, model) {
    const durationInstruction = model === 'lyria-3-clip-preview'
        ? 'Create a 30-second music clip.'
        : `Create an approximately ${lengthSec}-second music track.`;
    return [
        durationInstruction,
        'Make it suitable as background music for short sermon videos unless the prompt asks otherwise.',
        prompt.trim(),
    ].filter(Boolean).join('\n\n');
}

function collectLyriaResponseParts(data) {
    const parts = [];
    const add = (value) => {
        if (!value) return;
        if (Array.isArray(value)) {
            value.forEach(add);
            return;
        }
        parts.push(value);
        if (value.inlineData || value.inline_data) parts.push(value.inlineData || value.inline_data);
        if (value.content?.parts) add(value.content.parts);
        if (value.parts) add(value.parts);
    };

    add(data.outputs);
    add(data.output);
    add(data.candidates?.flatMap(c => c.content?.parts || []));
    add(data.parts);
    return parts;
}

function parseLyriaResponse(data) {
    const textOutputs = [];
    let audioBytes = null;
    let mimeType = 'audio/mpeg';

    for (const part of collectLyriaResponseParts(data)) {
        if (part.text) textOutputs.push(part.text);

        const inline = part.inlineData || part.inline_data || null;
        const encoded = inline?.data || part.data;
        const candidateMime = inline?.mimeType || inline?.mime_type || part.mimeType || part.mime_type || '';
        const isAudio = part.type === 'audio' || candidateMime.startsWith('audio/') || !!inline;

        if (!audioBytes && encoded && isAudio) {
            audioBytes = Buffer.from(encoded, 'base64');
            if (candidateMime) mimeType = candidateMime;
        }
    }

    return { audioBytes, mimeType, textOutputs };
}

async function callLyria(prompt, lengthSec) {
    if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set in .env.local');

    const model = chooseLyriaModel(lengthSec);
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': GEMINI_API_KEY,
        },
        body: JSON.stringify({
            contents: [{
                parts: [{ text: buildLyriaPrompt(prompt, lengthSec, model) }],
            }],
            generationConfig: {
                responseModalities: ['AUDIO', 'TEXT'],
            },
        }),
        signal: AbortSignal.timeout(600000),
    });

    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch {}

    if (!response.ok) {
        const message = data?.error?.message || text || `Lyria API Error ${response.status}`;
        throw new Error(message);
    }

    const parsed = parseLyriaResponse(data || {});
    if (!parsed.audioBytes || parsed.audioBytes.length === 0) {
        const hints = parsed.textOutputs.length ? ` Text output: ${parsed.textOutputs.join('\n').slice(0, 500)}` : '';
        console.warn('[Music] Lyria response contained no audio. Top-level keys:', Object.keys(data || {}));
        if (data?.candidates?.[0]?.content?.parts) {
            console.warn('[Music] Lyria part keys:', data.candidates[0].content.parts.map(p => Object.keys(p)));
        }
        throw new Error(`Lyria response did not include audio.${hints}`);
    }

    return { ...parsed, model };
}

function generatedMusicName(prompt) {
    const clean = String(prompt || '').replace(/\s+/g, ' ').trim();
    if (!clean) return 'AI generated music';
    return `AI: ${clean.slice(0, 64)}`;
}

const musicUpload = multer({
    storage: multer.diskStorage({
        destination: musicLibraryDir,
        filename: (_req, file, cb) => {
            // Prefix with a unique id so two uploads of the same name don't collide.
            const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            cb(null, `${id}__${sanitizeAudioFilename(file.originalname)}`);
        },
    }),
    limits: { fileSize: 200 * 1024 * 1024 },
});

// List all saved tracks.
app.get('/api/music-library', (req, res) => {
    res.json({ success: true, tracks: loadMusicManifest() });
});

// Add a track (multipart 'file', optional 'name', 'source', 'durationSec', 'tags').
app.post('/api/music-library', musicUpload.single('file'), (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'No audio file uploaded' });
        const id = path.basename(req.file.filename).split('__')[0] || `${Date.now()}`;
        const displayName = (req.body.name || req.file.originalname || 'Untitled track').replace(/\.[^.]+$/, '');
        const track = createMusicTrack({
            id,
            name: displayName,
            filename: req.file.filename,
            sizeBytes: req.file.size,
            durationSec: req.body.durationSec,
            source: req.body.source || 'upload',
            tags: req.body.tags,
        });
        res.json({ success: true, track: addMusicTrackToManifest(track) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Generate a Lyria track and save it directly into the durable music library.
app.post('/api/music-library/generate', async (req, res) => {
    try {
        const prompt = String(req.body?.prompt || '').trim();
        if (!prompt) return res.status(400).json({ error: 'Prompt is required' });

        const requestedLength = Number(req.body?.lengthSec || 30);
        const lengthSec = Math.max(30, Math.min(180, Math.round(isFinite(requestedLength) ? requestedLength : 30)));
        const result = await callLyria(prompt, lengthSec);

        const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const ext = result.mimeType.includes('wav') ? '.wav' : '.mp3';
        const displayName = req.body?.name || generatedMusicName(prompt);
        const filename = `${id}__${sanitizeAudioFilename(`${displayName}${ext}`)}`;
        const filePath = path.join(musicLibraryDir, filename);
        fs.writeFileSync(filePath, result.audioBytes);

        const track = createMusicTrack({
            id,
            filename,
            sizeBytes: result.audioBytes.length,
            name: displayName,
            durationSec: lengthSec,
            source: 'generated',
            tags: ['AI', 'Lyria 3', result.model, 'SynthID'],
        });

        res.json({
            success: true,
            track: addMusicTrackToManifest(track),
            model: result.model,
            synthIdWatermark: true,
            textOutputs: result.textOutputs,
        });
    } catch (err) {
        console.error('[Music] Lyria generation failed:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// Serve an audio file (preview + loading into the timeline).
app.get('/api/music-library/file/:filename', (req, res) => {
    try {
        const requested = path.basename(String(req.params.filename || ''));
        const filename = sanitizeAudioFilename(requested);
        const filePath = path.join(musicLibraryDir, filename);
        const resolved = path.resolve(filePath);
        if (!resolved.startsWith(path.resolve(musicLibraryDir) + path.sep)) {
            return res.status(400).json({ error: 'Invalid track filename' });
        }
        if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Track not found' });
        const lower = filename.toLowerCase();
        if (lower.endsWith('.mp3')) res.type('audio/mpeg');
        else if (lower.endsWith('.wav')) res.type('audio/wav');
        else if (lower.endsWith('.m4a')) res.type('audio/mp4');
        else if (lower.endsWith('.ogg')) res.type('audio/ogg');
        else res.type('application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
    } catch (err) {
        if (!res.headersSent) res.status(500).json({ error: err.message });
    }
});

// Rename a track.
app.patch('/api/music-library/:id', express.json(), (req, res) => {
    const tracks = loadMusicManifest();
    const t = tracks.find(x => x.id === req.params.id);
    if (!t) return res.status(404).json({ error: 'Track not found' });
    if (typeof req.body.name === 'string' && req.body.name.trim()) t.name = req.body.name.trim();
    if (Array.isArray(req.body.tags)) t.tags = req.body.tags;
    saveMusicManifest(tracks);
    res.json({ success: true, track: t });
});

// Delete a track (file + manifest entry).
app.delete('/api/music-library/:id', (req, res) => {
    const tracks = loadMusicManifest();
    const idx = tracks.findIndex(x => x.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Track not found' });
    const [removed] = tracks.splice(idx, 1);
    try { fs.unlinkSync(path.join(musicLibraryDir, removed.filename)); } catch {}
    saveMusicManifest(tracks);
    res.json({ success: true });
});

const renderExportUpload = multer({
    storage: multer.diskStorage({
        destination: renderExportsDir,
        filename: (_req, file, cb) => cb(null, sanitizeExportFilename(file.originalname)),
    }),
    limits: { fileSize: 5 * 1024 * 1024 * 1024 },
});

app.post('/api/render-exports', renderExportUpload.single('file'), (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'No rendered file uploaded' });
        res.json({
            success: true,
            filename: req.file.filename,
            filePath: req.file.path,
            url: `/api/render-exports/${encodeURIComponent(req.file.filename)}`,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/render-exports/:filename', (req, res) => {
    try {
        const filename = sanitizeExportFilename(req.params.filename);
        const filePath = path.join(renderExportsDir, filename);
        if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Rendered file not found' });
        res.download(filePath, filename);
    } catch (err) {
        if (!res.headersSent) res.status(500).json({ error: err.message });
    }
});

// ============================================================
// YouTube auto-upload (personal / OAuth Testing mode).
// Uses the user's own Google Cloud OAuth credentials + their channel consent.
// Implemented with plain fetch (no googleapis dependency). The refresh token is
// stored in a small file so the user only signs in occasionally.
// ============================================================
const YT_TOKEN_DIR = path.join(os.homedir(), '.vibecut-cache');
const YT_TOKEN_FILE = path.join(YT_TOKEN_DIR, 'youtube-token.json');
const YT_SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

function ytLoadToken() {
    try {
        if (fs.existsSync(YT_TOKEN_FILE)) return JSON.parse(fs.readFileSync(YT_TOKEN_FILE, 'utf8'));
    } catch (e) { console.warn('[YouTube] token load failed:', e.message); }
    return null;
}
function ytSaveToken(obj) {
    try {
        if (!fs.existsSync(YT_TOKEN_DIR)) fs.mkdirSync(YT_TOKEN_DIR, { recursive: true });
        fs.writeFileSync(YT_TOKEN_FILE, JSON.stringify(obj), 'utf8');
    } catch (e) { console.warn('[YouTube] token save failed:', e.message); }
}
function ytConfigured() { return !!(YOUTUBE_CLIENT_ID && YOUTUBE_CLIENT_SECRET); }

// Exchange the stored refresh token for a fresh access token.
async function ytGetAccessToken() {
    const tok = ytLoadToken();
    if (!tok || !tok.refresh_token) throw new Error('YOUTUBE_NOT_CONNECTED');
    const body = new URLSearchParams({
        client_id: YOUTUBE_CLIENT_ID,
        client_secret: YOUTUBE_CLIENT_SECRET,
        refresh_token: tok.refresh_token,
        grant_type: 'refresh_token',
    });
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok) {
        const txt = await r.text();
        // Testing-mode refresh tokens expire ~weekly → force re-connect.
        if (/invalid_grant/i.test(txt)) throw new Error('YOUTUBE_NOT_CONNECTED');
        throw new Error(`YouTube token refresh failed: ${r.status} ${txt.slice(0, 200)}`);
    }
    const d = await r.json();
    return d.access_token;
}

// Status: configured (have client id/secret) + connected (have refresh token) + channel name.
app.get('/api/youtube/status', async (req, res) => {
    const configured = ytConfigured();
    const tok = ytLoadToken();
    const connected = !!(tok && tok.refresh_token);
    let channelTitle = null;
    if (configured && connected) {
        try {
            const at = await ytGetAccessToken();
            const ch = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${at}` } });
            if (ch.ok) {
                const j = await ch.json();
                channelTitle = j.items?.[0]?.snippet?.title || null;
            }
        } catch (e) {
            if (String(e.message).includes('YOUTUBE_NOT_CONNECTED')) {
                return res.json({ success: true, configured, connected: false, needsReconnect: true });
            }
        }
    }
    res.json({ success: true, configured, connected, channelTitle, redirectUri: YOUTUBE_REDIRECT_URI });
});

// Start the OAuth consent flow (redirects the browser to Google).
app.get('/api/youtube/auth', (req, res) => {
    if (!ytConfigured()) return res.status(400).send('YouTube OAuth not configured. Add YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to .env.local.');
    const params = new URLSearchParams({
        client_id: YOUTUBE_CLIENT_ID,
        redirect_uri: YOUTUBE_REDIRECT_URI,
        response_type: 'code',
        scope: YT_SCOPES,
        access_type: 'offline',
        prompt: 'consent', // always return a refresh_token
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

// OAuth redirect target — exchanges the code for tokens and stores the refresh token.
app.get('/api/youtube/oauth-callback', async (req, res) => {
    const { code, error } = req.query;
    if (error) return res.status(400).send(`<p>YouTube sign-in failed: ${error}. You can close this tab.</p>`);
    if (!code) return res.status(400).send('<p>Missing code. You can close this tab.</p>');
    try {
        const body = new URLSearchParams({
            code: String(code),
            client_id: YOUTUBE_CLIENT_ID,
            client_secret: YOUTUBE_CLIENT_SECRET,
            redirect_uri: YOUTUBE_REDIRECT_URI,
            grant_type: 'authorization_code',
        });
        const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        const d = await r.json();
        if (!r.ok || !d.refresh_token) {
            console.error('[YouTube] token exchange failed:', d);
            return res.status(500).send(`<p>Could not complete sign-in${d.error ? ': ' + d.error : ''}. Make sure you granted permission. You can close this tab and try again.</p>`);
        }
        ytSaveToken({ refresh_token: d.refresh_token, savedAt: Date.now() });
        res.send('<html><body style="font-family:sans-serif;background:#1e1e1e;color:#e0e0e0;padding:40px"><h2>✓ YouTube connected!</h2><p>You can close this tab and go back to VibeCut.</p></body></html>');
    } catch (e) {
        console.error('[YouTube] callback error:', e.message);
        res.status(500).send('<p>Sign-in error. You can close this tab and try again.</p>');
    }
});

app.post('/api/youtube/disconnect', (req, res) => {
    try { if (fs.existsSync(YT_TOKEN_FILE)) fs.unlinkSync(YT_TOKEN_FILE); } catch {}
    res.json({ success: true });
});

// Resumable upload of an already-rendered short to YouTube.
// Body: { renderFilename, title, description, tags[], privacyStatus, categoryId, madeForKids }
app.post('/api/youtube/upload', express.json({ limit: '1mb' }), async (req, res) => {
    try {
        if (!ytConfigured()) return res.status(400).json({ error: 'YOUTUBE_NOT_CONFIGURED' });
        const { renderFilename, title, description, tags, privacyStatus, categoryId, madeForKids } = req.body || {};
        if (!renderFilename) return res.status(400).json({ error: 'renderFilename required (render & save the short first)' });

        const safe = sanitizeExportFilename(renderFilename);
        const filePath = path.join(renderExportsDir, safe);
        if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Rendered file not found on server. Re-export the short.' });

        const accessToken = await ytGetAccessToken();
        const fileSize = fs.statSync(filePath).size;

        const metadata = {
            snippet: {
                title: (title || safe.replace(/\.[^.]+$/, '')).slice(0, 100),
                description: (description || '').slice(0, 5000),
                tags: Array.isArray(tags) ? tags.slice(0, 30) : [],
                categoryId: categoryId || '22', // 22 = People & Blogs
            },
            status: {
                privacyStatus: privacyStatus || 'unlisted',
                selfDeclaredMadeForKids: !!madeForKids,
            },
        };

        // Step 1: open a resumable session.
        const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json; charset=UTF-8',
                'X-Upload-Content-Length': String(fileSize),
                'X-Upload-Content-Type': 'video/*',
            },
            body: JSON.stringify(metadata),
        });
        if (!initRes.ok) {
            const txt = await initRes.text();
            return res.status(502).json({ error: `Upload init failed: ${initRes.status} ${txt.slice(0, 300)}` });
        }
        const uploadUrl = initRes.headers.get('location');
        if (!uploadUrl) return res.status(502).json({ error: 'YouTube did not return an upload URL.' });

        // Step 2: PUT the file bytes (short-form clips are small; buffer is fine).
        const fileBuf = fs.readFileSync(filePath);
        const putRes = await fetch(uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'video/*', 'Content-Length': String(fileSize) },
            body: fileBuf,
        });
        const putJson = await putRes.json().catch(() => ({}));
        if (!putRes.ok) {
            return res.status(502).json({ error: `Upload failed: ${putRes.status} ${JSON.stringify(putJson).slice(0, 300)}` });
        }
        const videoId = putJson.id;
        console.log(`[YouTube] Uploaded video ${videoId} (${(fileSize / 1024 / 1024).toFixed(1)}MB, ${metadata.status.privacyStatus})`);
        res.json({ success: true, videoId, url: `https://youtu.be/${videoId}`, privacyStatus: metadata.status.privacyStatus });
    } catch (e) {
        const msg = String(e.message || e);
        if (msg.includes('YOUTUBE_NOT_CONNECTED')) return res.status(401).json({ error: 'YOUTUBE_NOT_CONNECTED' });
        console.error('[YouTube] upload error:', msg);
        res.status(500).json({ error: msg });
    }
});

const trackingUploadDir = path.join(os.tmpdir(), 'vibecut-tracking');
if (!fs.existsSync(trackingUploadDir)) fs.mkdirSync(trackingUploadDir, { recursive: true });

const trackingUpload = multer({
    storage: multer.diskStorage({
        destination: trackingUploadDir,
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname) || '.mp4';
            cb(null, `track_${Date.now()}${ext}`);
        },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2GB max
});

// Map of uploaded file IDs -> paths for tracking
const trackingFiles = new Map();

// Clean up old tracking files (older than 1 hour)
setInterval(() => {
    const cutoff = Date.now() - 3600000;
    for (const [id, info] of trackingFiles) {
        if (info.uploadedAt < cutoff) {
            try { fs.unlinkSync(info.path); } catch {}
            trackingFiles.delete(id);
        }
    }
}, 600000); // Check every 10 minutes

// Upload a video file for tracking
app.post('/api/tracking/upload', trackingUpload.single('video'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ success: false, error: 'No video file provided' });
    }
    const fileId = `track_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    trackingFiles.set(fileId, { path: req.file.path, uploadedAt: Date.now() });
    console.log(`[Tracking] Video uploaded: ${fileId} -> ${req.file.path} (${(req.file.size / 1024 / 1024).toFixed(1)}MB)`);
    res.json({ success: true, fileId });
});

// Check if Python tracker is available
app.get('/api/tracking/capabilities', (req, res) => {
    const tracker = getTrackerInfo();
    if (!tracker) {
        return res.json({ success: true, available: false, reason: 'vibecut-tracker not installed and Python source not available' });
    }
    if (tracker.type === 'binary') {
        // Just check the binary exists and is accessible — don't actually run it
        // (running PyInstaller binaries cold can take 5-10 seconds and cause timeouts)
        try {
            // On Windows, X_OK is unreliable (doesn't map to Windows ACLs properly).
            const checkFlag = process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
            fs.accessSync(tracker.path, checkFlag);
            console.log(`[Tracking] Tracker binary found: ${tracker.path}`);
            res.json({ success: true, available: true, mode: 'binary', capabilities: {} });
        } catch {
            console.log(`[Tracking] Tracker binary not accessible: ${tracker.path}`);
            res.json({ success: true, available: false, reason: 'Tracker binary not accessible' });
        }
    } else {
        // Python source mode — actually verify mediapipe/cv2/numpy can be imported.
        // Without this, Mac users with Python but no MediaPipe (PEP 668 blocks pip,
        // or unsupported Python version) silently fall back to browser tracking.
        let depCheck = pythonDepCheckCache.get(tracker.python);
        if (!depCheck) {
            depCheck = verifyPythonTrackerDeps(tracker.python);
            pythonDepCheckCache.set(tracker.python, depCheck);
        }
        if (!depCheck.ok) {
            console.log(`[Tracking] Python tracker deps missing (${tracker.python}): ${depCheck.error}`);
            return res.json({
                success: true,
                available: false,
                mode: 'python-source',
                reason: `Python tracker dependencies missing: ${depCheck.error}. Run INSTALL.sh again or: python3 -m pip install mediapipe opencv-python-headless numpy`,
            });
        }
        console.log(`[Tracking] Tracker via Python source (deps verified): ${tracker.python} in ${tracker.pythonDir}`);
        res.json({ success: true, available: true, mode: 'python-source', capabilities: {} });
    }
});

// Python-enhanced tracking endpoint
app.post('/api/tracking/analyze', async (req, res) => {
    const tracker = getTrackerInfo();
    if (!tracker) {
        return res.status(501).json({ success: false, fallback: true, error: 'Python tracker not installed' });
    }

    const { fileId, videoId, startTime, endTime, mode, options, sampleInterval } = req.body;

    // Prefer the YouTube local cache when available — no upload needed and the file
    // is guaranteed to be the original (no truncation / blob-URL corruption).
    let videoPath = null;
    if (videoId) {
        try {
            const cached = localStore.getLocalVideoPath(videoId);
            if (cached && fs.existsSync(cached) && fs.statSync(cached).size > 0) {
                videoPath = cached;
                console.log(`[Tracking] Using YouTube cache for ${videoId}: ${cached} (${(fs.statSync(cached).size / 1024 / 1024).toFixed(1)}MB)`);
            }
        } catch (e) { console.warn('[Tracking] videoId cache lookup failed:', e.message); }
    }

    // Fallback: uploaded file
    if (!videoPath) {
        const fileInfo = fileId ? trackingFiles.get(fileId) : null;
        if (!fileInfo || !fs.existsSync(fileInfo.path)) {
            return res.status(400).json({ success: false, fallback: true, error: 'Video file not found. Upload via /api/tracking/upload first, or pass videoId for cached YouTube videos.' });
        }
        // Guard against the truncated-blob-URL case: a 0-byte / very tiny upload will
        // crash the tracker with "Cannot open video". Surface a clear error early.
        const sz = fs.statSync(fileInfo.path).size;
        if (sz < 1024) {
            return res.status(400).json({ success: false, fallback: true, error: `Uploaded video is only ${sz} bytes — file is empty or corrupt. The source blob URL may have expired; re-import the video.` });
        }
        videoPath = fileInfo.path;
    }

    const request = JSON.stringify({
        command: 'track',
        videoPath,
        startTime: startTime || 0,
        endTime: endTime || null,
        sampleInterval: sampleInterval || 0.1,
        mode: mode || 'person_center',
        options: options || {},
    });

    // Check the video file exists and log its size
    const videoStat = fs.statSync(videoPath);

    // Determine spawn command based on tracker type
    let spawnCmd, spawnArgs;
    if (tracker.type === 'binary') {
        spawnCmd = tracker.path;
        spawnArgs = [];
        console.log(`[Tracking] Running Python tracker (binary): ${tracker.path}`);
    } else {
        spawnCmd = tracker.python;
        spawnArgs = ['-m', 'vibecut_tracker.main'];
        console.log(`[Tracking] Running Python tracker (source): ${tracker.python} -m vibecut_tracker.main`);
    }
    console.log(`[Tracking] Video: ${videoPath} (${(videoStat.size / 1024 / 1024).toFixed(1)}MB), Time: ${startTime}-${endTime}, Mode: ${mode}`);

    try {
        const child = spawn(spawnCmd, spawnArgs, {
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env },
            cwd: tracker.type === 'python' ? tracker.pythonDir : undefined,
        });
        activeChildren.add(child);

        // Manual timeout since spawn doesn't support timeout option
        const killTimer = setTimeout(() => {
            console.error('[Tracking] Python tracker timed out after 5 minutes, killing...');
            child.kill('SIGKILL');
        }, 300000);

        child.stdin.write(request);
        child.stdin.end();

        let stdout = '';
        let stderr = '';
        child.stdout.on('data', d => stdout += d);
        child.stderr.on('data', d => {
            const chunk = d.toString();
            stderr += chunk;
            // Log progress updates and errors from Python
            for (const line of chunk.split('\n').filter(l => l.trim())) {
                try {
                    const progress = JSON.parse(line);
                    if (progress.progress !== undefined) {
                        console.log(`[Tracking] Progress: ${Math.round(progress.progress * 100)}% - ${progress.label || ''}`);
                    }
                } catch {
                    // Non-JSON stderr = Python error/traceback
                    console.log(`[Tracking] Python: ${line}`);
                }
            }
        });

        child.on('close', (code) => {
            activeChildren.delete(child);
            clearTimeout(killTimer);
            if (code !== 0) {
                console.error(`[Tracking] Python tracker exited with code ${code}`);
                console.error(`[Tracking] stderr: ${stderr.substring(0, 500)}`);
                return res.status(500).json({ success: false, error: `Tracker exited with code ${code}`, stderr: stderr.substring(0, 500), fallback: true });
            }

            // Try to parse JSON result from stdout first.
            // PyInstaller on Windows can sometimes redirect stdout to stderr,
            // so if stdout is empty/invalid, also check stderr for the result.
            let resultJson = stdout.trim();

            // If stdout is empty or not valid JSON, check stderr for backup result marker
            if (!resultJson || !resultJson.startsWith('{')) {
                const marker = stderr.match(/__RESULT__(.+?)__END_RESULT__/);
                if (marker) {
                    console.log('[Tracking] stdout empty, recovered result from stderr backup marker');
                    resultJson = marker[1];
                } else {
                    // Last resort: try to find a JSON object in stderr
                    // (PyInstaller may route print() to stderr on Windows)
                    const lines = stderr.split('\n').filter(l => l.trim());
                    for (let i = lines.length - 1; i >= 0; i--) {
                        const line = lines[i].trim();
                        if (line.startsWith('{') && line.endsWith('}')) {
                            try {
                                JSON.parse(line);
                                console.log('[Tracking] stdout empty, recovered JSON result from stderr');
                                resultJson = line;
                                break;
                            } catch {}
                        }
                    }
                }
            }

            try {
                const result = JSON.parse(resultJson);
                if (result.success === false) {
                    console.error(`[Tracking] Tracker returned error: ${result.error}`);
                } else {
                    console.log(`[Tracking] Result: ${result.positions?.length || 0} positions, method=${result.method}`);
                }
                if (stderr.trim()) console.log(`[Tracking] stderr: ${stderr.substring(0, 1000)}`);
                res.json(result);
            } catch (e) {
                console.error('[Tracking] Invalid tracker output. stdout:', stdout.substring(0, 200));
                console.error('[Tracking] stderr:', stderr.substring(0, 500));
                res.status(500).json({ success: false, error: 'Invalid tracker output', fallback: true });
            }
        });

        child.on('error', (err) => {
            activeChildren.delete(child);
            clearTimeout(killTimer);
            console.error('[Tracking] Failed to spawn tracker:', err.message);
            res.status(500).json({ success: false, error: err.message, fallback: true });
        });
    } catch (err) {
        console.error('[Tracking] Error:', err.message);
        res.status(500).json({ success: false, error: err.message, fallback: true });
    }
});

// ==================== AssemblyAI Transcription & Local Cache ====================

function normalizeLocalVideoId(videoId) {
    const raw = String(videoId || '').trim();
    if (!raw) return null;
    const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
    return safe || null;
}

function createLocalVideoId() {
    return `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const localVideoImportUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            const dir = path.join(os.tmpdir(), 'vibecut-local-video-import');
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            cb(null, dir);
        },
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname) || '.mp4';
            cb(null, `local_video_${Date.now()}${ext}`);
        },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2GB max
});

// Persist a user-provided local video into the same cache used for YouTube videos.
// AssemblyAI can then transcribe by videoId without re-uploading the file.
app.post('/api/local-video/import', (req, res) => {
    localVideoImportUpload.single('file')(req, res, (uploadErr) => {
        const uploadedFilePath = req.file ? req.file.path : null;
        try {
            if (uploadErr) {
                const isTooLarge = uploadErr.code === 'LIMIT_FILE_SIZE';
                const message = isTooLarge
                    ? 'Local video is larger than the 2GB import limit.'
                    : uploadErr.message || 'Could not receive local video upload.';
                return res.status(isTooLarge ? 413 : 400).json({ success: false, error: message, code: uploadErr.code });
            }

            if (!uploadedFilePath) {
                return res.status(400).json({ success: false, error: 'No video file uploaded.' });
            }

            const videoId = normalizeLocalVideoId(req.body?.videoId) || createLocalVideoId();
            const savedPath = localStore.saveVideo(videoId, uploadedFilePath);
            const stat = fs.statSync(savedPath);
            res.json({
                success: true,
                videoId,
                url: `/api/local-video?videoId=${encodeURIComponent(videoId)}`,
                originalName: req.file.originalname,
                size: stat.size,
            });
        } catch (err) {
            console.error('[LocalVideoImport] Error:', err.message);
            res.status(500).json({ success: false, error: err.message || 'Could not import local video.' });
        } finally {
            if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
                fs.unlink(uploadedFilePath, () => {});
            }
        }
    });
});

// Check local cache for a video
app.get('/api/local-cache', (req, res) => {
    const { videoId } = req.query;
    if (!videoId) return res.status(400).json({ error: 'Missing videoId' });
    const cache = localStore.hasLocalCache(videoId);
    res.json(cache);
});

// Stream locally cached video with byte-range support (required for browser video playback/seeking)
app.get('/api/local-video', (req, res) => {
    const { videoId } = req.query;
    if (!videoId) return res.status(400).json({ error: 'Missing videoId' });

    const videoPath = localStore.getLocalVideoPath(videoId);
    if (!videoPath) return res.status(404).json({ error: 'Video not cached locally' });

    const stat = fs.statSync(videoPath);
    const fileSize = stat.size;
    const range = req.headers.range;

    res.header('Content-Type', 'video/mp4');
    res.header('Accept-Ranges', 'bytes');

    if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunkSize = end - start + 1;
        res.status(206);
        res.header('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.header('Content-Length', chunkSize);
        fs.createReadStream(videoPath, { start, end }).pipe(res);
    } else {
        res.header('Content-Length', fileSize);
        fs.createReadStream(videoPath).pipe(res);
    }
});

// Get locally cached transcript
app.get('/api/local-transcript', (req, res) => {
    const { videoId } = req.query;
    if (!videoId) return res.status(400).json({ error: 'Missing videoId' });

    const transcript = localStore.loadTranscript(videoId);
    if (!transcript) return res.status(404).json({ error: 'Transcript not cached locally' });
    res.json(transcript);
});

// Transcribe using AssemblyAI (SSE for progress)
// For YouTube videos (with videoId): uses locally cached video
// For uploaded files: accepts multipart upload
const ASSEMBLYAI_STT_MODEL = 'universal-3-pro';
const ASSEMBLYAI_STT_RATE_USD_PER_HOUR = 0.21;
const ASSEMBLYAI_BILLING_URL = 'https://www.assemblyai.com/dashboard/account/billing';

function estimateAssemblyAICost(result) {
    const lastWordEndSec = Array.isArray(result?.words) && result.words.length
        ? Math.max(...result.words.map(w => Number(w.end || 0))) / 1000
        : 0;
    const durationSec = Number(result?.audio_duration || 0) || lastWordEndSec;
    const estimatedCost = durationSec > 0 ? (durationSec / 3600) * ASSEMBLYAI_STT_RATE_USD_PER_HOUR : 0;
    return {
        provider: 'AssemblyAI',
        model: ASSEMBLYAI_STT_MODEL,
        durationSec,
        rateUsdPerHour: ASSEMBLYAI_STT_RATE_USD_PER_HOUR,
        estimatedCost,
        billingUrl: ASSEMBLYAI_BILLING_URL,
        note: 'AssemblyAI exposes live balance/spend in its dashboard; VibeCut logs estimated spend from completed transcription duration.',
    };
}

const transcribeUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            const dir = path.join(os.tmpdir(), 'vibecut-transcribe');
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            cb(null, dir);
        },
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname) || '.mp4';
            cb(null, `transcribe_${Date.now()}${ext}`);
        },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2GB max
});

app.post('/api/transcribe', transcribeUpload.single('file'), async (req, res) => {
    // Read key fresh from process.env in case it was set via Settings after server startup
    const apiKey = process.env.ASSEMBLYAI_API_KEY || ASSEMBLYAI_API_KEY;
    if (!apiKey) {
        return res.status(400).json({ error: 'ASSEMBLYAI_API_KEY not configured. Add it in Settings.' });
    }

    const { videoId, youtubeUrl } = req.body || {};
    let videoPath = null;
    let tempAudioPath = null;
    let tempDownloadPath = null;
    let uploadedFilePath = req.file ? req.file.path : null;
    let resolvedVideoId = videoId;

    // Set up SSE
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
    });

    const sendEvent = (data) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
        // Resolve video file path
        if (videoId) {
            videoPath = localStore.getLocalVideoPath(videoId);
            if (!videoPath) {
                sendEvent({ status: 'error', detail: 'Video not found in local cache. Re-import from YouTube first.' });
                return res.end();
            }
        } else if (youtubeUrl) {
            // Auto-download YouTube video for transcription
            resolvedVideoId = extractVideoId(youtubeUrl);
            if (!resolvedVideoId) {
                sendEvent({ status: 'error', detail: 'Invalid YouTube URL.' });
                return res.end();
            }

            // Check local cache first
            videoPath = localStore.getLocalVideoPath(resolvedVideoId);
            if (!videoPath) {
                sendEvent({ status: 'downloading', detail: 'Downloading video from YouTube...' });
                const ytUrl = `https://www.youtube.com/watch?v=${resolvedVideoId}`;
                tempDownloadPath = path.join(os.tmpdir(), `${resolvedVideoId}_${Date.now()}.mp4`);

                const downloadCmdBuilder = (useCookies) => `"${YT_DLP}" -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" --merge-output-format mp4 -o "${tempDownloadPath}"${useCookies ? getCookieArg() : ''} "${ytUrl}"`;

                await runYtDlpWithFallback(downloadCmdBuilder, {
                    encoding: 'utf8',
                    maxBuffer: 50 * 1024 * 1024,
                    timeout: 300000,
                    env: childEnv
                });

                if (!fs.existsSync(tempDownloadPath)) {
                    sendEvent({ status: 'error', detail: 'Failed to download video from YouTube.' });
                    return res.end();
                }

                // Save to local cache
                try {
                    localStore.saveVideo(resolvedVideoId, tempDownloadPath);
                    videoPath = localStore.getLocalVideoPath(resolvedVideoId);
                } catch (e) {
                    console.warn('[Transcribe] Failed to cache downloaded video:', e.message);
                    videoPath = tempDownloadPath;
                }
            }
        } else if (uploadedFilePath) {
            videoPath = uploadedFilePath;
        } else {
            sendEvent({ status: 'error', detail: 'No videoId, youtubeUrl, or file provided.' });
            return res.end();
        }

        // Extract audio via ffmpeg (smaller upload to AssemblyAI)
        let fileToUpload = videoPath;
        try {
            const FFMPEG = getFfmpegPath();
            tempAudioPath = path.join(os.tmpdir(), `assemblyai_audio_${Date.now()}.wav`);
            sendEvent({ status: 'extracting_audio' });

            await execAsync(
                `"${FFMPEG}" -i "${videoPath}" -vn -ac 1 -ar 16000 -f wav "${tempAudioPath}" -y`,
                { timeout: 120000, env: childEnv }
            );

            if (fs.existsSync(tempAudioPath) && fs.statSync(tempAudioPath).size > 0) {
                fileToUpload = tempAudioPath;
                console.log(`[Transcribe] Extracted audio: ${(fs.statSync(tempAudioPath).size / 1024 / 1024).toFixed(1)}MB`);
            } else {
                console.warn('[Transcribe] Audio extraction produced empty file, uploading original video');
                tempAudioPath = null;
            }
        } catch (ffmpegErr) {
            console.warn('[Transcribe] ffmpeg audio extraction failed, uploading original file:', ffmpegErr.message);
            tempAudioPath = null;
            // Fall through — upload original video file instead
        }

        // Run AssemblyAI transcription with progress updates
        const result = await transcribeFile(fileToUpload, apiKey, (progress) => {
            sendEvent(progress);
        });

        // Convert to app format
        const events = assemblyAIToAnalysisEvents(result);

        // Save transcript locally if this is a YouTube video
        const saveId = resolvedVideoId || videoId;
        if (saveId) {
            try {
                localStore.saveTranscript(saveId, {
                    source: 'assemblyai',
                    transcriptId: result.id,
                    text: result.text,
                    words: result.words,
                    events: events,
                    language: result.language_code,
                    createdAt: new Date().toISOString(),
                });
            } catch (saveErr) {
                console.warn('[Transcribe] Failed to cache transcript:', saveErr.message);
            }
        }

        sendEvent({
            status: 'completed',
            events: events,
            wordCount: result.words?.length || 0,
            language: result.language_code,
            text: result.text,
            cost: estimateAssemblyAICost(result),
        });
    } catch (err) {
        console.error('[Transcribe] Error:', err.message);
        const classified = ytDlpErrorResponse(err, {
            fallbackMessage: 'Transcription could not download this YouTube video. Try again with fresh YouTube cookies or import a local file.'
        });
        sendEvent({ status: 'error', detail: classified.error, code: classified.code, title: classified.title });
    } finally {
        // Clean up temp files
        if (tempAudioPath && fs.existsSync(tempAudioPath)) {
            fs.unlink(tempAudioPath, () => {});
        }
        if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
            fs.unlink(uploadedFilePath, () => {});
        }
        if (tempDownloadPath && fs.existsSync(tempDownloadPath)) {
            fs.unlink(tempDownloadPath, () => {});
        }
        res.end();
    }
});

// ==================== Trends Endpoints ====================

const googleTrends = require('google-trends-api');
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;

// Simple in-memory cache: { key: { data, timestamp } }
const trendsCache = {};
const TRENDS_CACHE_TTL = 60 * 60 * 1000; // 1 hour

function getCached(key) {
    const entry = trendsCache[key];
    if (entry && Date.now() - entry.timestamp < TRENDS_CACHE_TTL) return entry.data;
    return null;
}
function setCache(key, data) {
    trendsCache[key] = { data, timestamp: Date.now() };
}

// YouTube Trending Videos
app.get('/api/trends/youtube', async (req, res) => {
    const { region = 'US', category = '0' } = req.query;
    const cacheKey = `yt_${region}_${category}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    if (!YOUTUBE_API_KEY) {
        return res.status(400).json({
            error: 'YOUTUBE_API_KEY not configured',
            setup: 'Get a free API key at https://console.cloud.google.com/apis/credentials and add YOUTUBE_API_KEY to your .env.local'
        });
    }

    try {
        const params = new URLSearchParams({
            part: 'snippet,statistics',
            chart: 'mostPopular',
            regionCode: region,
            maxResults: '25',
            key: YOUTUBE_API_KEY,
        });
        if (category !== '0') params.set('videoCategoryId', category);

        const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params}`);
        if (!response.ok) {
            const err = await response.text();
            throw new Error(`YouTube API ${response.status}: ${err}`);
        }

        const data = await response.json();
        const now = Date.now();
        const items = (data.items || []).map((v, i) => ({
            id: `yt_${v.id}`,
            title: v.snippet.title,
            source: 'youtube',
            category: v.snippet.categoryId || 'General',
            rank: i + 1,
            previousRank: null,
            velocity: 'rising',
            viewCount: parseInt(v.statistics?.viewCount || '0', 10),
            engagement: parseInt(v.statistics?.likeCount || '0', 10),
            growthPercent: null,
            keywords: (v.snippet.tags || []).slice(0, 5),
            thumbnailUrl: v.snippet.thumbnails?.medium?.url || v.snippet.thumbnails?.default?.url,
            url: `https://www.youtube.com/watch?v=${v.id}`,
            fetchedAt: now,
        }));

        setCache(cacheKey, items);
        res.json(items);
    } catch (error) {
        console.error('YouTube trends error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// Google Trends (Daily trending searches)
app.get('/api/trends/google', async (req, res) => {
    const { geo = 'US' } = req.query;
    const cacheKey = `gt_${geo}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    try {
        const result = await googleTrends.dailyTrends({ geo });
        const parsed = JSON.parse(result);
        const days = parsed.default?.trendingSearchesDays || [];
        const now = Date.now();
        const items = [];

        for (const day of days.slice(0, 2)) { // last 2 days
            for (const trend of day.trendingSearches || []) {
                const traffic = trend.formattedTraffic || '0';
                const viewCount = parseInt(traffic.replace(/[^0-9]/g, ''), 10) * (traffic.includes('M') ? 1000000 : traffic.includes('K') ? 1000 : 1);
                items.push({
                    id: `gt_${trend.title?.query?.replace(/\s+/g, '_') || items.length}`,
                    title: trend.title?.query || 'Unknown',
                    source: 'google',
                    category: 'Trending Search',
                    rank: items.length + 1,
                    previousRank: null,
                    velocity: viewCount > 500000 ? 'exploding' : viewCount > 100000 ? 'rising' : 'stable',
                    viewCount,
                    engagement: null,
                    growthPercent: null,
                    keywords: (trend.relatedQueries || []).map(q => q.query).slice(0, 5),
                    thumbnailUrl: trend.image?.imageUrl || null,
                    url: trend.title?.exploreLink ? `https://trends.google.com${trend.title.exploreLink}` : null,
                    fetchedAt: now,
                });
            }
        }

        setCache(cacheKey, items.slice(0, 25));
        res.json(items.slice(0, 25));
    } catch (error) {
        console.error('Google Trends error:', error.message);
        // Google Trends scraping is unreliable - return empty gracefully
        res.json([]);
    }
});

// Reddit Trending Posts
app.get('/api/trends/reddit', async (req, res) => {
    const { timeRange = 'today' } = req.query;
    const redditTime = timeRange === 'today' ? 'day' : timeRange === 'week' ? 'week' : 'month';
    const cacheKey = `reddit_${redditTime}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    try {
        const subreddits = ['videos', 'viral', 'trending'];
        const now = Date.now();
        const items = [];

        for (const sub of subreddits) {
            try {
                const response = await fetch(
                    `https://www.reddit.com/r/${sub}/top.json?t=${redditTime}&limit=10`,
                    { headers: { 'User-Agent': 'VibeCutPro/1.0' } }
                );
                if (!response.ok) continue;

                const data = await response.json();
                for (const post of (data.data?.children || [])) {
                    const d = post.data;
                    if (!d) continue;
                    items.push({
                        id: `reddit_${d.id}`,
                        title: d.title,
                        source: 'reddit',
                        category: `r/${sub}`,
                        rank: items.length + 1,
                        previousRank: null,
                        velocity: d.score > 10000 ? 'exploding' : d.score > 1000 ? 'rising' : 'stable',
                        viewCount: d.score || 0,
                        engagement: d.num_comments || 0,
                        growthPercent: null,
                        keywords: [],
                        thumbnailUrl: d.thumbnail && d.thumbnail.startsWith('http') ? d.thumbnail : null,
                        url: `https://reddit.com${d.permalink}`,
                        fetchedAt: now,
                    });
                }
            } catch (subErr) {
                console.warn(`Reddit r/${sub} failed:`, subErr.message);
            }
        }

        // Sort by score descending
        items.sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0));
        items.forEach((item, i) => { item.rank = i + 1; });

        const result = items.slice(0, 25);
        setCache(cacheKey, result);
        res.json(result);
    } catch (error) {
        console.error('Reddit trends error:', error.message);
        res.json([]);
    }
});

// Aggregated trends from all sources
app.get('/api/trends/all', async (req, res) => {
    const { region = 'US', category = '0', timeRange = 'today' } = req.query;

    try {
        const [youtube, google, reddit] = await Promise.allSettled([
            fetch(`http://localhost:${PORT}/api/trends/youtube?region=${region}&category=${category}`).then(r => r.json()),
            fetch(`http://localhost:${PORT}/api/trends/google?geo=${region}`).then(r => r.json()),
            fetch(`http://localhost:${PORT}/api/trends/reddit?timeRange=${timeRange}`).then(r => r.json()),
        ]);

        const items = [];
        if (youtube.status === 'fulfilled' && Array.isArray(youtube.value)) items.push(...youtube.value);
        if (google.status === 'fulfilled' && Array.isArray(google.value)) items.push(...google.value);
        if (reddit.status === 'fulfilled' && Array.isArray(reddit.value)) items.push(...reddit.value);

        // Re-rank combined results
        items.sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0));
        items.forEach((item, i) => { item.rank = i + 1; });

        res.json(items);
    } catch (error) {
        console.error('Aggregated trends error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// AI-powered Repost Ranker
app.post('/api/ai/analyze-trends', async (req, res) => {
    const { shorts, trends } = req.body;
    if (!shorts || !trends) {
        return res.status(400).json({ error: 'Missing shorts or trends data' });
    }

    const trendSummary = trends.map(t =>
        `- "${t.title}" (${t.category}, ${t.velocity}${t.growthPercent ? `, +${t.growthPercent}%` : ''}, keywords: ${(t.keywords || []).join(', ')})`
    ).join('\n');

    const shortsSummary = shorts.map(s =>
        `- ID: ${s.id} | Title: "${s.title}" | Hook: "${s.hook}" | Keywords: ${(s.keywords || []).join(', ')}`
    ).join('\n');

    const prompt = `You are a social media trend analyst and algorithm expert. Given these currently trending topics:

${trendSummary}

Score each of the following short-form video clips on how well they could perform if posted/reposted right now (0-100).
Consider: topic relevance, keyword overlap, emotional resonance with current trends, timing.

Shorts to analyze:
${shortsSummary}

Return a JSON array called "analyses" where each element has:
- "shortId": the ID of the short
- "trendScore": integer 0-100
- "matchedTrends": array of trend titles this short aligns with
- "reasoning": one sentence explaining the score
- "suggestedAngle": one sentence on how to reframe/re-title for better trend alignment (optional)

Example: { "analyses": [{ "shortId": "abc", "trendScore": 85, "matchedTrends": ["AI in Education"], "reasoning": "Strong alignment with trending AI content.", "suggestedAngle": "Reframe title to emphasize AI transformation angle." }] }`;

    try {
        const result = await callGemini(prompt);
        res.json(result);
    } catch (error) {
        console.error('Trend analysis error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== AI Stock Query Suggestions ====================

app.post('/api/ai/suggest-stock-queries', async (req, res) => {
    const { transcript } = req.body;
    if (!transcript) return res.status(400).json({ error: 'Missing transcript' });

    const truncated = transcript.substring(0, 2000);

    const prompt = `Given this video transcript, suggest 6-8 concise stock footage search queries that would work well as B-roll or supplementary visuals. Return ONLY a valid JSON array of strings, nothing else.
Focus on concrete visual concepts, not abstract ideas. Mix wide shots with close-ups.
Example: ["sunset ocean waves", "person walking city street", "close up hands typing", "aerial view mountains", "coffee shop interior", "smartphone screen scrolling"]

Transcript: ${truncated}`;

    try {
        const result = await callGemini(prompt, 'gemini-2.5-flash');
        if (!result) {
            return res.status(500).json({ error: 'AI returned no result' });
        }

        // Extract JSON array from response
        const text = typeof result === 'string' ? result :
            result.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(result);
        const match = text.match(/\[[\s\S]*?\]/);
        if (match) {
            const queries = JSON.parse(match[0]);
            return res.json({ queries });
        }
        res.status(500).json({ error: 'Could not parse AI response' });
    } catch (error) {
        console.error('Suggest stock queries error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== Pexels B-Roll Video Search ====================

app.get('/api/pexels/search', async (req, res) => {
    const { query, per_page = '5', orientation = 'portrait' } = req.query;
    if (!query) return res.status(400).json({ error: 'Missing query parameter' });

    if (!PEXELS_API_KEY) {
        return res.status(400).json({
            error: 'PEXELS_API_KEY not configured',
            setup: 'Get a free API key at https://www.pexels.com/api/ — sign up and copy your key into .env.local'
        });
    }

    // Cache (1h TTL, reuses existing trendsCache)
    const cacheKey = `pexels_${query}_${orientation}_${per_page}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    try {
        const params = new URLSearchParams({ query, per_page, orientation });
        const response = await fetch(`https://api.pexels.com/videos/search?${params}`, {
            headers: { Authorization: PEXELS_API_KEY }
        });

        if (response.status === 429) {
            return res.status(429).json({ error: 'Pexels rate limit exceeded. Try again later.' });
        }
        if (!response.ok) {
            const text = await response.text();
            return res.status(response.status).json({ error: `Pexels API error: ${text}` });
        }

        const data = await response.json();
        const videos = (data.videos || []).map(v => {
            // Pick the best HD file (prefer portrait-ish, HD quality)
            const files = v.video_files || [];
            const hdFile = files.find(f => f.quality === 'hd' && f.height >= 720)
                || files.find(f => f.quality === 'hd')
                || files.find(f => f.quality === 'sd')
                || files[0];
            return {
                id: v.id,
                url: v.url,
                thumbnailUrl: v.image || '',
                videoFileUrl: hdFile ? hdFile.link : '',
                duration: v.duration || 0,
                width: hdFile ? hdFile.width : 0,
                height: hdFile ? hdFile.height : 0,
            };
        }).filter(v => v.videoFileUrl);

        const result = { videos };
        setCache(cacheKey, result);
        res.json(result);
    } catch (error) {
        console.error('Pexels search error:', error);
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/pexels/photos', async (req, res) => {
    if (!PEXELS_API_KEY) {
        return res.status(400).json({ error: 'PEXELS_API_KEY not configured' });
    }

    const { query, per_page = 8, orientation = 'portrait' } = req.query;
    if (!query) return res.status(400).json({ error: 'Missing query parameter' });

    const cacheKey = `pexels_photos_${query}_${per_page}_${orientation}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    try {
        const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${per_page}&orientation=${orientation}`;
        const response = await fetch(url, { headers: { 'Authorization': PEXELS_API_KEY } });

        if (response.status === 429) return res.status(429).json({ error: 'Pexels rate limit reached.' });
        if (!response.ok) throw new Error(`Pexels photos API error: ${response.status}`);

        const data = await response.json();
        const photos = (data.photos || []).map(p => ({
            id: p.id,
            url: p.url,
            thumbnailUrl: p.src.medium,
            fullUrl: p.src.large2x || p.src.original,
            photographer: p.photographer,
            width: p.width,
            height: p.height,
        }));

        const result = { photos };
        setCache(cacheKey, result);
        res.json(result);
    } catch (error) {
        console.error('Pexels photos error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// Download proxy for Pexels video files (avoids CORS)
app.get('/api/pexels/download', async (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: 'Missing url parameter' });

    try {
        const response = await fetch(url);
        if (!response.ok) {
            return res.status(response.status).json({ error: `Download failed: ${response.status}` });
        }
        res.setHeader('Content-Type', response.headers.get('content-type') || 'video/mp4');
        const contentLength = response.headers.get('content-length');
        if (contentLength) res.setHeader('Content-Length', contentLength);
        // Stream the response body to client
        const reader = response.body.getReader();
        const pump = async () => {
            while (true) {
                const { done, value } = await reader.read();
                if (done) { res.end(); return; }
                res.write(Buffer.from(value));
            }
        };
        await pump();
    } catch (error) {
        console.error('Pexels download error:', error);
        if (!res.headersSent) res.status(500).json({ error: error.message });
    }
});

// ==================== API Key Management ====================

// Get current API key status (masked)
app.get('/api/keys', (req, res) => {
    const mask = (val) => val ? { masked: '******' + val.slice(-4), set: true } : { masked: '', set: false };
    res.json({
        GEMINI_API_KEY: mask(GEMINI_API_KEY),
        YOUTUBE_API_KEY: mask(YOUTUBE_API_KEY),
        KIMI_API_KEY: mask(KIMI_API_KEY),
        OPENAI_API_KEY: mask(OPENAI_API_KEY),
        MINIMAX_API_KEY: mask(MINIMAX_API_KEY),
        DEEPSEEK_API_KEY: mask(DEEPSEEK_API_KEY),
        ASSEMBLYAI_API_KEY: mask(ASSEMBLYAI_API_KEY),
        PEXELS_API_KEY: mask(PEXELS_API_KEY),
    });
});

// Update API keys (writes to .env.local)
app.post('/api/keys', (req, res) => {
    try {
        const { keys } = req.body;
        if (!keys || typeof keys !== 'object') {
            return res.status(400).json({ error: 'Missing keys object' });
        }

        const envPaths = [
            process.env.VIBECUT_ENV_PATH,
            path.join(__dirname, '..', '.env.local')
        ].filter(Boolean);

        const envPath = envPaths[0];
        const lines = Object.entries(keys)
            .filter(([, v]) => v && String(v).trim())
            .map(([k, v]) => `${k}=${String(v).trim()}`);

        fs.writeFileSync(envPath, lines.join('\n') + '\n', 'utf8');

        // Reload into process.env
        for (const [k, v] of Object.entries(keys)) {
            if (v && String(v).trim()) process.env[k] = String(v).trim();
        }

        console.log('API keys updated via /api/keys');
        res.json({ success: true });
    } catch (error) {
        console.error('Update keys error:', error);
        res.status(500).json({ error: 'Failed to update keys' });
    }
});

// ==================== SPA Fallback (Electron production) ====================
// ==================== File-Based Save/Load ====================

// --- Projects ---
app.get('/api/saves/projects', (req, res) => {
    try {
        res.json(saveStore.listProjectFiles());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/saves/projects/:name', express.json({ limit: '50mb' }), (req, res) => {
    try {
        const safeName = saveStore.saveProjectFile(req.params.name, req.body);
        res.json({ success: true, name: safeName });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/saves/projects/:name', (req, res) => {
    try {
        const data = saveStore.loadProjectFile(req.params.name);
        if (!data) return res.status(404).json({ error: 'Project not found' });
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/saves/projects/:name', (req, res) => {
    try {
        const deleted = saveStore.deleteProjectFile(req.params.name);
        res.json({ success: deleted });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- Shorts ---
app.get('/api/saves/shorts', (req, res) => {
    try {
        res.json(saveStore.listShortsFiles());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/saves/shorts/:videoId', express.json({ limit: '50mb' }), (req, res) => {
    try {
        const { videoTitle, shorts } = req.body;
        const safeName = saveStore.saveShortsFile(req.params.videoId, videoTitle || '', shorts || []);
        res.json({ success: true, name: safeName });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/saves/shorts/:videoId', (req, res) => {
    try {
        const data = saveStore.loadShortsFile(req.params.videoId);
        if (!data) return res.status(404).json({ error: 'Shorts not found' });
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- Export/Import All ---
app.get('/api/saves/export-all', (req, res) => {
    try {
        res.json(saveStore.exportAll());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/saves/import-all', express.json({ limit: '200mb' }), (req, res) => {
    try {
        const result = saveStore.importAll(req.body);
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- Bundle Export/Import (with media files) ---

// Step 1: Create bundle with project JSON (auto-copies YouTube-cached videos)
app.post('/api/saves/export-bundle', express.json({ limit: '100mb' }), (req, res) => {
    try {
        const { name, project } = req.body;
        if (!name || !project) return res.status(400).json({ error: 'name and project required' });
        const result = saveStore.createExportBundle(name, project);
        // Return which media items still need uploading (not YouTube-cached)
        const library = project.library || [];
        const needsUpload = library
            .filter(m => !result.manifest.mediaFiles[m.id]?.filename)
            .map(m => ({ id: m.id, name: m.name, isAudioOnly: m.isAudioOnly }));
        res.json({ ...result, needsUpload });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Step 2: Upload a media file to the bundle (for user-imported files not in YouTube cache)
const bundleMediaUpload = multer({
    storage: multer.diskStorage({
        destination: (req, _file, cb) => {
            const tmpDir = path.join(os.tmpdir(), 'vibecut-bundle-upload');
            if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
            cb(null, tmpDir);
        },
        filename: (_req, file, cb) => cb(null, `${Date.now()}_${file.originalname}`),
    }),
    limits: { fileSize: 5 * 1024 * 1024 * 1024 }, // 5GB max
});

app.post('/api/saves/export-bundle/:bundleId/media', bundleMediaUpload.single('file'), (req, res) => {
    try {
        const { bundleId } = req.params;
        const { mediaId, originalName, isAudioOnly } = req.body;
        if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
        const filename = saveStore.addMediaToBundle(bundleId, mediaId, req.file.path, originalName || req.file.originalname, isAudioOnly === 'true');
        // Clean up temp file
        try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
        res.json({ success: true, filename });
    } catch (err) {
        if (req.file?.path) try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
        res.status(500).json({ error: err.message });
    }
});

// Step 3: Read a bundle folder for import
app.post('/api/saves/import-bundle', express.json({ limit: '1mb' }), (req, res) => {
    try {
        const { bundlePath } = req.body;
        if (!bundlePath) return res.status(400).json({ error: 'bundlePath required' });
        const result = saveStore.readImportBundle(bundlePath);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Step 4: Serve a media file from a bundle folder
app.get('/api/saves/import-bundle/media/:filename', (req, res) => {
    try {
        const bundlePath = req.query.bundle;
        if (!bundlePath) return res.status(400).json({ error: 'bundle query param required' });
        const filePath = saveStore.getBundleMediaPath(bundlePath, req.params.filename);
        if (!filePath) return res.status(404).json({ error: 'Media file not found' });
        res.sendFile(filePath);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Step 5: Download an existing bundle as a .zip file
app.get('/api/saves/export-bundle/:bundleId/zip', (req, res) => {
    try {
        const { bundleId } = req.params;
        saveStore.streamBundleZip(bundleId, res);
    } catch (err) {
        if (!res.headersSent) res.status(500).json({ error: err.message });
    }
});

// Import a bundle from a remote URL (Google Drive, Dropbox, or direct .zip link)
app.post('/api/saves/import-bundle-url', express.json({ limit: '1mb' }), async (req, res) => {
    try {
        const { url } = req.body;
        if (!url || typeof url !== 'string') return res.status(400).json({ error: 'url required' });
        const result = await saveStore.downloadAndExtractBundleFromUrl(url);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// This must be the LAST route — catch-all for client-side routing
if (isElectron && fs.existsSync(distPath)) {
    app.get('*', (req, res) => {
        // Don't interfere with API routes
        if (req.path.startsWith('/api')) {
            return res.status(404).json({ error: 'Not found' });
        }
        res.sendFile(path.join(distPath, 'index.html'));
    });
}

// ==================== Server Startup & Process Management ====================

let server = null;

async function killProcessOnPort(port) {
    try {
        if (process.platform === 'win32') {
            const { stdout } = await execAsync(
                `netstat -ano | findstr :${port} | findstr LISTENING`
            );
            for (const line of stdout.trim().split('\n')) {
                const pid = line.trim().split(/\s+/).pop();
                if (pid && pid !== '0' && pid !== String(process.pid)) {
                    console.log(`[Server] Killing stale process on port ${port}: PID ${pid}`);
                    await execAsync(`taskkill /F /PID ${pid}`).catch(() => {});
                }
            }
        } else {
            await execAsync(`lsof -ti:${port} | xargs kill -9`).catch(() => {});
        }
    } catch {
        // No process found on port — that's fine
    }
}

function startServer(port, retryCount = 0) {
    server = app.listen(port, () => {
        console.log(`Server running at http://localhost:${port}`);
        if (isElectron) console.log('[Server] Running in Electron mode');

        // Log Python tracker availability at startup
        const trackerInfo = getTrackerInfo();
        if (trackerInfo && trackerInfo.type === 'binary') {
            console.log(`[Tracking] Python tracker AVAILABLE (binary): ${trackerInfo.path}`);
        } else if (trackerInfo && trackerInfo.type === 'python') {
            console.log(`[Tracking] Python tracker AVAILABLE (source): ${trackerInfo.python} in ${trackerInfo.pythonDir}`);
        } else {
            console.log('[Tracking] WARNING: Python tracker NOT FOUND — will fall back to browser tracking');
            console.log('[Tracking] Install: cd python && pip install -r requirements.txt');
        }
    });

    server.on('error', async (err) => {
        if (err.code === 'EADDRINUSE' && retryCount === 0) {
            console.warn(`[Server] Port ${port} in use, killing stale process...`);
            await killProcessOnPort(port);
            setTimeout(() => startServer(port, 1), 1000);
        } else {
            console.error(`[Server] Failed to start on port ${port}:`, err.message);
            process.exit(1);
        }
    });
}

startServer(PORT);

// Graceful shutdown — clean up child processes and temp files
function gracefulShutdown(signal) {
    console.log(`[Server] ${signal} received, shutting down...`);

    // Kill all active child processes (Python tracker etc.)
    for (const child of activeChildren) {
        try {
            if (process.platform === 'win32' && child.pid) {
                spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
            } else {
                child.kill('SIGTERM');
            }
        } catch (e) {
            console.error('[Server] Failed to kill child:', e.message);
        }
    }
    activeChildren.clear();

    // Clean up tracking temp files
    for (const [id, info] of trackingFiles) {
        try { fs.unlinkSync(info.path); } catch {}
    }
    trackingFiles.clear();

    // Close the HTTP server
    if (server) {
        server.close(() => {
            console.log('[Server] HTTP server closed');
            process.exit(0);
        });
    }

    // Force exit after 5 seconds if graceful close hangs
    setTimeout(() => {
        console.error('[Server] Forced exit after timeout');
        process.exit(1);
    }, 5000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('exit', () => {
    // Last-ditch cleanup for unexpected exits
    for (const child of activeChildren) {
        try { child.kill(); } catch {}
    }
});

// Expose for Electron in-process usage
process.__vibecut_shutdown = gracefulShutdown;
