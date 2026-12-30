const NON_VERBAL_TAG_REGEX =
  /\[[^\]]*(?:music|applause|laughter|silence|cheering|noise|inaudible|singing|blank_audio|música|músicas|risos|aplausos|silêncio|音楽|拍手|笑い|音乐|掌声|笑声)[^\]]*\]|\([^)]*(?:music|applause|laughter|silence|cheering|noise|inaudible|singing|música|risos|aplausos|音楽|音乐)[^)]*\)|\*[^*]*(?:music|applause|laughter|silence|sighs)[^*]*\*/gi;

const MUSIC_SYMBOL_REGEX = /[♪♫♬♩]+/g;

const KNOWN_HALLUCINATIONS: RegExp[] = [
  /^(?:thank you(?: so much| very much)?|thanks)(?: for watching| for listening| for your attention)[.!?]*$/i,
  /^(?:please )?(?:like and )?subscribe(?: to (?:my|the|our) channel)?[.!?]*$/i,
  /^subtitles?(?: created| made| provided)? by\b.*$/i,
  /^captions? by\b.*$/i,
  /^transcribed by\b.*$/i,
  /^amara\.org\b.*$/i,
  /^www\.\S+$/i,
  /^you[.!?]*$/i,
  /^mbc\s*뉴스.*$/i,
  /^ご視聴ありがとうございました[。!！]*$/,
  /^チャンネル登録.*お願いします[。!！]*$/,
  /^字幕.*(?:提供|制作|组).*$/,
  /^谢谢观看[。!！]*$/,
  /^感谢观看[。!！]*$/,
  /^请订阅.*$/,
  /^grazie per (?:la visione|aver guardato|l'ascolto)[.!?]*$/i,
  /^sottotitoli (?:a cura di|creati da|di)\b.*$/i,
  /^vielen dank f[uü]rs zuschauen[.!?]*$/i,
  /^untertitel (?:von|der)\b.*$/i,
  /^gracias por ver(?: el v[ií]deo| este v[ií]deo)?[.!?]*$/i,
  /^suscr[ií]bete(?: al canal)?[.!?]*$/i,
  /^subt[ií]tulos (?:realizados|hechos|por)\b.*$/i,
];

/**
 * Strips non-verbal stage markers and discards classic Whisper silence hallucinations
 * or repetitive decoding loops while preserving valid speech across the 6 supported languages.
 */
export function cleanWhisperText(raw: string): string {
  if (!raw) return '';

  let text = raw
    .replace(NON_VERBAL_TAG_REGEX, ' ')
    .replace(MUSIC_SYMBOL_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove stray wrapping punctuation only if nothing meaningful remains
  const strippedCheck = text.replace(/[\s.,!?;:…—–\-'"`“”‘’。、！？「」『』()[\]{}]+/g, '');
  if (!strippedCheck) return '';

  for (const pattern of KNOWN_HALLUCINATIONS) {
    if (pattern.test(text)) {
      return '';
    }
  }

  if (hasRepetitionLoop(text)) {
    return '';
  }

  // Normalize leading/trailing quote artifacts
  text = text.replace(/^[-–—]\s*/, '').trim();
  return text;
}

function hasRepetitionLoop(text: string): boolean {
  // Space-separated token loop (en, es, it, de)
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[.,!?;:"'()[\]{}]/g, ''))
    .filter(Boolean);

  if (words.length >= 4) {
    let run = 1;
    for (let i = 1; i < words.length; i++) {
      if (words[i] === words[i - 1]) {
        run++;
        if (run >= 4) return true;
      } else {
        run = 1;
      }
    }

    // Check short repeated n-grams (2-3 word phrases repeated 4+ times)
    for (const n of [2, 3]) {
      if (words.length < n * 4) continue;
      let phraseRun = 1;
      let prev = words.slice(0, n).join(' ');
      for (let i = n; i + n <= words.length; i += n) {
        const cur = words.slice(i, i + n).join(' ');
        if (cur === prev) {
          phraseRun++;
          if (phraseRun >= 4) return true;
        } else {
          prev = cur;
          phraseRun = 1;
        }
      }
    }
  }

  // Repeated CJK or comma-separated segments (zh, ja)
  const compact = text.replace(/\s+/g, '');
  if (/(.{2,10})\1{3,}/.test(compact)) {
    return true;
  }

  return false;
}
