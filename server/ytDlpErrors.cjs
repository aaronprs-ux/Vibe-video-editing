function errorText(errorOrText) {
    if (!errorOrText) return '';
    if (typeof errorOrText === 'string') return errorOrText;
    return [
        errorOrText.stderr,
        errorOrText.stdout,
        errorOrText.message,
    ].filter(Boolean).join('\n');
}

function includesAny(text, needles) {
    return needles.some(needle => text.includes(needle));
}

function classifyYtDlpError(errorOrText, context = {}) {
    const raw = errorText(errorOrText);
    const lower = raw.toLowerCase();

    if (includesAny(lower, [
        'no supported javascript runtime',
        'javascript runtime',
        'js runtime',
        'deno',
        'node is not installed',
        'node was not found',
        'unable to run ejs',
        'external ejs',
        'n challenge',
        'n-challenge',
    ])) {
        return {
            code: 'YT_DLP_JS_RUNTIME_MISSING',
            title: 'YouTube JavaScript runtime missing',
            message: 'YouTube needs a JavaScript runtime for this download. Restart VibeCut after running npm install, and make sure Node.js is available on this machine.',
            detail: raw,
        };
    }

    if (includesAny(lower, [
        'account cookies are no longer valid',
        'cookies are no longer valid',
        'cookies have likely been rotated',
        'have likely been rotated in the browser',
    ])) {
        return {
            code: 'YT_DLP_COOKIE_FILE_ROTATED',
            title: 'YouTube cookies expired',
            message: 'The uploaded YouTube cookie file was accepted but YouTube says those account cookies are no longer valid. Export fresh cookies without signing out of YouTube, or sign into YouTube in Firefox and restart VibeCut.',
            detail: raw,
        };
    }

    const mentionsBrowserCookies = includesAny(lower, [
        'browser cookie',
        'cookies database',
        'cookies-from-browser',
        'firefox',
        'chrome',
        'edge',
        'brave',
        'chromium',
        'opera',
    ]);
    if (mentionsBrowserCookies && includesAny(lower, [
        'no suitable',
        'could not find',
        'no cookies',
        'permission denied',
        'not installed',
        'unsupported browser',
        'could not copy',
        'could not access',
    ])) {
        return {
            code: 'YT_DLP_BROWSER_COOKIES_UNAVAILABLE',
            title: 'Browser cookies unavailable',
            message: 'VibeCut could not read YouTube cookies from an installed browser. Sign into YouTube in Firefox, Chrome, Edge, or Brave, or use YouTube Import > Having download issues? Update Cookies to upload a cookie export.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['private video', 'members-only', 'requires payment'])) {
        return {
            code: 'YT_DLP_PRIVATE_VIDEO',
            title: 'YouTube video is private or restricted',
            message: 'This YouTube video is private, members-only, or otherwise restricted. Use an account that can view it and upload fresh YouTube cookies in VibeCut.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['confirm your age', 'age-restricted', 'age restricted'])) {
        return {
            code: 'YT_DLP_AGE_RESTRICTED',
            title: 'YouTube age restriction',
            message: 'YouTube is age-restricting this video. Sign into YouTube with an eligible account and upload fresh YouTube cookies in VibeCut.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['this video is unavailable', 'video unavailable', 'removed by the uploader', 'copyright claim'])) {
        return {
            code: 'YT_DLP_VIDEO_UNAVAILABLE',
            title: 'YouTube video unavailable',
            message: 'YouTube says this video is unavailable from this machine or region. Check the link in a browser, or try again from an account/region that can play it.',
            detail: raw,
        };
    }

    if (includesAny(lower, [
        'sign in to confirm you',
        'confirm you’re not a bot',
        "confirm you're not a bot",
        'sign in to confirm that you’re not a bot',
        "sign in to confirm that you're not a bot",
        'bot',
        'login required',
        'sign in',
    ])) {
        return {
            code: context.cookieFileFound ? 'YT_DLP_BOT_PROTECTION_COOKIES_FAILED' : 'YT_DLP_BOT_PROTECTION_NO_COOKIE_FILE',
            title: 'YouTube bot protection',
            message: context.cookieFileFound
                ? 'YouTube blocked this request even after VibeCut tried browser cookies and the uploaded cookie file. Upload a fresh YouTube cookie export, then restart VibeCut and try again.'
                : 'YouTube blocked this request with bot protection. Sign into YouTube in Firefox, Chrome, Edge, or Brave, or use YouTube Import > Having download issues? Update Cookies to upload a cookie export.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['requested format is not available', 'no video formats found', 'no formats found'])) {
        return {
            code: 'YT_DLP_FORMAT_UNAVAILABLE',
            title: 'YouTube format unavailable',
            message: 'YouTube did not provide a downloadable MP4 format for this video. Try again with fresh YouTube cookies or use a different video quality/source.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['timed out', 'timeout', 'etimedout', 'read operation timed out', 'bytes read', 'more expected', 'got error:'])) {
        return {
            code: 'YT_DLP_TIMEOUT',
            title: 'YouTube download timed out',
            message: 'YouTube authentication worked, but the media download timed out part-way through. VibeCut now gives yt-dlp more retries; restart VibeCut and try again.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['fragment', 'http error 403', 'http error 429', 'unable to download webpage', 'unable to download video data'])) {
        return {
            code: 'YT_DLP_MEDIA_BLOCKED',
            title: 'YouTube media download blocked',
            message: 'YouTube allowed video details but blocked the media download. Upload a fresh signed-in YouTube cookie export or sign into YouTube in Firefox, then restart VibeCut.',
            detail: raw,
        };
    }

    if (includesAny(lower, ['no subtitles', 'no captions', 'no usable caption', 'there are no subtitles'])) {
        return {
            code: 'YT_DLP_NO_CAPTIONS',
            title: 'No usable transcript',
            message: 'VibeCut could not find usable YouTube captions for this video. If YouTube shows a transcript in your browser, upload fresh YouTube cookies and try again.',
            detail: raw,
        };
    }

    return {
        code: context.fallbackCode || 'YT_DLP_ERROR',
        title: 'YouTube download failed',
        message: context.fallbackMessage || 'YouTube download failed. Try again with fresh YouTube cookies, or check that yt-dlp is up to date.',
        detail: raw,
    };
}

class YtDlpUserError extends Error {
    constructor(classification) {
        super(classification.message);
        this.name = 'YtDlpUserError';
        this.code = classification.code;
        this.title = classification.title;
        this.detail = classification.detail;
    }
}

function createYtDlpUserError(errorOrText, context = {}) {
    return new YtDlpUserError(classifyYtDlpError(errorOrText, context));
}

function ytDlpErrorResponse(errorOrText, context = {}) {
    const classification = errorOrText instanceof YtDlpUserError
        ? {
            code: errorOrText.code,
            title: errorOrText.title,
            message: errorOrText.message,
            detail: errorOrText.detail,
        }
        : classifyYtDlpError(errorOrText, context);

    return {
        error: classification.message,
        code: classification.code,
        title: classification.title,
    };
}

module.exports = {
    YtDlpUserError,
    classifyYtDlpError,
    createYtDlpUserError,
    ytDlpErrorResponse,
};
