import { describe, expect, it } from 'vitest';
import { exportToSrt, exportToTxt, formatSrtTimestamp } from '../src/shared/srt-exporter';
import type { SubtitleEntry } from '../src/shared/types';

const SAMPLE_ENTRIES: SubtitleEntry[] = [
  {
    id: '1',
    original: 'Hello world',
    ptBr: 'Olá mundo',
    sourceLanguage: 'en-US',
    timestampMs: 10000,
    durationMs: 2500,
    source: 'audio',
  },
  {
    id: '2',
    original: 'How are you?',
    ptBr: 'Como você está?',
    sourceLanguage: 'en-US',
    timestampMs: 12000,
    durationMs: 2000,
    source: 'audio',
  },
];

describe('srt-exporter', () => {
  it('formats timestamps properly', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(3_723_045)).toBe('01:02:03,045');
  });

  it('exports bilingual and pt-BR-only SRT without overlapping cues', () => {
    const bilingual = exportToSrt(SAMPLE_ENTRIES, true);
    expect(bilingual).toContain('1\n00:00:00,000 --> 00:00:01,920\nHello world\nOlá mundo');
    expect(bilingual).toContain('2\n00:00:02,000 --> 00:00:04,000\nHow are you?\nComo você está?');

    const ptOnly = exportToSrt(SAMPLE_ENTRIES, false);
    expect(ptOnly).not.toContain('Hello world');
    expect(ptOnly).toContain('Olá mundo');
  });

  it('exports TXT with elapsed timestamps', () => {
    const txt = exportToTxt(SAMPLE_ENTRIES, true);
    expect(txt).toContain('[00:00:00] Olá mundo');
    expect(txt).toContain('(Hello world)');
    expect(txt).toContain('[00:00:02] Como você está?');
  });
});
