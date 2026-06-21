import { TranscriptSegment } from './contentDatabase';

export interface TimedWord {
    text: string;
    start: number;
    end: number;
    confidence?: number;
}

export interface DiscoveryCandidate {
    rank: number;
    title: string;
    approxStart: number;
    approxEnd: number;
    hookPhrase: string;
    payoffPhrase: string;
    whyItWorks: string;
}

export interface CandidateWindow {
    candidate: DiscoveryCandidate;
    windowStart: number;
    windowEnd: number;
    words: TimedWord[];
}

export interface ValidationResult {
    valid: boolean;
    errors: string[];
    parsed?: any;
}

export function extractTimedWords(segments: TranscriptSegment[]): { words: TimedWord[]; errors: string[] } {
    const errors: string[] = [];
    const words: TimedWord[] = [];

    segments.forEach((segment, segmentIndex) => {
        const timings = segment.wordTimings || [];
        timings.forEach((word, wordIndex) => {
            const text = String(word.text ?? '').trim();
            const start = Number(word.start);
            const end = Number(word.end);

            if (!text) {
                errors.push(`Transcript segment ${segmentIndex + 1}, word ${wordIndex + 1} is missing text.`);
                return;
            }
            if (!Number.isFinite(start) || !Number.isFinite(end)) {
                errors.push(`Transcript word "${text}" is missing numeric start/end timing.`);
                return;
            }
            // Some transcripts (YouTube VTT karaoke especially) emit zero-duration
            // entries for tiny words / artifacts. Don't reject those — give them a
            // small synthetic duration so they're still usable in the prompt.
            let effectiveEnd = end;
            if (end <= start) effectiveEnd = start + 0.05;

            words.push({
                text,
                start,
                end: effectiveEnd,
                confidence: word.confidence
            });
        });
    });

    words.sort((a, b) => a.start - b.start || a.end - b.end);

    if (words.length === 0) {
        errors.push('No word-level karaoke timings were found. Re-import with YouTube VTT karaoke captions or transcribe before using the two-round workflow.');
    }

    return { words, errors };
}

export function buildReadableTranscript(words: TimedWord[], chunkSeconds = 20): string {
    if (words.length === 0) return '';

    const chunks: string[] = [];
    let chunkStart = words[0].start;
    let chunkWords: string[] = [];

    const flush = () => {
        if (chunkWords.length === 0) return;
        chunks.push(`[${chunkStart.toFixed(1)}s] ${chunkWords.join(' ')}`);
        chunkWords = [];
    };

    words.forEach(word => {
        if (chunkWords.length > 0 && word.start - chunkStart >= chunkSeconds) {
            flush();
            chunkStart = word.start;
        }
        chunkWords.push(word.text);
    });
    flush();

    return chunks.join('\n');
}

/**
 * Word-timed transcript with chunk-level timestamps. Used by the SINGLE-prompt
 * flow so the LLM sees both text AND exact start times in one pass.
 */
function buildWordTimedTranscriptText(words: TimedWord[], chunkSeconds = 12): string {
    if (words.length === 0) return '';
    const chunks: string[] = [];
    let chunkStart = words[0].start;
    let chunkWords: string[] = [];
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
 * Single-prompt mode for the manual copy-paste flow. One copy, one paste, done.
 * Gives the LLM the full word-timed transcript and asks for finished shorts directly.
 * Use with any 200K+ context model (Gemini 3.x, GPT-5, Claude 4.x…). The
 * importer will derive per-word karaoke timings automatically from the source.
 */
export function buildSinglePrompt(params: {
    sourceTitle: string;
    words: TimedWord[];
    userFocus?: string;
    targetDuration: number;
    requestedShortCount: number;
    editingInstructions?: string;
}): string {
    const focus = params.userFocus?.trim() ? `\nUSER FOCUS\n${params.userFocus.trim()}\n` : '';
    const guidance = params.editingInstructions?.trim() ? `\nEDITORIAL GUIDANCE\n${params.editingInstructions.trim()}\n` : '';
    const range = getDurationRange(params.targetDuration);
    const clipRange = getClipCountRange(params.targetDuration);
    const transcript = buildWordTimedTranscriptText(params.words);

    return `You are creating short-form video edits from a sermon transcript.

SOURCE TITLE
${params.sourceTitle}
${focus}${guidance}
TASK
Produce exactly ${params.requestedShortCount} different ${params.targetDuration}-second shorts.

SELECTION RULES
- Pick TOPICALLY AND EMOTIONALLY DIVERSE moments — different ideas, not different angles on the same story.
- Each short is a complete micro-story: hook → escalation/context → payoff.
- Source ranges of different shorts must not overlap.
- Stay within ${range.min}-${range.max} seconds per short.

CLIP STRUCTURE
- Each short contains ${clipRange.min}-${clipRange.max} clips, not one continuous span.
- First clip = hook. Middle clip(s) = escalation/context. Last clip = payoff.
- Each clip's startTime/endTime must match a real timestamp from the transcript.

DO NOT EMIT karaokeTimings.
The importer derives per-word timings automatically from the source transcript
using your startTime/endTime ranges. This is faster and more accurate.

OUTPUT RULES
Return ONLY valid JSON. No notes, no markdown, no explanation.

OUTPUT SHAPE:
{
  "sourceTitle": "${escapeJsonString(params.sourceTitle)}",
  "shorts": [
    {
      "rank": 1,
      "title": "...",
      "totalDuration": 0.0,
      "clips": [
        {
          "startTime": 0.000,
          "endTime": 0.000,
          "startPhrase": "...",
          "endPhrase": "..."
        }
      ]
    }
  ]
}

TRANSCRIPT (chunk timestamps in seconds; pick clip start/end at the boundaries you see):
${transcript}`;
}

/**
 * Copy-paste prompt to regenerate ONE replacement short, avoiding the source
 * ranges already used by the other shorts in the preview. Used by the per-short
 * 🔄 Regen button so non-API users can swap a single short without redoing the
 * whole batch. Output is a one-element shorts array — the importer derives
 * karaoke timings from the source automatically.
 */
export function buildSingleShortRegenPrompt(params: {
    sourceTitle: string;
    words: TimedWord[];
    userFocus?: string;
    targetDuration: number;
    editingInstructions?: string;
    /** Ranges (source seconds) already used by OTHER shorts — the new short must avoid these. */
    excludeRanges: Array<{ title?: string; startTime: number; endTime: number }>;
}): string {
    const focus = params.userFocus?.trim() ? `\nUSER FOCUS\n${params.userFocus.trim()}\n` : '';
    const guidance = params.editingInstructions?.trim() ? `\nEDITING INSTRUCTIONS\n${params.editingInstructions.trim()}\n` : '';
    const range = getDurationRange(params.targetDuration);
    const clipRange = getClipCountRange(params.targetDuration);
    const transcript = buildWordTimedTranscriptText(params.words);
    const exclude = (params.excludeRanges || [])
        .filter(r => Number.isFinite(r.startTime) && Number.isFinite(r.endTime))
        .map(r => `- ${(r.title || 'used').replace(/\n/g, ' ')}: ${r.startTime.toFixed(2)}s — ${r.endTime.toFixed(2)}s`)
        .join('\n');

    return `You are creating a SINGLE replacement short-form video edit from a sermon transcript.

SOURCE TITLE
${params.sourceTitle}
${focus}${guidance}
TASK
Produce EXACTLY ONE ${params.targetDuration}-second short.

CRITICAL: The source range of your new short MUST NOT OVERLAP these already-used ranges:
${exclude || '(none yet — pick the strongest available moment)'}

SELECTION
- Pick a moment topically and emotionally DIFFERENT from the already-used ranges above.
- Complete micro-story: hook → escalation/context → payoff.
- Stay within ${range.min}-${range.max} seconds total.

CLIP STRUCTURE
- ${clipRange.min}-${clipRange.max} clips. Each startTime/endTime matches a real transcript timestamp.

DO NOT EMIT karaokeTimings. The importer derives them automatically.

OUTPUT RULES
Return ONLY valid JSON. No notes, no markdown, no explanation.

OUTPUT SHAPE (exactly one short in the array):
{
  "shorts": [
    {
      "title": "...",
      "totalDuration": 0.0,
      "clips": [
        { "startTime": 0.000, "endTime": 0.000, "startPhrase": "...", "endPhrase": "..." }
      ]
    }
  ]
}

TRANSCRIPT (chunk timestamps in seconds; pick clip start/end at the boundaries you see):
${transcript}`;
}

export function buildDiscoveryPrompt(params: {
    sourceTitle: string;
    readableTranscript: string;
    userFocus?: string;
    targetDuration: number;
    requestedShortCount: number;
    candidateCount: number;
    editingInstructions?: string;
}): string {
    const focus = params.userFocus?.trim()
        ? `\nUSER FOCUS\n${params.userFocus.trim()}\n`
        : '';
    const editingGuidance = params.editingInstructions?.trim()
        ? `\nEDITORIAL GUIDANCE\nUse this guidance when judging which source moments are strongest. Do not create final VibeCut JSON in this round.\n${params.editingInstructions.trim()}\n`
        : '';
    const range = getDurationRange(params.targetDuration);

    return `You are selecting short-form moments from a transcript.

SOURCE TITLE
${params.sourceTitle}
${focus}
${editingGuidance}
TASK
Find the ${params.candidateCount} strongest non-overlapping candidates for ${params.targetDuration}-second shorts.

Do NOT create final VibeCut JSON.
Do NOT include karaokeTimings.

Prioritize:
- strong hook
- standalone clarity
- emotional weight
- surprise or tension
- clear payoff
- clean ${range.min}-${range.max} second potential
- TOPICAL & EMOTIONAL DIVERSITY — different ideas, not different angles on the same moment

Return ONLY valid JSON in this shape:

{
  "candidates": [
    {
      "rank": 1,
      "title": "...",
      "approxStart": 0.0,
      "approxEnd": 0.0,
      "hookPhrase": "...",
      "payoffPhrase": "...",
      "whyItWorks": "..."
    }
  ]
}

RULES
- Use only the supplied transcript.
- Do not invent context.
- Candidate ranges may be approximate, but they must be based on real transcript timestamps.
- Candidates must not overlap.
- Rank strongest to weakest.
- Prefer moments that could become complete micro-stories: hook -> escalation/context -> payoff.

TRANSCRIPT:
${params.readableTranscript}`;
}

export function parseDiscoveryResult(raw: string): { candidates: DiscoveryCandidate[]; errors: string[] } {
    const errors: string[] = [];

    try {
        const parsed = JSON.parse(extractJsonPayload(raw));
        const rawCandidates = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
        if (rawCandidates.length === 0) {
            return { candidates: [], errors: ['Discovery JSON must include a non-empty candidates array.'] };
        }

        const candidates = rawCandidates.map((candidate: any, index: number): DiscoveryCandidate | null => {
            const rank = Number(candidate.rank ?? index + 1);
            const approxStart = Number(candidate.approxStart);
            const approxEnd = Number(candidate.approxEnd);
            const title = String(candidate.title ?? `Candidate ${rank}`).trim();

            if (!Number.isFinite(rank)) {
                errors.push(`Candidate ${index + 1} is missing a numeric rank.`);
                return null;
            }
            if (!Number.isFinite(approxStart) || !Number.isFinite(approxEnd) || approxStart >= approxEnd) {
                errors.push(`Candidate ${index + 1} has invalid approxStart/approxEnd.`);
                return null;
            }

            return {
                rank,
                title,
                approxStart,
                approxEnd,
                hookPhrase: String(candidate.hookPhrase ?? '').trim(),
                payoffPhrase: String(candidate.payoffPhrase ?? '').trim(),
                whyItWorks: String(candidate.whyItWorks ?? '').trim()
            };
        }).filter((candidate): candidate is DiscoveryCandidate => candidate !== null);

        candidates.sort((a, b) => a.rank - b.rank);
        return { candidates, errors };
    } catch (error) {
        return { candidates: [], errors: [`Discovery JSON could not be parsed: ${error instanceof Error ? error.message : 'Invalid JSON'}`] };
    }
}

export function buildCandidateWindows(
    words: TimedWord[],
    candidates: DiscoveryCandidate[],
    selectedRanks: number[],
    paddingSeconds: number
): { windows: CandidateWindow[]; warnings: string[] } {
    const warnings: string[] = [];
    if (words.length === 0) return { windows: [], warnings: ['No transcript words available.'] };

    const minTime = words[0].start;
    const maxTime = words[words.length - 1].end;
    const selected = candidates
        .filter(candidate => selectedRanks.includes(candidate.rank))
        .sort((a, b) => a.rank - b.rank);

    const sourceRanges = selected
        .map(candidate => ({ rank: candidate.rank, start: candidate.approxStart, end: candidate.approxEnd }))
        .sort((a, b) => a.start - b.start);

    for (let i = 1; i < sourceRanges.length; i++) {
        if (sourceRanges[i].start < sourceRanges[i - 1].end) {
            warnings.push(`Candidates ${sourceRanges[i - 1].rank} and ${sourceRanges[i].rank} overlap. Choose different candidates if you need fully separate shorts.`);
        }
    }

    const windows = selected.map(candidate => {
        const windowStart = Math.max(minTime, candidate.approxStart - paddingSeconds);
        const windowEnd = Math.min(maxTime, candidate.approxEnd + paddingSeconds);
        return {
            candidate,
            windowStart,
            windowEnd,
            words: words.filter(word => word.start >= windowStart && word.end <= windowEnd)
        };
    });

    windows.forEach(window => {
        if (window.words.length === 0) {
            warnings.push(`Candidate ${window.candidate.rank} has no words inside its extracted timing window.`);
        }
    });

    return { windows, warnings };
}

export function formatWordWindows(windows: CandidateWindow[]): string {
    return windows.map((window, index) => {
        const lines = window.words.map(word => `[${word.start.toFixed(3)} - ${word.end.toFixed(3)}] ${JSON.stringify(word.text)}`);
        return [
            `WINDOW ${index + 1}: ${window.windowStart.toFixed(3)}s-${window.windowEnd.toFixed(3)}s`,
            `Candidate rank ${window.candidate.rank}: ${window.candidate.title}`,
            `Approx range: ${window.candidate.approxStart.toFixed(3)}s-${window.candidate.approxEnd.toFixed(3)}s`,
            ...lines
        ].join('\n');
    }).join('\n\n');
}

export function buildFinalJsonPrompt(params: {
    sourceTitle: string;
    selectedCandidates: DiscoveryCandidate[];
    wordWindowsText: string;
    targetDuration: number;
    requestedShortCount: number;
    editingInstructions?: string;
}): string {
    const range = getDurationRange(params.targetDuration);
    const clipRange = getClipCountRange(params.targetDuration);
    const editingGuidance = params.editingInstructions?.trim()
        ? `\nEDITING INSTRUCTIONS\n${params.editingInstructions.trim()}\n`
        : '';

    return `You are generating import-ready VibeCut JSON from selected transcript windows.

Use ONLY the supplied transcript words and timestamps.
Do not invent words, phrases, timestamps, or missing karaoke timings.
${editingGuidance}

TASK
Create exactly ${params.requestedShortCount} different dense ${params.targetDuration}-second shorts from the supplied transcript windows.

SELECTION RULES
- Use the strongest ${params.requestedShortCount} candidates from the selected windows.
- Each short must come from a different source section.
- No overlapping source ranges between shorts.
- Each short should work as a complete micro-story: hook -> escalation/context -> payoff.
- Prioritize moments with emotional weight, surprise, vulnerability, quotable insight, or clear payoff.
- Prefer clean machine-valid timing over editorial perfection.

CLIP STRUCTURE RULES
- Each short must contain ${clipRange.min}-${clipRange.max} clips, not one continuous clip.
- The first clip is the hook.
- The middle clip or clips provide escalation, contrast, or context.
- The final clip is the payoff/resolution.
- Each clip should be a clean spoken phrase or sentence fragment, usually 3-12 seconds.
- Clips inside a short must stay chronological within the source transcript.
- Use jump cuts to remove filler, throat-clearing, repeated setup, and slow connective tissue.
- Do not create a one-clip short even if a candidate range is already 30 seconds long.

DURATION RULES
- Target duration per short: about ${params.targetDuration} seconds.
- Acceptable duration per short: ${range.min}-${range.max} seconds.
- VibeCut does not retime or compress clips.
- totalDuration must equal the sum of real clip ranges, rounded to 1 decimal place.

DO NOT EMIT karaokeTimings.
The VibeCut importer will derive per-word timings from the source transcript using your
startTime/endTime ranges. This saves a LOT of output tokens and is more accurate.

OUTPUT RULES
Return ONLY valid JSON.
No notes.
No markdown.
No explanation.

OUTPUT SHAPE (note: NO karaokeTimings field):
{
  "sourceTitle": "${escapeJsonString(params.sourceTitle)}",
  "shorts": [
    {
      "rank": 1,
      "title": "...",
      "totalDuration": 0.0,
      "clips": [
        {
          "startTime": 0.000,
          "endTime": 0.000,
          "duration": 0.000,
          "startPhrase": "...",
          "endPhrase": "...",
          "keywords": []
        }
      ]
    }
  ]
}

FINAL SILENT CHECK
Before answering, check:
- JSON parses.
- Exactly ${params.requestedShortCount} shorts.
- Each short is ${range.min}-${range.max} seconds.
- No clip ranges overlap.
- totalDuration equals the sum of clip durations rounded to 1 decimal.
- Every startTime/endTime exists in the supplied word list.

SELECTED CANDIDATES:
${JSON.stringify({ candidates: params.selectedCandidates }, null, 2)}

WORD-LEVEL TRANSCRIPT WINDOWS:
${params.wordWindowsText}`;
}

export function validateVibeCutShortJson(raw: string, options: { expectedShortCount?: number; targetDuration?: number } = {}): ValidationResult {
    const errors: string[] = [];
    let parsed: any;
    const expectedShortCount = options.expectedShortCount ?? 3;
    const durationRange = getDurationRange(options.targetDuration ?? 30);
    const clipRange = getClipCountRange(options.targetDuration ?? 30);

    try {
        parsed = JSON.parse(extractJsonPayload(raw));
    } catch (error) {
        return { valid: false, errors: [`JSON could not be parsed: ${error instanceof Error ? error.message : 'Invalid JSON'}`] };
    }

    if (!parsed?.sourceTitle || typeof parsed.sourceTitle !== 'string') {
        errors.push('sourceTitle must exist and be a string.');
    }
    if (!Array.isArray(parsed?.shorts)) {
        errors.push('shorts must be an array.');
        return { valid: false, errors, parsed };
    }
    if (parsed.shorts.length !== expectedShortCount) {
        errors.push(`shorts must contain exactly ${expectedShortCount} shorts. Found ${parsed.shorts.length}.`);
    }

    const allClipRanges: Array<{ path: string; start: number; end: number }> = [];

    parsed.shorts.forEach((short: any, shortIndex: number) => {
        const shortPath = `shorts[${shortIndex}]`;
        if (!Number.isFinite(Number(short.rank))) errors.push(`${shortPath}.rank must be numeric.`);
        if (!short.title || typeof short.title !== 'string') errors.push(`${shortPath}.title must exist.`);
        if (!Number.isFinite(Number(short.totalDuration))) errors.push(`${shortPath}.totalDuration must be numeric.`);
        if (!Array.isArray(short.clips) || short.clips.length === 0) {
            errors.push(`${shortPath}.clips must be a non-empty array.`);
            return;
        }
        if (short.clips.length < clipRange.min || short.clips.length > clipRange.max) {
            errors.push(`${shortPath}.clips must contain ${clipRange.min}-${clipRange.max} clips: hook, middle/escalation, and payoff.`);
        }

        let durationSum = 0;
        short.clips.forEach((clip: any, clipIndex: number) => {
            const clipPath = `${shortPath}.clips[${clipIndex}]`;
            const start = Number(clip.startTime);
            const end = Number(clip.endTime);
            const duration = Number(clip.duration);

            if (!Number.isFinite(start) || !Number.isFinite(end)) {
                errors.push(`${clipPath}.startTime/endTime must be numeric.`);
                return;
            }
            if (start >= end) errors.push(`${clipPath}.startTime must be before endTime.`);
            if (!Number.isFinite(duration)) errors.push(`${clipPath}.duration must be numeric.`);
            if (Number.isFinite(duration) && Math.abs(duration - (end - start)) > 0.05) {
                errors.push(`${clipPath}.duration must equal endTime - startTime within 0.05s.`);
            }

            durationSum += Math.max(0, end - start);
            allClipRanges.push({ path: clipPath, start, end });

            const karaoke = clip.karaokeTimings;
            if (!Array.isArray(karaoke) || karaoke.length === 0) {
                errors.push(`${clipPath}.karaokeTimings must be a non-empty array.`);
                return;
            }

            karaoke.forEach((word: any, wordIndex: number) => {
                const wordPath = `${clipPath}.karaokeTimings[${wordIndex}]`;
                const text = String(word.text ?? '').trim();
                const wordStart = Number(word.start);
                const wordEnd = Number(word.end);

                if (!text) errors.push(`${wordPath}.text must exist.`);
                if (!Number.isFinite(wordStart) || !Number.isFinite(wordEnd)) {
                    errors.push(`${wordPath}.start/end must be numeric.`);
                    return;
                }
                if (wordStart >= wordEnd) errors.push(`${wordPath}.start must be before end.`);
                if (wordStart < start - 0.001) errors.push(`${wordPath}.start is before its parent clip startTime.`);
                if (wordEnd > end + 0.001) errors.push(`${wordPath}.end is after its parent clip endTime.`);
                if (wordIndex > 0) {
                    const previousEnd = Number(karaoke[wordIndex - 1]?.end);
                    if (Number.isFinite(previousEnd) && wordStart < previousEnd - 0.001) {
                        errors.push(`${wordPath} overlaps the previous karaokeTiming.`);
                    }
                }
            });
        });

        const roundedDuration = Math.round(durationSum * 10) / 10;
        if (Number.isFinite(Number(short.totalDuration)) && Math.abs(Number(short.totalDuration) - roundedDuration) > 0.1) {
            errors.push(`${shortPath}.totalDuration must equal summed clip durations rounded to 1 decimal place.`);
        }

        if (durationSum < durationRange.min || durationSum > durationRange.max) {
            errors.push(`${shortPath} duration must be ${durationRange.min}-${durationRange.max} seconds. Found ${durationSum.toFixed(3)}s.`);
        }
    });

    const sortedRanges = [...allClipRanges].sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < sortedRanges.length; i++) {
        if (sortedRanges[i].start < sortedRanges[i - 1].end - 0.001) {
            errors.push(`${sortedRanges[i].path} overlaps ${sortedRanges[i - 1].path}.`);
        }
    }

    return { valid: errors.length === 0, errors, parsed };
}

export function buildRepairPrompt(params: {
    errors: string[];
    brokenJson: string;
    relevantTranscriptWindow: string;
    expectedShortCount?: number;
    targetDuration?: number;
}): string {
    const expectedShortCount = params.expectedShortCount ?? 3;
    const targetDuration = params.targetDuration ?? 30;
    const range = getDurationRange(targetDuration);
    const clipRange = getClipCountRange(targetDuration);

    return `The previous VibeCut JSON failed validation.

Repair ONLY the invalid parts and return the FULL corrected JSON.

Validation errors:
${params.errors.map(error => `- ${error}`).join('\n')}

Expected output:
- Exactly ${expectedShortCount} shorts.
- Each short should be ${range.min}-${range.max} seconds.
- Each short must contain ${clipRange.min}-${clipRange.max} clips: hook, middle/escalation, payoff.
- VibeCut does not retime or compress clips.

Rules:
- Do not change valid shorts unless needed.
- Do not invent timestamps.
- Keep all karaokeTimings chronological and non-overlapping.
- Return only valid JSON.

BROKEN JSON:
${params.brokenJson}

RELEVANT TRANSCRIPT WINDOW:
${params.relevantTranscriptWindow}`;
}

function extractJsonPayload(raw: string): string {
    let clean = raw.trim();
    const fenceMatch = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenceMatch?.[1]) clean = fenceMatch[1].trim();

    if (/^\s*[\[{]/.test(clean)) return clean.replace(/,\s*([\]}])/g, '$1');

    const first = clean.search(/[\[{]/);
    if (first < 0) return clean;

    const openChar = clean[first];
    const closeChar = openChar === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = first; i < clean.length; i++) {
        const ch = clean[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '"') {
            inString = !inString;
            continue;
        }
        if (inString) continue;
        if (ch === openChar) depth++;
        if (ch === closeChar) {
            depth--;
            if (depth === 0) {
                return clean.substring(first, i + 1).replace(/,\s*([\]}])/g, '$1');
            }
        }
    }

    return clean.substring(first).replace(/,\s*([\]}])/g, '$1');
}

function escapeJsonString(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function getDurationRange(targetDuration: number): { min: number; max: number } {
    const target = Number.isFinite(targetDuration) && targetDuration > 0 ? targetDuration : 30;
    const tolerance = Math.max(4, Math.round(target * 0.1));
    return {
        min: Math.max(1, target - tolerance),
        max: target + tolerance
    };
}

function getClipCountRange(targetDuration: number): { min: number; max: number } {
    if (targetDuration >= 90) return { min: 5, max: 10 };
    if (targetDuration >= 60) return { min: 4, max: 8 };
    return { min: 3, max: 6 };
}
