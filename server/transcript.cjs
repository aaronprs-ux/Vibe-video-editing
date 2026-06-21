const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const os = require('os');
const { getYtDlpPath, getEnvWithBinPath } = require('./binpath.cjs');
const { ensureCookieFileForYtDlp, getCookieArg, getBrowserCookieArgs } = require('./cookieUtils.cjs');
const { createYtDlpUserError, classifyYtDlpError } = require('./ytDlpErrors.cjs');

// Resolve yt-dlp path once at startup
const YT_DLP = getYtDlpPath();
const childEnv = getEnvWithBinPath();
const YT_DLP_TRANSCRIPT_ARGS = '--js-runtimes node --ignore-errors';

class TranscriptError extends Error {
    constructor(message, code, title) {
        super(message);
        this.code = code;
        this.title = title;
    }
}

/**
 * Extracts the video ID from a YouTube URL
 */
function extractVideoId(url) {
    const regex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/;
    const match = url.match(regex);
    return match ? match[1] : null;
}

function withExtraArgs(cmd, args) {
    return cmd.replace(/(https:\/\/www\.youtube\.com\/watch\?v=[^\s"]+)/, `${args} $1`);
}

function isBotError(text) {
    const code = classifyYtDlpError(text).code;
    return code.startsWith('YT_DLP_BOT_PROTECTION') ||
        ['YT_DLP_PRIVATE_VIDEO', 'YT_DLP_AGE_RESTRICTED', 'YT_DLP_VIDEO_UNAVAILABLE'].includes(code);
}

function isMissingBrowserCookieStore(text) {
    return classifyYtDlpError(text).code === 'YT_DLP_BROWSER_COOKIES_UNAVAILABLE';
}

// Helper to run yt-dlp commands synchronously with cookie fallback strategy
function runYtDlpSyncWithFallback(cmdBuilder, execOptions) {
    const cmdNoCookies = cmdBuilder(false);
    try {
        console.log('[Transcript] Running yt-dlp (no cookies):', cmdNoCookies);
        return execSync(cmdNoCookies, execOptions);
    } catch (error) {
        const stderr = (error.stderr || error.message || '').toString().toLowerCase();
        
        if (isBotError(stderr)) {
            console.log('[Transcript] Bot protection detected. Retrying with cookies if available...');
            
            const cookieFile = ensureCookieFileForYtDlp();
            if (cookieFile) {
                const cmdWithCookies = cmdBuilder(true);
                try {
                    console.log('[Transcript] Running yt-dlp (with uploaded cookie file):', cmdWithCookies);
                    return execSync(cmdWithCookies, execOptions);
                } catch (cookieError) {
                    const cookieStderr = (cookieError.stderr || cookieError.message || '').toString().toLowerCase();
                    if (!isBotError(cookieStderr) && !cookieStderr.includes('requested format is not available')) {
                        throw createYtDlpUserError(cookieError, { cookieFileFound: true });
                    }
                    console.log('[Transcript] Uploaded cookie file did not resolve bot protection. Trying browser cookies...');
                }
            }

            for (const { browser, arg } of getBrowserCookieArgs()) {
                try {
                    const browserCmd = withExtraArgs(cmdBuilder(false), arg.trim());
                    console.log(`[Transcript] Running yt-dlp (browser cookies: ${browser}):`, browserCmd);
                    return execSync(browserCmd, execOptions);
                } catch (browserError) {
                    const browserStderr = (browserError.stderr || browserError.message || '').toString().toLowerCase();
                    if (isMissingBrowserCookieStore(browserStderr)) {
                        console.log(`[Transcript] Browser cookie source unavailable (${browser}), trying next...`);
                        continue;
                    }
                    if (isBotError(browserStderr) || browserStderr.includes('requested format is not available')) {
                        console.log(`[Transcript] Browser cookies did not resolve bot protection (${browser}), trying next...`);
                        continue;
                    }
                    throw createYtDlpUserError(browserError, { cookieFileFound: !!cookieFile });
                }
            }

            throw createYtDlpUserError(stderr, { cookieFileFound: !!cookieFile });
        }
        throw createYtDlpUserError(error, {
            fallbackMessage: 'YouTube captions could not be downloaded. Try again with fresh YouTube cookies or use AssemblyAI transcription.'
        });
    }
}

// ─── HTML entity decoder ───────────────────────────────────────────────────
function decodeHtml(str) {
    return str
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\n/g, ' ')
        .trim();
}

// ─── VTT timestamp parser ──────────────────────────────────────────────────
function parseVttTimestamp(timestamp) {
    const timeOnly = timestamp.trim().split(/\s+/)[0];
    const parts = timeOnly.split(':');
    let ms = 0;
    if (parts.length === 3) {
        ms += parseInt(parts[0]) * 3600000;
        ms += parseInt(parts[1]) * 60000;
        ms += parseFloat(parts[2]) * 1000;
    } else if (parts.length === 2) {
        ms += parseInt(parts[0]) * 60000;
        ms += parseFloat(parts[1]) * 1000;
    }
    return Math.round(ms);
}

// ─── VTT file parser (yt-dlp fallback) ────────────────────────────────────
function parseVttTranscript(vttContent) {
    const lines = vttContent.split(/\r?\n/);
    const wordSegments = [];

    const timeRegex = /^(\d{2}:)?\d{2}:\d{2}\.\d{3} --> (\d{2}:)?\d{2}:\d{2}\.\d{3}/;
    const parseTime = (t) => parseVttTimestamp(t);

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line === 'WEBVTT' || line.startsWith('Kind:') || line.startsWith('Language:')) continue;

        if (timeRegex.test(line)) {
            const times = line.split(' --> ');
            const startTime = parseTime(times[0]);

            let endTimeStr = times[1];
            if (endTimeStr.includes(' ')) endTimeStr = endTimeStr.split(' ')[0];
            const endTime = parseTime(endTimeStr);

            let textLines = [];
            let lineIdx = i + 1;
            while (lines[lineIdx] && lines[lineIdx].trim() !== '') {
                textLines.push(lines[lineIdx].trim());
                lineIdx++;
            }
            i = lineIdx - 1;

            const fullText = textLines.join(' ');
            const timestampRegex = /<((?:\d{2}:)?\d{2}:\d{2}\.\d{3})>/g;

            if (!timestampRegex.test(fullText)) {
                const cleanText = fullText.replace(/<[^>]+>/g, '').trim();
                if (cleanText) {
                    wordSegments.push({
                        start: startTime / 1000,
                        duration: Math.max(0, endTime - startTime) / 1000,
                        text: cleanText,
                        isKaraoke: false
                    });
                }
                continue;
            }

            const linesWithTags = textLines.filter(l => timestampRegex.test(l));

            if (linesWithTags.length > 0) {
                const activeText = linesWithTags.join(' ');
                timestampRegex.lastIndex = 0;
                let cursor = 0;
                let currentStart = startTime;
                let match;

                while ((match = timestampRegex.exec(activeText)) !== null) {
                    const tagTime = parseTime(match[1]);
                    const textPart = activeText.substring(cursor, match.index);
                    const wordText = textPart.replace(/<[^>]+>/g, '').trim();

                    if (wordText) {
                        wordSegments.push({
                            start: currentStart / 1000,
                            duration: Math.max(0.1, (tagTime - currentStart) / 1000),
                            text: wordText,
                            wordTimings: [{
                                text: wordText,
                                start: currentStart / 1000,
                                end: tagTime / 1000,
                                confidence: 1
                            }],
                            isKaraoke: true
                        });
                    }

                    currentStart = tagTime;
                    cursor = match.index + match[0].length;
                }

                const remaining = activeText.substring(cursor).replace(/<[^>]+>/g, '').trim();
                if (remaining) {
                    wordSegments.push({
                        start: currentStart / 1000,
                        duration: Math.max(0.1, (endTime - currentStart) / 1000),
                        text: remaining,
                        wordTimings: [{
                            text: remaining,
                            start: currentStart / 1000,
                            end: endTime / 1000,
                            confidence: 1
                        }],
                        isKaraoke: true
                    });
                }
                continue;
            }
        }
    }

    // Prefer karaoke over block segments
    const karaokeSegments = wordSegments.filter(s => s.isKaraoke);
    const blockSegments = wordSegments.filter(s => !s.isKaraoke);
    const finalSegments = [...karaokeSegments];

    for (const block of blockSegments) {
        const blockStart = block.start;
        const blockEnd = block.start + block.duration;
        const hasOverlap = karaokeSegments.some(k => {
            const kStart = k.start;
            const kEnd = k.start + k.duration;
            return Math.max(blockStart, kStart) < Math.min(blockEnd, kEnd);
        });
        if (!hasOverlap) finalSegments.push(block);
    }

    const uniqueSegments = [];
    const seenTimes = new Set();
    finalSegments.sort((a, b) => a.start - b.start);

    for (const seg of finalSegments) {
        const density = seg.duration > 0 ? seg.text.length / seg.duration : 0;
        if (density > 40) continue;
        if (seg.duration < 0.1 && seg.text.length > 5) continue;

        const key = `${seg.start}-${seg.text}`;
        if (!seenTimes.has(key) && seg.text.length > 0) {
            seenTimes.add(key);
            uniqueSegments.push(seg);
        }
    }

    return uniqueSegments;
}

// ─── Get video title via oEmbed (no auth needed) ───────────────────────────
async function fetchVideoTitle(videoId) {
    try {
        const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
        if (res.ok) {
            const data = await res.json();
            return data.title || null;
        }
    } catch (e) { /* ignore */ }
    return null;
}

// ─── Strategy 1: youtube-transcript npm package ────────────────────────────
async function getTranscriptViaPackage(videoId) {
    const { YoutubeTranscript } = require('youtube-transcript');

    let items = null;
    try {
        // Try English first
        items = await YoutubeTranscript.fetchTranscript(videoId, { lang: 'en' });
    } catch (langErr) {
        console.log(`[Transcript] en-lang fetch failed (${langErr.message}), trying without lang filter`);
        // Fall back to any available language
        items = await YoutubeTranscript.fetchTranscript(videoId);
    }

    if (!items || items.length === 0) {
        throw new TranscriptError('No transcript items returned by youtube-transcript', 'NO_CAPTIONS');
    }

    const segments = items
        .map(item => ({
            start: Number(item.offset) > 1000 ? Number(item.offset) / 1000 : Number(item.offset),
            duration: Number(item.duration) > 1000 ? Number(item.duration) / 1000 : Number(item.duration),
            text: decodeHtml(item.text),
            isKaraoke: false
        }))
        .filter(s => s.text && s.text.length > 0);

    console.log(`[Transcript] youtube-transcript: ${segments.length} segments`);
    return segments;
}

// ─── Strategy 2: yt-dlp VTT download ──────────────────────────────────────
async function getTranscriptViaYtDlp(videoId) {
    const tempPrefix = path.join(os.tmpdir(), `transcript_${videoId}_${Date.now()}`);
    const dir = os.tmpdir();
    const prefixBase = path.basename(tempPrefix);

    const runSubtitleAttempt = (subLangs) => {
        const cmdBuilder = (useCookies) => `"${YT_DLP}" --write-subs --write-auto-subs --sub-langs "${subLangs}" --skip-download --no-warnings ${YT_DLP_TRANSCRIPT_ARGS}${useCookies ? getCookieArg() : ''} --output "${tempPrefix}" https://www.youtube.com/watch?v=${videoId}`;
        runYtDlpSyncWithFallback(cmdBuilder, { stdio: 'pipe', encoding: 'utf8', env: childEnv });
    };

    const parseCreatedVttFiles = () => {
        const files = fs.readdirSync(dir)
            .filter(f => f.startsWith(prefixBase) && f.endsWith('.vtt') && !f.includes('live_chat'))
            .sort((a, b) => {
                const rank = (name) => {
                    if (/\.(en|en-[A-Za-z]+|en\.[^.]*)\.vtt$/i.test(name)) return 0;
                    if (/\.a?en/i.test(name)) return 1;
                    return 2;
                };
                return rank(a) - rank(b) || a.localeCompare(b);
            });

        if (files.length === 0) return null;
        console.log('[Transcript] VTT candidates:', files);

        for (const file of files) {
            const vttPath = path.join(dir, file);
            const content = fs.readFileSync(vttPath, 'utf8');
            const segments = parseVttTranscript(content);
            console.log(`[Transcript] ${file}: parsed ${segments.length} segments`);
            if (segments.length > 0) {
                return { file, segments };
            }
            console.warn('[Transcript] Empty/unparseable VTT content (first 500 chars):', content.substring(0, 500));
        }
        return { file: files[0], segments: [] };
    };

    const cleanupCreatedVttFiles = () => {
        try {
            const files = fs.readdirSync(dir).filter(f => f.startsWith(prefixBase) && f.endsWith('.vtt'));
            for (const file of files) {
                try { fs.unlinkSync(path.join(dir, file)); } catch {}
            }
        } catch {}
    };

    try {
        const attempts = [
            { label: 'English caption variants', subLangs: 'en,en-US,en-GB,en-CA,en-AU,en-orig,a.en,a.en-US,a.en-GB' },
            { label: 'all caption languages', subLangs: 'all,-live_chat' },
        ];

        let lastAttemptError = null;
        for (const attempt of attempts) {
            try {
                console.log(`[Transcript] Running yt-dlp for ${attempt.label}...`);
                runSubtitleAttempt(attempt.subLangs);
                console.log(`[Transcript] yt-dlp finished for ${attempt.label}.`);
                const parsed = parseCreatedVttFiles();
                if (parsed?.segments?.length) {
                    console.log(`[Transcript] Using VTT: ${parsed.file}`);
                    return parsed.segments;
                }
                console.warn(`[Transcript] No usable VTT segments after ${attempt.label}.`);
            } catch (attemptErr) {
                lastAttemptError = attemptErr;
                console.warn(`[Transcript] yt-dlp ${attempt.label} failed: ${attemptErr.message}`);
            } finally {
                cleanupCreatedVttFiles();
            }
        }
        if (lastAttemptError) {
            throw lastAttemptError;
        }
    } catch (e) {
        const classified = e.code
            ? { message: e.message, code: e.code, title: e.title }
            : classifyYtDlpError(e, {
                fallbackMessage: 'YouTube captions could not be downloaded. Try again with fresh YouTube cookies or use AssemblyAI transcription.'
            });
        throw new TranscriptError(classified.message, classified.code || 'DOWNLOAD_ERROR', classified.title);
    }

    throw new TranscriptError('VibeCut could not find usable YouTube captions for this video. If YouTube shows a transcript in your browser, upload fresh YouTube cookies and try again.', 'YT_DLP_NO_CAPTIONS', 'No usable transcript');
}

// ─── Main exported function ────────────────────────────────────────────────
async function getTranscript(videoId) {
    // Fetch title in parallel (non-blocking, uses public oEmbed)
    const titlePromise = fetchVideoTitle(videoId);

    let segments = null;
    let method = '';

    // Try Strategy 1 first (youtube-transcript package — fast, no VTT parsing)
    try {
        segments = await getTranscriptViaYtDlp(videoId);
        method = segments.some(s => s.isKaraoke || (s.wordTimings && s.wordTimings.length > 0))
            ? 'yt-dlp-karaoke'
            : 'yt-dlp';
    } catch (err) {
        console.warn(`[Transcript] Strategy 1 failed: ${err.message} — trying yt-dlp`);
    }

    // Strategy 2 fallback (yt-dlp VTT download)
    if (!segments || segments.length === 0) {
        try {
            segments = await getTranscriptViaPackage(videoId);
            method = 'youtube-transcript';
        } catch (err) {
            console.error(`[Transcript] Strategy 2 failed: ${err.message}`);
            throw err; // Re-throw — both strategies failed
        }
    }

    const title = (await titlePromise) || 'YouTube Video';
    console.log(`[Transcript] Done — ${segments.length} segments via ${method}, title: "${title}"`);

    return {
        videoId,
        title,
        trackName: 'English',
        language: 'en',
        segments
    };
}

module.exports = {
    extractVideoId,
    getTranscript
};
