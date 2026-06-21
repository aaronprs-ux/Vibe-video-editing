export function apiUrl(path: string) {
  if (typeof window === 'undefined') return path;
  if (!path.startsWith('/')) return path;

  const { protocol, hostname, port } = window.location;
  const isLocalDevHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const isFrontendDevPort = port === '3000' || port === '3010' || port === '5173';

  if (isLocalDevHost && isFrontendDevPort) {
    const safeHost = hostname === '::1' ? '[::1]' : hostname;
    return `${protocol}//${safeHost}:3001${path}`;
  }

  return path;
}

export function fetchApi(path: string, init?: RequestInit) {
  return fetch(apiUrl(path), init);
}
