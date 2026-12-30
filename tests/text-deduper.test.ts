import { describe, expect, it } from 'vitest';
import { deduplicateOverlap } from '../src/shared/text-deduper';

describe('deduplicateOverlap', () => {
  it('removes 1 to 6 overlapping boundary words ignoring case, accents and punctuation', () => {
    expect(deduplicateOverlap('Hoje vamos testar a bicicleta', 'a bicicleta é muito rápida.')).toBe(
      'É muito rápida.',
    );
    expect(
      deduplicateOverlap(
        'Ele disse que não vai parar',
        'Não vai parar, porque o caminho é longo.',
      ),
    ).toBe('Porque o caminho é longo.');
    expect(
      deduplicateOverlap(
        'one two three four five six',
        'one two three four five six seven eight',
      ),
    ).toBe('Seven eight');
  });

  it('drops full duplicate echoes completely', () => {
    expect(deduplicateOverlap('Olá pessoal tudo bem', 'tudo bem!')).toBe('');
    expect(deduplicateOverlap('Vamos começar agora.', 'Vamos começar agora')).toBe('');
  });

  it('preserves non-overlapping consecutive sentences', () => {
    expect(deduplicateOverlap('Primeira frase completa.', 'Segunda frase diferente.')).toBe(
      'Segunda frase diferente.',
    );
    expect(deduplicateOverlap('', 'Primeira linha.')).toBe('Primeira linha.');
    expect(deduplicateOverlap('Anterior.', '')).toBe('');
  });

  it('handles CJK overlap for Mandarin and Japanese without spaces', () => {
    expect(deduplicateOverlap('今日はとてもいい天気', 'いい天気ですね')).toBe('ですね');
    expect(deduplicateOverlap('我们今天去北京旅游', '北京旅游很开心')).toBe('很开心');
    expect(deduplicateOverlap('ありがとうございます', 'ありがとうございます。')).toBe('');
    expect(deduplicateOverlap('今日は晴れです', '明日も晴れかな')).toBe('明日も晴れかな');
  });
});
