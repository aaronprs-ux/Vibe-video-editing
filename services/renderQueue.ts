import { RenderJob, RenderJobStatus, ExportSettings } from '../types';
import { OfflineRenderer, RendererDeps } from './offlineRenderer';

function makeExportFilename(name: string, format: ExportSettings['format']): string {
  const ext = format === 'mp4' ? 'mp4' : 'webm';
  const safeName = (name || 'VibeCut Export')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .trim() || 'VibeCut Export';
  return `${safeName}.${ext}`;
}

class RenderQueueManager {
  private jobs: RenderJob[] = [];
  private jobDeps: Map<string, RendererDeps> = new Map(); // pre-captured deps per job
  private jobBlobs: Map<string, Blob> = new Map();
  private listeners: Array<(jobs: RenderJob[]) => void> = [];
  private activeRenderer: OfflineRenderer | null = null;
  private depsProvider: (() => RendererDeps) | null = null;

  setDepsProvider(provider: () => RendererDeps): void {
    this.depsProvider = provider;
  }

  subscribe(listener: (jobs: RenderJob[]) => void): () => void {
    this.listeners.push(listener);
    listener([...this.jobs]);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  addJob(settings: ExportSettings, name?: string, deps?: RendererDeps): string {
    const id = `render_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const jobName = name ?? `Export ${settings.aspectRatio} ${settings.resolution}`;

    const job: RenderJob = {
      id,
      name: jobName,
      settings,
      status: 'queued',
      progress: 0,
      currentFrame: 0,
      totalFrames: 0,
      startedAt: null,
      eta: null,
      error: null,
      outputUrl: null,
      savedFilePath: null,
      savedFileUrl: null,
      isSaving: false,
      saveError: null,
    };

    // Store pre-captured deps if provided (used by batch export)
    if (deps) {
      this.jobDeps.set(id, deps);
    }

    this.jobs.push(job);
    this.notify();
    this.processNext();
    return id;
  }

  abortJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return;

    if (job.status === 'queued') {
      this.jobDeps.delete(jobId); // free pre-captured deps
      this.updateJob(jobId, { status: 'aborted' });
      return;
    }

    if (job.status === 'rendering' && this.activeRenderer) {
      this.activeRenderer.abort();
      // Status will be updated via the onError/abort path in processNext
    }
  }

  removeJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return;

    const terminal: RenderJobStatus[] = ['done', 'error', 'aborted'];
    if (!terminal.includes(job.status)) return;

    if (job.outputUrl) {
      URL.revokeObjectURL(job.outputUrl);
    }
    this.jobBlobs.delete(jobId);
    this.jobDeps.delete(jobId);

    this.jobs = this.jobs.filter((j) => j.id !== jobId);
    this.notify();
  }

  clearFinished(): void {
    const terminal: RenderJobStatus[] = ['done', 'error', 'aborted'];
    const toRemove = this.jobs.filter((j) => terminal.includes(j.status));
    for (const job of toRemove) {
      if (job.outputUrl) {
        URL.revokeObjectURL(job.outputUrl);
      }
      this.jobBlobs.delete(job.id);
    }
    this.jobs = this.jobs.filter((j) => !terminal.includes(j.status));
    this.notify();
  }

  downloadJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job || !job.outputUrl) return;

    const filename = makeExportFilename(job.name, job.settings.format);

    const a = document.createElement('a');
    a.href = job.outputUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async saveJobToServer(jobId: string): Promise<{ filename: string; url: string; filePath: string } | null> {
    const job = this.jobs.find((j) => j.id === jobId);
    const blob = this.jobBlobs.get(jobId);
    if (!job || !blob) return null;
    // Already saved? Return the existing info so callers (e.g. YouTube upload) can reuse it.
    if (job.savedFileUrl) {
      const existing = decodeURIComponent(job.savedFileUrl.split('/').pop() || '');
      return { filename: existing, url: job.savedFileUrl, filePath: job.savedFilePath || '' };
    }
    if (job.isSaving) return null;

    const filename = makeExportFilename(job.name, job.settings.format);

    this.updateJob(jobId, { isSaving: true, saveError: null });

    try {
      const form = new FormData();
      form.append('file', blob, filename);

      const res = await fetch('/api/render-exports', {
        method: 'POST',
        body: form,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(err.error || `Save failed: ${res.status}`);
      }

      const data = await res.json();
      this.updateJob(jobId, {
        isSaving: false,
        savedFilePath: data.filePath || null,
        savedFileUrl: data.url || null,
      });
      return { filename: data.filename, url: data.url, filePath: data.filePath };
    } catch (error) {
      this.updateJob(jobId, {
        isSaving: false,
        saveError: error instanceof Error ? error.message : 'Save failed',
      });
      return null;
    }
  }

  getJobs(): RenderJob[] {
    return [...this.jobs];
  }

  private processNext(): void {
    if (this.activeRenderer) return;

    const next = this.jobs.find((j) => j.status === 'queued');
    if (!next) return;

    // Use pre-captured deps if available (batch export), otherwise live provider
    let deps: RendererDeps;
    if (this.jobDeps.has(next.id)) {
      deps = this.jobDeps.get(next.id)!;
      this.jobDeps.delete(next.id); // free memory after use
    } else if (this.depsProvider) {
      deps = this.depsProvider();
    } else {
      console.warn('[RenderQueue] No deps provider registered — cannot start render.');
      return;
    }
    const startedAt = Date.now();

    this.updateJob(next.id, { status: 'rendering', startedAt, progress: 0, currentFrame: 0 });

    const renderer = new OfflineRenderer(next.settings, deps, {
      onProgress: (currentFrame: number, totalFrames: number) => {
        const job = this.jobs.find((j) => j.id === next.id);
        if (!job) return;

        const progress = totalFrames > 0 ? currentFrame / totalFrames : 0;
        const elapsedSeconds = (Date.now() - startedAt) / 1000;
        let eta: number | null = null;
        if (currentFrame > 0 && elapsedSeconds > 0) {
          const framesPerSecond = currentFrame / elapsedSeconds;
          const remainingFrames = totalFrames - currentFrame;
          eta = remainingFrames / framesPerSecond;
        }

        this.updateJob(next.id, { progress, currentFrame, totalFrames, eta });
      },

      onComplete: (blob: Blob) => {
        this.activeRenderer = null;
        const outputUrl = URL.createObjectURL(blob);
        this.jobBlobs.set(next.id, blob);
        this.updateJob(next.id, {
          status: 'done',
          progress: 1,
          eta: null,
          outputUrl,
        });
        this.processNext();
      },

      onError: (err: Error) => {
        this.activeRenderer = null;
        const job = this.jobs.find((j) => j.id === next.id);
        // If job was aborted externally, mark as aborted rather than error
        const status: RenderJobStatus = job?.status === 'aborted' ? 'aborted' : 'error';
        this.updateJob(next.id, {
          status,
          eta: null,
          error: status === 'error' ? err.message : null,
        });
        this.processNext();
      },
    });

    this.activeRenderer = renderer;
    renderer.render().catch(() => {
      // Errors are handled via onError callback
    });
  }

  private updateJob(jobId: string, patch: Partial<RenderJob>): void {
    this.jobs = this.jobs.map((j) => (j.id === jobId ? { ...j, ...patch } : j));
    this.notify();
  }

  private notify(): void {
    const snapshot = [...this.jobs];
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export const renderQueue = new RenderQueueManager();
