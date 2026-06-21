import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'child_process';
import fs from 'fs';

function readBuildInfo() {
  const root = __dirname;
  const readGit = (cmd: string, fallback: string) => {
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

  const commit = readGit('git rev-parse --short HEAD', 'unknown');
  const fullCommit = readGit('git rev-parse HEAD', 'unknown');
  const branch = readGit('git branch --show-current', 'detached');
  const dirty = readGit('git status --short', '') !== '';

  return {
    appName: 'VibeCut',
    version,
    commit,
    fullCommit,
    branch,
    dirty,
    builtAt: new Date().toISOString(),
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const buildInfo = readBuildInfo();
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      // Large media files are written INTO the project tree (downloads/, exports/,
      // saves/). Vite's dev file-watcher (chokidar) tries to watch them and crashes
      // with EBUSY on big/locked files (e.g. a 540MB local import on Windows),
      // killing the whole frontend. Stop watching media dirs so imports never take
      // the dev server down. These are additive to Vite's built-in ignores.
      watch: {
        ignored: [
          '**/downloads/**',
          '**/exports/**',
          '**/saves/**',
        ],
      },
      proxy: {
        '/api': {
          target: 'http://localhost:3001',
          changeOrigin: true,
          secure: false,
          timeout: 600000, // 10 min — Python tracker + large video uploads can be slow
        }
      }
    },
    build: {
      outDir: 'dist',
      // In Electron production, the Express server serves static files
      // and proxies are not needed. The frontend uses relative /api/ paths
      // which the Express server handles directly.
    },
    plugins: [react()],
    define: {
      'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      __VIBECUT_BUILD_INFO__: JSON.stringify(buildInfo)
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      }
    }
  };
});
