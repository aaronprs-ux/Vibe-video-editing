import React, { useEffect, useRef, useState } from 'react';

export interface MusicTrack {
    id: string;
    name: string;
    filename: string;
    url: string;
    sizeBytes: number;
    durationSec: number | null;
    source: string;
    tags: string[];
    addedAt: number;
}

export interface MusicGenerationCue {
    time: number;
    endTime: number;
    role: 'hook' | 'build' | 'lift' | 'tension' | 'mic_drop' | 'resolve';
    text: string;
}

export interface MusicGenerationCut {
    time: number;
    endTime: number;
    sourceStart: number;
    sourceEnd: number;
    description: string;
}

export interface MusicGenerationContext {
    durationSec: number;
    title?: string;
    summary: string;
    cues: MusicGenerationCue[];
    cuts: MusicGenerationCut[];
}

interface Props {
    /** Add a saved track to the current timeline as an audio clip. */
    onAddToTimeline: (track: MusicTrack) => void;
    /** Timeline-aware brief from the current short/edit, used to score bespoke music. */
    musicContext?: MusicGenerationContext | null;
}

const fmtDur = (s: number | null) => {
    if (!s || !isFinite(s)) return '';
    const m = Math.floor(s / 60);
    const sec = Math.round(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
};

const fmtTime = (s: number) => `${Math.max(0, s).toFixed(1)}s`;

const buildBespokeMusicPrompt = (basePrompt: string, context?: MusicGenerationContext | null) => {
    const cleanPrompt = basePrompt.trim();
    if (!context) return cleanPrompt;

    const cuts = context.cuts.slice(0, 12).map((cut, i) =>
        `${i + 1}. ${fmtTime(cut.time)}-${fmtTime(cut.endTime)}: cut from source ${fmtTime(cut.sourceStart)}-${fmtTime(cut.sourceEnd)} (${cut.description})`
    ).join('\n');

    const cues = context.cues.slice(0, 18).map(cue =>
        `- ${fmtTime(cue.time)}-${fmtTime(cue.endTime)} [${cue.role}]: "${cue.text}"`
    ).join('\n');

    return [
        `Create bespoke instrumental background music for this exact sermon short, approximately ${Math.round(context.durationSec)} seconds long.`,
        'Do not generate vocals, lyrics, spoken words, or a lead melody that competes with the preacher. The music should sit under dialogue and leave room for speech.',
        cleanPrompt ? `Creator direction: ${cleanPrompt}` : '',
        context.title ? `Short title/hook: ${context.title}` : '',
        context.summary ? `Message arc: ${context.summary}` : '',
        cuts ? `Video cut map. Reflect the edit points with subtle musical changes, transitions, drops, risers, or restraint:\n${cuts}` : '',
        cues ? `Dialogue/emotion cues. Score the emotional movement and make the mic_drop feel resolved:\n${cues}` : '',
        'Scoring instructions: start with an immediate hook, stay sparse during dense speech, lift under conviction or revelation, pull back before tension, and give the final mic-drop/resolve moment a tasteful swell or cadence. Keep it reverent, modern, cinematic, and social-media ready.',
    ].filter(Boolean).join('\n\n');
};

const buildGeneratedTrackName = (basePrompt: string, context?: MusicGenerationContext | null) => {
    const contextTitle = context?.title?.trim();
    if (contextTitle) return `AI Score: ${contextTitle.slice(0, 80)}`;
    const cleanPrompt = basePrompt.replace(/\s+/g, ' ').trim();
    return cleanPrompt ? `AI Music: ${cleanPrompt.slice(0, 72)}` : 'AI generated music';
};

const MusicLibraryPanel: React.FC<Props> = ({ onAddToTimeline, musicContext }) => {
    const [tracks, setTracks] = useState<MusicTrack[]>([]);
    const [loading, setLoading] = useState(true);
    const [uploading, setUploading] = useState(false);
    const [generating, setGenerating] = useState(false);
    const [useEditContext, setUseEditContext] = useState(true);
    const [generationPrompt, setGenerationPrompt] = useState('Modern cinematic worship bed, gentle piano, soft pads, subtle pulse, hopeful and reverent.');
    const [generationLengthSec, setGenerationLengthSec] = useState(30);
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const refresh = async () => {
        setLoading(true);
        try {
            const r = await fetch('/api/music-library');
            const d = await r.json();
            setTracks(Array.isArray(d.tracks) ? d.tracks : []);
        } catch {
            setTracks([]);
        } finally {
            setLoading(false);
        }
    };
    useEffect(() => { refresh(); }, []);
    useEffect(() => {
        if (!musicContext?.durationSec) return;
        const options = [30, 60, 90, 120, 180];
        const next = options.find(v => v >= musicContext.durationSec) || 180;
        setGenerationLengthSec(next);
    }, [musicContext?.durationSec]);

    const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;
        setUploading(true);
        try {
            for (const file of files) {
                // Probe duration client-side so the library shows it.
                let durationSec: number | null = null;
                try {
                    const url = URL.createObjectURL(file);
                    const a = document.createElement('audio');
                    a.src = url;
                    await new Promise<void>((res) => { a.onloadedmetadata = () => res(); a.onerror = () => res(); });
                    if (a.duration && isFinite(a.duration)) durationSec = a.duration;
                    URL.revokeObjectURL(url);
                } catch {}
                const form = new FormData();
                form.append('file', file);
                form.append('name', file.name.replace(/\.[^.]+$/, ''));
                form.append('source', 'upload');
                if (durationSec != null) form.append('durationSec', String(durationSec));
                await fetch('/api/music-library', { method: 'POST', body: form });
            }
            await refresh();
        } catch (err: any) {
            alert('Upload failed: ' + (err.message || err));
        } finally {
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const handleGenerateMusic = async () => {
        const prompt = generationPrompt.trim();
        if (!prompt) {
            alert('Describe the music you want first.');
            return;
        }

        setGenerating(true);
        try {
            const activeContext = useEditContext ? musicContext : null;
            const finalPrompt = buildBespokeMusicPrompt(prompt, activeContext);
            const r = await fetch('/api/music-library/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    prompt: finalPrompt,
                    lengthSec: generationLengthSec,
                    name: buildGeneratedTrackName(prompt, activeContext),
                }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || 'Music generation failed');
            await refresh();
        } catch (err: any) {
            alert('Music generation failed: ' + (err.message || err));
        } finally {
            setGenerating(false);
        }
    };

    const togglePlay = (track: MusicTrack) => {
        if (playingId === track.id) {
            audioRef.current?.pause();
            setPlayingId(null);
            return;
        }
        if (audioRef.current) { audioRef.current.pause(); }
        const a = new Audio(track.url);
        audioRef.current = a;
        a.onended = () => setPlayingId(null);
        a.play().then(() => setPlayingId(track.id)).catch(() => setPlayingId(null));
    };

    const remove = async (track: MusicTrack) => {
        if (!confirm(`Remove "${track.name}" from your music library? This deletes the file.`)) return;
        if (playingId === track.id) { audioRef.current?.pause(); setPlayingId(null); }
        await fetch(`/api/music-library/${encodeURIComponent(track.id)}`, { method: 'DELETE' });
        refresh();
    };

    useEffect(() => () => { audioRef.current?.pause(); }, []);

    return (
        <div className="h-full flex flex-col bg-[#1e1e1e]">
            <div className="p-3 border-b border-[#333] bg-[#252525] flex items-center justify-between">
                <h2 className="font-bold text-gray-200 text-sm">Music Library</h2>
                <label className={`cursor-pointer px-2 py-1 rounded text-[11px] font-bold ${uploading ? 'bg-[#444] text-gray-400' : 'bg-emerald-600 hover:bg-emerald-500 text-white'}`}>
                    <input ref={fileInputRef} type="file" multiple accept="audio/*" className="hidden" onChange={handleUpload} disabled={uploading} />
                    {uploading ? 'Adding…' : '+ Add Music'}
                </label>
            </div>

            <div className="p-3 border-b border-[#333] bg-[#202020] space-y-2">
                <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-bold text-gray-300">Generate Music</div>
                    <select
                        value={generationLengthSec}
                        onChange={(e) => setGenerationLengthSec(Number(e.target.value))}
                        disabled={generating}
                        className="bg-[#151515] border border-[#444] rounded px-2 py-1 text-[11px] text-gray-200 focus:outline-none focus:border-purple-500"
                        title="Lyria Clip is fixed at 30s; longer durations use Lyria Pro."
                    >
                        <option value={30}>30s Clip</option>
                        <option value={60}>60s</option>
                        <option value={90}>90s</option>
                        <option value={120}>2 min</option>
                        <option value={180}>3 min</option>
                    </select>
                </div>
                <textarea
                    value={generationPrompt}
                    onChange={(e) => setGenerationPrompt(e.target.value)}
                    disabled={generating}
                    rows={3}
                    className="w-full resize-none bg-[#151515] border border-[#3a3a3a] rounded p-2 text-[11px] text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-purple-500"
                    placeholder="Describe the backing track: mood, genre, instruments, BPM, no vocals..."
                />
                <label className={`flex items-start gap-2 rounded border px-2 py-1.5 text-[10px] ${musicContext ? 'border-purple-500/40 bg-purple-500/10 text-purple-200' : 'border-[#333] bg-[#1a1a1a] text-gray-500'}`}>
                    <input
                        type="checkbox"
                        checked={useEditContext && !!musicContext}
                        onChange={(e) => setUseEditContext(e.target.checked)}
                        disabled={!musicContext || generating}
                        className="mt-0.5"
                    />
                    <span>
                        Score current edit
                        {musicContext
                            ? `: ${Math.round(musicContext.durationSec)}s, ${musicContext.cuts.length} cut${musicContext.cuts.length === 1 ? '' : 's'}, ${musicContext.cues.length} dialogue cue${musicContext.cues.length === 1 ? '' : 's'}`
                            : ': import or open a short to use transcript and cut timing'}
                    </span>
                </label>
                <button
                    onClick={handleGenerateMusic}
                    disabled={generating || !generationPrompt.trim()}
                    className={`w-full py-1.5 rounded text-[11px] font-bold ${generating || !generationPrompt.trim() ? 'bg-[#444] text-gray-500 cursor-not-allowed' : 'bg-purple-600 hover:bg-purple-500 text-white'}`}
                    title="Generate with Google Lyria 3 and save to the music library"
                >
                    {generating ? 'Generating with Lyria...' : (useEditContext && musicContext ? 'Generate Bespoke Music' : 'Generate Music')}
                </button>
                <div className="text-[9px] leading-snug text-gray-500">
                    Generated tracks are saved here automatically and include Google SynthID audio watermarking.
                </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2">
                {loading ? (
                    <div className="text-center text-gray-500 text-xs mt-8">Loading…</div>
                ) : tracks.length === 0 ? (
                    <div className="text-center text-gray-500 text-xs mt-8 px-4">
                        <div className="text-2xl mb-2">🎵</div>
                        No saved tracks yet.<br />
                        Click <span className="text-emerald-400 font-semibold">+ Add Music</span> to save audio you can reuse across every short.
                    </div>
                ) : (
                    <div className="space-y-1.5">
                        {tracks.map(track => (
                            <div key={track.id} className="group bg-[#2a2a2a] border border-[#333] rounded p-2 hover:border-emerald-500/50 transition-colors">
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={() => togglePlay(track)}
                                        className="w-7 h-7 flex-shrink-0 rounded-full bg-[#1a1a1a] border border-[#444] flex items-center justify-center text-emerald-400 hover:bg-emerald-600 hover:text-white"
                                        title={playingId === track.id ? 'Pause' : 'Preview'}
                                    >
                                        {playingId === track.id ? '❚❚' : '▶'}
                                    </button>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-[11px] font-medium text-gray-200 truncate">{track.name}</div>
                                        <div className="text-[9px] text-gray-500 flex items-center gap-2">
                                            {track.durationSec ? <span>{fmtDur(track.durationSec)}</span> : null}
                                            <span>{(track.sizeBytes / 1024 / 1024).toFixed(1)}MB</span>
                                            {track.source === 'generated' && <span className="text-purple-400">AI</span>}
                                        </div>
                                    </div>
                                    <button
                                        onClick={() => remove(track)}
                                        className="opacity-0 group-hover:opacity-100 w-5 h-5 flex items-center justify-center text-gray-500 hover:text-red-400 text-xs"
                                        title="Delete from library"
                                    >✕</button>
                                </div>
                                <button
                                    onClick={() => onAddToTimeline(track)}
                                    className="w-full mt-1.5 py-1 rounded text-[10px] font-bold bg-blue-600 hover:bg-blue-500 text-white"
                                    title="Add this track to the current timeline"
                                >
                                    + Add to Timeline
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

export default MusicLibraryPanel;
