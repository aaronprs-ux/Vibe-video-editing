import React, { useState, useEffect, useRef, useMemo } from 'react';
import HotkeysPanel from '../components/HotkeysPanel';
import SettingsPanel from '../components/SettingsPanel';
import { contentDB, VideoRecord, TranscriptSegment, Category, GeneratedShort, ShortSegment, ClipReference, BrandSettings, generateId } from '../services/contentDatabase';
import { searchTranscripts, generateShort, SearchResult, buildShortPrompt, importManualShort, generateSocialPackages, buildSocialPackagesPrompt, buildSocialPromptFromRawJson, importSocialPackagesFromJson } from '../services/contentAIService';
import {
    buildCandidateWindows,
    buildDiscoveryPrompt,
    buildFinalJsonPrompt,
    buildReadableTranscript,
    buildRepairPrompt,
    buildSinglePrompt,
    buildSingleShortRegenPrompt,
    DiscoveryCandidate,
    extractTimedWords,
    formatWordWindows,
    parseDiscoveryResult,
    validateVibeCutShortJson
} from '../services/twoRoundShortWorkflow';
import { loadBrandSettings, saveBrandSettings } from '../services/brandSettings';
import PublishPanel from '../components/PublishPanel';
import { CookieUploadButton } from '../components/CookieUploadButton';
import type { KeywordEmphasis, TrendItem, TrendAnalysis, TrendState } from '../types';
import { getSessionLog, getSessionTotal, clearSession, onCostUpdate, offCostUpdate, initCostTracker, trackExternalCost, CostEntry } from '../services/costTracker';
import { detectFillersFromTranscript, FillerDetection } from '../services/geminiService';
import { fetchAllTrends, getDefaultTrendState } from '../services/trendsService';
import { TrendsTicker } from '../components/TrendsTicker';
import { RepostRanker } from '../components/RepostRanker';
import { TrendPromptBuilder } from '../components/TrendPromptBuilder';
import { listShortsFiles, saveShortsToFile, loadShortsFromFile, exportAllData, importAllData, createExportBundle, uploadMediaToBundle, readImportBundle, fetchBundleMedia, downloadBundleZip, importBundleFromUrl, SavedShortsInfo } from '../services/saveApi';
import { VIBECUT_BUILD_INFO, VibeCutBuildInfo, formatBuildStamp } from '../utils/version';
import { uploadLocalVideoToCache } from '../utils/localVideoImport';

// ==================== Two-Round Progress Panel ====================

interface TwoRoundProgress {
    stage: 'extract' | 'discovery' | 'windows' | 'finalize' | 'done' | 'error';
    wordCount?: number;
    durationSeconds?: number;
    discoveryModel?: string;
    candidateCount?: number;
    finalizeModel?: string;
    shortCount?: number;
    discoveryMs?: number;
    finalizeMs?: number;
    discoveryCached?: boolean;
    startedAt: number;
    stageStartedAt: number;
    warning?: string;
    error?: string;
}

const STAGES: Array<{ key: TwoRoundProgress['stage']; label: string }> = [
    { key: 'extract', label: 'Read transcript' },
    { key: 'discovery', label: 'Discover candidates' },
    { key: 'windows', label: 'Build word windows' },
    { key: 'finalize', label: 'Finalize JSON' },
    { key: 'done', label: 'Done' },
];

function fmtMs(ms?: number): string {
    if (ms == null) return '';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
}

function TwoRoundProgressPanel({ progress }: { progress: TwoRoundProgress }) {
    // Tick once a second so in-progress stages show their live elapsed time
    const [tick, setTick] = useState(0);
    useEffect(() => {
        if (progress.stage === 'done' || progress.stage === 'error') return;
        const id = setInterval(() => setTick(t => t + 1), 500);
        return () => clearInterval(id);
    }, [progress.stage]);

    const stageIndex = STAGES.findIndex(s => s.key === progress.stage);
    const isError = progress.stage === 'error';
    const isDone = progress.stage === 'done';
    const totalElapsed = (Date.now() - progress.startedAt) / 1000;
    const overallPercent = isError ? 100 : isDone ? 100 : Math.min(95, ((stageIndex + 0.5) / STAGES.length) * 100);

    return (
        <div className="mt-3 bg-[#161616] border border-[#333] rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-semibold text-gray-300">
                    {isError ? '❌ Generation failed' : isDone ? '✅ Generation complete' : '🔄 Two-Round Auto in progress'}
                </div>
                <div className="text-[11px] text-gray-500 tabular-nums">{totalElapsed.toFixed(1)}s elapsed</div>
            </div>

            {/* Overall progress bar */}
            <div className="h-1.5 bg-[#222] rounded overflow-hidden mb-3">
                <div
                    className={`h-full transition-all duration-300 ${isError ? 'bg-red-500' : isDone ? 'bg-green-500' : 'bg-purple-500'}`}
                    style={{ width: `${overallPercent}%` }}
                />
            </div>

            {/* Per-stage list */}
            <ul className="space-y-1.5">
                {STAGES.filter(s => s.key !== 'done').map((stage, i) => {
                    const idx = i;
                    const isCurrent = !isDone && !isError && stage.key === progress.stage;
                    const isPast = isDone || idx < stageIndex;
                    const elapsedThisStage = isCurrent ? (Date.now() - progress.stageStartedAt) / 1000 : null;

                    let detail = '';
                    if (stage.key === 'extract' && (isPast || isCurrent) && progress.wordCount) {
                        detail = `${progress.wordCount.toLocaleString()} words · ${Math.round((progress.durationSeconds || 0) / 60)}min source`;
                    } else if (stage.key === 'discovery') {
                        if (progress.discoveryModel) detail = progress.discoveryModel;
                        if (progress.discoveryCached) detail += ' · cached ⚡';
                        if (isPast && !progress.discoveryCached && progress.discoveryMs) detail += ` · ${fmtMs(progress.discoveryMs)}`;
                        if (isPast && progress.candidateCount) detail += ` · ${progress.candidateCount} candidates`;
                    } else if (stage.key === 'finalize') {
                        if (progress.finalizeModel) detail = progress.finalizeModel;
                        if (isPast && progress.finalizeMs) detail += ` · ${fmtMs(progress.finalizeMs)}`;
                        if (isPast && progress.shortCount) detail += ` · ${progress.shortCount} shorts`;
                    }

                    let icon = '○';
                    let color = 'text-gray-600';
                    if (isPast) { icon = '✓'; color = 'text-green-400'; }
                    else if (isCurrent && !isError) { icon = '⏵'; color = 'text-purple-400'; }
                    else if (isCurrent && isError) { icon = '✗'; color = 'text-red-400'; }

                    return (
                        <li key={stage.key} className="flex items-center justify-between text-[11px]">
                            <div className="flex items-center gap-2">
                                <span className={`w-3 text-center font-bold ${color}`}>{icon}</span>
                                <span className={isCurrent ? 'text-white font-medium' : isPast ? 'text-gray-400' : 'text-gray-600'}>
                                    {stage.label}
                                </span>
                                {detail && <span className="text-gray-500">— {detail}</span>}
                            </div>
                            {isCurrent && elapsedThisStage != null && (
                                <span className="tabular-nums text-purple-400 text-[10px]">{elapsedThisStage.toFixed(1)}s</span>
                            )}
                        </li>
                    );
                })}
            </ul>

            {progress.warning && (
                <div className="mt-2 text-[10px] text-yellow-400 bg-yellow-500/10 border border-yellow-500/20 rounded px-2 py-1">
                    ⚠ {progress.warning}
                </div>
            )}
            {progress.error && (
                <div className="mt-2 text-[10px] text-red-400 bg-red-500/10 border border-red-500/20 rounded px-2 py-1">
                    {progress.error}
                </div>
            )}
        </div>
    );
}

// ==================== Types ====================

interface ImportingVideo {
    url: string;
    status: 'pending' | 'fetching' | 'done' | 'error';
    error?: string;
}

const isLocalVideoUrl = (url?: string) => !!url && url.startsWith('/api/local-video');

const getVideoDuration = (file: File): Promise<number> => new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.src = url;
    const finish = (duration = 0) => {
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(duration) && duration > 0 ? duration : 0);
    };
    const timeout = window.setTimeout(() => finish(0), 8000);
    video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        finish(video.duration || 0);
    };
    video.onerror = () => {
        window.clearTimeout(timeout);
        finish(0);
    };
});

// ==================== Shared hook: check local video cache ====================

function useLocalVideoSrc(videoId: string) {
    const [src, setSrc] = useState<string | null>(null);        // null = checking, '' = not cached
    const [thumbnailUrl, setThumbnailUrl] = useState<string>('');
    const [checkKey, setCheckKey] = useState(0);
    const [isDownloading, setIsDownloading] = useState(false);
    const [downloadError, setDownloadError] = useState<string>('');
    const hasTriedDownload = useRef(false);

    useEffect(() => {
        let cancelled = false;
        setSrc(null);
        (async () => {
            try {
                const record = await contentDB.getVideo(videoId);
                if (!cancelled && record?.thumbnailUrl) setThumbnailUrl(record.thumbnailUrl);

                const res = await fetch(`/api/local-cache?videoId=${videoId}`);
                const data = await res.json();
                if (cancelled) return;

                if (data.hasVideo) {
                    setSrc(`/api/local-video?videoId=${videoId}`);
                } else {
                    setSrc('');
                    // Auto-download if we haven't tried yet this mount
                    if (!hasTriedDownload.current && record?.url && !isLocalVideoUrl(record.url)) {
                        hasTriedDownload.current = true;
                        setIsDownloading(true);
                        try {
                            const dl = await fetch(`/api/download?url=${encodeURIComponent(record.url)}&_t=${Date.now()}`);
                            if (!dl.ok) throw new Error(`Download failed: ${dl.status}`);
                            await dl.blob();
                            if (!cancelled) setCheckKey(k => k + 1);
                        } catch (e: any) {
                            if (!cancelled) setDownloadError(e.message || 'Download failed');
                        } finally {
                            if (!cancelled) setIsDownloading(false);
                        }
                    }
                }
            } catch {
                if (!cancelled) setSrc('');
            }
        })();
        return () => { cancelled = true; };
    }, [videoId, checkKey]);

    // Manual retry button handler
    const downloadForPreview = async () => {
        hasTriedDownload.current = false;
        setCheckKey(k => k + 1);
    };

    return { src, thumbnailUrl, isDownloading, downloadError, downloadForPreview };
}

// ==================== Short Detail Player (expanded preview) ====================

const ShortDetailPlayer: React.FC<{
    short: GeneratedShort;
    videoId: string;
    omittedClips?: Set<number>;
    onToggleOmit?: (segIdx: number) => void;
    clipPadOverrides?: Map<string, { before: number; after: number }>;
    selectedClipForPad?: { shortId: string; segmentIndex: number } | null;
    onSelectClipForPad?: (shortId: string, segIdx: number) => void;
    onSetClipPad?: (shortId: string, segIdx: number, before: number, after: number) => void;
    clipBasket?: ClipReference[];
    onToggleBasket?: (segIdx: number) => void;
}> = ({ short, videoId, omittedClips, onToggleOmit, clipPadOverrides, selectedClipForPad, onSelectClipForPad, onSetClipPad, clipBasket, onToggleBasket }) => {
    const { src, thumbnailUrl, isDownloading, downloadError, downloadForPreview } = useLocalVideoSrc(videoId);
    const videoRef = useRef<HTMLVideoElement>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentClipIdx, setCurrentClipIdx] = useState(0);
    const [scrubProgress, setScrubProgress] = useState(0);
    const [currentTime, setCurrentTime] = useState(0);
    const animFrameRef = useRef<number>(0);
    const isDraggingRef = useRef(false);

    const totalDuration = short.segments.reduce((sum, s) => sum + (s.endTime - s.startTime), 0);
    const hasVideo = !!src;

    const formatSecs = (s: number) => {
        const m = Math.floor(s / 60);
        const sec = Math.floor(s % 60);
        return `${m}:${sec.toString().padStart(2, '0')}`;
    };

    const seekToProgress = (pct: number) => {
        const video = videoRef.current;
        if (!video) return;
        const targetTime = pct * totalDuration;
        let accumulated = 0;
        for (let i = 0; i < short.segments.length; i++) {
            const clipDur = short.segments[i].endTime - short.segments[i].startTime;
            if (accumulated + clipDur > targetTime || i === short.segments.length - 1) {
                const offset = Math.min(targetTime - accumulated, clipDur - 0.05);
                video.currentTime = short.segments[i].startTime + Math.max(0, offset);
                setCurrentClipIdx(i);
                setScrubProgress(pct);
                setCurrentTime(targetTime);
                break;
            }
            accumulated += clipDur;
        }
    };

    const handlePlayPause = () => {
        const video = videoRef.current;
        if (!video) return;
        if (isPlaying) {
            video.pause();
            cancelAnimationFrame(animFrameRef.current);
            setIsPlaying(false);
        } else {
            if (scrubProgress === 0) {
                video.currentTime = short.segments[0]?.startTime ?? 0;
                setCurrentClipIdx(0);
            }
            video.play().then(() => setIsPlaying(true)).catch(() => {});
        }
    };

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !isPlaying) return;
        let clipIdx = currentClipIdx;

        const tick = () => {
            if (!video || video.paused || isDraggingRef.current) return;
            const seg = short.segments[clipIdx];
            if (!seg) { video.pause(); setIsPlaying(false); return; }

            if (video.currentTime >= seg.endTime) {
                clipIdx++;
                if (clipIdx >= short.segments.length) {
                    video.pause(); setIsPlaying(false);
                    setScrubProgress(0); setCurrentTime(0); setCurrentClipIdx(0);
                    return;
                }
                setCurrentClipIdx(clipIdx);
                video.currentTime = short.segments[clipIdx].startTime;
            }

            let elapsed = 0;
            for (let i = 0; i < clipIdx; i++) elapsed += short.segments[i].endTime - short.segments[i].startTime;
            elapsed += video.currentTime - short.segments[clipIdx].startTime;
            setScrubProgress(totalDuration > 0 ? elapsed / totalDuration : 0);
            setCurrentTime(elapsed);
            animFrameRef.current = requestAnimationFrame(tick);
        };

        animFrameRef.current = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(animFrameRef.current);
    }, [isPlaying, currentClipIdx, short.segments, totalDuration]);

    const handleScrubMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        e.stopPropagation();
        isDraggingRef.current = true;
        const getRect = () => e.currentTarget.getBoundingClientRect();
        const apply = (clientX: number) => {
            const pct = Math.max(0, Math.min(1, (clientX - getRect().left) / getRect().width));
            seekToProgress(pct);
        };
        apply(e.clientX);
        const onMove = (me: MouseEvent) => apply(me.clientX);
        const onUp = () => { isDraggingRef.current = false; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    };

    const currentSeg = short.segments[currentClipIdx];

    return (
        <div className="bg-[#111] rounded-lg overflow-hidden border border-[#333]">
            <div className="relative bg-black" style={{ aspectRatio: '16/9' }}>
                {src === null && (
                    <div className="absolute inset-0 flex items-center justify-center text-gray-600 text-xs">Checking cache...</div>
                )}
                {src === '' && (
                    <>
                        {thumbnailUrl && <img src={thumbnailUrl} className="w-full h-full object-cover opacity-40" alt="" />}
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                            {isDownloading ? (
                                <span className="text-gray-300 text-xs animate-pulse">Downloading for preview...</span>
                            ) : downloadError ? (
                                <>
                                    <span className="text-red-400 text-[10px]">{downloadError}</span>
                                    <button onClick={downloadForPreview} className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs rounded font-medium shadow-lg">
                                        Retry Download
                                    </button>
                                </>
                            ) : (
                                <span className="text-gray-600 text-[10px]">Not cached — exports fine without this</span>
                            )}
                        </div>
                    </>
                )}
                {hasVideo && (
                    <>
                        <video ref={videoRef} src={src} className="w-full h-full object-contain" playsInline preload="auto" />
                        <button onClick={handlePlayPause} className="absolute inset-0 flex items-center justify-center group">
                            {!isPlaying && (
                                <div className="w-14 h-14 rounded-full bg-black/60 group-hover:bg-black/80 flex items-center justify-center shadow-xl transition-colors">
                                    <span className="text-white text-2xl ml-1">&#9654;</span>
                                </div>
                            )}
                        </button>
                    </>
                )}
                <div className="absolute top-2 left-2 bg-black/70 text-[10px] text-white px-2 py-0.5 rounded">
                    Clip {currentClipIdx + 1} / {short.segments.length}
                </div>
            </div>

            {/* Scrub bar + time — always visible */}
            <div className="px-3 pt-2 pb-1">
                <div
                    className={`relative h-3 bg-[#333] rounded-full group ${hasVideo ? 'cursor-pointer' : 'opacity-40'}`}
                    onMouseDown={hasVideo ? handleScrubMouseDown : undefined}
                >
                    <div className="absolute top-0 left-0 h-full bg-purple-500 rounded-full" style={{ width: `${scrubProgress * 100}%` }} />
                    {(() => {
                        let acc = 0;
                        return short.segments.slice(0, -1).map((seg, i) => {
                            acc += seg.endTime - seg.startTime;
                            const pct = totalDuration > 0 ? (acc / totalDuration) * 100 : 0;
                            return <div key={i} className="absolute top-0 bottom-0 w-0.5 bg-white/30" style={{ left: `${pct}%` }} />;
                        });
                    })()}
                    <div className="absolute top-1/2 -translate-y-1/2 w-3 h-3 bg-white rounded-full shadow opacity-0 group-hover:opacity-100 transition-opacity" style={{ left: `calc(${scrubProgress * 100}% - 6px)` }} />
                </div>
                <div className="flex justify-between text-[10px] text-gray-500 mt-1">
                    <span>{formatSecs(currentTime)}</span>
                    <span>{formatSecs(totalDuration)}</span>
                </div>
            </div>

            {currentSeg && (
                <div className="px-3 pb-1">
                    <p className="text-[11px] text-gray-400 line-clamp-2">{currentSeg.text}</p>
                </div>
            )}

            {/* Clip strip — omit toggles + per-clip pad selection */}
            {(onToggleOmit || onToggleBasket) && (
                <div className="px-3 pb-2 pt-1 border-t border-[#222] mt-1">
                    <div className="flex flex-wrap gap-1">
                        {short.segments.map((seg, si) => {
                            const isOmitted = omittedClips?.has(si) ?? false;
                            const inBasket = clipBasket?.some(c => c.shortId === short.id && c.segmentIndex === si) ?? false;
                            const padKey = `${short.id}_${si}`;
                            const override = clipPadOverrides?.get(padKey);
                            const isSelectedForPad = selectedClipForPad?.shortId === short.id && selectedClipForPad?.segmentIndex === si;
                            const hasPadOverride = override && (override.before > 0 || override.after > 0);

                            return (
                                <div key={si} className="flex flex-col gap-0.5">
                                    <div className="flex gap-0">
                                        {/* Omit toggle */}
                                        {onToggleOmit && (
                                            <button
                                                onClick={() => onToggleOmit(si)}
                                                className={`px-1.5 py-0.5 text-[9px] rounded-l border transition-colors ${isOmitted ? 'bg-red-900/30 border-red-500/40 text-red-400 line-through' : 'bg-[#222] border-[#444] text-gray-300 hover:border-gray-400'}`}
                                                title={isOmitted ? 'Include this clip' : 'Omit this clip'}
                                            >
                                                C{si + 1} {isOmitted ? '\u2717' : '\u2713'}
                                            </button>
                                        )}
                                        {/* Cart button — always shown */}
                                        {onToggleBasket && (
                                            <button
                                                onClick={() => onToggleBasket(si)}
                                                className={`px-1.5 py-0.5 text-[9px] border-t border-b transition-colors ${onToggleOmit ? '' : 'rounded-l'} ${inBasket ? 'bg-purple-600/30 border-purple-500/50 text-purple-300' : 'bg-[#222] border-[#444] text-gray-500 hover:text-purple-400 hover:border-purple-500/40'}`}
                                                title={inBasket ? 'Remove from cart' : 'Add to export cart'}
                                            >
                                                {inBasket ? '\u{1F6D2}' : '+\u{1F6D2}'}
                                            </button>
                                        )}
                                        {/* Pad selector button */}
                                        <button
                                            onClick={() => onSelectClipForPad?.(short.id, isSelectedForPad ? -1 : si)}
                                            className={`px-1 py-0.5 text-[9px] rounded-r border-t border-r border-b transition-colors ${isSelectedForPad ? 'bg-yellow-600/30 border-yellow-500/50 text-yellow-300' : hasPadOverride ? 'bg-yellow-900/20 border-yellow-700/40 text-yellow-500' : 'bg-[#222] border-[#444] text-gray-500 hover:text-yellow-400 hover:border-yellow-600/40'}`}
                                            title="Set word padding for this clip"
                                        >
                                            {hasPadOverride ? `±${(override!.before || 0) + (override!.after || 0)}` : '±'}
                                        </button>
                                    </div>
                                    {/* Inline pad editor for selected clip */}
                                    {isSelectedForPad && onSetClipPad && (
                                        <div className="flex items-center gap-1 bg-yellow-950/40 border border-yellow-700/30 rounded px-1.5 py-1 text-[9px]">
                                            <span className="text-yellow-500/70">before</span>
                                            <button onClick={() => onSetClipPad(short.id, si, Math.max(-5, (override?.before ?? 0) - 1), override?.after ?? 0)} className="w-3.5 h-3.5 flex items-center justify-center bg-[#333] rounded text-yellow-300 hover:bg-[#444]">-</button>
                                            <span className="w-3 text-center text-yellow-200">{override?.before ?? 0}</span>
                                            <button onClick={() => onSetClipPad(short.id, si, Math.min(5, (override?.before ?? 0) + 1), override?.after ?? 0)} className="w-3.5 h-3.5 flex items-center justify-center bg-[#333] rounded text-yellow-300 hover:bg-[#444]">+</button>
                                            <span className="text-yellow-500/70 ml-1">after</span>
                                            <button onClick={() => onSetClipPad(short.id, si, override?.before ?? 0, Math.max(-5, (override?.after ?? 0) - 1))} className="w-3.5 h-3.5 flex items-center justify-center bg-[#333] rounded text-yellow-300 hover:bg-[#444]">-</button>
                                            <span className="w-3 text-center text-yellow-200">{override?.after ?? 0}</span>
                                            <button onClick={() => onSetClipPad(short.id, si, override?.before ?? 0, Math.min(5, (override?.after ?? 0) + 1))} className="w-3.5 h-3.5 flex items-center justify-center bg-[#333] rounded text-yellow-300 hover:bg-[#444]">+</button>
                                            {(override?.before || override?.after) ? (
                                                <button onClick={() => onSetClipPad(short.id, si, 0, 0)} className="ml-1 text-[8px] text-red-400 hover:text-red-300">clr</button>
                                            ) : null}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
};

// ==================== Short Thumbnail Player ====================

const ShortThumbnailPlayer: React.FC<{
    short: GeneratedShort;
    videoId: string;
    shortIndex: number;
    omittedClips?: Set<number>;
    clipBasket: ClipReference[];
    clipPadOverrides: Map<string, { before: number; after: number }>;
    selectedClipForPad: { shortId: string; segmentIndex: number } | null;
    onToggleOmit: (segIdx: number) => void;
    onToggleBasket: (segIdx: number) => void;
    onSelectClipForPad: (shortId: string, segIdx: number) => void;
    onSetClipPad: (shortId: string, segIdx: number, before: number, after: number) => void;
    onAddAllToBasket: () => void;
}> = ({ short, videoId, shortIndex, omittedClips, clipBasket, clipPadOverrides, selectedClipForPad, onToggleOmit, onToggleBasket, onSelectClipForPad, onSetClipPad, onAddAllToBasket }) => {
    const { src, thumbnailUrl, isDownloading, downloadForPreview } = useLocalVideoSrc(videoId);
    const videoRef = useRef<HTMLVideoElement>(null);
    const stripRef = useRef<HTMLDivElement>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentClipIdx, setCurrentClipIdx] = useState(0);
    const [scrubProgress, setScrubProgress] = useState(0);
    const animFrameRef = useRef<number>(0);
    const [selectedSegIdx, setSelectedSegIdx] = useState<number | null>(null);
    const dragStartRef = useRef<{ x: number; time: number } | null>(null);

    const totalDuration = short.segments.reduce((sum, s) => sum + (s.endTime - s.startTime), 0);
    const hasVideo = !!src;

    const handlePlayPause = (e: React.MouseEvent) => {
        e.stopPropagation();
        const video = videoRef.current;
        if (!video) return;
        if (isPlaying) {
            video.pause();
            cancelAnimationFrame(animFrameRef.current);
            setIsPlaying(false);
        } else {
            setCurrentClipIdx(0);
            video.currentTime = short.segments[0].startTime;
            video.play().then(() => setIsPlaying(true)).catch(() => {});
        }
    };

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !isPlaying) return;
        let clipIdx = currentClipIdx;

        const tick = () => {
            if (!video || video.paused) return;
            const seg = short.segments[clipIdx];
            if (!seg) { video.pause(); setIsPlaying(false); return; }

            if (video.currentTime >= seg.endTime) {
                clipIdx++;
                if (clipIdx >= short.segments.length) {
                    video.pause(); setIsPlaying(false); setScrubProgress(0); setCurrentClipIdx(0); return;
                }
                setCurrentClipIdx(clipIdx);
                video.currentTime = short.segments[clipIdx].startTime;
            }

            let elapsed = 0;
            for (let i = 0; i < clipIdx; i++) elapsed += short.segments[i].endTime - short.segments[i].startTime;
            elapsed += video.currentTime - short.segments[clipIdx].startTime;
            setScrubProgress(totalDuration > 0 ? elapsed / totalDuration : 0);
            animFrameRef.current = requestAnimationFrame(tick);
        };

        animFrameRef.current = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(animFrameRef.current);
    }, [isPlaying, currentClipIdx, short.segments, totalDuration]);

    const scrubToProgress = (pct: number) => {
        const video = videoRef.current;
        if (!video) return;
        const targetTime = pct * totalDuration;
        let accumulated = 0;
        for (let i = 0; i < short.segments.length; i++) {
            const dur = short.segments[i].endTime - short.segments[i].startTime;
            if (accumulated + dur > targetTime || i === short.segments.length - 1) {
                video.currentTime = short.segments[i].startTime + Math.min(targetTime - accumulated, dur - 0.05);
                setCurrentClipIdx(i);
                setScrubProgress(pct);
                break;
            }
            accumulated += dur;
        }
    };

    const handleStripMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (!hasVideo) return;
        dragStartRef.current = { x: e.clientX, time: Date.now() };

        const onMouseMove = (ev: MouseEvent) => {
            if (!dragStartRef.current || !stripRef.current) return;
            const dx = Math.abs(ev.clientX - dragStartRef.current.x);
            if (dx > 4) {
                const rect = stripRef.current.getBoundingClientRect();
                scrubToProgress(Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)));
            }
        };

        const onMouseUp = (ev: MouseEvent) => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            if (!dragStartRef.current || !stripRef.current) return;
            const dx = Math.abs(ev.clientX - dragStartRef.current.x);
            const dt = Date.now() - dragStartRef.current.time;
            dragStartRef.current = null;

            if (dx < 5 && dt < 300) {
                // Click — find which segment was clicked
                const rect = stripRef.current.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
                let acc = 0;
                for (let i = 0; i < short.segments.length; i++) {
                    const dur = short.segments[i].endTime - short.segments[i].startTime;
                    const segPct = totalDuration > 0 ? dur / totalDuration : 1 / short.segments.length;
                    if (pct <= acc + segPct || i === short.segments.length - 1) {
                        setSelectedSegIdx(prev => prev === i ? null : i);
                        break;
                    }
                    acc += segPct;
                }
            }
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    };

    const selIdx = selectedSegIdx;
    const padKey = selIdx !== null ? `${short.id}_${selIdx}` : '';
    const override = clipPadOverrides.get(padKey);
    const isSelectedForPad = selIdx !== null && selectedClipForPad?.shortId === short.id && selectedClipForPad?.segmentIndex === selIdx;

    return (
        <div className="relative bg-black" style={{ aspectRatio: '16/9' }}>
            {thumbnailUrl && <img src={thumbnailUrl} className="absolute inset-0 w-full h-full object-cover" alt="" />}
            {hasVideo && (
                <video ref={videoRef} src={src} className="absolute inset-0 w-full h-full object-cover" playsInline preload="metadata" />
            )}
            {src === '' && (
                <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                    {isDownloading ? (
                        <span className="text-[9px] text-gray-300 bg-black/70 px-2 py-1 rounded animate-pulse">Downloading...</span>
                    ) : downloadError ? (
                        <button
                            onClick={e => { e.stopPropagation(); downloadForPreview(); }}
                            className="text-[9px] text-white bg-red-600/90 hover:bg-red-500 px-2 py-1 rounded shadow"
                        >
                            Retry
                        </button>
                    ) : null}
                </div>
            )}

            {hasVideo && !isPlaying && (
                <button onClick={handlePlayPause} className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/10 transition-colors group">
                    <div className="w-8 h-8 rounded-full bg-white/90 group-hover:bg-white flex items-center justify-center shadow">
                        <span className="text-black text-sm ml-0.5">&#9654;</span>
                    </div>
                </button>
            )}
            {isPlaying && <button onClick={handlePlayPause} className="absolute inset-0" />}

            {/* Action row for selected clip — floats just above the strip */}
            {selIdx !== null && (
                <div
                    className="absolute left-0 right-0 flex items-center gap-1 px-2 py-1 bg-black/85"
                    style={{ bottom: 24 }}
                    onClick={e => e.stopPropagation()}
                >
                    <span className="text-[9px] text-gray-400 font-mono mr-1">C{selIdx + 1}</span>
                    <button
                        onClick={() => onToggleOmit(selIdx)}
                        className={`px-1.5 py-0.5 text-[9px] rounded border transition-colors ${omittedClips?.has(selIdx) ? 'bg-red-900/40 border-red-500/50 text-red-400' : 'bg-[#222] border-[#444] text-gray-300 hover:border-red-500/40 hover:text-red-400'}`}
                    >
                        {omittedClips?.has(selIdx) ? '✕ Omitted' : 'Omit'}
                    </button>
                    <button
                        onClick={() => onToggleBasket(selIdx)}
                        className={`px-1.5 py-0.5 text-[9px] rounded border transition-colors ${clipBasket.some(c => c.shortId === short.id && c.segmentIndex === selIdx) ? 'bg-purple-600/30 border-purple-500/50 text-purple-300' : 'bg-[#222] border-[#444] text-gray-500 hover:border-purple-500/40 hover:text-purple-300'}`}
                    >
                        {clipBasket.some(c => c.shortId === short.id && c.segmentIndex === selIdx) ? '🛒 In Cart' : '+🛒'}
                    </button>
                    <button
                        onClick={() => onSelectClipForPad(short.id, isSelectedForPad ? -1 : selIdx)}
                        className={`px-1.5 py-0.5 text-[9px] rounded border transition-colors ${isSelectedForPad ? 'bg-yellow-600/30 border-yellow-500/50 text-yellow-300' : override && (override.before !== 0 || override.after !== 0) ? 'bg-yellow-900/20 border-yellow-700/40 text-yellow-500' : 'bg-[#222] border-[#444] text-gray-500 hover:text-yellow-400'}`}
                    >
                        {override && (override.before !== 0 || override.after !== 0) ? `±${(override.before || 0) + (override.after || 0)}` : '±w'}
                    </button>
                    {isSelectedForPad && (
                        <>
                            <button onClick={() => onSetClipPad(short.id, selIdx, Math.max(-5, (override?.before ?? 0) - 1), override?.after ?? 0)} className="w-4 h-4 flex items-center justify-center bg-[#333] rounded text-[9px] text-yellow-300">−</button>
                            <span className="w-4 text-center text-[9px] text-yellow-200">{override?.before ?? 0}</span>
                            <button onClick={() => onSetClipPad(short.id, selIdx, Math.min(5, (override?.before ?? 0) + 1), override?.after ?? 0)} className="w-4 h-4 flex items-center justify-center bg-[#333] rounded text-[9px] text-yellow-300">+</button>
                            <span className="text-gray-600 text-[9px]">/</span>
                            <button onClick={() => onSetClipPad(short.id, selIdx, override?.before ?? 0, Math.max(-5, (override?.after ?? 0) - 1))} className="w-4 h-4 flex items-center justify-center bg-[#333] rounded text-[9px] text-yellow-300">−</button>
                            <span className="w-4 text-center text-[9px] text-yellow-200">{override?.after ?? 0}</span>
                            <button onClick={() => onSetClipPad(short.id, selIdx, override?.before ?? 0, Math.min(5, (override?.after ?? 0) + 1))} className="w-4 h-4 flex items-center justify-center bg-[#333] rounded text-[9px] text-yellow-300">+</button>
                        </>
                    )}
                    <button onClick={() => setSelectedSegIdx(null)} className="ml-auto text-gray-600 hover:text-white text-[10px]">✕</button>
                </div>
            )}

            {/* Segmented timeline strip */}
            <div
                ref={stripRef}
                className="absolute bottom-0 left-0 right-0 h-6 cursor-pointer select-none"
                style={{ userSelect: 'none' }}
                onMouseDown={handleStripMouseDown}
            >
                {/* Segment blocks */}
                <div className="absolute inset-0 flex">
                    {short.segments.map((seg, i) => {
                        const dur = seg.endTime - seg.startTime;
                        const widthPct = totalDuration > 0 ? (dur / totalDuration) * 100 : 100 / short.segments.length;
                        const isOmitted = omittedClips?.has(i);
                        const inCart = clipBasket.some(c => c.shortId === short.id && c.segmentIndex === i);
                        const isSelected = selectedSegIdx === i;
                        let bg = 'bg-[#2a2a2a]';
                        if (isOmitted) bg = 'bg-red-900/60';
                        else if (inCart) bg = 'bg-purple-800/60';
                        else if (isSelected) bg = 'bg-[#444]';
                        return (
                            <div key={i} className={`${bg} h-full relative border-r border-black/40 transition-colors`} style={{ width: `${widthPct}%` }}>
                                <span className="absolute inset-0 flex items-center justify-center text-[8px] text-white/50 pointer-events-none select-none">{i + 1}</span>
                            </div>
                        );
                    })}
                </div>
                {/* Progress line */}
                <div className="absolute top-0 left-0 h-0.5 bg-purple-400 pointer-events-none" style={{ width: `${scrubProgress * 100}%` }} />
                {/* Playhead */}
                <div className="absolute top-0 bottom-0 w-0.5 bg-white/70 pointer-events-none" style={{ left: `${scrubProgress * 100}%` }} />
            </div>

            <div className="absolute top-1 right-1 bg-black/70 text-[9px] text-white px-1 py-0.5 rounded">
                {Math.round(totalDuration)}s
            </div>
        </div>
    );
};

// ==================== Main Component ====================

export const ContentLibraryPage: React.FC<{
    onNavigateToEditor?: () => void;
    onExportShort?: (short: GeneratedShort, onProgress?: (label: string, pct: number) => void) => Promise<void>;
    autoCenterOnImport?: boolean;
    onToggleAutoCenter?: (enabled: boolean) => void;
    project?: any;
    onProjectLoad?: (project: any) => void;
}> = ({ onNavigateToEditor, onExportShort, autoCenterOnImport = false, onToggleAutoCenter, project, onProjectLoad }) => {
    // State
    const [isExporting, setIsExporting] = useState(false);
    // Per-short export tracking so only the pressed card shows progress (not all).
    const [exportingShortId, setExportingShortId] = useState<string | null>(null);
    const [exportProgress, setExportProgress] = useState<{ label: string; pct: number } | null>(null);
    const [bundleProgress, setBundleProgress] = useState<string | null>(null);
    const [lastExportBundleId, setLastExportBundleId] = useState<string | null>(null);
    const [bundleUrlInput, setBundleUrlInput] = useState('');
    const importBundleInputRef = useRef<HTMLInputElement>(null);
    const localVideoInputRef = useRef<HTMLInputElement>(null);
    const [urlInput, setUrlInput] = useState('');
    const [importing, setImporting] = useState<ImportingVideo[]>([]);
    const [videos, setVideos] = useState<VideoRecord[]>([]);
    const [categories, setCategories] = useState<Category[]>([]);
    const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
    const [selectedSegments, setSelectedSegments] = useState<TranscriptSegment[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [filterCategory, setFilterCategory] = useState<string>('all');
    const [isLoading, setIsLoading] = useState(true);
    const [stats, setStats] = useState({ videoCount: 0, segmentCount: 0, categoryCount: 0, shortCount: 0 });
    const [serverVersion, setServerVersion] = useState<VibeCutBuildInfo | null>(null);
    const [serverVersionError, setServerVersionError] = useState('');

    // Category modal
    const [showCategoryModal, setShowCategoryModal] = useState(false);
    const [newCategoryName, setNewCategoryName] = useState('');
    const [newCategoryColor, setNewCategoryColor] = useState('#6366f1');

    // AI Search State
    const [activeTab, setActiveTab] = useState<'videos' | 'ai-search' | 'shorts' | 'trends' | 'branding'>('videos');
    const [aiSearchQuery, setAiSearchQuery] = useState('');
    const [aiSearchResults, setAiSearchResults] = useState<SearchResult[]>([]);
    const [isSearching, setIsSearching] = useState(false);
    const [generatedShorts, setGeneratedShorts] = useState<GeneratedShort[]>([]);

    // AI Cost tracking
    const [showCostPanel, setShowCostPanel] = useState(false);
    const [showShortcutsPanel, setShowShortcutsPanel] = useState(false);
    const [costTotal, setCostTotal] = useState(0);
    const [costLog, setCostLog] = useState<CostEntry[]>([]);

    useEffect(() => {
        let cancelled = false;
        fetch('/api/version')
            .then(res => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
            .then(data => {
                if (!cancelled) {
                    setServerVersion(data);
                    setServerVersionError('');
                }
            })
            .catch(err => {
                if (!cancelled) setServerVersionError(err.message || 'Backend version unavailable');
            });
        return () => { cancelled = true; };
    }, []);

    // Short Generation Modal
    const [showShortModal, setShowShortModal] = useState(false);
    const [shortTargetVideo, setShortTargetVideo] = useState<string | null>(null);
    const [shortPrompt, setShortPrompt] = useState('');
    const [shortDuration, setShortDuration] = useState(30);
    const [isGeneratingShort, setIsGeneratingShort] = useState(false);
    const [generatedShort, setGeneratedShort] = useState<GeneratedShort | null>(null);
    const [generatedShortsPreview, setGeneratedShortsPreview] = useState<GeneratedShort[]>([]);
    const [selectedShortIndex, setSelectedShortIndex] = useState<number | null>(null);
    // Discovery model picker for the Two-Round Auto flow. Persists across the session.
    const [autoDiscoveryModel, setAutoDiscoveryModel] = useState<string>(() => {
        try { return localStorage.getItem('vibecut-auto-discovery-model') || 'gemini-3.1-pro-preview'; }
        catch { return 'gemini-3.1-pro-preview'; }
    });
    useEffect(() => {
        try { localStorage.setItem('vibecut-auto-discovery-model', autoDiscoveryModel); } catch {}
    }, [autoDiscoveryModel]);

    // Local Codex (ChatGPT-login) readiness state.
    const [codexStatus, setCodexStatus] = useState<{ installed: boolean; loggedIn: boolean; detail?: string } | null>(null);
    const [codexChecking, setCodexChecking] = useState(false);
    const checkCodexStatus = async () => {
        setCodexChecking(true);
        try {
            const r = await fetch('/api/codex/status');
            const d = await r.json();
            setCodexStatus({ installed: !!d.installed, loggedIn: !!d.loggedIn, detail: d.detail });
            return d;
        } catch {
            setCodexStatus({ installed: false, loggedIn: false, detail: 'Could not reach the local server.' });
            return null;
        } finally {
            setCodexChecking(false);
        }
    };
    const connectCodex = async () => {
        try {
            const r = await fetch('/api/codex/login', { method: 'POST' });
            const d = await r.json();
            alert(d.message || 'A browser window should open to sign in to ChatGPT. After signing in, come back and click "Check again".');
        } catch (e: any) {
            alert('Could not start Codex sign-in: ' + (e.message || e));
        }
    };
    // Re-check Codex whenever the user selects it as the model.
    useEffect(() => {
        if (autoDiscoveryModel === 'codex') checkCodexStatus();
    }, [autoDiscoveryModel]);
    // Auto-select the only short when exactly one is generated/imported, so the
    // Export button appears immediately instead of requiring an extra click.
    useEffect(() => {
        if (generatedShortsPreview.length === 1 && selectedShortIndex === null) {
            setSelectedShortIndex(0);
        }
    }, [generatedShortsPreview, selectedShortIndex]);
    // "Export All" modal — shows clickable links per short. Browser popup blockers
    // block multiple window.open() calls from one user gesture, but anchor link
    // clicks (one per gesture) bypass blockers.
    const [exportAllModalShorts, setExportAllModalShorts] = useState<GeneratedShort[] | null>(null);
    const [exportAllOpenedIds, setExportAllOpenedIds] = useState<Set<string>>(new Set());
    // Per-stage progress for the Two-Round Auto flow. null when not running.
    const [twoRoundProgress, setTwoRoundProgress] = useState<{
        stage: 'extract' | 'discovery' | 'windows' | 'finalize' | 'done' | 'error';
        wordCount?: number;
        durationSeconds?: number;
        discoveryModel?: string;
        candidateCount?: number;
        finalizeModel?: string;
        shortCount?: number;
        discoveryMs?: number;
        finalizeMs?: number;
        startedAt: number;
        stageStartedAt: number;
        warning?: string;
        error?: string;
    } | null>(null);
    const [expandedBRoll, setExpandedBRoll] = useState<Record<number, boolean>>({});
    const [expandedKeywords, setExpandedKeywords] = useState<Record<number, boolean>>({});
    const [captionMode, setCaptionMode] = useState<'sentences' | 'words' | 'none'>('sentences');
    const [refinementPrompt, setRefinementPrompt] = useState('');
    const [selectedModel, setSelectedModel] = useState<string>('gemini-2.5-flash');
    const [socialModel, setSocialModel] = useState<string>('gemini-3.5-flash');
    const [bRollEnabled, setBRollEnabled] = useState(true);
    // When TRUE (default): the AI is told which existing shorts already exist so
    // it picks different moments. When FALSE: the AI ignores existing shorts and
    // can produce overlapping/duplicate narrative arcs — useful for re-doing the
    // same content with a different angle or different model.
    const [avoidDuplicates, setAvoidDuplicates] = useState(true);
    const [shortCount, setShortCount] = useState(10);
    const DEFAULT_EDITING_INSTRUCTIONS = `EDITING RULES (apply to EACH short):
1. HOOK (0-3s) — The clip MUST open with a scroll-stopping statement: provocative, emotional, surprising, or counterintuitive. This is the single most important factor. If a viewer wouldn't pause mid-scroll in the first 3 seconds, pick a different moment. Start the clip AT this statement, not before it — cut any preamble ("so", "as I was saying", "you know what", "and I think", throat-clearing).
2. BUILD & CONDENSE (middle) — Connect the strongest thoughts. AGGRESSIVELY cut dead air, tangents, filler, and restatements. Stitch together the speaker's best points to create a dense, fast-paced narrative. If they take 20 seconds to make a point that can be summarised in their own two 4-second sentences, jump-cut those two sentences together.
3. PAYOFF (end) — End on the PEAK: the mic-drop line, the emotional crescendo, the key insight landing. Cut IMMEDIATELY after the strongest statement. Never include trailing filler ("so yeah", "amen", "right?", softening, restating). The last 3 seconds should hit as hard as the first 3.
4. PRECISION TRIMMING — Start each clip at the exact moment compelling content begins. End at the exact peak. Common traps to avoid:
   - Including warm-up sentences before the hook
   - Trailing past the punchline into softening or restating
   - Including "and another thing..." transitions
   When in doubt, shorter and punchier beats longer and complete.
5. EMBRACE JUMP CUTS — To pack maximum value into the target duration, use 3 to 6 shorter clips stitched together. Do not rely on one long continuous block of speech. Jump cuts are highly engaging in short-form content; use them to skip the boring parts and connect the gold.
6. MINIMUM CLIP LENGTH — Each individual clip can be as short as 3 seconds, as long as it contains a complete, punchy thought or phrase.
7. CHRONOLOGICAL — Clips within each short must appear in the order they occur in the source.
8. TOTAL DURATION — All clips in each short combined ≈ target duration seconds.
9. DO NOT return transcript text — only return start/end times. The text will be filled in automatically.
10. PHRASE ANCHORS (REQUIRED) — For each clip, return the VERBATIM first 4-6 words (startPhrase) and last 4-6 words (endPhrase) exactly as they appear in the transcript.
11. KEYWORDS (optional) — If capacity allows, 2-4 pivotal words per clip: the turning point, key insight, emotional peak. Lowercase. Skip if uncertain.
12. B-ROLL SUGGESTIONS (optional) — Suggest stock footage for concrete nouns, actions, places, or emotions. Aim for at least one per clip.

PLATFORM STRATEGY:
Short-form algorithms (TikTok, YouTube Shorts, Reels) rank by retention rate and rewatch ratio. Clips that hook in <3 seconds, maintain tension throughout, and end with impact get promoted. Select moments that are SELF-CONTAINED — a viewer with zero context should immediately understand and be gripped.

GENRE-SPECIFIC STRATEGY:
- Sermons/faith content: emotional crescendos, counterintuitive theology, personal vulnerability, prophetic declarations, conviction
- Podcasts/interviews: hot takes, disagreements, surprising revelations, relatable stories, "I've never told anyone this"
- Lectures/educational: "aha" moments, counterintuitive facts, powerful analogies, myth-busting
- Motivational: universal truths, emotional breakthroughs, call-to-action moments
- General: emotional peaks, humor, controversy, vulnerability, universal relatability`;
    const [editingInstructions, setEditingInstructions] = useState<string>(DEFAULT_EDITING_INSTRUCTIONS);

    // Clip Assembly Workbench
    const [omittedClips, setOmittedClips] = useState<Map<string, Set<number>>>(new Map());
    const [clipBasket, setClipBasket] = useState<ClipReference[]>([]);
    const [wordPadBefore, setWordPadBefore] = useState(0);
    const [wordPadAfter, setWordPadAfter] = useState(0);
    const [assemblyMode, setAssemblyMode] = useState(false);
    // Per-clip padding overrides: key = `${shortId}_${segIdx}`, value = {before, after}
    const [clipPadOverrides, setClipPadOverrides] = useState<Map<string, { before: number; after: number }>>(new Map());
    // Selected clip for per-clip padding editor: {shortId, segmentIndex}
    const [selectedClipForPad, setSelectedClipForPad] = useState<{ shortId: string; segmentIndex: number } | null>(null);

    // External AI Input
    const [externalAiJson, setExternalAiJson] = useState('');
    const [isGeneratingPrompt, setIsGeneratingPrompt] = useState(false);
    const [discoveryResultJson, setDiscoveryResultJson] = useState('');
    const [discoveryCandidates, setDiscoveryCandidates] = useState<DiscoveryCandidate[]>([]);
    const [selectedDiscoveryRanks, setSelectedDiscoveryRanks] = useState<number[]>([]);
    const [windowPaddingSeconds, setWindowPaddingSeconds] = useState(10);
    const [twoRoundErrors, setTwoRoundErrors] = useState<string[]>([]);
    const [twoRoundWarnings, setTwoRoundWarnings] = useState<string[]>([]);
    const [lastWordWindowsText, setLastWordWindowsText] = useState('');
    const [repairPromptText, setRepairPromptText] = useState('');
    const [isTwoRoundBusy, setIsTwoRoundBusy] = useState(false);
    // Guided manual-flow step indicator for non-technical users:
    //  'copy'  → step 1: Copy the prompt (highlighted)
    //  'paste' → step 2: Paste the LLM's JSON result (paste box highlighted)
    //  'error' → something failed: Copy Repair Prompt highlighted
    const [manualStep, setManualStep] = useState<'copy' | 'paste' | 'error'>('copy');
    const [isAutoImporting, setIsAutoImporting] = useState(false);
    // Tracks the last JSON text we auto-attempted, so the debounced effect doesn't
    // re-run on the same content.
    const lastAutoAttemptRef = useRef('');

    // Social media packages (Phase 2 external-AI flow + in-app button)
    const [externalSocialJson, setExternalSocialJson] = useState('');
    const [isGeneratingSocialPrompt, setIsGeneratingSocialPrompt] = useState(false);
    const [isGeneratingSocial, setIsGeneratingSocial] = useState(false);
    const [expandedSocialShortIds, setExpandedSocialShortIds] = useState<Set<string>>(new Set());
    // Brand settings modal
    const [showBrandSettingsModal, setShowBrandSettingsModal] = useState(false);
    const [brandSettings, setBrandSettings] = useState<BrandSettings>(() => loadBrandSettings());
    const [showSettingsPanel, setShowSettingsPanel] = useState(false);
    // Inline branding edit state (used in the Branding tab, no modal needed)
    const [brandDraft, setBrandDraft] = useState<BrandSettings>(() => loadBrandSettings());
    const [brandSaved, setBrandSaved] = useState(false);
    const [regeneratingShortId, setRegeneratingShortId] = useState<string | null>(null);

    // Saved shorts files (on disk)
    const [savedShortsFileList, setSavedShortsFileList] = useState<SavedShortsInfo[]>([]);
    const [shortsSource, setShortsSource] = useState<'indexeddb' | string>('indexeddb');

    // Filler detection (kept for legacy compatibility)
    const [isDetectingFillers, setIsDetectingFillers] = useState(false);
    const [fillerStatus, setFillerStatus] = useState('');

    // AssemblyAI transcription
    const [useAssemblyAI, setUseAssemblyAI] = useState(true);
    const [hasAssemblyAIKey, setHasAssemblyAIKey] = useState(false);
    const [transcriptionJobs, setTranscriptionJobs] = useState<Map<string, { status: string; detail?: string }>>(new Map());

    // TTS Preview State
    const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
    const [previewClipIndex, setPreviewClipIndex] = useState(0);
    const [previewCaption, setPreviewCaption] = useState('');
    const [previewKeywords, setPreviewKeywords] = useState<KeywordEmphasis[]>([]);
    const previewStopRef = useRef(false);

    // Trends State
    const [trendState, setTrendState] = useState<TrendState>(getDefaultTrendState);
    const [trendPreSelected, setTrendPreSelected] = useState<TrendItem[]>([]);

    const handleRefreshTrends = async () => {
        setTrendState(prev => ({ ...prev, loading: true, error: null }));
        try {
            const items = await fetchAllTrends(trendState.activeFilters);
            // Save previous ranks for animations
            const previousRanks: Record<string, number> = {};
            for (const item of trendState.items) {
                previousRanks[item.id] = item.rank;
            }
            setTrendState(prev => ({
                ...prev,
                items,
                previousRanks,
                loading: false,
                lastFetched: Date.now(),
            }));
        } catch (err: any) {
            setTrendState(prev => ({ ...prev, loading: false, error: err.message }));
        }
    };

    const handleTrendFiltersChange = (filters: typeof trendState.activeFilters) => {
        setTrendState(prev => ({ ...prev, activeFilters: filters }));
    };

    // Auto-fetch when trends tab is first opened
    const trendsFetchedRef = useRef(false);
    useEffect(() => {
        if (activeTab === 'trends' && !trendsFetchedRef.current && trendState.items.length === 0) {
            trendsFetchedRef.current = true;
            handleRefreshTrends();
        }
    }, [activeTab]);

    // Re-fetch when filters change (if we already have data)
    useEffect(() => {
        if (activeTab === 'trends' && trendState.lastFetched) {
            handleRefreshTrends();
        }
    }, [trendState.activeFilters.source, trendState.activeFilters.category, trendState.activeFilters.region, trendState.activeFilters.timeRange]);

    // Group shorts by video for display
    const shortsByVideo = useMemo(() => {
        const groups: Record<string, GeneratedShort[]> = {};
        generatedShorts.forEach(short => {
            if (!groups[short.videoId]) groups[short.videoId] = [];
            groups[short.videoId].push(short);
        });
        return groups;
    }, [generatedShorts]);

    // Load data on mount
    useEffect(() => {
        loadData();
        initCostTracker().then(() => {
            setCostTotal(getSessionTotal());
            setCostLog(getSessionLog());
        });
        // Check AssemblyAI key availability
        fetch('/api/keys').then(r => r.json()).then(keys => {
            setHasAssemblyAIKey(!!keys.ASSEMBLYAI_API_KEY);
        }).catch(() => {});
    }, []);

    // Subscribe to cost updates
    useEffect(() => {
        const sync = () => { setCostTotal(getSessionTotal()); setCostLog(getSessionLog()); };
        onCostUpdate(sync);
        return () => offCostUpdate(sync);
    }, []);

    const loadData = async () => {
        setIsLoading(true);
        try {
            const [videosData, categoriesData, statsData, shortsData] = await Promise.all([
                contentDB.getAllVideos(),
                contentDB.getAllCategories(),
                contentDB.getStats(),
                contentDB.getAllShorts()
            ]);
            setVideos(videosData);
            setCategories(categoriesData);
            setStats(statsData);
            setGeneratedShorts(shortsData);
        } catch (err) {
            console.error('Failed to load data:', err);
        }
        setIsLoading(false);
    };

    // Load segments when video selected
    useEffect(() => {
        if (selectedVideoId) {
            contentDB.getSegmentsByVideoId(selectedVideoId).then(setSelectedSegments);
        } else {
            setSelectedSegments([]);
        }
    }, [selectedVideoId]);

    // ==================== AI Search ====================

    const handleAiSearch = async () => {
        if (!aiSearchQuery.trim() || videos.length === 0) return;

        setIsSearching(true);
        setAiSearchResults([]);

        try {
            const results = await searchTranscripts(aiSearchQuery);
            setAiSearchResults(results);
        } catch (err: any) {
            console.error('AI Search error:', err);
            alert('Search failed: ' + err.message);
        }

        setIsSearching(false);
    };

    // Regenerate just ONE short in the preview grid (per-short cost, not full batch).
    const [regeneratingShortIdx, setRegeneratingShortIdx] = useState<number | null>(null);
    // Copy-paste per-short regen: which card's regen panel is open, and its paste box text.
    const [regenPanelIdx, setRegenPanelIdx] = useState<number | null>(null);
    const [regenPasteText, setRegenPasteText] = useState('');
    const regenLastAttemptRef = useRef('');

    // Build the exclude-range list for a regen of short `idx` (every OTHER short's range).
    const buildRegenExcludeRanges = (idx: number) => {
        if (!avoidDuplicates) return [] as Array<{ title?: string; startTime: number; endTime: number }>;
        return generatedShortsPreview
            .map((s, i) => ({
                title: s.title,
                startTime: s.segments[0]?.startTime ?? 0,
                endTime: s.segments[s.segments.length - 1]?.endTime ?? 0,
                _self: i === idx,
            }))
            .filter(s => !s._self)
            .map(({ title, startTime, endTime }) => ({ title, startTime, endTime }));
    };

    // Replace short `idx` in the preview with a freshly-imported single short.
    const applyRegeneratedShort = (idx: number, replacement: GeneratedShort) => {
        setGeneratedShortsPreview(prev => prev.map((s, i) => i === idx ? replacement : s));
    };

    // COPY-PASTE regen: open the panel for this card and copy a one-short prompt.
    const handleRegenCopyPrompt = async (idx: number) => {
        if (!shortTargetVideo) return;
        try {
            const words = await getTwoRoundTranscriptWords();
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title || 'Untitled source';
            const prompt = buildSingleShortRegenPrompt({
                sourceTitle: videoTitle,
                words,
                userFocus: shortPrompt,
                targetDuration: shortDuration,
                editingInstructions: editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined,
                excludeRanges: buildRegenExcludeRanges(idx),
            });
            const copied = await copyTextToClipboard(prompt);
            setRegenPanelIdx(idx);
            setRegenPasteText('');
            regenLastAttemptRef.current = '';
            if (!copied) {
                console.log('Regen prompt:\n', prompt);
                alert('Could not copy automatically — the prompt has been logged to the browser console.');
            }
        } catch (err: any) {
            alert('Could not build regenerate prompt: ' + (err.message || err));
        }
    };

    // COPY-PASTE regen: import the pasted single short and swap it into the card.
    const tryImportRegenPaste = async (idx: number, silent: boolean): Promise<boolean> => {
        if (!shortTargetVideo || !regenPasteText.trim()) return false;
        try {
            const result = await importManualShort(shortTargetVideo, regenPasteText, shortPrompt || 'Regen (copy-paste)');
            const replacement = result.success ? (result.shorts?.[0] || result.short) : null;
            if (replacement) {
                applyRegeneratedShort(idx, replacement);
                setRegenPanelIdx(null);
                setRegenPasteText('');
                return true;
            }
            if (!silent) alert('That JSON couldn\'t be imported. Make sure you pasted the AI\'s full reply (it should start with { and contain "shorts").');
            return false;
        } catch (err: any) {
            if (!silent) alert('Import failed: ' + (err.message || err));
            return false;
        }
    };

    // Auto-import when the user pastes JSON into the open regen panel (debounced).
    useEffect(() => {
        if (regenPanelIdx === null) return;
        const text = regenPasteText.trim();
        if (!text || text === regenLastAttemptRef.current) return;
        const cleaned = text.replace(/```json|```/gi, '').trim();
        const looksComplete = (cleaned.startsWith('{') && cleaned.endsWith('}')) || (cleaned.startsWith('[') && cleaned.endsWith(']'));
        if (!looksComplete) return;
        const timer = setTimeout(() => {
            regenLastAttemptRef.current = text;
            tryImportRegenPaste(regenPanelIdx, true);
        }, 600);
        return () => clearTimeout(timer);
    }, [regenPasteText, regenPanelIdx]);

    // Server-side regen (one click). modelOverride lets the caller force a model
    // (e.g. 'codex' for the local ChatGPT-login path) instead of the selected one.
    const handleRegenerateShortApi = async (idx: number, modelOverride?: string) => {
        const target = generatedShortsPreview[idx];
        if (!target || !shortTargetVideo) return;
        if (regeneratingShortIdx !== null) return;
        setRegeneratingShortIdx(idx);
        try {
            const segments = await contentDB.getSegmentsByVideoId(shortTargetVideo);
            if (segments.length === 0) throw new Error('No transcript found for this video.');
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title || 'Untitled source';
            // Build the exclude-list for the LLM. When avoidDuplicates is ON we
            // exclude every OTHER short in the preview (so we don't regenerate the
            // same arc twice). When OFF, we pass an empty list — the LLM is free
            // to revisit overlapping ground, useful for trying a different angle
            // on the same moment.
            const existing = !avoidDuplicates ? [] : generatedShortsPreview.map((s, i) => {
                const firstClip = s.segments[0];
                const lastClip = s.segments[s.segments.length - 1];
                return {
                    title: s.title,
                    startTime: firstClip?.startTime ?? 0,
                    endTime: lastClip?.endTime ?? 0,
                    excludeSelf: i === idx, // never tell the LLM about the slot we're replacing
                };
            }).filter(s => !s.excludeSelf);

            const resp = await fetch('/api/ai/regenerate-short', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    transcript: segments,
                    sourceTitle: videoTitle,
                    userFocus: shortPrompt || undefined,
                    targetDuration: shortDuration,
                    editingInstructions: editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined,
                    model: modelOverride || autoDiscoveryModel,
                    // Per-short regenerate ALWAYS excludes the OTHER shorts in the
                    // preview (otherwise we'd produce the same short again). The
                    // avoidDuplicates toggle still applies to the cross-batch dedup
                    // controlled higher up — here we only filter the active preview.
                    existingShorts: existing,
                }),
            });
            const data = await resp.json();
            if (!resp.ok || !data.short) throw new Error(data.error || `HTTP ${resp.status}`);

            // Import the single replacement short into a GeneratedShort, then swap it in.
            const jsonString = JSON.stringify({ shorts: [data.short] });
            const result = await importManualShort(shortTargetVideo, jsonString, shortPrompt || `Regen via ${data.model}`);
            if (!result.success) throw new Error(result.error || 'Import failed');
            const replacement = result.shorts?.[0] || result.short;
            if (!replacement) throw new Error('Regenerated short had no usable data');

            applyRegeneratedShort(idx, replacement);
            setRegenPanelIdx(null);
            setRegenPasteText('');
            console.log(`[regen] Replaced short #${idx + 1} with "${replacement.title}" (${data.elapsedMs}ms via ${data.model})`);
        } catch (err: any) {
            console.error('[regen] error:', err);
            const msg = String(err?.message || err);
            if (msg.includes('CODEX_NOT_LOGGED_IN')) {
                if (confirm('Codex isn\'t connected to your ChatGPT account yet. Open the sign-in now?')) connectCodex();
            } else if (msg.includes('CODEX_NOT_INSTALLED')) {
                alert('Codex isn\'t installed yet. Close the app and run START.sh again — it installs Codex automatically.');
            } else {
                alert('Regenerate failed: ' + msg);
            }
        } finally {
            setRegeneratingShortIdx(null);
        }
    };

    const handleGenerateShort = async () => {
        if (!shortTargetVideo) return;

        // Capture the target video ID and title at the start of the request so we
        // can't accidentally use a different video's transcript if the user switches
        // videos mid-generation. Used everywhere below instead of `shortTargetVideo`.
        const requestVideoId = shortTargetVideo;
        const requestVideoRecord = videos.find(v => v.id === requestVideoId);
        if (!requestVideoRecord) {
            alert('Selected video not found. Refresh and try again.');
            return;
        }
        const requestVideoTitle = requestVideoRecord.title || 'Untitled source';

        setIsGeneratingShort(true);
        setGeneratedShort(null);
        setGeneratedShortsPreview([]);
        setSelectedShortIndex(null);
        setExpandedBRoll({});
        setExpandedKeywords({});

        try {
            // Find existing shorts for THIS video to avoid duplication — but skip
            // collecting them entirely when the "Avoid duplicates" toggle is off,
            // so the model is free to re-cover the same narrative arcs.
            const existingShorts = !avoidDuplicates ? [] : generatedShorts
                .filter(s => s.videoId === requestVideoId)
                .map(s => ({
                    title: s.title,
                    startTime: s.segments[0]?.startTime || 0,
                    endTime: s.segments[s.segments.length - 1]?.endTime || 0
                }));

            let result;
            // Auto path is now the ONLY path — legacy single-shot generate is gone.
            // (Was: selectedModel === 'auto:two-round' branch.)
            if (true) {
                // Two-round auto path: server streams progress via SSE so the UI can show
                // each stage live. We parse the stream, drive `twoRoundProgress` state,
                // then call importManualShort with the final shorts to reuse the existing flow.
                const segments = await contentDB.getSegmentsByVideoId(requestVideoId);
                if (segments.length === 0) {
                    throw new Error(`No transcript found for "${requestVideoTitle}". Transcribe it first.`);
                }
                // Safety check: if every segment's videoId is set, verify they all match.
                // Defends against any contentDB regression that might return mixed results.
                const mismatched = segments.filter((s: any) => s.videoId && s.videoId !== requestVideoId);
                if (mismatched.length > 0) {
                    throw new Error(`Transcript integrity error: ${mismatched.length} segments belong to a different video.`);
                }
                const videoTitle = requestVideoTitle;
                const startedAt = Date.now();
                setTwoRoundProgress({ stage: 'extract', startedAt, stageStartedAt: startedAt });

                // High-context models (Gemini 3.x, Gemini 2.5, GPT-5, Kimi K2…) fit the
                // entire word-timed transcript in one prompt, so we skip the discovery
                // round entirely — same quality, ~50% faster, fewer tokens.
                const isHighContext =
                    autoDiscoveryModel === 'codex' ||
                    /^gemini-3/i.test(autoDiscoveryModel) ||
                    autoDiscoveryModel === 'gemini-2.5-pro' ||
                    autoDiscoveryModel === 'gemini-2.5-flash' ||
                    /^gpt-5/i.test(autoDiscoveryModel) ||
                    /^kimi-k2/i.test(autoDiscoveryModel);
                const endpoint = isHighContext ? '/api/ai/single-round/auto' : '/api/ai/two-round/auto';
                const requestBody = isHighContext
                    ? {
                        transcript: segments,
                        sourceTitle: videoTitle,
                        userFocus: shortPrompt || undefined,
                        targetDuration: shortDuration,
                        requestedShortCount: shortCount,
                        editingInstructions: editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined,
                        model: autoDiscoveryModel,
                      }
                    : {
                        transcript: segments,
                        sourceTitle: videoTitle,
                        userFocus: shortPrompt || undefined,
                        targetDuration: shortDuration,
                        requestedShortCount: shortCount,
                        editingInstructions: editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined,
                        discoveryModel: autoDiscoveryModel,
                      };
                const resp = await fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(requestBody),
                });
                if (!resp.ok || !resp.body) {
                    const errText = await resp.text().catch(() => '');
                    throw new Error(`Two-round request failed (${resp.status}): ${errText.slice(0, 200)}`);
                }

                const reader = resp.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                let finalData: any = null;
                let streamError: string | null = null;

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    // Parse SSE events: separated by blank lines. Normalise CRLF first
                    // because proxies may rewrite newlines.
                    const normalised = buffer.replace(/\r\n/g, '\n');
                    const parts = normalised.split('\n\n');
                    buffer = parts.pop() || '';
                    for (const part of parts) {
                        const dataLine = part.split('\n').find(l => l.startsWith('data: '));
                        if (!dataLine) continue;
                        try {
                            const evt = JSON.parse(dataLine.slice(6));
                            // Update progress UI per stage
                            setTwoRoundProgress(prev => {
                                const base = prev || { stage: 'extract' as const, startedAt, stageStartedAt: startedAt };
                                switch (evt.stage) {
                                    case 'extract':
                                        return { ...base, stage: 'extract', stageStartedAt: Date.now() };
                                    case 'extract_done':
                                        return { ...base, wordCount: evt.wordCount, durationSeconds: evt.durationSeconds };
                                    case 'discovery_start':
                                        return { ...base, stage: 'discovery', stageStartedAt: Date.now(), discoveryModel: evt.model, discoveryCached: !!evt.cached };
                                    case 'discovery_done':
                                        return { ...base, discoveryMs: evt.elapsedMs, candidateCount: evt.candidates?.length, discoveryCached: !!evt.cached };
                                    case 'windows':
                                        return { ...base, stage: 'windows', stageStartedAt: Date.now() };
                                    case 'windows_warning':
                                        return { ...base, warning: evt.warning };
                                    case 'finalize_start':
                                        return { ...base, stage: 'finalize', stageStartedAt: Date.now(), finalizeModel: evt.model, shortCount: evt.shortCount };
                                    case 'finalize_done':
                                        return { ...base, finalizeMs: evt.elapsedMs };
                                    case 'done':
                                        return { ...base, stage: 'done' };
                                    case 'error':
                                        return { ...base, stage: 'error', error: evt.error };
                                }
                                return base;
                            });
                            if (evt.stage === 'done') finalData = evt;
                            if (evt.stage === 'error') streamError = evt.error || 'Unknown error';
                        } catch (parseErr) {
                            console.warn('[two-round] failed to parse SSE event:', dataLine, parseErr);
                        }
                    }
                }

                if (streamError) throw new Error(streamError);
                if (!finalData?.shorts?.length) throw new Error('Two-round stream ended without a final result');

                if (finalData.warnings?.length) console.warn('[two-round] warnings:', finalData.warnings);
                const jsonString = JSON.stringify({ shorts: finalData.shorts });
                result = await importManualShort(
                    requestVideoId,
                    jsonString,
                    shortPrompt || `Auto (${finalData.models?.discovery || 'deepseek'} → ${finalData.models?.finalize || 'gemini'})`,
                );
                // If the user switched videos while we were generating, silently bail.
                // The work isn't lost (it's saved by importManualShort) but we don't pollute
                // the UI for the now-active different video.
                if (shortTargetVideo !== requestVideoId) {
                    console.warn(`[two-round] Aborting UI update — user switched from ${requestVideoId} to ${shortTargetVideo} during generation`);
                    setTwoRoundProgress(null);
                    return;
                }
                // Keep progress visible briefly so user sees the "done" tick, then clear
                setTimeout(() => setTwoRoundProgress(null), 2500);
            } else {
                result = await generateShort(requestVideoId, shortPrompt, shortDuration, undefined, existingShorts, selectedModel, editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined, bRollEnabled, shortCount);
                if (shortTargetVideo !== requestVideoId) {
                    console.warn(`[generate] User switched videos during generation; not updating UI for stale request`);
                    return;
                }
            }
            if (result.success) {
                const allGenerated = result.shorts || (result.short ? [result.short] : []);
                if (allGenerated.length > 0) {
                    setGeneratedShortsPreview(allGenerated);
                    setGeneratedShort(allGenerated[0]); // Keep first as fallback
                    loadData(); // Refresh shorts list
                    // Auto-save shorts to file (use the request's captured ID, not current state)
                    contentDB.getAllShorts().then(allShorts => {
                        const videoShorts = allShorts.filter(s => s.videoId === requestVideoId);
                        saveShortsToFile(requestVideoId, requestVideoTitle, videoShorts).catch(e => console.warn('Shorts file save failed:', e));
                    });
                } else {
                    alert('No shorts generated');
                }
            } else {
                alert('Failed to generate short: ' + (result.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Short generation error:', err);
            alert('Generation failed: ' + err.message);
            // Clear progress UI on error after a short delay so the user can see what stage failed
            setTimeout(() => setTwoRoundProgress(null), 4000);
        }

        setIsGeneratingShort(false);
    };

    const handleCopyPrompt = async () => {
        if (!shortTargetVideo) return;
        setIsGeneratingPrompt(true);
        try {
            // Honour the "Avoid duplicates" toggle: when off, send an empty list
            // so the model can re-cover existing narrative arcs.
            const existingShorts = !avoidDuplicates ? [] : generatedShorts
                .filter(s => s.videoId === shortTargetVideo)
                .map(s => ({
                    title: s.title,
                    startTime: s.segments[0]?.startTime || 0,
                    endTime: s.segments[s.segments.length - 1]?.endTime || 0
                }));

            const result = await buildShortPrompt(shortTargetVideo, shortPrompt, shortDuration, refinementPrompt, existingShorts, editingInstructions !== DEFAULT_EDITING_INSTRUCTIONS ? editingInstructions : undefined, bRollEnabled, shortCount);
            if (result.success && result.prompt) {
                // Try Clipboard API first, fall back to execCommand for permission-denied contexts
                let copied = false;
                try {
                    await navigator.clipboard.writeText(result.prompt);
                    copied = true;
                } catch {
                    // Fallback: textarea + execCommand
                    const ta = document.createElement('textarea');
                    ta.value = result.prompt;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    copied = document.execCommand('copy');
                    document.body.removeChild(ta);
                }
                if (copied) {
                    alert("Prompt copied to clipboard! Paste this into ChatGPT or Claude.");
                } else {
                    console.log('Generated prompt:\n', result.prompt);
                    alert("Could not copy to clipboard. The prompt has been logged to the browser console (F12) — you can copy it from there.");
                }
            } else {
                alert('Failed to generate prompt: ' + (result.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Prompt generation error:', err);
            alert('Generation failed: ' + err.message);
        }
        setIsGeneratingPrompt(false);
    };

    const copyTextToClipboard = async (text: string): Promise<boolean> => {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const copied = document.execCommand('copy');
            document.body.removeChild(ta);
            return copied;
        }
    };

    const getTwoRoundTranscriptWords = async () => {
        if (!shortTargetVideo) throw new Error('Choose a source video first.');
        const segments = await contentDB.getSegmentsByVideoId(shortTargetVideo);
        const { words, errors } = extractTimedWords(segments);
        // Only treat as fatal if NO usable words were extracted. Minor per-word
        // issues (missing text on a single entry, zero-duration artifacts) are
        // common and shouldn't block the entire prompt build.
        if (words.length === 0) {
            const detail = errors.length > 0 ? `\n\nDetails:\n${errors.slice(0, 6).join('\n')}` : '';
            throw new Error(`No usable word-level timings found in this video's transcript.${detail}`);
        }
        if (errors.length > 0) {
            console.warn(`[Transcript] ${errors.length} non-fatal per-word issue(s); proceeding with ${words.length} usable words.`);
        }
        return words;
    };

    /**
     * One-step manual flow: build a single prompt that produces finished shorts
     * directly (no candidate-picking round). Use with any 200K+ context LLM —
     * Gemini 3.x, GPT-5, Claude 4.x, Kimi K2. The importer derives karaoke
     * timings from the source transcript automatically.
     */
    const handleCopySinglePrompt = async () => {
        if (!shortTargetVideo) return;
        setIsTwoRoundBusy(true);
        setTwoRoundErrors([]);
        setTwoRoundWarnings([]);
        setRepairPromptText('');
        try {
            const words = await getTwoRoundTranscriptWords();
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title || 'Untitled source';
            const prompt = buildSinglePrompt({
                sourceTitle: videoTitle,
                words,
                userFocus: shortPrompt,
                targetDuration: shortDuration,
                requestedShortCount: shortCount,
                editingInstructions,
            });
            const copied = await copyTextToClipboard(prompt);
            if (copied) {
                // Advance the guided flow to step 2 — highlight the paste box.
                setManualStep('paste');
                lastAutoAttemptRef.current = ''; // allow auto-import of the next paste
            } else {
                console.log('Single prompt:\n', prompt);
                alert('Could not copy automatically. The prompt has been logged to the browser console — copy it from there.');
            }
        } catch (err: any) {
            setTwoRoundErrors([err.message || 'Failed to build single prompt']);
            alert('Could not build single prompt: ' + (err.message || 'Unknown error'));
        } finally {
            setIsTwoRoundBusy(false);
        }
    };

    const handleCopyDiscoveryPrompt = async () => {
        if (!shortTargetVideo) return;
        setIsTwoRoundBusy(true);
        setTwoRoundErrors([]);
        setTwoRoundWarnings([]);
        setRepairPromptText('');
        try {
            const words = await getTwoRoundTranscriptWords();
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title || 'Untitled source';
            const prompt = buildDiscoveryPrompt({
                sourceTitle: videoTitle,
                readableTranscript: buildReadableTranscript(words),
                userFocus: shortPrompt,
                targetDuration: shortDuration,
                requestedShortCount: shortCount,
                candidateCount: shortCount,
                editingInstructions
            });
            const copied = await copyTextToClipboard(prompt);
            alert(copied ? 'Discovery prompt copied. Paste it into ChatGPT.' : 'Could not copy. The prompt has been logged to the console.');
            if (!copied) console.log('Discovery prompt:\n', prompt);
        } catch (err: any) {
            setTwoRoundErrors([err.message || 'Failed to build discovery prompt']);
            alert('Could not build discovery prompt: ' + (err.message || 'Unknown error'));
        } finally {
            setIsTwoRoundBusy(false);
        }
    };

    const handleParseDiscoveryResult = () => {
        const result = parseDiscoveryResult(discoveryResultJson);
        setDiscoveryCandidates(result.candidates);
        setSelectedDiscoveryRanks(result.candidates.slice(0, shortCount).map(candidate => candidate.rank));
        setTwoRoundErrors(result.errors);
        setTwoRoundWarnings([]);
        setRepairPromptText('');
    };

    const handleUseTopThreeCandidates = () => {
        setSelectedDiscoveryRanks(discoveryCandidates.slice(0, shortCount).map(candidate => candidate.rank));
    };

    const toggleDiscoveryCandidate = (rank: number) => {
        setSelectedDiscoveryRanks(prev => {
            if (prev.includes(rank)) return prev.filter(r => r !== rank);
            return [...prev, rank].sort((a, b) => a - b);
        });
    };

    const buildSelectedTwoRoundWindows = async () => {
        const words = await getTwoRoundTranscriptWords();
        const { windows, warnings } = buildCandidateWindows(words, discoveryCandidates, selectedDiscoveryRanks, windowPaddingSeconds);
        const wordWindowsText = formatWordWindows(windows);
        setTwoRoundWarnings(warnings);
        setLastWordWindowsText(wordWindowsText);
        return { windows, warnings, wordWindowsText };
    };

    const handleCopyFinalJsonPrompt = async () => {
        if (!shortTargetVideo) return;
        if (selectedDiscoveryRanks.length !== shortCount) {
            setTwoRoundErrors([`Select exactly ${shortCount} discovery candidate${shortCount === 1 ? '' : 's'} before building the final JSON prompt.`]);
            return;
        }
        setIsTwoRoundBusy(true);
        setTwoRoundErrors([]);
        setRepairPromptText('');
        try {
            const { wordWindowsText } = await buildSelectedTwoRoundWindows();
            const selectedCandidates = discoveryCandidates.filter(candidate => selectedDiscoveryRanks.includes(candidate.rank));
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title || 'Untitled source';
            const prompt = buildFinalJsonPrompt({
                sourceTitle: videoTitle,
                selectedCandidates,
                wordWindowsText,
                targetDuration: shortDuration,
                requestedShortCount: shortCount,
                editingInstructions
            });
            const copied = await copyTextToClipboard(prompt);
            if (copied) {
                setManualStep('paste');
                lastAutoAttemptRef.current = '';
            } else {
                console.log('Final JSON prompt:\n', prompt);
                alert('Could not copy automatically. The prompt has been logged to the browser console.');
            }
        } catch (err: any) {
            setTwoRoundErrors([err.message || 'Failed to build final JSON prompt']);
            alert('Could not build final JSON prompt: ' + (err.message || 'Unknown error'));
        } finally {
            setIsTwoRoundBusy(false);
        }
    };

    const handleValidateTwoRoundJson = async (showAlert = true) => {
        if (!externalAiJson.trim()) return;
        const validation = validateVibeCutShortJson(externalAiJson, {
            expectedShortCount: shortCount,
            targetDuration: shortDuration
        });
        setTwoRoundErrors(validation.errors);
        if (validation.valid) {
            setRepairPromptText('');
            if (showAlert) alert('JSON is valid and ready to import.');
            return true;
        }

        let relevantTranscriptWindow = lastWordWindowsText;
        if (!relevantTranscriptWindow && discoveryCandidates.length > 0 && selectedDiscoveryRanks.length > 0) {
            try {
                const built = await buildSelectedTwoRoundWindows();
                relevantTranscriptWindow = built.wordWindowsText;
            } catch {
                relevantTranscriptWindow = '';
            }
        }

        const repairPrompt = buildRepairPrompt({
            errors: validation.errors,
            brokenJson: externalAiJson,
            relevantTranscriptWindow,
            expectedShortCount: shortCount,
            targetDuration: shortDuration
        });
        setRepairPromptText(repairPrompt);
        if (showAlert) alert(`JSON failed validation with ${validation.errors.length} issue${validation.errors.length === 1 ? '' : 's'}.`);
        return false;
    };

    const handleCopyRepairPrompt = async () => {
        if (!repairPromptText) return;
        const copied = await copyTextToClipboard(repairPromptText);
        alert(copied ? 'Repair prompt copied. Paste it into ChatGPT.' : 'Could not copy. The repair prompt has been logged to the console.');
        if (!copied) console.log('Repair prompt:\n', repairPromptText);
    };

    // Core import routine shared by the manual button AND the automatic paste flow.
    // Returns true on success. On failure, builds the repair prompt and flips the
    // guided flow to the 'error' step (so the Copy Repair Prompt button highlights).
    const tryImportPastedJson = async (opts: { silent?: boolean } = {}): Promise<boolean> => {
        const { silent = false } = opts;
        if (!shortTargetVideo || !externalAiJson.trim()) return false;
        try {
            const result = await importManualShort(shortTargetVideo, externalAiJson, shortPrompt || "External AI (Manual Import)");
            if (result.success) {
                const allImported = result.shorts || (result.short ? [result.short] : []);
                if (allImported.length > 0) {
                    setGeneratedShortsPreview(allImported);
                    setGeneratedShort(allImported[0]);
                    setSelectedShortIndex(null);
                    setExternalAiJson('');
                    setTwoRoundErrors([]);
                    setTwoRoundWarnings([]);
                    setRepairPromptText('');
                    setManualStep('copy'); // reset guided flow for next time
                    loadData();
                    const videoRecord = videos.find(v => v.id === shortTargetVideo);
                    contentDB.getAllShorts().then(allShorts => {
                        const videoShorts = allShorts.filter(s => s.videoId === shortTargetVideo);
                        saveShortsToFile(shortTargetVideo, videoRecord?.title || shortTargetVideo, videoShorts).catch(e => console.warn('Shorts file save failed:', e));
                    });
                    return true;
                }
                // success but no shorts — treat as failure for the guided flow
            }
            // FAILED — build a repair prompt and flip to the error step so the
            // "Copy Repair Prompt" button lights up as the clear next action.
            await handleValidateTwoRoundJson(false);
            setManualStep('error');
            if (!silent) alert('That JSON couldn\'t be imported. Click the highlighted "Copy Repair Prompt" button, paste it back into your AI, then paste the corrected result here.');
            return false;
        } catch (err: any) {
            console.error('JSON import error:', err);
            await handleValidateTwoRoundJson(false).catch(() => {});
            setManualStep('error');
            if (!silent) alert('Import failed: ' + err.message);
            return false;
        }
    };

    const handleImportJson = async () => {
        await tryImportPastedJson({ silent: false });
    };

    // Auto-validate + auto-import when the user pastes JSON (debounced). This removes
    // the need for a layman to know they must click Validate then Import — they just
    // paste and it happens. On error the guided flow highlights the repair button.
    useEffect(() => {
        const text = externalAiJson.trim();
        if (!text || !shortTargetVideo) return;
        if (text === lastAutoAttemptRef.current) return; // don't retry identical text
        // Only attempt once it plausibly looks like a complete JSON payload.
        const cleaned = text.replace(/```json|```/gi, '').trim();
        const looksComplete =
            (cleaned.startsWith('{') && cleaned.endsWith('}')) ||
            (cleaned.startsWith('[') && cleaned.endsWith(']'));
        if (!looksComplete) return;
        const timer = setTimeout(async () => {
            lastAutoAttemptRef.current = text;
            setIsAutoImporting(true);
            try {
                await tryImportPastedJson({ silent: true });
            } finally {
                setIsAutoImporting(false);
            }
        }, 600);
        return () => clearTimeout(timer);
    }, [externalAiJson, shortTargetVideo]);

    // ==================== Social Media Packages ====================

    /**
     * Apply the updated shorts returned by generateSocialPackages /
     * importSocialPackagesFromJson back into local state.
     */
    const applySocialPackageUpdates = (updatedShorts: GeneratedShort[]) => {
        if (updatedShorts.length === 0) return;
        const updatedMap = new Map(updatedShorts.map(s => [s.id, s]));
        setGeneratedShortsPreview(prev => prev.map(s => updatedMap.get(s.id) || s));
        setGeneratedShort(prev => (prev && updatedMap.get(prev.id)) || prev);
        loadData();
    };

    const handleGenerateSocialPackages = async () => {
        if (generatedShortsPreview.length === 0) return;
        setIsGeneratingSocial(true);
        try {
            const result = await generateSocialPackages(generatedShortsPreview, socialModel);
            if (result.success && result.shorts) {
                applySocialPackageUpdates(result.shorts);
            } else {
                const msg = String(result.error || 'Unknown error');
                if (msg.includes('CODEX_NOT_LOGGED_IN')) {
                    if (confirm('Codex isn\'t connected to your ChatGPT account yet. Open the sign-in now?')) connectCodex();
                } else if (msg.includes('CODEX_NOT_INSTALLED')) {
                    alert('Codex isn\'t installed yet. Close the app and run START.sh again — it installs Codex automatically.');
                } else {
                    alert('Failed to generate social packages: ' + msg);
                }
            }
        } catch (err: any) {
            console.error('Social package generation error:', err);
            const msg = String(err?.message || err);
            if (msg.includes('CODEX_NOT_LOGGED_IN')) {
                if (confirm('Codex isn\'t connected to your ChatGPT account yet. Open the sign-in now?')) connectCodex();
            } else {
                alert('Generation failed: ' + msg);
            }
        } finally {
            setIsGeneratingSocial(false);
        }
    };

    const handleCopySocialPrompt = async () => {
        if (generatedShortsPreview.length === 0) return;
        setIsGeneratingSocialPrompt(true);
        try {
            const result = await buildSocialPackagesPrompt(generatedShortsPreview);
            if (result.success && result.prompt) {
                let copied = false;
                try {
                    await navigator.clipboard.writeText(result.prompt);
                    copied = true;
                } catch {
                    const ta = document.createElement('textarea');
                    ta.value = result.prompt;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    copied = document.execCommand('copy');
                    document.body.removeChild(ta);
                }
                if (copied) {
                    alert('Social package prompt copied to clipboard! Paste this into ChatGPT or Claude.');
                } else {
                    console.log('Generated social prompt:\n', result.prompt);
                    alert('Could not copy to clipboard. The prompt has been logged to the browser console (F12).');
                }
            } else {
                alert('Failed to generate social prompt: ' + (result.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Social prompt generation error:', err);
            alert('Generation failed: ' + err.message);
        } finally {
            setIsGeneratingSocialPrompt(false);
        }
    };

    // Copy social packages prompt built from raw pasted shorts JSON (pre-import flow)
    const handleCopySocialPromptFromRaw = async () => {
        if (!externalAiJson.trim()) return;
        setIsGeneratingSocialPrompt(true);
        try {
            const videoTitle = videos.find(v => v.id === shortTargetVideo)?.title;
            const result = await buildSocialPromptFromRawJson(externalAiJson, videoTitle);
            if (result.success && result.prompt) {
                let copied = false;
                try {
                    await navigator.clipboard.writeText(result.prompt);
                    copied = true;
                } catch {
                    const ta = document.createElement('textarea');
                    ta.value = result.prompt;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    copied = document.execCommand('copy');
                    document.body.removeChild(ta);
                }
                if (copied) {
                    alert('Social package prompt copied to clipboard! Paste this into ChatGPT or Claude.');
                } else {
                    console.log('Generated social prompt:\n', result.prompt);
                    alert('Could not copy to clipboard. Check browser console (F12).');
                }
            } else {
                alert('Failed to generate social prompt: ' + (result.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Social prompt generation error:', err);
            alert('Generation failed: ' + err.message);
        } finally {
            setIsGeneratingSocialPrompt(false);
        }
    };

    const handleImportSocialJson = async () => {
        if (!externalSocialJson.trim() || generatedShortsPreview.length === 0) return;
        try {
            const result = await importSocialPackagesFromJson(externalSocialJson, generatedShortsPreview);
            if (result.success && result.shorts) {
                applySocialPackageUpdates(result.shorts);
                setExternalSocialJson('');
                alert(`Imported ${result.shorts.length} social package${result.shorts.length !== 1 ? 's' : ''}.`);
            } else {
                alert('Failed to import social packages: ' + (result.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Social JSON import error:', err);
            alert('Import failed: ' + err.message);
        }
    };

    const handleRegenerateSocialForShort = async (short: GeneratedShort) => {
        setRegeneratingShortId(short.id);
        try {
            // Use the social-packages model picker (honours Codex / new models),
            // not the legacy hidden selectedModel.
            const result = await generateSocialPackages([short], socialModel);
            if (result.success && result.shorts) {
                applySocialPackageUpdates(result.shorts);
            } else {
                alert('Failed to regenerate: ' + (result.error || 'Unknown error'));
            }
        } finally {
            setRegeneratingShortId(null);
        }
    };

    const toggleSocialAccordion = (shortId: string) => {
        setExpandedSocialShortIds(prev => {
            const next = new Set(prev);
            if (next.has(shortId)) next.delete(shortId);
            else next.add(shortId);
            return next;
        });
    };

    const handleSaveBrandSettings = (next: BrandSettings) => {
        saveBrandSettings(next);
        setBrandSettings(next);
        setShowBrandSettingsModal(false);
    };

    // TTS Preview Functions
    const playPreview = async (short: GeneratedShort) => {
        if (isPreviewPlaying) {
            stopPreview();
            return;
        }

        previewStopRef.current = false;
        setIsPreviewPlaying(true);
        setPreviewClipIndex(0);

        // Get the speech synthesis instance
        const synth = window.speechSynthesis;

        // Play each clip sequentially
        for (let i = 0; i < short.segments.length; i++) {
            // Check if stopped using ref (not state)
            if (previewStopRef.current) break;

            setPreviewClipIndex(i);
            const segment = short.segments[i];
            setPreviewCaption(segment.text);
            setPreviewKeywords(segment.keywords || []);

            // Create utterance
            const utterance = new SpeechSynthesisUtterance(segment.text);
            utterance.rate = 1.0;
            utterance.pitch = 1.0;

            // Wait for speech to complete
            await new Promise<void>((resolve) => {
                utterance.onend = () => resolve();
                utterance.onerror = () => resolve();
                synth.speak(utterance);
            });
        }

        setIsPreviewPlaying(false);
        setPreviewCaption('');
    };

    const stopPreview = () => {
        previewStopRef.current = true;
        window.speechSynthesis.cancel();
        setIsPreviewPlaying(false);
        setPreviewCaption('');
        setPreviewKeywords([]);
        setPreviewClipIndex(0);
    };

    const handleWordClickToAddKeyword = (segIdx: number, wordIndex: number, word: string) => {
        if (!generatedShort) return;
        const updated = { ...generatedShort };
        updated.segments = updated.segments.map((seg, si) => {
            if (si !== segIdx) return seg;
            const existing = seg.keywords || [];
            const found = existing.findIndex(k => k.wordIndex === wordIndex);
            if (found >= 0) {
                // Remove keyword
                return { ...seg, keywords: existing.filter((_, i) => i !== found) };
            } else {
                // Add keyword
                const cleanWord = word.toLowerCase().replace(/[.,!?;:'"()]/g, '');
                return { ...seg, keywords: [...existing, { word: cleanWord, wordIndex, enabled: true }] };
            }
        });
        setGeneratedShort(updated);
        contentDB.updateShort(updated);
    };

    const handleToggleRemoveWord = (segIdx: number, wordIndex: number) => {
        if (!generatedShort) return;
        const updated = { ...generatedShort };
        updated.segments = updated.segments.map((seg, si) => {
            if (si !== segIdx) return seg;
            const removed = seg.removedWordIndices || [];
            const isRemoved = removed.includes(wordIndex);
            return {
                ...seg,
                removedWordIndices: isRemoved
                    ? removed.filter(i => i !== wordIndex)
                    : [...removed, wordIndex],
            };
        });
        setGeneratedShort(updated);
        contentDB.updateShort(updated);
    };

    /** Detect fillers from short transcript text and mark them as removed words */
    const handleRemoveFillers = async () => {
        if (!generatedShort || isDetectingFillers) return;
        setIsDetectingFillers(true);
        setFillerStatus('Analyzing transcript...');

        try {
            // Build transcript from short segments
            const transcript = generatedShort.segments.map(seg => ({
                startTime: seg.startTime,
                endTime: seg.endTime,
                text: seg.text,
            }));

            const detections = await detectFillersFromTranscript(transcript, setFillerStatus);

            if (detections.length === 0) {
                setFillerStatus('No fillers found');
                setTimeout(() => setFillerStatus(''), 2000);
                return;
            }

            // Map detections to word indices in each segment
            const updated = { ...generatedShort };
            updated.segments = updated.segments.map(seg => {
                const segFillers = detections.filter(d =>
                    d.startTime < seg.endTime && d.endTime > seg.startTime
                );
                if (segFillers.length === 0) return seg;

                const words = seg.text.split(/\s+/);
                const newRemoved = new Set(seg.removedWordIndices || []);

                for (const filler of segFillers) {
                    const fillerWords = filler.text.toLowerCase().split(/\s+/);
                    // Find matching word sequence in segment text
                    for (let i = 0; i <= words.length - fillerWords.length; i++) {
                        if (newRemoved.has(i)) continue;
                        const match = fillerWords.every((fw, fi) =>
                            words[i + fi].toLowerCase().replace(/[.,!?;:'"()-]/g, '') === fw.replace(/[.,!?;:'"()-]/g, '')
                        );
                        if (match) {
                            // For repeated words ("the the"), only remove the second occurrence
                            const startIdx = filler.type === 'repeated' ? Math.ceil(fillerWords.length / 2) : 0;
                            for (let fi = startIdx; fi < fillerWords.length; fi++) {
                                newRemoved.add(i + fi);
                            }
                            break;
                        }
                    }
                }

                return { ...seg, removedWordIndices: [...newRemoved] };
            });

            setGeneratedShort(updated);
            contentDB.updateShort(updated);
            setFillerStatus(`Marked ${detections.length} fillers for removal`);
            setTimeout(() => setFillerStatus(''), 3000);
        } catch (e) {
            console.error('[ContentLibrary] Filler detection failed:', e);
            setFillerStatus(`Error: ${e instanceof Error ? e.message : 'Unknown error'}`);
        } finally {
            setIsDetectingFillers(false);
        }
    };

    const renderInteractiveText = (text: string, segIdx: number, keywords?: KeywordEmphasis[], removedWordIndices?: number[]) => {
        const words = text.split(/(\s+)/);
        const removedSet = new Set(removedWordIndices || []);
        let wordIdx = 0;
        return words.map((token, i) => {
            if (/^\s+$/.test(token)) return <span key={i}>{token}</span>;
            const currentIdx = wordIdx++;
            const kw = keywords?.find(k => k.wordIndex === currentIdx && k.enabled);
            const isRemoved = removedSet.has(currentIdx);
            return (
                <span
                    key={i}
                    onClick={(e) => { e.stopPropagation(); handleWordClickToAddKeyword(segIdx, currentIdx, token); }}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); handleToggleRemoveWord(segIdx, currentIdx); }}
                    className={`cursor-pointer hover:bg-white/10 rounded px-0.5 transition-colors ${kw ? 'font-bold' : ''} ${isRemoved ? 'line-through opacity-40' : ''}`}
                    style={{ color: kw ? (kw.color || '#FFD700') : undefined }}
                    title={isRemoved ? 'Right-click to restore' : kw ? 'Click to remove keyword | Right-click to strike out' : 'Click to add keyword | Right-click to strike out'}
                >
                    {token}
                </span>
            );
        });
    };

    const toggleKeyword = (segIdx: number, kwIdx: number) => {
        if (!generatedShort) return;
        const updated = { ...generatedShort };
        updated.segments = updated.segments.map((seg, si) => {
            if (si !== segIdx || !seg.keywords) return seg;
            return {
                ...seg,
                keywords: seg.keywords.map((kw, ki) =>
                    ki === kwIdx ? { ...kw, enabled: !kw.enabled } : kw
                )
            };
        });
        setGeneratedShort(updated);
        contentDB.updateShort(updated);
    };

    const openShortGenerator = (videoId: string, prefillPrompt?: string) => {
        setShortTargetVideo(videoId);
        setShortPrompt(prefillPrompt || '');
        setRefinementPrompt('');
        setGeneratedShort(null);
        setDiscoveryResultJson('');
        setDiscoveryCandidates([]);
        setSelectedDiscoveryRanks([]);
        setTwoRoundErrors([]);
        setTwoRoundWarnings([]);
        setLastWordWindowsText('');
        setRepairPromptText('');
        setExternalAiJson('');
        setShowShortModal(true);
    };

    const handleDeleteShort = async (shortId: string) => {
        if (!confirm('Delete this generated short?')) return;
        // Find which video this short belongs to before deleting
        const shortToDelete = generatedShorts.find(s => s.id === shortId);
        await contentDB.deleteShort(shortId);
        loadData();
        // Update shorts file on disk
        if (shortToDelete) {
            const videoId = shortToDelete.videoId;
            const videoRecord = videos.find(v => v.id === videoId);
            contentDB.getAllShorts().then(allShorts => {
                const remaining = allShorts.filter(s => s.videoId === videoId);
                saveShortsToFile(videoId, videoRecord?.title || videoId, remaining).catch(e => console.warn('Shorts file save failed:', e));
            });
        }
    };

    // ==================== Import Logic ====================

    const extractVideoId = (url: string): string | null => {
        const regex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/;
        const match = url.match(regex);
        return match ? match[1] : null;
    };

    const handleAddUrls = () => {
        const urls = urlInput.split(/[\n,]/).map(u => u.trim()).filter(u => u.length > 0);
        if (urls.length === 0) return;

        const newImports: ImportingVideo[] = urls.map(url => ({ url, status: 'pending' as const }));
        setImporting(prev => [...prev, ...newImports]);
        setUrlInput('');
        urls.forEach(url => importVideo(url));
    };

    const handleLocalVideoImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []).filter(file => file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name));
        if (localVideoInputRef.current) localVideoInputRef.current.value = '';
        if (files.length === 0) return;

        const newImports: ImportingVideo[] = files.map(file => ({ url: file.name, status: 'pending' as const }));
        setImporting(prev => [...prev, ...newImports]);

        for (const file of files) {
            const displayName = file.name;
            const localVideoId = `local_${generateId()}`;
            setImporting(prev => prev.map(v => v.url === displayName ? { ...v, status: 'fetching' } : v));

            try {
                const duration = await getVideoDuration(file);
                const data = await uploadLocalVideoToCache(localVideoId, file);

                const title = displayName.replace(/\.[^.]+$/, '') || displayName;
                const video: VideoRecord = {
                    id: data.videoId || localVideoId,
                    url: data.url || `/api/local-video?videoId=${encodeURIComponent(data.videoId || localVideoId)}`,
                    title,
                    channelName: 'Local Upload',
                    thumbnailUrl: '',
                    duration,
                    importedAt: new Date(),
                    categories: [],
                    transcriptSource: 'none',
                };

                await contentDB.addVideo(video);
                setImporting(prev => prev.map(v => v.url === displayName ? { ...v, status: 'done' } : v));
                loadData();

                if (useAssemblyAI && hasAssemblyAIKey) {
                    transcribeVideo(video.id);
                } else if (useAssemblyAI && !hasAssemblyAIKey) {
                    setTranscriptionJobs(prev => new Map(prev).set(video.id, {
                        status: 'error',
                        detail: 'AssemblyAI key not configured. Add it in Settings, then press Transcribe.',
                    }));
                }
            } catch (err: any) {
                console.error('[LocalImport] Error:', err);
                setImporting(prev => prev.map(v => v.url === displayName ? { ...v, status: 'error', error: err.message || 'Import failed' } : v));
            }
        }
    };

    const importVideo = async (url: string) => {
        const videoId = extractVideoId(url);
        if (!videoId) {
            setImporting(prev => prev.map(v => v.url === url ? { ...v, status: 'error', error: 'Invalid YouTube URL' } : v));
            return;
        }

        const existing = await contentDB.getVideo(videoId);
        if (existing) {
            setImporting(prev => prev.map(v => v.url === url ? { ...v, status: 'error', error: 'Already imported' } : v));
            return;
        }

        setImporting(prev => prev.map(v => v.url === url ? { ...v, status: 'fetching' } : v));

        try {
            const transcriptRes = await fetch(`/api/transcript?url=${encodeURIComponent(url)}`);
            if (!transcriptRes.ok) {
                const err = await transcriptRes.json();
                throw new Error(err.error || 'Failed to fetch transcript');
            }
            const transcriptData = await transcriptRes.json();

            let videoInfo = { title: transcriptData.title || `Video ${videoId}`, channelName: '', thumbnailUrl: '' };
            try {
                const infoRes = await fetch(`/api/video-info?url=${encodeURIComponent(url)}`);
                if (infoRes.ok) {
                    const info = await infoRes.json();
                    videoInfo = {
                        title: info.title || videoInfo.title,
                        channelName: info.channel || info.uploader || '',
                        thumbnailUrl: info.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
                    };
                }
            } catch {
                videoInfo.thumbnailUrl = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
            }

            const segments = transcriptData.segments || [];
            const duration = segments.length > 0 ? Math.max(...segments.map((s: any) => s.start + (s.duration || 0))) : 0;

            const video: VideoRecord = {
                id: videoId, url, title: videoInfo.title, channelName: videoInfo.channelName,
                thumbnailUrl: videoInfo.thumbnailUrl, duration, importedAt: new Date(), categories: [],
                transcriptSource: segments.length > 0 ? 'youtube' : 'none',
            };

            const dbSegments: TranscriptSegment[] = segments.map((seg: any, index: number) => {
                const start = seg.start || 0;
                const duration = seg.duration || 0;
                const end = start + duration;
                const wordTimings = Array.isArray(seg.wordTimings) && seg.wordTimings.length > 0
                    ? seg.wordTimings
                    : seg.isKaraoke
                        ? [{ text: seg.text || '', start, end, confidence: 1 }]
                        : undefined;
                return {
                    id: `${videoId}_${index}`,
                    videoId,
                    start,
                    duration,
                    text: seg.text || '',
                    wordTimings,
                };
            });

            await contentDB.addVideo(video);
            await contentDB.addSegments(dbSegments);
            setImporting(prev => prev.map(v => v.url === url ? { ...v, status: 'done' } : v));
            loadData();

            // If AssemblyAI checkbox is on, auto-trigger transcription
            if (useAssemblyAI && hasAssemblyAIKey) {
                transcribeVideo(videoId, url);
            }
        } catch (err: any) {
            console.error('Import error:', err);
            setImporting(prev => prev.map(v => v.url === url ? { ...v, status: 'error', error: err.message } : v));
        }
    };

    const clearCompleted = () => setImporting(prev => prev.filter(v => v.status !== 'done' && v.status !== 'error'));

    // ==================== AssemblyAI Transcription ====================

    const transcribeVideo = async (videoId: string, youtubeUrl?: string) => {
        setTranscriptionJobs(prev => new Map(prev).set(videoId, { status: 'starting' }));

        try {
            const formData = new FormData();
            if (youtubeUrl) {
                formData.append('youtubeUrl', youtubeUrl);
            } else {
                formData.append('videoId', videoId);
            }

            const response = await fetch('/api/transcribe', { method: 'POST', body: formData });

            if (!response.ok || !response.body) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.error || 'Transcription request failed');
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    try {
                        const data = JSON.parse(line.slice(6));

                        if (data.status === 'error') {
                            setTranscriptionJobs(prev => new Map(prev).set(videoId, { status: 'error', detail: data.detail }));
                            return;
                        }

                        if (data.status === 'completed' && data.events) {
                            if (data.cost?.estimatedCost) {
                                const durationSec = Number(data.cost.durationSec || 0);
                                const usageDescription = durationSec > 0
                                    ? `${Math.round(durationSec)} sec @ $${Number(data.cost.rateUsdPerHour || 0).toFixed(2)}/hr`
                                    : 'AssemblyAI completed transcription';
                                trackExternalCost(
                                    'AssemblyAI Transcription',
                                    data.cost.model || 'universal-3-pro',
                                    Number(data.cost.estimatedCost),
                                    usageDescription,
                                    data.cost.billingUrl
                                );
                            }

                            // Convert AssemblyAI events to TranscriptSegments
                            const newSegments: TranscriptSegment[] = data.events.map((evt: any, idx: number) => ({
                                id: `${videoId}_${idx}`,
                                videoId,
                                start: evt.startTime || 0,
                                duration: (evt.endTime || 0) - (evt.startTime || 0),
                                text: evt.details || evt.text || '',
                                wordTimings: evt.wordTimings || undefined,
                            }));

                            // Clear old segments and replace with AssemblyAI ones
                            await contentDB.deleteSegmentsByVideoId(videoId);
                            await contentDB.addSegments(newSegments);
                            await contentDB.updateVideo(videoId, { transcriptSource: 'assemblyai' });

                            setTranscriptionJobs(prev => new Map(prev).set(videoId, { status: 'completed' }));
                            loadData();
                            // Refresh segments if this video is currently selected
                            if (selectedVideoId === videoId) {
                                contentDB.getSegmentsByVideoId(videoId).then(setSelectedSegments);
                            }
                            // Clear job status after 3 seconds
                            setTimeout(() => {
                                setTranscriptionJobs(prev => { const m = new Map(prev); m.delete(videoId); return m; });
                            }, 3000);
                            return;
                        }

                        // Progress updates
                        setTranscriptionJobs(prev => new Map(prev).set(videoId, {
                            status: data.status,
                            detail: data.detail || data.status,
                        }));
                    } catch { /* skip malformed SSE lines */ }
                }
            }
        } catch (err: any) {
            console.error('[Transcribe] Error:', err);
            setTranscriptionJobs(prev => new Map(prev).set(videoId, { status: 'error', detail: err.message }));
        }
    };

    // ==================== Category Logic ====================

    const handleAddCategory = async () => {
        if (!newCategoryName.trim()) return;
        const category: Category = { id: generateId(), name: newCategoryName.trim(), color: newCategoryColor, description: '' };
        await contentDB.addCategory(category);
        setCategories(prev => [...prev, category]);
        setNewCategoryName('');
        setShowCategoryModal(false);
        loadData();
    };

    const handleDeleteCategory = async (id: string) => {
        await contentDB.deleteCategory(id);
        setCategories(prev => prev.filter(c => c.id !== id));
        loadData();
    };

    const toggleVideoCategory = async (videoId: string, categoryId: string) => {
        const video = videos.find(v => v.id === videoId);
        if (!video) return;
        const newCategories = video.categories.includes(categoryId)
            ? video.categories.filter(c => c !== categoryId) : [...video.categories, categoryId];
        await contentDB.updateVideoCategories(videoId, newCategories);
        setVideos(prev => prev.map(v => v.id === videoId ? { ...v, categories: newCategories } : v));
    };

    const handleDeleteVideo = async (videoId: string) => {
        if (!confirm('Delete this video and all its transcript data?')) return;
        await contentDB.deleteVideo(videoId);
        if (selectedVideoId === videoId) setSelectedVideoId(null);
        loadData();
    };

    // ==================== Filter Logic ====================

    const filteredVideos = videos.filter(video => {
        if (filterCategory !== 'all' && !video.categories.includes(filterCategory)) return false;
        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            return video.title.toLowerCase().includes(q) || video.channelName.toLowerCase().includes(q);
        }
        return true;
    });

    // ==================== Helpers ====================

    const formatDuration = (seconds: number): string => {
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    const formatTime = (seconds: number): string => {
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    // ==================== Clip Assembly ====================

    // perClipPadKeys: parallel array of pad-override map keys (e.g. "shortId_segIdx") for each segment
    const applyWordPadding = async (
        segments: ShortSegment[],
        videoId: string,
        globalBefore: number,
        globalAfter: number,
        perClipPadKeys?: string[]
    ): Promise<ShortSegment[]> => {
        // Check if any adjustment is needed at all (positive = add words, negative = remove words)
        const anyPad = globalBefore !== 0 || globalAfter !== 0 ||
            (perClipPadKeys?.some(k => { const o = clipPadOverrides.get(k); return o && (o.before !== 0 || o.after !== 0); }) ?? false);
        if (!anyPad) return segments;

        // Fetch all word timings for this video
        const allTranscriptSegs = await contentDB.getSegmentsByVideoId(videoId);
        const allWords: Array<{ text: string; start: number; end: number }> = [];
        for (const seg of allTranscriptSegs) {
            if (seg.wordTimings) {
                for (const wt of seg.wordTimings) {
                    if (wt.text && wt.start != null && wt.end != null) {
                        allWords.push({ text: wt.text, start: wt.start, end: wt.end });
                    }
                }
            }
        }
        if (allWords.length === 0) return segments;
        allWords.sort((a, b) => a.start - b.start);

        return segments.map((clip, idx) => {
            // Per-clip override takes precedence over global
            const padKey = perClipPadKeys?.[idx];
            const override = padKey ? clipPadOverrides.get(padKey) : undefined;
            const padBefore = override ? override.before : globalBefore;
            const padAfter = override ? override.after : globalAfter;
            if (padBefore === 0 && padAfter === 0) return clip;

            const firstIdx = allWords.findIndex(w => w.start >= clip.startTime - 0.05);
            let lastIdx = -1;
            for (let i = allWords.length - 1; i >= 0; i--) {
                if (allWords[i].end <= clip.endTime + 0.05) { lastIdx = i; break; }
            }
            if (firstIdx < 0 || lastIdx < 0) return clip;

            // Positive: expand outward. Negative: trim inward (clamp so start <= end).
            const rawStartIdx = firstIdx - padBefore;  // negative padBefore moves start later (trim)
            const rawEndIdx = lastIdx + padAfter;       // negative padAfter moves end earlier (trim)
            const padStartIdx = Math.max(0, Math.min(rawStartIdx, lastIdx));
            const padEndIdx = Math.min(allWords.length - 1, Math.max(rawEndIdx, firstIdx));

            // Guard: if trimming crossed over, just return original
            if (padStartIdx > padEndIdx) return clip;

            const prependWords = padBefore > 0 ? allWords.slice(padStartIdx, firstIdx).map(w => w.text).join(' ') : '';
            const appendWords = padAfter > 0 ? allWords.slice(lastIdx + 1, padEndIdx + 1).map(w => w.text).join(' ') : '';

            // For trimming: rebuild text from the trimmed word range
            let newText: string;
            if (padBefore < 0 || padAfter < 0) {
                const keptWords = allWords.slice(padStartIdx, padEndIdx + 1).map(w => w.text).join(' ');
                newText = keptWords;
            } else {
                newText = [prependWords, clip.text, appendWords].filter(Boolean).join(' ');
            }

            const prependCount = prependWords ? prependWords.split(/\s+/).length : 0;

            return {
                ...clip,
                startTime: allWords[padStartIdx].start,
                endTime: allWords[padEndIdx].end,
                text: newText,
                keywords: clip.keywords?.map(kw => ({ ...kw, wordIndex: kw.wordIndex + prependCount })),
            };
        });
    };

    const buildExportShort = async (): Promise<GeneratedShort | null> => {
        if (!generatedShortsPreview.length) return null;

        let segments: ShortSegment[];
        let perClipPadKeys: string[];
        let title: string;
        let hook: string;
        let hookTitle: string;

        if (clipBasket.length > 0) {
            // Cart takes priority — export cart contents sorted chronologically
            const sorted = [...clipBasket].sort((a, b) => a.segment.startTime - b.segment.startTime);
            segments = sorted.map(c => ({ ...c.segment }));
            perClipPadKeys = sorted.map(c => `${c.shortId}_${c.segmentIndex}`);
            title = 'Custom Assembly';
            hook = '';
            hookTitle = 'Custom Assembly';
        } else {
            // Fall back to selected short with omissions applied
            if (selectedShortIndex === null) return null;
            const short = generatedShortsPreview[selectedShortIndex];
            const omitted = omittedClips.get(short.id);
            const filtered = short.segments.map((seg, i) => ({ seg, i })).filter(({ i }) => !omitted?.has(i));
            if (filtered.length === 0) return null;
            segments = filtered.map(({ seg }) => seg);
            perClipPadKeys = filtered.map(({ i }) => `${short.id}_${i}`);
            title = short.title;
            hook = short.hook;
            hookTitle = short.hookTitle;
        }

        const videoId = generatedShortsPreview[0].videoId;
        segments = await applyWordPadding(segments, videoId, wordPadBefore, wordPadAfter, perClipPadKeys);

        const baseShort = assemblyMode ? generatedShortsPreview[0] : generatedShortsPreview[selectedShortIndex!];
        return {
            ...baseShort,
            id: `assembly_${Date.now()}`,
            title,
            hook,
            hookTitle,
            segments,
            totalDuration: segments.reduce((s, seg) => s + (seg.endTime - seg.startTime), 0),
            captionMode,
        };
    };

    // ==================== Render ====================

    return (
        <div className="flex h-screen bg-[#0a0a0a] text-white overflow-hidden">
            {/* Sidebar */}
            <div className="w-64 bg-[#111] border-r border-[#222] flex flex-col">
                <div className="p-4 border-b border-[#222]">
                    <div className="flex items-start justify-between gap-2">
                        <div>
                            <h1 className="text-xl font-bold text-indigo-400">Content Library</h1>
                            <p className="text-xs text-gray-500 mt-1">Sermon Transcript Database</p>
                        </div>
                        <button
                            onClick={async () => {
                                if (!window.confirm('Restart VibeCut now? This will relaunch the servers from the latest code.')) return;
                                try {
                                    await fetch('/api/app/restart', { method: 'POST' });
                                } catch {}
                            }}
                            className="shrink-0 mt-0.5 px-2 py-1 text-[10px] rounded bg-teal-900/60 hover:bg-teal-700/80 border border-teal-700/50 text-teal-300 hover:text-white font-medium"
                            title="Kill current servers and relaunch from latest code"
                        >
                            ↺ Restart
                        </button>
                    </div>
                    <div
                        className={`mt-2 inline-flex max-w-full items-center gap-1 rounded border px-2 py-1 text-[10px] font-mono ${
                            serverVersion && serverVersion.commit !== VIBECUT_BUILD_INFO.commit
                                ? 'border-yellow-500/40 bg-yellow-950/30 text-yellow-300'
                                : 'border-[#333] bg-[#181818] text-gray-400'
                        }`}
                        title={[
                            `Frontend: ${formatBuildStamp(VIBECUT_BUILD_INFO)}`,
                            `Built: ${new Date(VIBECUT_BUILD_INFO.builtAt).toLocaleString()}`,
                            serverVersion ? `Backend: ${formatBuildStamp(serverVersion)}` : `Backend: ${serverVersionError || 'checking...'}`,
                            serverVersion ? `Started: ${new Date(serverVersion.builtAt || serverVersion.startedAt || '').toLocaleString()}` : '',
                        ].filter(Boolean).join('\n')}
                    >
                        <span className="truncate">{formatBuildStamp(VIBECUT_BUILD_INFO)}</span>
                        {serverVersion && serverVersion.commit !== VIBECUT_BUILD_INFO.commit && (
                            <span className="rounded bg-yellow-500/20 px-1 text-yellow-200">backend mismatch</span>
                        )}
                    </div>
                </div>

                {/* Stats */}
                <div className="p-4 border-b border-[#222]">
                    <div className="grid grid-cols-3 gap-2 text-xs mb-3">
                        <div className="bg-[#1a1a1a] rounded p-2">
                            <div className="text-gray-500">Sermons</div>
                            <div className="text-lg font-bold text-white">{stats.videoCount}</div>
                        </div>
                        <div className="bg-[#1a1a1a] rounded p-2">
                            <div className="text-gray-500">Shorts</div>
                            <div className="text-lg font-bold text-white">{stats.shortCount}</div>
                        </div>
                        <div
                            className={`bg-[#1a1a1a] rounded p-2 cursor-pointer hover:bg-[#222] transition-colors ${costTotal >= 2 ? 'border border-red-500/50' : costTotal >= 0.50 ? 'border border-yellow-500/30' : ''}`}
                            onClick={() => setShowCostPanel(p => !p)}
                            title="Click to see AI cost breakdown"
                        >
                            <div className="text-gray-500">AI Cost</div>
                            <div className={`text-lg font-bold font-mono ${costTotal >= 2 ? 'text-red-400' : costTotal >= 0.50 ? 'text-yellow-400' : 'text-green-400'}`}>
                                ${costTotal.toFixed(2)}
                            </div>
                        </div>
                    </div>
                    {showCostPanel && (
                        <div className="bg-[#111] border border-[#333] rounded-lg mb-3 max-h-48 overflow-y-auto text-xs">
                            <div className="sticky top-0 bg-[#111] p-2 border-b border-[#333] flex items-center justify-between">
                                <span className="font-bold text-white">AI Cost Log</span>
                                <button onClick={() => { clearSession().then(() => { setCostTotal(0); setCostLog([]); }); }} className="text-gray-400 hover:text-red-400 text-[10px]">Clear</button>
                            </div>
                            {costLog.length === 0 ? (
                                <div className="p-2 text-gray-500 text-center">No AI calls yet</div>
                            ) : (
                                <div className="divide-y divide-[#222]">
                                    {[...costLog].reverse().map(e => (
                                        <div key={e.id} className="px-2 py-1 flex items-center gap-2">
                                            <div className="flex-1 min-w-0">
                                                <div className="font-bold text-white truncate">{e.operation}</div>
                                                <div className="text-gray-500 text-[10px]">
                                                    {e.model} &middot; {e.usageDescription || `${e.inputTokens.toLocaleString()} in / ${e.outputTokens.toLocaleString()} out`}
                                                </div>
                                                {e.providerDashboardUrl && (
                                                    <a href={e.providerDashboardUrl} target="_blank" rel="noreferrer" className="text-[10px] text-indigo-300 hover:text-indigo-200">
                                                        Balance dashboard
                                                    </a>
                                                )}
                                            </div>
                                            <div className="font-mono text-green-400 whitespace-nowrap text-[10px]">${e.estimatedCost.toFixed(4)}</div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="sticky bottom-0 bg-[#111] p-2 border-t border-[#333] flex justify-between font-bold">
                                <span className="text-white">Total</span>
                                <span className={`font-mono ${costTotal >= 2 ? 'text-red-400' : costTotal >= 0.50 ? 'text-yellow-400' : 'text-green-400'}`}>${costTotal.toFixed(4)}</span>
                            </div>
                        </div>
                    )}
                    <div className="flex justify-center">
                        <CookieUploadButton />
                    </div>

                    {/* Keyboard Shortcuts */}
                    <div className="mt-3">
                        <button
                            onClick={() => setShowShortcutsPanel(p => !p)}
                            className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-[#1a1a1a] hover:bg-[#222] transition-colors text-xs text-gray-400 hover:text-white"
                        >
                            <span className="flex items-center gap-1.5">⌨ Keyboard Shortcuts</span>
                            <span className="text-gray-600">{showShortcutsPanel ? '▲' : '▼'}</span>
                        </button>
                        {showShortcutsPanel && (
                            <div className="mt-2 bg-[#111] border border-[#2a2a2a] rounded-lg p-3">
                                <HotkeysPanel />
                            </div>
                        )}
                    </div>

                    {/* Bundle Export / Import (with media files) */}
                    <div className="mt-3 space-y-1.5">
                        <div className="text-[10px] text-gray-500 uppercase tracking-wider font-medium">Project Bundle</div>
                        <button
                            disabled={!project || !!bundleProgress}
                            onClick={async () => {
                                if (!project) return;
                                try {
                                    const name = project.library?.[0]?.name?.replace(/\.[^.]+$/, '') || 'vibecut-project';
                                    setBundleProgress('Creating export bundle...');

                                    // Step 1: Create bundle (auto-copies YouTube-cached videos)
                                    const result = await createExportBundle(name, project);

                                    // Step 2: Upload user-imported files that aren't YouTube-cached
                                    const library = project.library || [];
                                    for (let i = 0; i < result.needsUpload.length; i++) {
                                        const item = result.needsUpload[i];
                                        const mediaItem = library.find((m: any) => m.id === item.id);
                                        if (mediaItem?.file) {
                                            setBundleProgress(`Uploading ${item.name} (${i + 1}/${result.needsUpload.length})...`);
                                            await uploadMediaToBundle(result.bundleId, item.id, mediaItem.file, item.isAudioOnly || false);
                                        }
                                    }

                                    setBundleProgress(null);
                                    setLastExportBundleId(result.bundleId);
                                } catch (err: any) {
                                    console.error('Bundle export failed:', err);
                                    setBundleProgress(null);
                                    alert('Export failed: ' + err.message);
                                }
                            }}
                            className="w-full px-2 py-1.5 text-xs rounded bg-green-900/50 text-green-300 hover:text-white hover:bg-green-800/50 font-medium text-center disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            {bundleProgress || 'Export Project Bundle'}
                        </button>
                        {/* Post-export: Download as zip */}
                        {lastExportBundleId && !bundleProgress && (
                            <div className="flex gap-1">
                                <button
                                    onClick={() => downloadBundleZip(lastExportBundleId)}
                                    className="flex-1 px-2 py-1.5 text-xs rounded bg-blue-900/50 text-blue-300 hover:text-white hover:bg-blue-800/50 font-medium text-center"
                                    title="Download the exported bundle as a .zip to share or upload elsewhere"
                                >
                                    ⬇ Download .zip
                                </button>
                                <button
                                    onClick={() => setLastExportBundleId(null)}
                                    className="px-2 py-1.5 text-xs rounded bg-[#222] text-gray-500 hover:text-gray-300"
                                    title="Dismiss"
                                >✕</button>
                            </div>
                        )}
                        <>
                        <input
                            ref={importBundleInputRef}
                            type="file"
                            // @ts-ignore - webkitdirectory is non-standard but widely supported
                            webkitdirectory=""
                            multiple
                            style={{ display: 'none' }}
                            onChange={async (e) => {
                                const files = Array.from(e.target.files || []);
                                e.target.value = ''; // reset so same folder can be picked again
                                if (!files.length) return;
                                try {
                                    setBundleProgress('Reading bundle...');

                                    // Find project.json in the selected folder
                                    const projectFile = files.find(f => f.name === 'project.json');
                                    if (!projectFile) throw new Error('No project.json found. Please select the bundle folder (containing project.json and media/).');

                                    const projectText = await projectFile.text();
                                    const rawData = JSON.parse(projectText);
                                    // Support both wrapped { project: {...} } and plain project objects
                                    const projectData = rawData.project || rawData;
                                    const library: any[] = projectData.library || [];

                                    // Read manifest.json if present
                                    let mediaFilesMap: Record<string, { filename: string; originalName: string; isAudioOnly?: boolean }> = {};
                                    const manifestFile = files.find(f => f.name === 'manifest.json');
                                    if (manifestFile) {
                                        const manifestText = await manifestFile.text();
                                        const manifest = JSON.parse(manifestText);
                                        mediaFilesMap = manifest.mediaFiles || {};
                                    }

                                    // All files inside a media/ subfolder
                                    const mediaFiles = files.filter(f => f.webkitRelativePath.includes('/media/') || f.webkitRelativePath.includes('\\media\\'));

                                    const restoredLibrary: any[] = [];
                                    for (let i = 0; i < library.length; i++) {
                                        const item = library[i];
                                        const mediaInfo = mediaFilesMap[item.id];
                                        if (mediaInfo?.filename) {
                                            setBundleProgress(`Loading media ${i + 1}/${library.length}: ${item.name || mediaInfo.originalName}...`);
                                            const mediaFile = mediaFiles.find(f => f.name === mediaInfo.filename);
                                            if (mediaFile) {
                                                const restoredFile = new File([mediaFile], mediaInfo.originalName || mediaFile.name, { type: mediaFile.type || 'video/mp4' });
                                                const url = URL.createObjectURL(restoredFile);
                                                restoredLibrary.push({ ...item, file: restoredFile, url });
                                                // Persist blob so it survives future page reloads
                                                contentDB.saveMediaBlob(item.id, restoredFile).catch(err => console.warn('[MediaBlob] save failed:', err));
                                            } else {
                                                console.warn(`Media file not found: ${mediaInfo.filename}`);
                                                restoredLibrary.push(item);
                                            }
                                        } else {
                                            restoredLibrary.push(item);
                                        }
                                    }

                                    const restoredProject = { ...projectData, library: restoredLibrary };
                                    if (onProjectLoad) {
                                        onProjectLoad(restoredProject);
                                    }

                                    setBundleProgress(null);
                                    const mediaCount = restoredLibrary.filter((m: any) => m.file).length;
                                    alert(`Import complete!\n\n${mediaCount} media files loaded\n\nSwitch to the Editor to see your project.`);
                                } catch (err: any) {
                                    console.error('Bundle import failed:', err);
                                    setBundleProgress(null);
                                    alert('Import failed: ' + err.message);
                                }
                            }}
                        />
                        <button
                            disabled={!!bundleProgress}
                            onClick={() => importBundleInputRef.current?.click()}
                            className="w-full px-2 py-1.5 text-xs rounded bg-green-900/50 text-green-300 hover:text-white hover:bg-green-800/50 font-medium text-center disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            {bundleProgress || 'Import Project Bundle'}
                        </button>
                        </>
                        {/* Import from URL (Google Drive, Dropbox, direct link) */}
                        <div className="space-y-1">
                            <input
                                type="text"
                                value={bundleUrlInput}
                                onChange={e => setBundleUrlInput(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter' && bundleUrlInput.trim() && !bundleProgress) {
                                        e.currentTarget.blur();
                                        // trigger import — handled by button click via shared handler
                                        document.getElementById('bundle-url-import-btn')?.click();
                                    }
                                }}
                                placeholder="Or paste a .zip URL (Drive, Dropbox…)"
                                disabled={!!bundleProgress}
                                className="w-full px-2 py-1.5 text-xs rounded bg-[#1a1a1a] border border-[#333] text-gray-300 placeholder-gray-600 focus:outline-none focus:border-green-700 disabled:opacity-40"
                            />
                            <button
                                id="bundle-url-import-btn"
                                disabled={!bundleUrlInput.trim() || !!bundleProgress}
                                onClick={async () => {
                                    if (!bundleUrlInput.trim()) return;
                                    try {
                                        setBundleProgress('Downloading bundle…');
                                        const { bundlePath } = await importBundleFromUrl(bundleUrlInput.trim());

                                        setBundleProgress('Reading bundle…');
                                        const result = await readImportBundle(bundlePath);

                                        const library: any[] = (result.project as any).library || [];
                                        const mediaFilesMap = result.manifest.mediaFiles || {};

                                        const restoredLibrary: any[] = [];
                                        for (let i = 0; i < library.length; i++) {
                                            const item = library[i];
                                            const mediaInfo = mediaFilesMap[item.id];
                                            if (mediaInfo?.filename) {
                                                setBundleProgress(`Loading media ${i + 1}/${library.length}: ${item.name || mediaInfo.originalName}…`);
                                                try {
                                                    const { file, url } = await fetchBundleMedia(bundlePath, mediaInfo.filename, mediaInfo.originalName || mediaInfo.filename, mediaInfo.isAudioOnly);
                                                    restoredLibrary.push({ ...item, file, url });
                                                    contentDB.saveMediaBlob(item.id, file).catch(err => console.warn('[MediaBlob] save failed:', err));
                                                } catch (mediaErr) {
                                                    console.warn(`Failed to load media ${mediaInfo.filename}:`, mediaErr);
                                                    restoredLibrary.push(item);
                                                }
                                            } else {
                                                restoredLibrary.push(item);
                                            }
                                        }

                                        const restoredProject = { ...result.project, library: restoredLibrary };
                                        if (onProjectLoad) onProjectLoad(restoredProject);

                                        setBundleProgress(null);
                                        setBundleUrlInput('');
                                        const mediaCount = restoredLibrary.filter((m: any) => m.file).length;
                                        alert(`Import complete!\n\n${mediaCount} media files loaded.\n\nSwitch to the Editor to see your project.`);
                                    } catch (err: any) {
                                        console.error('URL bundle import failed:', err);
                                        setBundleProgress(null);
                                        alert('Import from URL failed: ' + err.message);
                                    }
                                }}
                                className="w-full px-2 py-1.5 text-xs rounded bg-green-900/50 text-green-300 hover:text-white hover:bg-green-800/50 font-medium text-center disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                {bundleProgress ? bundleProgress : 'Import from URL'}
                            </button>
                        </div>
                    </div>
                </div>

                {/* Categories */}
                <div className="flex-1 overflow-auto p-4">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-sm font-medium text-gray-400">Categories</span>
                        <button onClick={() => setShowCategoryModal(true)} className="text-xs text-indigo-400 hover:text-indigo-300">+ Add</button>
                    </div>
                    <button onClick={() => setFilterCategory('all')} className={`w-full text-left px-2 py-1.5 rounded text-sm mb-1 ${filterCategory === 'all' ? 'bg-indigo-600' : 'hover:bg-[#222]'}`}>All Videos</button>
                    {categories.map(cat => (
                        <div key={cat.id} className="flex items-center group">
                            <button onClick={() => setFilterCategory(cat.id)} className={`flex-1 text-left px-2 py-1.5 rounded text-sm flex items-center gap-2 ${filterCategory === cat.id ? 'bg-indigo-600' : 'hover:bg-[#222]'}`}>
                                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: cat.color }} />
                                {cat.name}
                            </button>
                            <button onClick={() => handleDeleteCategory(cat.id)} className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-300 px-1">×</button>
                        </div>
                    ))}
                </div>

                <div className="p-4 border-t border-[#222] flex flex-col gap-2">
                    <button
                        onClick={() => setShowSettingsPanel(true)}
                        className="w-full px-3 py-2 bg-[#1a1a1a] hover:bg-[#222] border border-[#333] hover:border-indigo-500/40 rounded text-sm text-gray-300 hover:text-white flex items-center gap-2 transition-colors"
                        title="API keys, keyboard shortcuts, and restart"
                    >
                        <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                        Settings
                    </button>
                    {onNavigateToEditor && (
                        <button onClick={onNavigateToEditor} className="w-full px-4 py-2 bg-[#222] hover:bg-[#333] rounded text-sm">← Back to Editor</button>
                    )}
                </div>
            </div>

            {/* Main Content */}
            <div className="flex-1 flex flex-col overflow-hidden">
                {/* Top Tabs */}
                <div className="flex bg-[#111] border-b border-[#222]">
                    <button onClick={() => setActiveTab('videos')} className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'videos' ? 'border-indigo-500 text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>📹 Videos</button>
                    <button onClick={() => setActiveTab('ai-search')} className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'ai-search' ? 'border-indigo-500 text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>🔍 AI Search</button>
                    <button onClick={() => { setActiveTab('shorts'); listShortsFiles().then(setSavedShortsFileList).catch(() => {}); }} className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'shorts' ? 'border-indigo-500 text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>⚡ Generated Shorts</button>
                    <button onClick={() => setActiveTab('trends')} className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'trends' ? 'border-indigo-500 text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>📈 Trends</button>
                    <button onClick={() => { setActiveTab('branding'); setBrandDraft(brandSettings); setBrandSaved(false); }} className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'branding' ? 'border-purple-500 text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>🎨 Branding</button>
                </div>

                {/* Content Area */}
                {activeTab === 'videos' && (
                    <div className="flex-1 flex flex-col overflow-hidden">
                        {/* Import Bar */}
                        <div className="p-4 bg-[#111] border-b border-[#222]">
                            <div className="flex gap-2">
                                <textarea value={urlInput} onChange={e => setUrlInput(e.target.value)} placeholder="Paste YouTube URLs here (one per line)" className="flex-1 bg-[#1a1a1a] border border-[#333] rounded-lg p-3 text-sm resize-none focus:border-indigo-500 outline-none" rows={2} />
                                <div className="flex flex-col gap-2">
                                    <button onClick={handleAddUrls} disabled={!urlInput.trim()} className="px-6 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg font-medium">Import URLs</button>
                                    <input ref={localVideoInputRef} type="file" accept="video/*" multiple className="hidden" onChange={handleLocalVideoImport} />
                                    <button onClick={() => localVideoInputRef.current?.click()} className="px-6 py-2 bg-[#222] hover:bg-[#333] border border-[#444] rounded-lg font-medium text-sm">Import Local Video</button>
                                </div>
                            </div>
                            {hasAssemblyAIKey && (
                                <label className="flex items-center gap-2 mt-2 text-xs cursor-pointer select-none">
                                    <input type="checkbox" checked={useAssemblyAI} onChange={e => setUseAssemblyAI(e.target.checked)} className="accent-green-500" />
                                    <span className="text-gray-300">Transcribe with AssemblyAI</span>
                                    <span className="text-gray-500">(accurate word-level timestamps; required for local videos)</span>
                                </label>
                            )}
                            {!hasAssemblyAIKey && (
                                <div className="mt-2 text-xs text-yellow-400/90">
                                    Local videos can import now, but need an AssemblyAI key in Settings before transcript timings can be generated.
                                </div>
                            )}
                            {importing.length > 0 && (
                                <div className="mt-3 space-y-1">
                                    {importing.map((item, i) => (
                                        <div key={i} className="flex items-center gap-2 text-xs">
                                            {item.status === 'pending' && <span className="text-gray-500">⏳</span>}
                                            {item.status === 'fetching' && <span className="text-blue-400 animate-pulse">⟳</span>}
                                            {item.status === 'done' && <span className="text-green-400">✓</span>}
                                            {item.status === 'error' && <span className="text-red-400">✗</span>}
                                            <span className="text-gray-400 truncate max-w-md">{item.url}</span>
                                            {item.error && <span className="text-red-400">- {item.error}</span>}
                                        </div>
                                    ))}
                                    {importing.some(i => i.status === 'done' || i.status === 'error') && (
                                        <button onClick={clearCompleted} className="text-xs text-gray-500 hover:text-gray-300">Clear completed</button>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Video List + Transcript */}
                        <div className="flex-1 flex overflow-hidden">
                            <div className="w-1/2 border-r border-[#222] flex flex-col">
                                <div className="p-3 border-b border-[#222]">
                                    <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search videos..." className="w-full bg-[#1a1a1a] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none" />
                                </div>
                                <div className="flex-1 overflow-auto p-3 space-y-2">
                                    {isLoading ? (<div className="text-center text-gray-500 py-8">Loading...</div>) : filteredVideos.length === 0 ? (
                                        <div className="text-center text-gray-500 py-8">{videos.length === 0 ? 'No videos yet. Paste YouTube URLs above or import a local video.' : 'No videos match your filter.'}</div>
                                    ) : (
                                        filteredVideos.map(video => (
                                            <div key={video.id} onClick={() => setSelectedVideoId(video.id)} className={`flex gap-3 p-2 rounded-lg cursor-pointer transition-colors ${selectedVideoId === video.id ? 'bg-indigo-600/20 border border-indigo-500' : 'bg-[#1a1a1a] hover:bg-[#222] border border-transparent'}`}>
                                                {video.thumbnailUrl ? (
                                                    <img src={video.thumbnailUrl} alt="" className="w-32 h-18 object-cover rounded" />
                                                ) : (
                                                    <div className="w-32 h-18 rounded bg-[#0d0d0d] border border-[#333] flex items-center justify-center text-[10px] text-gray-500">Local video</div>
                                                )}
                                                <div className="flex-1 min-w-0">
                                                    <h3 className="font-medium text-sm truncate">{video.title}</h3>
                                                    <p className="text-xs text-gray-500 truncate">{video.channelName || 'Unknown Channel'}</p>
                                                    <div className="flex items-center gap-1.5 mt-1">
                                                        <span className="text-xs text-gray-500">{formatDuration(video.duration)}</span>
                                                        {isLocalVideoUrl(video.url) && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-blue-600/80 text-blue-100">Local</span>}
                                                        {video.transcriptSource === 'assemblyai' && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-green-600/80 text-green-100">AssemblyAI</span>}
                                                        {video.transcriptSource === 'youtube' && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-yellow-600/80 text-yellow-100">YouTube</span>}
                                                        {(!video.transcriptSource || video.transcriptSource === 'none') && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-gray-600/80 text-gray-300">No transcript</span>}
                                                        {transcriptionJobs.get(video.id) && (() => {
                                                            const job = transcriptionJobs.get(video.id)!;
                                                            if (job.status === 'completed') return <span className="text-[9px] text-green-400">Done!</span>;
                                                            if (job.status === 'error') return <span className="text-[9px] text-red-400" title={job.detail}>Error</span>;
                                                            return <span className="text-[9px] text-blue-400 animate-pulse">{job.detail || job.status}</span>;
                                                        })()}
                                                    </div>
                                                    {video.categories.length > 0 && (
                                                        <div className="flex gap-1 mt-1 flex-wrap">
                                                            {video.categories.map(catId => {
                                                                const cat = categories.find(c => c.id === catId);
                                                                return cat ? <span key={catId} className="px-1.5 py-0.5 rounded text-[10px]" style={{ backgroundColor: cat.color + '33', color: cat.color }}>{cat.name}</span> : null;
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="flex flex-col gap-1">
                                                    <button onClick={e => { e.stopPropagation(); openShortGenerator(video.id); }} className="text-xs bg-purple-600 hover:bg-purple-500 px-2 py-1 rounded" title="Generate Short">⚡</button>
                                                    <button onClick={e => { e.stopPropagation(); handleDeleteVideo(video.id); }} className="text-gray-500 hover:text-red-400 px-1">🗑</button>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>

                            {/* Transcript View */}
                            <div className="w-1/2 flex flex-col">
                                {selectedVideoId ? (
                                    <>
                                        <div className="p-3 border-b border-[#222] flex items-center justify-between">
                                            <div className="flex items-center gap-2">
                                                <h2 className="font-medium">Transcript</h2>
                                                {(() => {
                                                    const v = videos.find(v => v.id === selectedVideoId);
                                                    if (v?.transcriptSource === 'assemblyai') return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-600/80 text-green-100">AssemblyAI</span>;
                                                    if (v?.transcriptSource === 'youtube') return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-yellow-600/80 text-yellow-100">YouTube</span>;
                                                    return null;
                                                })()}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-xs text-gray-500">{selectedSegments.length} segments</span>
                                                {(() => {
                                                    const job = transcriptionJobs.get(selectedVideoId);
                                                    const isRunning = job && job.status !== 'completed' && job.status !== 'error';
                                                    return (
                                                        <>
                                                            {hasAssemblyAIKey && !isRunning && (
                                                                <button
                                                                    onClick={() => {
                                                                        const v = videos.find(v => v.id === selectedVideoId);
                                                                        if (v) transcribeVideo(v.id, isLocalVideoUrl(v.url) ? undefined : v.url);
                                                                    }}
                                                                    className="text-xs bg-indigo-600/80 hover:bg-indigo-500 px-2.5 py-1 rounded flex items-center gap-1"
                                                                    title="Transcribe with AssemblyAI for accurate word-level timestamps"
                                                                >
                                                                    🎤 {job?.status === 'error' ? 'Retry' : 'Transcribe'}
                                                                </button>
                                                            )}
                                                            {job && job.status === 'completed' && <span className="text-xs text-green-400">Done!</span>}
                                                            {isRunning && <span className="text-xs text-blue-400 animate-pulse">{job.detail || job.status}...</span>}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                        <div className="p-3 border-b border-[#222]">
                                            <div className="text-xs text-gray-500 mb-2">Assign Categories:</div>
                                            <div className="flex gap-2 flex-wrap">
                                                {categories.map(cat => {
                                                    const video = videos.find(v => v.id === selectedVideoId);
                                                    const isAssigned = video?.categories.includes(cat.id);
                                                    return (
                                                        <button key={cat.id} onClick={() => toggleVideoCategory(selectedVideoId, cat.id)} className={`px-2 py-1 rounded text-xs border transition-colors ${isAssigned ? 'border-transparent' : 'border-gray-600 opacity-50 hover:opacity-100'}`} style={{ backgroundColor: isAssigned ? cat.color + '33' : 'transparent', color: cat.color }}>
                                                            {isAssigned ? '✓ ' : ''}{cat.name}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                        <div className="flex-1 overflow-auto p-3 space-y-1">
                                            {selectedSegments.map(seg => (
                                                <div key={seg.id} className="flex gap-2 text-sm hover:bg-[#1a1a1a] p-1 rounded">
                                                    <span className="text-indigo-400 font-mono text-xs w-12 flex-shrink-0">{formatTime(seg.start)}</span>
                                                    <span className="text-gray-300">{seg.text}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </>
                                ) : (
                                    <div className="flex-1 flex items-center justify-center text-gray-500">Select a video to view its transcript</div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* AI Search Tab */}
                {activeTab === 'ai-search' && (
                    <div className="flex-1 flex flex-col overflow-hidden">
                        <div className="p-6 bg-gradient-to-b from-[#1a1a2e] to-[#111] border-b border-[#222]">
                            <h2 className="text-xl font-bold mb-2">🔍 AI Content Search</h2>
                            <p className="text-gray-400 text-sm mb-4">Search across all your sermons using natural language. Examples: "stories about God's provision", "testimonies of healing", "teachings on faith"</p>
                            <div className="flex gap-2">
                                <input type="text" value={aiSearchQuery} onChange={e => setAiSearchQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleAiSearch()} placeholder="Find stories about God's provision..." className="flex-1 bg-[#1a1a1a] border border-[#333] rounded-lg px-4 py-3 text-sm focus:border-indigo-500 outline-none" />
                                <button onClick={handleAiSearch} disabled={isSearching || !aiSearchQuery.trim() || videos.length === 0} className="px-6 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg font-medium">
                                    {isSearching ? '🔄 Searching...' : 'Search'}
                                </button>
                            </div>
                            {videos.length === 0 && <p className="text-yellow-500 text-xs mt-2">⚠️ Import some sermons first before searching.</p>}
                        </div>

                        {/* Search Results */}
                        <div className="flex-1 overflow-auto p-4">
                            {isSearching ? (
                                <div className="text-center py-12">
                                    <div className="text-4xl mb-3">🔍</div>
                                    <div className="text-gray-400">Searching through {videos.length} sermons...</div>
                                </div>
                            ) : aiSearchResults.length === 0 ? (
                                <div className="text-center py-12 text-gray-500">
                                    {aiSearchQuery ? 'No results found. Try a different search.' : 'Enter a search query above to find content in your sermons.'}
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    <div className="text-sm text-gray-400 mb-4">Found {aiSearchResults.length} relevant sermons</div>
                                    {aiSearchResults.map(result => (
                                        <div key={result.videoId} className="bg-[#1a1a1a] rounded-lg p-4 border border-[#333]">
                                            <div className="flex gap-4">
                                                <img src={result.thumbnailUrl} alt="" className="w-40 h-24 object-cover rounded" />
                                                <div className="flex-1">
                                                    <div className="flex items-start justify-between">
                                                        <div>
                                                            <h3 className="font-medium">{result.videoTitle}</h3>
                                                            <div className="flex items-center gap-2 mt-1">
                                                                <span className="text-xs bg-green-600/20 text-green-400 px-2 py-0.5 rounded">{result.relevanceScore}% match</span>
                                                            </div>
                                                        </div>
                                                        <button onClick={() => openShortGenerator(result.videoId, aiSearchQuery)} className="px-3 py-1 bg-purple-600 hover:bg-purple-500 rounded text-sm font-medium">⚡ Generate Short</button>
                                                    </div>
                                                    <p className="text-sm text-gray-400 mt-2">{result.summary}</p>
                                                    {result.matchingSegments.length > 0 && (
                                                        <div className="mt-3 space-y-1">
                                                            <div className="text-xs text-gray-500">Matching quotes:</div>
                                                            {result.matchingSegments.slice(0, 3).map((seg, i) => (
                                                                <div key={i} className="text-xs bg-[#222] rounded px-2 py-1 text-gray-300">
                                                                    {seg.startTime > 0 && <span className="text-indigo-400 mr-2">[{formatTime(seg.startTime)}]</span>}
                                                                    "{seg.text.substring(0, 150)}{seg.text.length > 150 ? '...' : ''}"
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* Generated Shorts Tab */}
                {activeTab === 'shorts' && (
                    <div className="flex-1 overflow-auto p-4">
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-4">
                                <h2 className="text-xl font-bold">⚡ Generated Shorts</h2>
                                {/* Saved shorts files dropdown */}
                                <select
                                    value={shortsSource}
                                    onChange={async (e) => {
                                        const val = e.target.value;
                                        setShortsSource(val);
                                        if (val === 'indexeddb') {
                                            loadData();
                                        } else {
                                            try {
                                                const data = await loadShortsFromFile(val);
                                                if (data && data.shorts) {
                                                    setGeneratedShorts(data.shorts as GeneratedShort[]);
                                                }
                                            } catch (err) {
                                                console.error('Failed to load shorts file:', err);
                                            }
                                        }
                                    }}
                                    className="bg-[#222] border border-[#444] text-xs text-gray-300 rounded px-2 py-1"
                                >
                                    <option value="indexeddb">Current Session (Browser)</option>
                                    {savedShortsFileList.map(sf => (
                                        <option key={sf.videoId} value={sf.videoId}>
                                            {sf.videoTitle || sf.videoId} ({sf.count} shorts)
                                        </option>
                                    ))}
                                </select>
                            </div>
                            {onToggleAutoCenter && (
                                <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={autoCenterOnImport}
                                        onChange={e => onToggleAutoCenter(e.target.checked)}
                                        className="accent-indigo-500"
                                    />
                                    Auto-center person on export
                                </label>
                            )}
                            <button
                                onClick={() => { setActiveTab('branding'); setBrandDraft(brandSettings); setBrandSaved(false); }}
                                className="text-xs px-3 py-1.5 bg-purple-900/40 border border-purple-700/40 hover:bg-purple-800/60 rounded transition-colors flex items-center gap-1.5 text-purple-300 hover:text-white"
                                title="Edit brand settings and social packages"
                            >
                                🎨 Branding
                            </button>
                        </div>
                        {generatedShorts.length === 0 ? (
                            <div className="text-center py-12 text-gray-500">
                                <div className="text-4xl mb-3">⚡</div>
                                <div>No shorts generated yet. Use AI Search to find content, then generate shorts.</div>
                            </div>
                        ) : (
                            <div className="space-y-8">
                                {/* Global Export All button — opens modal with one link per short */}
                                {generatedShorts.length > 1 && (
                                    <div className="flex justify-end">
                                        <button
                                            onClick={() => { setExportAllOpenedIds(new Set()); setExportAllModalShorts(generatedShorts); }}
                                            className="text-sm bg-green-600 hover:bg-green-500 text-white px-5 py-2.5 rounded-lg transition-colors flex items-center gap-2 font-medium"
                                        >
                                            Export All {generatedShorts.length} Shorts in New Tabs
                                        </button>
                                    </div>
                                )}
                                {Object.entries(shortsByVideo).map(([videoId, shorts]: [string, GeneratedShort[]]) => {
                                    const video = videos.find(v => v.id === videoId);
                                    return (
                                        <div key={videoId} className="bg-[#1a1a1a]/50 border border-[#333] rounded-xl p-4">
                                            <div className="flex items-center gap-4 mb-4 pb-4 border-b border-[#333]">
                                                <img
                                                    src={video?.thumbnailUrl || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`}
                                                    className="w-24 h-16 object-cover rounded shadow-md bg-black"
                                                    alt=""
                                                />
                                                <div className="flex-1">
                                                    <h3 className="font-bold text-lg text-white">{video?.title || 'Unknown Sermon'}</h3>
                                                    <span className="text-xs bg-indigo-600/20 text-indigo-400 px-2 py-0.5 rounded border border-indigo-600/30">
                                                        {shorts.length} Short{shorts.length !== 1 ? 's' : ''} Generated
                                                    </span>
                                                </div>
                                                {shorts.length > 1 && (
                                                    <button
                                                        onClick={() => { setExportAllOpenedIds(new Set()); setExportAllModalShorts(shorts); }}
                                                        className="text-sm bg-green-600 hover:bg-green-500 text-white px-4 py-2 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                                                    >
                                                        Export All {shorts.length}
                                                    </button>
                                                )}
                                            </div>

                                            <div className="grid grid-cols-2 gap-4">
                                                {shorts.map(short => {
                                                    return (
                                                    <div key={short.id} className="bg-[#1a1a1a] rounded-lg p-4 border border-[#333] hover:border-indigo-500/50 transition-colors">
                                                        <div className="flex items-start justify-between mb-2">
                                                            <h3 className="font-medium text-sm text-white">{short.title}</h3>
                                                            <button onClick={() => handleDeleteShort(short.id)} className="text-gray-500 hover:text-red-400 text-sm p-1">🗑</button>
                                                        </div>
                                                        <p className="text-xs text-gray-400 mb-3 line-clamp-2">Prompt: "{short.prompt}"</p>
                                                        <div className="flex items-center justify-between mt-auto">
                                                            <span className="text-xs text-indigo-400 font-mono">{formatDuration(short.totalDuration)} • {short.segments.length} clips</span>
                                                            <div className="flex gap-2">
                                                                <button onClick={() => { setGeneratedShortsPreview([short]); setGeneratedShort(short); setSelectedShortIndex(0); setShowShortModal(true); }} className="text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded transition-colors">Preview</button>
                                                                {onExportShort && (() => {
                                                                    const thisExporting = exportingShortId === short.id;
                                                                    const anyExporting = exportingShortId !== null;
                                                                    return (
                                                                    <button
                                                                        onClick={async () => {
                                                                            if (exportingShortId) return;
                                                                            setExportingShortId(short.id);
                                                                            setExportProgress({ label: 'Starting…', pct: 2 });
                                                                            try {
                                                                                await onExportShort(short, (label, pct) => setExportProgress({ label, pct }));
                                                                            } catch (e) {
                                                                                alert('Export failed');
                                                                            } finally {
                                                                                setExportingShortId(null);
                                                                                setExportProgress(null);
                                                                            }
                                                                        }}
                                                                        disabled={anyExporting}
                                                                        className="text-xs bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-3 py-1.5 rounded transition-colors"
                                                                    >
                                                                        {thisExporting ? 'Exporting…' : 'Export'}
                                                                    </button>
                                                                    );
                                                                })()}
                                                            </div>
                                                        </div>
                                                        {/* Per-short export progress bar */}
                                                        {exportingShortId === short.id && exportProgress && (
                                                            <div className="mt-2">
                                                                <div className="flex items-center justify-between text-[10px] text-gray-400 mb-1">
                                                                    <span className="truncate">{exportProgress.label}</span>
                                                                    <span className="font-mono">{Math.round(exportProgress.pct)}%</span>
                                                                </div>
                                                                <div className="h-1.5 rounded bg-[#0f0f0f] border border-[#333] overflow-hidden">
                                                                    <div className="h-full bg-blue-500 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(0, exportProgress.pct))}%` }} />
                                                                </div>
                                                            </div>
                                                        )}

                                                    </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Category Modal */}
            {showCategoryModal && (
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
                    <div className="bg-[#1a1a1a] rounded-xl p-6 w-80 border border-[#333]">
                        <h3 className="text-lg font-bold mb-4">New Category</h3>
                        <input type="text" value={newCategoryName} onChange={e => setNewCategoryName(e.target.value)} placeholder="Category name" className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 mb-3 focus:border-indigo-500 outline-none" autoFocus />
                        <div className="flex items-center gap-2 mb-4">
                            <span className="text-sm text-gray-400">Color:</span>
                            <input type="color" value={newCategoryColor} onChange={e => setNewCategoryColor(e.target.value)} className="w-8 h-8 rounded cursor-pointer" />
                        </div>
                        <div className="flex justify-end gap-2">
                            <button onClick={() => setShowCategoryModal(false)} className="px-4 py-2 hover:bg-[#333] rounded">Cancel</button>
                            <button onClick={handleAddCategory} disabled={!newCategoryName.trim()} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded">Add</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Brand Settings Modal */}
            {showBrandSettingsModal && (
                <BrandSettingsModal
                    initial={brandSettings}
                    onCancel={() => setShowBrandSettingsModal(false)}
                    onSave={handleSaveBrandSettings}
                />
            )}

            {/* Short Generation Modal */}
            {showShortModal && (
                <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
                    <div className={`bg-[#1a1a1a] rounded-xl w-full ${generatedShortsPreview.length > 0 || generatedShort ? 'max-w-5xl' : 'max-w-3xl'} max-h-[90vh] overflow-hidden border border-[#333] flex flex-col transition-all`}>
                        <div className="p-4 border-b border-[#333] flex items-center justify-between">
                            <h3 className="text-lg font-bold">⚡ Generate Short</h3>
                            <button onClick={() => setShowShortModal(false)} className="text-gray-400 hover:text-white text-xl">×</button>
                        </div>

                        {generatedShortsPreview.length === 0 && !generatedShort ? (
                            <div className="flex-1 overflow-auto p-6">
                                <p className="text-sm text-gray-400 mb-4">Generate viral shorts from: <span className="text-white font-medium">{videos.find(v => v.id === shortTargetVideo)?.title}</span></p>
                                <div className="space-y-4">
                                    <div>
                                        <label className="block text-sm text-gray-400 mb-1">What content to find? <span className="text-gray-600">(optional)</span></label>
                                        <input type="text" value={shortPrompt} onChange={e => setShortPrompt(e.target.value)} placeholder="Leave empty for AI to find the most viral moments..." className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 focus:border-indigo-500 outline-none" />
                                        <p className="text-xs text-gray-600 mt-1">AI will generate {shortCount} different options ranked by viral potential</p>
                                    </div>
                                    <div>
                                        <label className="block text-sm text-gray-400 mb-1">Target Duration</label>
                                        <select value={shortDuration} onChange={e => setShortDuration(Number(e.target.value))} className="w-full bg-[#222] border border-[#333] rounded px-3 py-2">
                                            <option value={30}>30 seconds (recommended)</option>
                                            <option value={60}>60 seconds</option>
                                            <option value={90}>90 seconds</option>
                                        </select>
                                    </div>
                                    {/* AI model picker. Three ways to generate:
                                        1) Cloud model with API key (Gemini/GPT/DeepSeek)
                                        2) Local Codex — uses your ChatGPT login, no API key
                                        3) Copy-paste (the "Use ChatGPT/Claude/Gemini" section below) */}
                                    <div className="bg-purple-900/10 border border-purple-500/20 rounded p-3">
                                        <label className="block text-xs text-purple-300 mb-1 font-semibold">AI Model — pick how to generate</label>
                                        <select
                                            value={autoDiscoveryModel}
                                            onChange={e => setAutoDiscoveryModel(e.target.value)}
                                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-purple-500 outline-none"
                                        >
                                            <optgroup label="Local — no API key (uses your login)">
                                                <option value="codex">💻 Codex — uses your ChatGPT account, no API key</option>
                                            </optgroup>
                                            <optgroup label="Cloud — needs an API key">
                                                <option value="gemini-3.5-flash">Gemini 3.5 Flash — fast, free tier (recommended)</option>
                                                <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro — Google flagship (paid)</option>
                                                <option value="gemini-2.5-pro">Gemini 2.5 Pro — free tier</option>
                                                <option value="gpt-5.5">GPT-5.5 — OpenAI flagship (paid)</option>
                                                <option value="gpt-5.4-mini">GPT-5.4 mini — fast, cheap (paid OpenAI)</option>
                                                <option value="deepseek-v4-pro">DeepSeek V4 Pro — strong reasoning, slow (~15-30s)</option>
                                            </optgroup>
                                        </select>
                                        {autoDiscoveryModel === 'codex' ? (
                                            <div className="mt-2">
                                                {codexChecking ? (
                                                    <p className="text-[10px] text-gray-400">Checking Codex…</p>
                                                ) : codexStatus && !codexStatus.installed ? (
                                                    <p className="text-[10px] text-amber-300">Codex isn't installed yet. It installs automatically next time you update the app (or run <span className="font-mono">npm install -g @openai/codex</span>).</p>
                                                ) : codexStatus && !codexStatus.loggedIn ? (
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="text-[10px] text-amber-300">One-time setup: connect your ChatGPT account.</span>
                                                        <button onClick={connectCodex} className="px-2 py-1 rounded text-[10px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white">Connect ChatGPT</button>
                                                        <button onClick={checkCodexStatus} className="px-2 py-1 rounded text-[10px] text-gray-300 border border-[#444] hover:border-gray-300">Check again</button>
                                                    </div>
                                                ) : codexStatus && codexStatus.loggedIn ? (
                                                    <p className="text-[10px] text-emerald-400">✓ Codex connected — generates with no API key.</p>
                                                ) : (
                                                    <p className="text-[10px] text-gray-500">Checking Codex availability…</p>
                                                )}
                                            </div>
                                        ) : (
                                            <p className="text-[10px] text-gray-500 mt-1">High-context models run in one call. DeepSeek splits into discover→finalize. No API key? Pick Codex above, or use copy-paste below.</p>
                                        )}
                                    </div>

                                    <div>
                                        <label className="block text-sm text-gray-400 mb-1">Number of Shorts</label>
                                        <div className="grid grid-cols-6 gap-1.5">
                                            {[1, 2, 3, 5, 7, 10].map(n => (
                                                <button
                                                    key={n}
                                                    onClick={() => setShortCount(n)}
                                                    className={`py-1.5 rounded text-sm font-medium transition-colors ${shortCount === n ? 'bg-purple-600 text-white' : 'bg-[#222] border border-[#333] text-gray-400 hover:border-purple-500'}`}
                                                >
                                                    {n}
                                                </button>
                                            ))}
                                        </div>
                                        <p className="text-xs text-gray-600 mt-1">Fewer = more focused reasoning per short. More = wider variety.</p>
                                    </div>

                                    <div className="flex items-center justify-between bg-[#1a1a1a] border border-[#333] rounded-lg px-3 py-2.5">
                                        <div>
                                            <span className="text-sm text-gray-300">B-Roll Suggestions</span>
                                            <p className="text-xs text-gray-600 mt-0.5">AI suggests stock footage from Pexels for each clip. Disable to focus purely on clip selection quality.</p>
                                        </div>
                                        <button
                                            onClick={() => setBRollEnabled(!bRollEnabled)}
                                            className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ml-3 ${bRollEnabled ? 'bg-purple-600' : 'bg-[#444]'}`}
                                        >
                                            <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${bRollEnabled ? 'translate-x-5' : ''}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between bg-[#1a1a1a] border border-[#333] rounded-lg px-3 py-2.5">
                                        <div>
                                            <span className="text-sm text-gray-300">Avoid duplicate moments</span>
                                            <p className="text-xs text-gray-600 mt-0.5">When ON: AI is told which moments already exist and picks different ones. Turn OFF to intentionally re-do the same narrative arc with a different model/angle.</p>
                                        </div>
                                        <button
                                            onClick={() => setAvoidDuplicates(!avoidDuplicates)}
                                            className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ml-3 ${avoidDuplicates ? 'bg-purple-600' : 'bg-[#444]'}`}
                                        >
                                            <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${avoidDuplicates ? 'translate-x-5' : ''}`} />
                                        </button>
                                    </div>

                                    <button onClick={handleGenerateShort} disabled={isGeneratingShort} className="w-full py-3 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 rounded-lg font-bold">
                                        {isGeneratingShort ? `🔄 Generating ${shortCount} short${shortCount === 1 ? '' : 's'}...` : shortPrompt.trim() ? `⚡ Generate ${shortCount} Shorts` : `✨ Auto-Generate ${shortCount} Best Moments`}
                                    </button>

                                    {twoRoundProgress && <TwoRoundProgressPanel progress={twoRoundProgress} />}
                                </div>

                                {/* Prompt Instructions — editable, above copy-prompt section */}
                                <details className="mt-6 pt-6 border-t border-[#333]">
                                    <summary className="cursor-pointer flex items-center justify-between select-none list-none mb-2">
                                        <h4 className="text-sm font-bold text-gray-300">Prompt Instructions</h4>
                                        <span className="text-[10px] text-gray-500">click to expand / collapse</span>
                                    </summary>
                                    <p className="text-xs text-gray-500 mb-2">
                                        These editing instructions are injected into every prompt sent to the AI. Edit them to customise how shorts are selected and cut.
                                    </p>
                                    <textarea
                                        value={editingInstructions}
                                        onChange={e => setEditingInstructions(e.target.value)}
                                        className="w-full bg-[#111] border border-[#444] rounded-lg px-3 py-2 text-xs font-mono text-gray-300 focus:border-indigo-500 outline-none resize-y"
                                        style={{ minHeight: '220px' }}
                                        spellCheck={false}
                                    />
                                    <div className="flex justify-end mt-1">
                                        <button
                                            onClick={() => setEditingInstructions(DEFAULT_EDITING_INSTRUCTIONS)}
                                            className="text-[10px] text-gray-500 hover:text-indigo-400 transition-colors"
                                        >
                                            Reset to default
                                        </button>
                                    </div>
                                </details>

                                <div className="mt-6 pt-6 border-t border-[#333]">
                                    <h4 className="text-sm font-bold text-gray-300">No API key? Use ChatGPT, Claude, or Gemini</h4>
                                    <p className="text-xs text-gray-500 mt-1 mb-4">
                                        Follow the numbered steps below. You don't need to set anything up — just copy, paste into your AI chat, and paste the answer back.
                                    </p>
                                    <div className="space-y-4">
                                        {/* STEP 1 — Copy the prompt. Highlighted (pulsing ring) while it's the next action. */}
                                        <div className={`rounded-lg p-3 space-y-2 transition-all ${manualStep === 'copy' ? 'bg-purple-900/25 border border-purple-400 step-active' : 'bg-purple-900/10 border border-purple-500/30'}`}>
                                            <div className="flex items-center justify-between gap-3">
                                                <div className="flex items-start gap-2 min-w-0">
                                                    <span className={`flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold ${manualStep === 'copy' ? 'bg-purple-400 text-black' : 'bg-purple-700 text-white'}`}>1</span>
                                                    <div className="min-w-0">
                                                        <h5 className="text-xs font-bold text-purple-100">Copy the prompt</h5>
                                                        <p className="text-[11px] text-purple-300/70 mt-0.5">Then open ChatGPT / Claude / Gemini and paste it in. Wait for the AI's answer.</p>
                                                    </div>
                                                </div>
                                                <button
                                                    onClick={handleCopySinglePrompt}
                                                    disabled={isTwoRoundBusy}
                                                    className={`px-3 py-1.5 rounded text-xs font-bold text-white whitespace-nowrap disabled:opacity-50 ${manualStep === 'copy' ? 'bg-purple-500 hover:bg-purple-400' : 'bg-purple-700 hover:bg-purple-600'}`}
                                                >
                                                    {manualStep === 'copy' ? '① Copy Prompt' : 'Copy Prompt'}
                                                </button>
                                            </div>
                                        </div>

                                        <details className="group">
                                            <summary className="cursor-pointer list-none flex items-center justify-between px-1 py-2 select-none text-[10px] text-gray-500 uppercase tracking-wider hover:text-gray-300">
                                                <span>Two-step flow (for older small-context models)</span>
                                                <span className="text-gray-600 group-open:rotate-180 transition-transform">▼</span>
                                            </summary>
                                            <div className="mt-2 space-y-3">
                                        <div className="bg-[#111] border border-[#333] rounded-lg p-3 space-y-3">
                                            <div className="flex items-center justify-between gap-3">
                                                <div>
                                                    <h5 className="text-xs font-bold text-white">Round 1: Moment discovery</h5>
                                                    <p className="text-[11px] text-gray-500 mt-0.5">Copies a lightweight prompt that asks for 7 candidate ranges only.</p>
                                                </div>
                                                <button
                                                    onClick={handleCopyDiscoveryPrompt}
                                                    disabled={isTwoRoundBusy}
                                                    className="px-3 py-1.5 bg-[#222] border border-[#444] hover:bg-[#333] hover:border-indigo-500 disabled:opacity-50 rounded text-xs font-medium"
                                                >
                                                    Copy Discovery Prompt
                                                </button>
                                            </div>

                                            <textarea
                                                value={discoveryResultJson}
                                                onChange={e => setDiscoveryResultJson(e.target.value)}
                                                placeholder="Paste ChatGPT's discovery candidate JSON here..."
                                                className="w-full bg-[#1a1a1a] border border-[#444] rounded px-3 py-2 text-xs font-mono text-gray-300 focus:border-indigo-500 outline-none h-20 resize-none"
                                            />

                                            <div className="flex items-center gap-2 flex-wrap">
                                                <button
                                                    onClick={handleParseDiscoveryResult}
                                                    disabled={!discoveryResultJson.trim()}
                                                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded text-xs font-bold"
                                                >
                                                    Paste Discovery Result
                                                </button>
                                                <button
                                                    onClick={handleUseTopThreeCandidates}
                                                    disabled={discoveryCandidates.length === 0}
                                                    className="px-3 py-1.5 bg-[#222] border border-[#444] hover:bg-[#333] disabled:opacity-50 rounded text-xs"
                                                >
                                                    Use Top {shortCount} Candidates
                                                </button>
                                                <label className="flex items-center gap-2 text-[11px] text-gray-400 ml-auto">
                                                    Window Padding
                                                    <select
                                                        value={windowPaddingSeconds}
                                                        onChange={e => setWindowPaddingSeconds(Number(e.target.value))}
                                                        className="bg-[#222] border border-[#444] rounded px-2 py-1 text-xs"
                                                    >
                                                        <option value={5}>5s</option>
                                                        <option value={10}>10s</option>
                                                        <option value={20}>20s</option>
                                                    </select>
                                                </label>
                                            </div>

                                            {discoveryCandidates.length > 0 && (
                                                <div className="space-y-1 max-h-40 overflow-auto pr-1">
                                                    {discoveryCandidates.map(candidate => (
                                                        <label key={candidate.rank} className="flex gap-2 items-start bg-[#181818] border border-[#2a2a2a] rounded px-2 py-1.5 text-xs cursor-pointer hover:border-[#444]">
                                                            <input
                                                                type="checkbox"
                                                                checked={selectedDiscoveryRanks.includes(candidate.rank)}
                                                                onChange={() => toggleDiscoveryCandidate(candidate.rank)}
                                                                className="mt-0.5 accent-indigo-500"
                                                            />
                                                            <span className="min-w-0">
                                                                <span className="text-white font-medium">#{candidate.rank} {candidate.title}</span>
                                                                <span className="text-gray-500 ml-2">{candidate.approxStart.toFixed(1)}s-{candidate.approxEnd.toFixed(1)}s</span>
                                                                {candidate.whyItWorks && <span className="block text-[11px] text-gray-500 truncate">{candidate.whyItWorks}</span>}
                                                            </span>
                                                        </label>
                                                    ))}
                                                </div>
                                            )}
                                        </div>

                                        <div className="bg-[#111] border border-[#333] rounded-lg p-3 space-y-3">
                                            <div className="flex items-center justify-between gap-3">
                                                <div>
                                                    <h5 className="text-xs font-bold text-white">Round 2: Import-ready JSON</h5>
                                                    <p className="text-[11px] text-gray-500 mt-0.5">Copy the final prompt, paste ChatGPT's JSON result below, validate it, then import.</p>
                                                </div>
                                                <button
                                                    onClick={handleCopyFinalJsonPrompt}
                                                    disabled={isTwoRoundBusy || selectedDiscoveryRanks.length !== shortCount}
                                                    className="px-3 py-1.5 bg-[#222] border border-[#444] hover:bg-[#333] hover:border-indigo-500 disabled:opacity-50 rounded text-xs font-medium"
                                                >
                                                    Copy Final JSON Prompt
                                                </button>
                                            </div>
                                        </div>
                                            </div>
                                        </details>

                                        {/* STEP 2 — Paste the AI's answer. Highlighted (glow) once the prompt
                                            is copied. Validation + import happen automatically. */}
                                        <div className={`rounded-lg p-3 space-y-3 transition-all ${manualStep === 'paste' ? 'bg-[#14140f] border border-purple-400 step-active' : 'bg-[#111] border border-[#333]'}`}>
                                            <div className="flex items-start gap-2">
                                                <span className={`flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold ${manualStep === 'paste' ? 'bg-purple-400 text-black' : 'bg-[#333] text-gray-300'}`}>2</span>
                                                <div>
                                                    <h5 className="text-xs font-bold text-white">Paste the AI's answer here</h5>
                                                    <p className="text-[11px] text-gray-500 mt-0.5">It imports automatically — you don't need to press anything. The app fills in the word timings for you.</p>
                                                </div>
                                            </div>

                                            <textarea
                                                value={externalAiJson}
                                                onChange={e => setExternalAiJson(e.target.value)}
                                                placeholder="Paste the AI's full response here…"
                                                className={`w-full bg-[#1a1a1a] border rounded-lg px-3 py-2 text-xs font-mono text-green-400 outline-none h-24 resize-none ${manualStep === 'paste' ? 'border-purple-400 focus:border-purple-300' : 'border-[#444] focus:border-indigo-500'}`}
                                            />

                                            {isAutoImporting && (
                                                <div className="text-[11px] text-purple-300 flex items-center gap-2">
                                                    <span className="inline-block w-3 h-3 border-2 border-purple-400 border-t-transparent rounded-full animate-spin" />
                                                    Checking and importing…
                                                </div>
                                            )}

                                            {/* Manual fallback import (in case auto didn't fire) */}
                                            {!isAutoImporting && externalAiJson.trim() && manualStep !== 'error' && (
                                                <button
                                                    onClick={handleImportJson}
                                                    className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-bold"
                                                >
                                                    Import now
                                                </button>
                                            )}
                                        </div>

                                        {/* ERROR STEP — only shows when something failed. Repair button glows. */}
                                        {manualStep === 'error' && (
                                            <div className="bg-[#160f0f] border border-red-900/50 rounded-lg p-3 space-y-2">
                                                <div className="flex items-start gap-2">
                                                    <span className="flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold bg-yellow-400 text-black">!</span>
                                                    <div>
                                                        <h5 className="text-xs font-bold text-yellow-200">The AI's answer needs a quick fix</h5>
                                                        <p className="text-[11px] text-gray-400 mt-0.5">Copy the repair prompt, paste it back into the same AI chat, then paste its corrected answer above. It'll import automatically.</p>
                                                    </div>
                                                </div>
                                                {twoRoundErrors.length > 0 && (
                                                    <div className="text-[10px] text-red-300/80 space-y-0.5 max-h-20 overflow-auto">
                                                        {twoRoundErrors.slice(0, 5).map((error, index) => (
                                                            <div key={`error-${index}`}>• {error}</div>
                                                        ))}
                                                    </div>
                                                )}
                                                <button
                                                    onClick={handleCopyRepairPrompt}
                                                    disabled={!repairPromptText}
                                                    className="w-full py-2 rounded-lg text-sm font-bold text-black bg-yellow-400 hover:bg-yellow-300 disabled:opacity-50 step-active-warn"
                                                >
                                                    Copy Repair Prompt
                                                </button>
                                            </div>
                                        )}

                                        {twoRoundWarnings.length > 0 && manualStep !== 'error' && (
                                            <div className="bg-[#1a160f] border border-yellow-900/40 rounded-lg p-3 text-xs space-y-1">
                                                {twoRoundWarnings.map((warning, index) => (
                                                    <div key={`warning-${index}`} className="text-yellow-300">{warning}</div>
                                                ))}
                                            </div>
                                        )}

                                    </div>
                                </div>

                            </div>
                        ) : (
                            /* ===== Multi-Short Preview Grid ===== */
                            <div className="flex-1 overflow-auto p-4">
                                <div className="flex items-center justify-between mb-4">
                                    <div>
                                        <h4 className="text-sm font-bold text-white">{generatedShortsPreview.length} Shorts Generated</h4>
                                        <p className="text-xs text-gray-500">Select one to export, or export all to render queue</p>
                                    </div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <button onClick={() => { setGeneratedShortsPreview([]); setGeneratedShort(null); setSelectedShortIndex(null); setOmittedClips(new Map()); setClipBasket([]); }} className="px-3 py-1.5 text-xs border border-[#333] hover:bg-[#222] rounded text-gray-400">Start Over</button>
                                        {/* Caption mode selector */}
                                        <div className="flex items-center gap-1 bg-[#222] border border-[#333] rounded overflow-hidden">
                                            <button
                                                onClick={() => setCaptionMode('sentences')}
                                                className={`px-2 py-1.5 text-[10px] font-medium transition-colors ${captionMode === 'sentences' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'}`}
                                                title="Display captions as groups of words (default)"
                                            >
                                                Sentences
                                            </button>
                                            <button
                                                onClick={() => setCaptionMode('words')}
                                                className={`px-2 py-1.5 text-[10px] font-medium transition-colors ${captionMode === 'words' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'}`}
                                                title="Display one word at a time (TikTok-style)"
                                            >
                                                Word by Word
                                            </button>
                                            <button
                                                onClick={() => setCaptionMode('none')}
                                                className={`px-2 py-1.5 text-[10px] font-medium transition-colors ${captionMode === 'none' ? 'bg-red-700 text-white' : 'text-gray-400 hover:text-white'}`}
                                                title="No captions on the DLG layer (transcript still available in Transcript tab)"
                                            >
                                                No DLG
                                            </button>
                                        </div>
                                        {/* Word padding controls */}
                                        <div className="flex items-center gap-1.5 text-[10px] text-gray-400">
                                            <span className="text-gray-500">Pad:</span>
                                            <div className="flex items-center gap-0.5">
                                                <button onClick={() => setWordPadBefore(Math.max(-5, wordPadBefore - 1))} className="w-4 h-4 flex items-center justify-center bg-[#222] border border-[#444] rounded text-[9px] hover:bg-[#333]">-</button>
                                                <span className="w-3 text-center text-[10px]">{wordPadBefore}</span>
                                                <button onClick={() => setWordPadBefore(Math.min(5, wordPadBefore + 1))} className="w-4 h-4 flex items-center justify-center bg-[#222] border border-[#444] rounded text-[9px] hover:bg-[#333]">+</button>
                                                <span className="text-gray-600 text-[9px]">before</span>
                                            </div>
                                            <div className="flex items-center gap-0.5">
                                                <button onClick={() => setWordPadAfter(Math.max(-5, wordPadAfter - 1))} className="w-4 h-4 flex items-center justify-center bg-[#222] border border-[#444] rounded text-[9px] hover:bg-[#333]">-</button>
                                                <span className="w-3 text-center text-[10px]">{wordPadAfter}</span>
                                                <button onClick={() => setWordPadAfter(Math.min(5, wordPadAfter + 1))} className="w-4 h-4 flex items-center justify-center bg-[#222] border border-[#444] rounded text-[9px] hover:bg-[#333]">+</button>
                                                <span className="text-gray-600 text-[9px]">after</span>
                                            </div>
                                        </div>
                                        {/* Export button — cart takes priority, falls back to selected short */}
                                        {onExportShort && (clipBasket.length > 0 || selectedShortIndex !== null) && (
                                            <button
                                                onClick={async () => {
                                                    if (isExporting) return;
                                                    setIsExporting(true);
                                                    setExportProgress({ label: 'Starting…', pct: 2 });
                                                    try {
                                                        const syntheticShort = await buildExportShort();
                                                        if (syntheticShort) {
                                                            await onExportShort(syntheticShort, (label, pct) => setExportProgress({ label, pct }));
                                                            setShowShortModal(false);
                                                        }
                                                    } finally {
                                                        setIsExporting(false);
                                                        setExportProgress(null);
                                                    }
                                                }}
                                                disabled={isExporting}
                                                className="px-4 py-1.5 text-xs bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded font-medium"
                                            >
                                                {isExporting ? (exportProgress ? `${exportProgress.label} ${Math.round(exportProgress.pct)}%` : 'Exporting…') : clipBasket.length > 0 ? `Export Cart (${clipBasket.length})` : 'Export Selected'}
                                            </button>
                                        )}
                                        {/* Export All button — opens modal with one link per short */}
                                        {generatedShortsPreview.length > 1 && (
                                            <button
                                                onClick={() => { setExportAllOpenedIds(new Set()); setExportAllModalShorts(generatedShortsPreview); }}
                                                className="px-4 py-1.5 text-xs bg-green-600 hover:bg-green-500 rounded font-medium"
                                            >
                                                Export All {generatedShortsPreview.length}
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* Social Media Packages panel */}
                                <div className="mb-4 space-y-2">

                                    {/* Auto-generate with API key — collapsible */}
                                    <details className="bg-[#1a1a1a] border border-[#333] rounded-lg group">
                                        <summary className="cursor-pointer px-4 py-3 flex items-center justify-between select-none list-none">
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-bold text-gray-300">⚡ Auto-Generate Social Packages</span>
                                                <span className="text-[10px] text-gray-500">(uses API key)</span>
                                                {generatedShortsPreview.filter(s => s.socialPackage).length > 0 && (
                                                    <span className="text-[10px] bg-purple-600/30 text-purple-300 px-1.5 py-0.5 rounded">
                                                        {generatedShortsPreview.filter(s => s.socialPackage).length}/{generatedShortsPreview.length} done
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-gray-500 text-xs group-open:rotate-180 transition-transform">▼</span>
                                        </summary>
                                        <div className="px-4 pb-4 pt-2 border-t border-[#333] space-y-3">
                                            <p className="text-xs text-gray-500">Automatically generate Instagram, TikTok & YouTube copy for all shorts using your configured API key.</p>
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">AI Model</label>
                                                <select
                                                    value={socialModel}
                                                    onChange={e => setSocialModel(e.target.value)}
                                                    className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-purple-500 outline-none"
                                                >
                                                    <optgroup label="Local — no API key (uses your login)">
                                                        <option value="codex">💻 Codex — uses your ChatGPT account, no API key</option>
                                                    </optgroup>
                                                    <optgroup label="Cloud — needs an API key">
                                                        <option value="gemini-3.5-flash">Gemini 3.5 Flash — fast, free tier (recommended)</option>
                                                        <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro — Google flagship (paid)</option>
                                                        <option value="gemini-2.5-pro">Gemini 2.5 Pro — free tier</option>
                                                        <option value="gemini-2.5-flash-lite">Gemini 2.5 Flash Lite — fastest</option>
                                                        <option value="gpt-5.5">GPT-5.5 — OpenAI flagship (paid)</option>
                                                        <option value="gpt-5.4-mini">GPT-5.4 mini — fast, cheap (paid OpenAI)</option>
                                                        <option value="deepseek-v4-pro">DeepSeek V4 Pro — cheap</option>
                                                    </optgroup>
                                                </select>
                                                {socialModel === 'codex' && (
                                                    <p className="text-[10px] text-emerald-400/80 mt-1">Uses your ChatGPT login. If it's not connected yet, pick Codex in the main generator above and click "Connect ChatGPT" first.</p>
                                                )}
                                            </div>
                                            <button
                                                onClick={handleGenerateSocialPackages}
                                                disabled={isGeneratingSocial}
                                                className="w-full py-2 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 rounded-lg text-sm font-bold"
                                            >
                                                {isGeneratingSocial ? '⏳ Generating...' : `⚡ Generate Social Packages for All ${generatedShortsPreview.length} Shorts`}
                                            </button>
                                        </div>
                                    </details>


                                </div>

                                {/* Expanded preview when a card is selected */}
                                {selectedShortIndex !== null && generatedShortsPreview[selectedShortIndex] && (
                                    <div className="mb-4">
                                        {/* Export Cart — always visible when clips have been added */}
                                        {clipBasket.length > 0 && (
                                            <div className="mb-3 bg-[#1a1a1a] border border-purple-500/30 rounded-lg p-3">
                                                <div className="flex items-center justify-between mb-2">
                                                    <h5 className="text-xs font-bold text-purple-300">
                                                        🛒 Export Cart ({clipBasket.length} clip{clipBasket.length !== 1 ? 's' : ''} &middot; {formatDuration(clipBasket.reduce((s, c) => s + (c.segment.endTime - c.segment.startTime), 0))})
                                                    </h5>
                                                    <button onClick={() => setClipBasket([])} className="text-[9px] text-gray-500 hover:text-red-400 transition-colors">Clear All</button>
                                                </div>
                                                <div className="space-y-1 max-h-36 overflow-auto">
                                                    {clipBasket.map((clip, ci) => (
                                                        <div key={`${clip.shortId}_${clip.segmentIndex}`} className="flex items-center gap-2 text-[10px] bg-[#222] rounded px-2 py-1 border border-[#333]">
                                                            <span className="text-gray-500 font-mono w-4">{ci + 1}.</span>
                                                            <span className="text-purple-300 font-medium whitespace-nowrap">#{clip.shortIndex + 1}/C{clip.segmentIndex + 1}</span>
                                                            <span className="text-gray-400 truncate flex-1" title={clip.segment.text}>{clip.segment.text}</span>
                                                            <span className="text-gray-600 text-[9px] whitespace-nowrap">
                                                                {Math.floor(clip.segment.startTime / 60)}:{Math.floor(clip.segment.startTime % 60).toString().padStart(2, '0')}&ndash;{Math.floor(clip.segment.endTime / 60)}:{Math.floor(clip.segment.endTime % 60).toString().padStart(2, '0')}
                                                            </span>
                                                            <button onClick={() => setClipBasket(prev => prev.filter((_, i) => i !== ci))} className="text-gray-500 hover:text-red-400 text-xs transition-colors">&times;</button>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                        <div className="text-xs text-gray-500 mb-1 font-bold uppercase tracking-wide">
                                            Preview — #{selectedShortIndex + 1} {generatedShortsPreview[selectedShortIndex].title}
                                        </div>
                                        <ShortDetailPlayer
                                            short={generatedShortsPreview[selectedShortIndex]}
                                            videoId={generatedShortsPreview[selectedShortIndex].videoId}
                                            omittedClips={omittedClips.get(generatedShortsPreview[selectedShortIndex].id)}
                                            onToggleOmit={(si) => {
                                                const short = generatedShortsPreview[selectedShortIndex];
                                                setOmittedClips(prev => {
                                                    const next = new Map(prev);
                                                    const set = new Set(next.get(short.id) || []);
                                                    if (set.has(si)) set.delete(si); else set.add(si);
                                                    next.set(short.id, set);
                                                    return next;
                                                });
                                            }}
                                            clipPadOverrides={clipPadOverrides}
                                            selectedClipForPad={selectedClipForPad}
                                            onSelectClipForPad={(shortId, si) => {
                                                setSelectedClipForPad(si === -1 ? null : { shortId, segmentIndex: si });
                                            }}
                                            onSetClipPad={(shortId, si, before, after) => {
                                                setClipPadOverrides(prev => {
                                                    const next = new Map(prev);
                                                    next.set(`${shortId}_${si}`, { before, after });
                                                    return next;
                                                });
                                            }}
                                            clipBasket={clipBasket}
                                            onToggleBasket={(si) => {
                                                const short = generatedShortsPreview[selectedShortIndex];
                                                const inBasket = clipBasket.some(c => c.shortId === short.id && c.segmentIndex === si);
                                                if (inBasket) {
                                                    setClipBasket(prev => prev.filter(c => !(c.shortId === short.id && c.segmentIndex === si)));
                                                } else {
                                                    setClipBasket(prev => [...prev, { shortId: short.id, shortIndex: selectedShortIndex, segmentIndex: si, shortTitle: short.title, segment: short.segments[si] }]);
                                                }
                                            }}
                                        />
                                    </div>
                                )}

                                {/* Grid of short previews */}
                                <div className="grid grid-cols-2 gap-3">
                                    {generatedShortsPreview.map((short, idx) => (
                                        <div
                                            key={short.id}
                                            onClick={() => setSelectedShortIndex(selectedShortIndex === idx ? null : idx)}
                                            className={`rounded-lg border cursor-pointer transition-all ${selectedShortIndex === idx ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/50' : 'border-[#333] bg-[#1a1a1a] hover:border-[#555]'}`}
                                        >
                                            {/* Title */}
                                            <div className="px-3 py-2 border-b border-[#333]">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-[10px] text-gray-500 font-mono">#{idx + 1}</span>
                                                    <h5 className="text-xs font-bold text-white truncate flex-1">{short.title}</h5>
                                                    <button
                                                        title="Replace just this short — copy a prompt for your AI, or use your API key"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (regenPanelIdx === idx) { setRegenPanelIdx(null); }
                                                            else { handleRegenCopyPrompt(idx); }
                                                        }}
                                                        disabled={regeneratingShortIdx === idx}
                                                        className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-purple-700 hover:bg-purple-600 disabled:opacity-50 text-white whitespace-nowrap"
                                                    >
                                                        {regeneratingShortIdx === idx ? '…' : '🔄 Regen'}
                                                    </button>
                                                </div>
                                                <p className="text-[10px] text-gray-500 mt-0.5">{formatDuration(short.totalDuration)} &middot; {short.segments.length} clips</p>

                                                {/* Copy-paste regen panel for THIS short. */}
                                                {regenPanelIdx === idx && (
                                                    <div className="mt-2 bg-[#161616] border border-purple-500/40 rounded-lg p-2 space-y-2" onClick={e => e.stopPropagation()}>
                                                        <p className="text-[10px] text-purple-200 leading-snug">
                                                            <span className="font-bold">Prompt copied.</span> Paste it into ChatGPT / Claude / Gemini, then paste the AI's reply below — this short updates automatically.
                                                        </p>
                                                        <textarea
                                                            value={regenPasteText}
                                                            onChange={e => setRegenPasteText(e.target.value)}
                                                            placeholder="Paste the AI's reply here…"
                                                            className="w-full bg-[#1a1a1a] border border-purple-400/50 rounded px-2 py-1.5 text-[10px] font-mono text-green-400 outline-none focus:border-purple-300 h-16 resize-none"
                                                        />
                                                        <div className="flex items-center gap-2">
                                                            <button
                                                                onClick={() => handleRegenCopyPrompt(idx)}
                                                                className="px-2 py-1 rounded text-[9px] font-bold bg-purple-700 hover:bg-purple-600 text-white"
                                                            >
                                                                Copy prompt again
                                                            </button>
                                                            <button
                                                                onClick={() => { regenLastAttemptRef.current = ''; tryImportRegenPaste(idx, false); }}
                                                                disabled={!regenPasteText.trim()}
                                                                className="px-2 py-1 rounded text-[9px] font-bold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white"
                                                            >
                                                                Import
                                                            </button>
                                                            <button
                                                                onClick={() => { setRegenPanelIdx(null); setRegenPasteText(''); }}
                                                                className="ml-auto px-2 py-1 rounded text-[9px] text-gray-400 hover:text-white"
                                                            >
                                                                Cancel
                                                            </button>
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <button
                                                                onClick={() => handleRegenerateShortApi(idx, 'codex')}
                                                                disabled={regeneratingShortIdx === idx}
                                                                className="px-2 py-1 rounded text-[9px] text-emerald-300 hover:text-white border border-emerald-500/30 hover:border-emerald-400/60 disabled:opacity-50"
                                                            >
                                                                {regeneratingShortIdx === idx ? 'Working…' : '💻 Use Codex (no key)'}
                                                            </button>
                                                            <button
                                                                onClick={() => handleRegenerateShortApi(idx)}
                                                                disabled={regeneratingShortIdx === idx}
                                                                className="px-2 py-1 rounded text-[9px] text-purple-300 hover:text-white border border-purple-500/30 hover:border-purple-400/60 disabled:opacity-50"
                                                            >
                                                                {regeneratingShortIdx === idx ? 'Working…' : 'Use my API key'}
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>

                                            {/* Video thumbnail player with integrated segmented timeline */}
                                            <div onClick={e => e.stopPropagation()}>
                                                <ShortThumbnailPlayer
                                                    short={short}
                                                    videoId={short.videoId}
                                                    shortIndex={idx}
                                                    omittedClips={omittedClips.get(short.id)}
                                                    clipBasket={clipBasket}
                                                    clipPadOverrides={clipPadOverrides}
                                                    selectedClipForPad={selectedClipForPad}
                                                    onToggleOmit={(si) => {
                                                        setOmittedClips(prev => {
                                                            const next = new Map(prev);
                                                            const set = new Set(next.get(short.id) || []);
                                                            if (set.has(si)) set.delete(si); else set.add(si);
                                                            next.set(short.id, set);
                                                            return next;
                                                        });
                                                    }}
                                                    onToggleBasket={(si) => {
                                                        const inBasket = clipBasket.some(c => c.shortId === short.id && c.segmentIndex === si);
                                                        if (inBasket) {
                                                            setClipBasket(prev => prev.filter(c => !(c.shortId === short.id && c.segmentIndex === si)));
                                                        } else {
                                                            setClipBasket(prev => [...prev, { shortId: short.id, shortIndex: idx, segmentIndex: si, shortTitle: short.title, segment: short.segments[si] }]);
                                                        }
                                                    }}
                                                    onSelectClipForPad={(shortId, si) => setSelectedClipForPad(si === -1 ? null : { shortId, segmentIndex: si })}
                                                    onSetClipPad={(shortId, si, before, after) => {
                                                        setClipPadOverrides(prev => {
                                                            const next = new Map(prev);
                                                            next.set(`${shortId}_${si}`, { before, after });
                                                            return next;
                                                        });
                                                    }}
                                                    onAddAllToBasket={() => {
                                                        const newClips = short.segments
                                                            .map((seg, si) => ({ shortId: short.id, shortIndex: idx, segmentIndex: si, shortTitle: short.title, segment: seg }))
                                                            .filter(c => !clipBasket.some(b => b.shortId === c.shortId && b.segmentIndex === c.segmentIndex));
                                                        if (newClips.length > 0) setClipBasket(prev => [...prev, ...newClips]);
                                                    }}
                                                />
                                            </div>

                                            {/* Collapsible B-Roll */}
                                            {short.bRollSuggestions && short.bRollSuggestions.length > 0 && (
                                                <div className="px-3 pb-1">
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); setExpandedBRoll(prev => ({ ...prev, [idx]: !prev[idx] })); }}
                                                        className="flex items-center gap-1 text-[10px] text-indigo-400 hover:text-indigo-300 w-full"
                                                    >
                                                        <span className={`transition-transform ${expandedBRoll[idx] ? 'rotate-90' : ''}`}>&#9656;</span>
                                                        B-Roll ({short.bRollSuggestions.length})
                                                    </button>
                                                    {expandedBRoll[idx] && (
                                                        <div className="mt-1 space-y-1 max-h-32 overflow-auto">
                                                            {short.bRollSuggestions.map((broll) => (
                                                                <div key={broll.id} className="text-[9px] text-gray-500 pl-3 border-l border-indigo-500/30">
                                                                    <span className="text-gray-400">{broll.searchQuery}</span> — {broll.rationale}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {/* Collapsible Keywords */}
                                            {short.segments.some(s => s.keywords && s.keywords.length > 0) && (
                                                <div className="px-3 pb-2">
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); setExpandedKeywords(prev => ({ ...prev, [idx]: !prev[idx] })); }}
                                                        className="flex items-center gap-1 text-[10px] text-yellow-400 hover:text-yellow-300 w-full"
                                                    >
                                                        <span className={`transition-transform ${expandedKeywords[idx] ? 'rotate-90' : ''}`}>&#9656;</span>
                                                        Keywords ({short.segments.reduce((n, s) => n + (s.keywords?.length || 0), 0)})
                                                    </button>
                                                    {expandedKeywords[idx] && (
                                                        <div className="mt-1 flex flex-wrap gap-1">
                                                            {short.segments.flatMap(seg =>
                                                                (seg.keywords || []).map((kw, ki) => (
                                                                    <span key={ki} className="text-[9px] px-1.5 py-0.5 rounded bg-yellow-600/20 text-yellow-300 border border-yellow-500/30">
                                                                        {kw.word}
                                                                    </span>
                                                                ))
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )
            }

            {/* ==================== TRENDS TAB ==================== */}
            {activeTab === 'trends' && (
                <div className="flex-1 overflow-y-auto p-6">
                    <TrendsTicker
                        items={trendState.items}
                        previousRanks={trendState.previousRanks}
                        loading={trendState.loading}
                        error={trendState.error}
                        filters={trendState.activeFilters}
                        onFiltersChange={handleTrendFiltersChange}
                        onRefresh={handleRefreshTrends}
                        onUseInPrompt={(item) => {
                            setTrendPreSelected(prev => {
                                if (prev.find(t => t.id === item.id)) return prev;
                                return [...prev, item];
                            });
                        }}
                    />

                    <RepostRanker
                        trends={trendState.items}
                        analyses={trendState.analyses}
                        onAnalysesUpdate={(analyses) => {
                            setTrendState(prev => ({
                                ...prev,
                                analyses,
                                analysesTimestamp: Date.now(),
                            }));
                        }}
                        onOpenInEditor={(shortId) => {
                            // Navigate to editor with this short loaded
                            if (onNavigateToEditor) onNavigateToEditor();
                        }}
                        onRegenerateWithTrends={(shortId, trendContext) => {
                            // Open short generation modal with trend context pre-filled
                            const short = generatedShorts.find(s => s.id === shortId);
                            if (short) {
                                setShortTargetVideo(short.videoId);
                                setShortPrompt(short.prompt + `\n\nFocus on alignment with trending topics: ${trendContext}`);
                                setShowShortModal(true);
                            }
                        }}
                    />

                    <TrendPromptBuilder
                        trends={trendState.items}
                        preSelectedTrends={trendPreSelected}
                        onGenerate={(enrichedPrompt, selectedTrends) => {
                            // Open short generation modal with enriched prompt
                            setShortPrompt(enrichedPrompt);
                            setShowShortModal(true);
                            // Store trending topic for the generated short
                            const topicName = selectedTrends.map(t => t.title).join(', ');
                            // This will be available when the short is saved
                        }}
                        onClearPreSelected={() => setTrendPreSelected([])}
                    />
                </div>
            )}

            {/* ==================== BRANDING TAB ==================== */}
            {activeTab === 'branding' && (
                <div className="flex-1 overflow-auto p-6">
                    <div className="max-w-2xl mx-auto space-y-8">

                        {/* Brand identity */}
                        <div>
                            <h2 className="text-lg font-bold text-white mb-1">Brand Identity</h2>
                            <p className="text-xs text-gray-500 mb-4">Auto-injected into every social media package. All fields optional.</p>
                            <div className="bg-[#161616] border border-[#2a2a2a] rounded-xl p-5 space-y-4">
                                {([
                                    { key: 'instagramHandle', label: 'Instagram Handle', placeholder: '@yourchurch', icon: '📸' },
                                    { key: 'tiktokHandle',    label: 'TikTok Handle',    placeholder: '@yourchurch', icon: '🎵' },
                                    { key: 'youtubeChannel', label: 'YouTube Channel',   placeholder: 'Your Church',  icon: '▶️' },
                                    { key: 'website',        label: 'Website',           placeholder: 'https://yourchurch.com', icon: '🌐' },
                                    { key: 'defaultCta',     label: 'Default CTA',       placeholder: 'Full sermon in bio', icon: '📣' },
                                ] as const).map(({ key, label, placeholder, icon }) => (
                                    <div key={key}>
                                        <label className="block text-xs font-medium text-gray-400 mb-1.5">{icon} {label}</label>
                                        <input
                                            type="text"
                                            value={(brandDraft as any)[key] || ''}
                                            onChange={e => { setBrandDraft(prev => ({ ...prev, [key]: e.target.value })); setBrandSaved(false); }}
                                            placeholder={placeholder}
                                            className="w-full bg-[#1e1e1e] border border-[#333] rounded-lg px-3 py-2 text-sm focus:border-purple-500 outline-none text-white placeholder-gray-600"
                                        />
                                    </div>
                                ))}
                                <div className="flex items-center gap-3 pt-1">
                                    <button
                                        onClick={() => {
                                            const next: BrandSettings = {
                                                instagramHandle: brandDraft.instagramHandle?.trim() || undefined,
                                                tiktokHandle: brandDraft.tiktokHandle?.trim() || undefined,
                                                youtubeChannel: brandDraft.youtubeChannel?.trim() || undefined,
                                                website: brandDraft.website?.trim() || undefined,
                                                defaultCta: brandDraft.defaultCta?.trim() || undefined,
                                            };
                                            saveBrandSettings(next);
                                            setBrandSettings(next);
                                            setBrandSaved(true);
                                        }}
                                        className="px-5 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-sm font-medium"
                                    >
                                        Save Brand Settings
                                    </button>
                                    {brandSaved && <span className="text-xs text-green-400">✓ Saved</span>}
                                </div>
                            </div>
                        </div>

                        {/* Social packages for existing shorts */}
                        <div>
                            <h2 className="text-lg font-bold text-white mb-1">Social Media Packages</h2>
                            <p className="text-xs text-gray-500 mb-4">
                                Generate platform-specific captions, hashtags and CTAs for your shorts.
                                Brand settings above are auto-injected. Generate a short first in the <button className="text-indigo-400 hover:text-indigo-300 underline" onClick={() => { setActiveTab('shorts'); listShortsFiles().then(setSavedShortsFileList).catch(() => {}); }}>Generated Shorts</button> tab.
                            </p>
                            {generatedShorts.length === 0 ? (
                                <div className="bg-[#161616] border border-[#2a2a2a] rounded-xl p-8 text-center text-gray-500">
                                    <div className="text-3xl mb-2">⚡</div>
                                    <div className="text-sm">No shorts yet — generate some in the Generated Shorts tab first.</div>
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    {generatedShorts.map(short => {
                                        const pkg = short.socialPackage;
                                        return (
                                            <div key={short.id} className="bg-[#161616] border border-[#2a2a2a] rounded-xl overflow-hidden">
                                                <div className="flex items-center justify-between px-4 py-3 border-b border-[#222]">
                                                    <div>
                                                        <div className="text-sm font-semibold text-white">{short.title}</div>
                                                        {pkg && <div className="text-[10px] text-gray-500 mt-0.5">Generated {new Date(pkg.generatedAt).toLocaleDateString()} · {pkg.modelUsed}</div>}
                                                    </div>
                                                    <button
                                                        onClick={async () => {
                                                            try {
                                                                const video = videos.find(v => v.id === short.videoId);
                                                                const socialPkg = await generateSocialPackages(short, brandSettings, video?.url);
                                                                const updated = { ...short, socialPackage: socialPkg };
                                                                await contentDB.saveShort(updated);
                                                                setGeneratedShorts(prev => prev.map(s => s.id === short.id ? updated : s));
                                                            } catch (err: any) {
                                                                alert('Failed to generate social package: ' + err.message);
                                                            }
                                                        }}
                                                        className="px-3 py-1.5 text-xs bg-purple-700 hover:bg-purple-600 text-white rounded-lg font-medium shrink-0"
                                                    >
                                                        {pkg ? '↺ Regenerate' : '✦ Generate'}
                                                    </button>
                                                </div>
                                                {pkg && (
                                                    <div className="divide-y divide-[#1e1e1e]">
                                                        {([
                                                            { platform: 'instagram', label: '📸 Instagram', color: 'text-pink-400', data: pkg.instagram },
                                                            { platform: 'tiktok',    label: '🎵 TikTok',    color: 'text-cyan-400',  data: pkg.tiktok },
                                                            { platform: 'youtube',   label: '▶️ YouTube',   color: 'text-red-400',   data: pkg.youtube },
                                                        ] as const).map(({ platform, label, color, data }) => (
                                                            <div key={platform} className="px-4 py-3 space-y-1.5">
                                                                <div className={`text-xs font-bold ${color}`}>{label}</div>
                                                                {(data as any).caption && <p className="text-xs text-gray-300 whitespace-pre-wrap">{(data as any).caption}</p>}
                                                                {(data as any).title && <p className="text-xs font-medium text-white">{(data as any).title}</p>}
                                                                {(data as any).description && <p className="text-xs text-gray-400 whitespace-pre-wrap">{(data as any).description}</p>}
                                                                {(data as any).hashtags?.length > 0 && (
                                                                    <div className="flex flex-wrap gap-1">
                                                                        {(data as any).hashtags.map((h: string) => (
                                                                            <span key={h} className="text-[10px] bg-[#1a1a1a] border border-[#333] rounded px-1.5 py-0.5 text-indigo-300">{h}</span>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                                {(data as any).cta && <p className="text-[10px] text-teal-400 font-medium">CTA: {(data as any).cta}</p>}
                                                                <button
                                                                    onClick={() => {
                                                                        const text = [
                                                                            (data as any).caption || (data as any).title || '',
                                                                            (data as any).description || '',
                                                                            (data as any).hashtags?.join(' ') || '',
                                                                            (data as any).cta || '',
                                                                        ].filter(Boolean).join('\n\n');
                                                                        navigator.clipboard.writeText(text).catch(() => {});
                                                                    }}
                                                                    className="text-[10px] text-gray-500 hover:text-white"
                                                                >
                                                                    Copy
                                                                </button>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* ==================== Export All Shorts Modal ==================== */}
            {/* Browser popup blockers prevent opening multiple tabs from one click,
                so this modal renders one anchor link per short. Each link is a real
                <a target="_blank"> that the user clicks individually — bypasses blockers. */}
            {exportAllModalShorts && (
                <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[100] p-4">
                    <div className="bg-[#1a1a1a] rounded-xl w-full max-w-lg max-h-[90vh] overflow-hidden border border-[#333] flex flex-col">
                        <div className="p-4 border-b border-[#333] flex items-center justify-between">
                            <div>
                                <h3 className="text-lg font-bold">Export {exportAllModalShorts.length} Shorts</h3>
                                <p className="text-xs text-gray-500 mt-0.5">{exportAllOpenedIds.size} of {exportAllModalShorts.length} opened</p>
                            </div>
                            <button onClick={() => { setExportAllModalShorts(null); setExportAllOpenedIds(new Set()); }} className="text-gray-400 hover:text-white text-2xl leading-none">×</button>
                        </div>
                        <div className="px-4 py-3 text-xs text-amber-300/90 bg-amber-900/20 border-b border-amber-900/40">
                            Browsers block multiple popup tabs from a single click. Click <span className="font-semibold">Open</span> on each short below to open it in its own tab — each click counts as a separate user gesture.
                        </div>
                        <div className="flex-1 overflow-auto p-3 space-y-2">
                            {exportAllModalShorts.map((short, idx) => {
                                const url = `${window.location.pathname}?exportShort=${encodeURIComponent(short.id)}`;
                                const opened = exportAllOpenedIds.has(short.id);
                                return (
                                    <div key={short.id} className={`flex items-center gap-3 p-2 rounded border ${opened ? 'bg-green-900/20 border-green-700/40' : 'bg-[#222] border-[#333]'}`}>
                                        <span className="text-xs text-gray-500 font-mono w-6 text-right">{idx + 1}.</span>
                                        <span className="flex-1 text-sm truncate" title={short.title}>{short.title}</span>
                                        <span className="text-[10px] text-gray-500 font-mono whitespace-nowrap">{formatDuration(short.totalDuration)}</span>
                                        <a
                                            href={url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={() => {
                                                setExportAllOpenedIds(prev => {
                                                    const next = new Set(prev);
                                                    next.add(short.id);
                                                    return next;
                                                });
                                            }}
                                            className={`text-xs px-3 py-1.5 rounded font-medium text-white ${opened ? 'bg-gray-600 hover:bg-gray-500' : 'bg-green-600 hover:bg-green-500'}`}
                                        >
                                            {opened ? 'Reopen' : 'Open'}
                                        </a>
                                    </div>
                                );
                            })}
                        </div>
                        <div className="p-3 border-t border-[#333] flex justify-between items-center gap-2">
                            <button
                                onClick={() => {
                                    // Convenience: try to open all at once. Will only work if the user
                                    // has allowed popups for this site, otherwise only the first opens.
                                    let openedCount = 0;
                                    const newlyOpened = new Set(exportAllOpenedIds);
                                    exportAllModalShorts.forEach(short => {
                                        const url = `${window.location.pathname}?exportShort=${encodeURIComponent(short.id)}`;
                                        const win = window.open(url, '_blank');
                                        if (win) {
                                            openedCount++;
                                            newlyOpened.add(short.id);
                                        }
                                    });
                                    setExportAllOpenedIds(newlyOpened);
                                    if (openedCount < exportAllModalShorts.length) {
                                        // Some were blocked — keep modal open so user can click remaining
                                    }
                                }}
                                className="text-xs bg-blue-600 hover:bg-blue-500 text-white px-3 py-1.5 rounded font-medium"
                                title="Tries window.open() for all — only works if popups are allowed for this site"
                            >
                                Try Open All
                            </button>
                            <button
                                onClick={() => { setExportAllModalShorts(null); setExportAllOpenedIds(new Set()); }}
                                className="text-xs text-gray-400 hover:text-white px-3 py-1.5"
                            >
                                Done
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* Settings Panel */}
            <SettingsPanel isOpen={showSettingsPanel} onClose={() => setShowSettingsPanel(false)} />
        </div >
    );
};

export default ContentLibraryPage;

// ==================== Brand Settings Modal ====================

interface BrandSettingsModalProps {
    initial: BrandSettings;
    onCancel: () => void;
    onSave: (next: BrandSettings) => void;
}

const BrandSettingsModal: React.FC<BrandSettingsModalProps> = ({ initial, onCancel, onSave }) => {
    const [instagramHandle, setInstagramHandle] = useState(initial.instagramHandle || '');
    const [tiktokHandle, setTiktokHandle] = useState(initial.tiktokHandle || '');
    const [youtubeChannel, setYoutubeChannel] = useState(initial.youtubeChannel || '');
    const [website, setWebsite] = useState(initial.website || '');
    const [defaultCta, setDefaultCta] = useState(initial.defaultCta || '');

    const handleSave = () => {
        onSave({
            instagramHandle: instagramHandle.trim() || undefined,
            tiktokHandle: tiktokHandle.trim() || undefined,
            youtubeChannel: youtubeChannel.trim() || undefined,
            website: website.trim() || undefined,
            defaultCta: defaultCta.trim() || undefined,
        });
    };

    return (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
            <div className="bg-[#1a1a1a] rounded-xl p-6 w-full max-w-md border border-[#333]">
                <h3 className="text-lg font-bold mb-1">Brand Settings</h3>
                <p className="text-xs text-gray-500 mb-4">Auto-injected into every social media package prompt. All fields optional.</p>
                <div className="space-y-3">
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Instagram Handle</label>
                        <input
                            type="text"
                            value={instagramHandle}
                            onChange={e => setInstagramHandle(e.target.value)}
                            placeholder="@yourchurch"
                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">TikTok Handle</label>
                        <input
                            type="text"
                            value={tiktokHandle}
                            onChange={e => setTiktokHandle(e.target.value)}
                            placeholder="@yourchurch"
                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">YouTube Channel</label>
                        <input
                            type="text"
                            value={youtubeChannel}
                            onChange={e => setYoutubeChannel(e.target.value)}
                            placeholder="Your Church"
                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Website</label>
                        <input
                            type="text"
                            value={website}
                            onChange={e => setWebsite(e.target.value)}
                            placeholder="https://yourchurch.com"
                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Default CTA</label>
                        <input
                            type="text"
                            value={defaultCta}
                            onChange={e => setDefaultCta(e.target.value)}
                            placeholder="Full sermon in bio"
                            className="w-full bg-[#222] border border-[#333] rounded px-3 py-2 text-sm focus:border-indigo-500 outline-none"
                        />
                    </div>
                </div>
                <div className="flex justify-end gap-2 mt-6">
                    <button onClick={onCancel} className="px-4 py-2 hover:bg-[#333] rounded text-sm">Cancel</button>
                    <button onClick={handleSave} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 rounded text-sm font-medium">Save</button>
                </div>
            </div>
        </div>
    );
};
