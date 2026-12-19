export function toMediaUrl(pathOrUrl?: string): string {
  if (!pathOrUrl) return '';
  if (
    pathOrUrl.startsWith('data:') ||
    pathOrUrl.startsWith('http://') ||
    pathOrUrl.startsWith('https://') ||
    pathOrUrl.startsWith('nassau-media://')
  ) {
    return pathOrUrl;
  }
  return `nassau-media://local/?path=${encodeURIComponent(pathOrUrl)}`;
}

export function isVideoPath(pathOrUrl?: string): boolean {
  if (!pathOrUrl) return false;
  const clean = pathOrUrl.split('?')[0].toLowerCase();
  return clean.endsWith('.mp4') || clean.endsWith('.webm') || clean.endsWith('.mkv');
}

export function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}
