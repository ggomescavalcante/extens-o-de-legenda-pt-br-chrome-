import type { SubtitleEntry } from './types';

export function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')},` +
    `${String(millis).padStart(3, '0')}`
  );
}

export function exportToSrt(entries: SubtitleEntry[], includeOriginal = true): string {
  if (entries.length === 0) return '';
  const baseTs = entries[0].timestampMs;
  const blocks: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const startMs = Math.max(0, entry.timestampMs - baseTs);
    const rawDuration = Math.max(1200, entry.durationMs || 2500);
    const nextStartMs =
      i + 1 < entries.length ? Math.max(startMs + 500, entries[i + 1].timestampMs - baseTs - 80) : null;
    const endMs = nextStartMs !== null ? Math.min(startMs + rawDuration, nextStartMs) : startMs + rawDuration;

    const lines: string[] = [];
    if (includeOriginal && entry.original.trim()) {
      lines.push(entry.original.trim());
    }
    lines.push(entry.ptBr.trim());

    blocks.push(
      `${i + 1}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${lines.join('\n')}`,
    );
  }

  return blocks.join('\n\n') + '\n';
}

export function exportToTxt(entries: SubtitleEntry[], includeOriginal = true): string {
  if (entries.length === 0) return '';
  const baseTs = entries[0].timestampMs;

  return (
    entries
      .map((entry) => {
        const elapsed = formatSrtTimestamp(Math.max(0, entry.timestampMs - baseTs)).slice(0, 8);
        if (includeOriginal && entry.original.trim()) {
          return `[${elapsed}] ${entry.ptBr.trim()}\n           (${entry.original.trim()})`;
        }
        return `[${elapsed}] ${entry.ptBr.trim()}`;
      })
      .join('\n') + '\n'
  );
}
