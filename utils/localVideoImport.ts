import { fetchApi } from './api';

export interface LocalVideoImportResult {
  success: true;
  videoId: string;
  url: string;
  originalName?: string;
  size?: number;
  recovered?: boolean;
}

async function readJsonResponse(res: Response) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function recoverSavedLocalVideo(videoId: string, originalName: string): Promise<LocalVideoImportResult | null> {
  try {
    const cacheRes = await fetchApi(`/api/local-cache?videoId=${encodeURIComponent(videoId)}`);
    if (!cacheRes.ok) return null;
    const cache = await cacheRes.json();
    if (!cache?.hasVideo) return null;
    return {
      success: true,
      videoId,
      url: `/api/local-video?videoId=${encodeURIComponent(videoId)}`,
      originalName,
      size: cache.videoSize,
      recovered: true,
    };
  } catch {
    return null;
  }
}

export async function uploadLocalVideoToCache(videoId: string, file: File): Promise<LocalVideoImportResult> {
  const formData = new FormData();
  formData.append('videoId', videoId);
  formData.append('file', file);

  try {
    const res = await fetchApi('/api/local-video/import', { method: 'POST', body: formData });
    const data = await readJsonResponse(res);
    if (!res.ok || !data.success) {
      const staleServerHint = res.status === 404
        ? 'Upload endpoint was not found. Restart VibeCut so the backend picks up the latest update.'
        : '';
      throw new Error(data.error || staleServerHint || `Could not save local video (HTTP ${res.status}). ${(data.raw || '').slice(0, 180)}`.trim());
    }
    return data as LocalVideoImportResult;
  } catch (err: any) {
    const recovered = await recoverSavedLocalVideo(videoId, file.name);
    if (recovered) return recovered;
    throw new Error(err?.message || 'Could not save local video.');
  }
}
