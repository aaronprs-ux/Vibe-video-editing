interface CookieUploadResponse {
  message?: string;
  warning?: string;
  cookieCount?: number;
  convertedFromJson?: boolean;
  likelyToWork?: boolean;
  strongSessionCookieFound?: boolean;
  authCookieNamesFound?: string[];
}

export function formatCookieUploadMessage(data: CookieUploadResponse): string {
  const count = Number(data.cookieCount || 0);
  const authNames = data.authCookieNamesFound || [];
  const verdict = data.likelyToWork
    ? 'LIKELY TO WORK'
    : data.strongSessionCookieFound
      ? 'MAY WORK, BUT EXPORT LOOKS SMALL'
      : 'UNLIKELY TO WORK';

  const lines = [
    `YouTube cookies saved: ${verdict}`,
    '',
    `Cookies found: ${count || 'unknown'}`,
    `Signed-in cookies found: ${authNames.length ? authNames.join(', ') : 'none detected'}`,
  ];

  if (data.convertedFromJson) {
    lines.push('Format: JSON export converted successfully');
  }

  if (data.warning) {
    lines.push('', data.warning);
    lines.push('', 'Best fix: open YouTube in Firefox or Chrome, sign in, play the video once, then export all youtube.com cookies and upload again.');
  } else {
    lines.push('', 'This export has the stronger signed-in YouTube cookies VibeCut looks for. Restart VibeCut, then try the download again.');
  }

  return lines.join('\n');
}
