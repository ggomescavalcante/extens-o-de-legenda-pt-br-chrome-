import { describe, expect, it } from 'vitest';
import { cleanWhisperText } from '../src/shared/hallucination-filter';

describe('cleanWhisperText', () => {
  it('removes non-verbal tags and music symbols while keeping speech', () => {
    expect(cleanWhisperText('[Music] Hello everyone ♪ (applause)')).toBe('Hello everyone');
    expect(cleanWhisperText('♪ [música] ♫')).toBe('');
  });

  it('filters known Whisper silence hallucinations in multiple languages', () => {
    expect(cleanWhisperText('Thank you for watching.')).toBe('');
    expect(cleanWhisperText('Subtitles by Amara.org')).toBe('');
    expect(cleanWhisperText('ご視聴ありがとうございました。')).toBe('');
    expect(cleanWhisperText('谢谢观看')).toBe('');
    expect(cleanWhisperText('Grazie per la visione.')).toBe('');
    expect(cleanWhisperText('Vielen Dank fürs Zuschauen!')).toBe('');
    expect(cleanWhisperText('Gracias por ver el vídeo.')).toBe('');
  });

  it('filters repetitive decoding loops', () => {
    expect(cleanWhisperText('hello hello hello hello hello')).toBe('');
    expect(cleanWhisperText('you know you know you know you know')).toBe('');
    expect(cleanWhisperText('ええええええええ')).toBe('');
  });

  it('preserves legitimate sentences across all 6 source languages', () => {
    expect(cleanWhisperText('Good morning, welcome to the course.')).toBe(
      'Good morning, welcome to the course.',
    );
    expect(cleanWhisperText('Buenos días, vamos a empezar la clase.')).toBe(
      'Buenos días, vamos a empezar la clase.',
    );
    expect(cleanWhisperText('今天我们来学习人工智能。')).toBe('今天我们来学习人工智能。');
    expect(cleanWhisperText('Oggi parliamo di cucina italiana.')).toBe(
      'Oggi parliamo di cucina italiana.',
    );
    expect(cleanWhisperText('Heute lernen wir etwas Neues.')).toBe(
      'Heute lernen wir etwas Neues.',
    );
    expect(cleanWhisperText('今日は新しい技術を学びます。')).toBe(
      '今日は新しい技術を学びます。',
    );
  });
});
