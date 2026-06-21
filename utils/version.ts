export interface VibeCutBuildInfo {
  appName: string;
  version: string;
  commit: string;
  fullCommit: string;
  branch: string;
  dirty: boolean;
  builtAt: string;
}

declare const __VIBECUT_BUILD_INFO__: VibeCutBuildInfo | undefined;

export const VIBECUT_BUILD_INFO: VibeCutBuildInfo =
  typeof __VIBECUT_BUILD_INFO__ !== 'undefined'
    ? __VIBECUT_BUILD_INFO__
    : {
        appName: 'VibeCut',
        version: '0.0.0',
        commit: 'dev',
        fullCommit: 'dev',
        branch: 'unknown',
        dirty: false,
        builtAt: new Date().toISOString(),
      };

export function formatBuildStamp(info: Pick<VibeCutBuildInfo, 'version' | 'commit' | 'branch' | 'dirty'> = VIBECUT_BUILD_INFO) {
  const branch = info.branch && info.branch !== 'detached' ? ` · ${info.branch}` : '';
  const dirty = info.dirty ? ' · local changes' : '';
  return `v${info.version} · ${info.commit}${branch}${dirty}`;
}
