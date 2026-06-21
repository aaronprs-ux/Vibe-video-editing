const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const COOKIE_FILE = path.join(PROJECT_ROOT, 'www.youtube.com_cookies.txt');
const COOKIE_CANDIDATES = [
    COOKIE_FILE,
    path.join(PROJECT_ROOT, 'cookies.txt'),
    path.join(PROJECT_ROOT, 'youtube_cookies.txt'),
    path.join(PROJECT_ROOT, 'youtube-cookies.txt'),
    path.join(PROJECT_ROOT, 'www.youtube.com.txt'),
    path.join(PROJECT_ROOT, 'www.youtube.com_cookies.json'),
    path.join(PROJECT_ROOT, 'youtube_cookies.json'),
    path.join(PROJECT_ROOT, 'youtube-cookies.json'),
    path.join(PROJECT_ROOT, 'cookies.json'),
];
const BROWSER_COOKIE_SOURCES = ['firefox', 'brave', 'chrome', 'edge', 'chromium', 'opera'];
const IMPORTANT_YOUTUBE_COOKIE_NAMES = [
    'SID',
    'HSID',
    'SSID',
    'APISID',
    'SAPISID',
    '__Secure-1PSID',
    '__Secure-3PSID',
    'LOGIN_INFO',
];

function summarizeYouTubeAuthCookies(cookieNames, cookieCount = 0) {
    const names = new Set(cookieNames || []);
    const found = IMPORTANT_YOUTUBE_COOKIE_NAMES.filter(name => names.has(name));
    const strongSession = found.some(name => ['SID', '__Secure-1PSID', '__Secure-3PSID'].includes(name));
    const looksComplete = strongSession && cookieCount >= 20;
    const warning = looksComplete
        ? ''
        : 'This cookie export looks incomplete for signed-in YouTube access. If downloads are still blocked, export all youtube.com cookies while signed in, or sign into YouTube in Firefox and restart VibeCut.';
    return { found, strongSession, looksComplete, warning };
}

function normalizeCookieFileContent(content) {
    const raw = String(content || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!raw) throw new Error('Cookie file is empty.');

    const toNetscapeBool = (value) => value ? 'TRUE' : 'FALSE';
    const cookieExpiry = (cookie) => {
        const expiry = cookie.expirationDate ?? cookie.expiration ?? cookie.expires ?? cookie.expiry ?? 0;
        const numeric = Number(expiry);
        if (!Number.isFinite(numeric) || numeric <= 0) return '0';
        return String(Math.floor(numeric > 20_000_000_000 ? numeric / 1000 : numeric));
    };
    const normalizeDomain = (cookie) => String(cookie.domain || cookie.host || '').trim();
    const normalizePath = (cookie) => String(cookie.path || '/');
    const normalizeName = (cookie) => String(cookie.name || '');
    const normalizeValue = (cookie) => String(cookie.value ?? '');

    // Some cookie extensions export JSON instead of Netscape text. Convert the
    // common shapes so users do not have to guess which extension format we need.
    if (raw.startsWith('{') || raw.startsWith('[')) {
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch {
            throw new Error('Cookie JSON could not be parsed. Export cookies for youtube.com as cookies.txt or JSON.');
        }
        const cookies = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.cookies) ? parsed.cookies : []);
        if (cookies.length === 0) {
            throw new Error('Cookie JSON contains no cookies. Make sure you export youtube.com cookies while signed in.');
        }
        const lines = [
            '# Netscape HTTP Cookie File',
            '# Converted by VibeCut from extension JSON export',
        ];
        for (const cookie of cookies) {
            const domain = normalizeDomain(cookie);
            const name = normalizeName(cookie);
            if (!domain || !name) continue;
            const includeSubdomains = domain.startsWith('.') || cookie.hostOnly === false;
            lines.push([
                domain,
                toNetscapeBool(includeSubdomains),
                normalizePath(cookie),
                toNetscapeBool(!!cookie.secure),
                cookieExpiry(cookie),
                name,
                normalizeValue(cookie),
            ].join('\t'));
        }
        const convertedRows = lines.filter(line => line && !line.startsWith('#'));
        if (convertedRows.length === 0) {
            throw new Error('Cookie JSON did not contain usable cookie rows. Make sure the export includes domain, name, and value.');
        }
        return {
            content: `${lines.join('\n')}\n`,
            count: convertedRows.length,
            converted: true,
            auth: summarizeYouTubeAuthCookies(cookies.map(cookie => normalizeName(cookie)), convertedRows.length),
        };
    }

    const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
    const cookieRows = lines.filter(line => !line.startsWith('#'));
    if (cookieRows.length === 0) {
        throw new Error('Cookie file has the Netscape header but no cookies. Re-export youtube.com cookies while signed in; the current file only contains comments.');
    }

    const validRows = cookieRows.filter(line => {
        const parts = line.split('\t');
        return parts.length >= 7 && (parts[1] === 'TRUE' || parts[1] === 'FALSE') && (parts[3] === 'TRUE' || parts[3] === 'FALSE');
    });
    if (validRows.length === 0) {
        throw new Error('Invalid cookie file format. Upload a cookies.txt or JSON cookie export from youtube.com.');
    }

    return {
        content: `${raw}\n`,
        count: validRows.length,
        converted: false,
        auth: summarizeYouTubeAuthCookies(validRows.map(line => line.split('\t')[5]).filter(Boolean), validRows.length),
    };
}

function ensureCookieFileForYtDlp() {
    if (fs.existsSync(COOKIE_FILE)) return COOKIE_FILE;

    for (const candidate of COOKIE_CANDIDATES) {
        if (candidate === COOKIE_FILE || !fs.existsSync(candidate)) continue;

        try {
            const normalized = normalizeCookieFileContent(fs.readFileSync(candidate, 'utf8'));
            fs.writeFileSync(COOKIE_FILE, normalized.content, 'utf8');
            console.log(`[Cookies] Imported ${path.basename(candidate)} as ${path.basename(COOKIE_FILE)} (${normalized.count} cookies${normalized.converted ? ', converted from JSON' : ''})`);
            if (normalized.auth?.warning) console.warn(`[Cookies] ${normalized.auth.warning}`);
            return COOKIE_FILE;
        } catch (error) {
            console.warn(`[Cookies] Ignoring ${candidate}: ${error.message}`);
        }
    }

    return null;
}

function getCookieArg() {
    const cookieFile = ensureCookieFileForYtDlp();
    return cookieFile ? ` --cookies "${cookieFile}"` : '';
}

function getBrowserCookieArgs() {
    return BROWSER_COOKIE_SOURCES.map(browser => ({
        browser,
        arg: ` --cookies-from-browser ${browser}`,
    }));
}

module.exports = {
    COOKIE_FILE,
    COOKIE_CANDIDATES,
    BROWSER_COOKIE_SOURCES,
    normalizeCookieFileContent,
    summarizeYouTubeAuthCookies,
    ensureCookieFileForYtDlp,
    getCookieArg,
    getBrowserCookieArgs,
};
