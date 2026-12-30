const CJK_CHAR_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function normalizeToken(token: string): string {
  return token
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function stripLeadingSeparators(text: string): string {
  return text.replace(/^[\s,;:.!?…—–-]+/, '').trim();
}

function capitalizeFirst(text: string): string {
  if (!text) return '';
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * Removes repeated boundary words/characters between consecutive subtitle chunks
 * (caused by audio overlap or repeated context echoes) so rolling captions read cleanly.
 */
export function deduplicateOverlap(previousText: string, nextText: string): string {
  const prev = previousText.trim();
  const next = nextText.trim();
  if (!prev || !next) return next;

  const isCjk = CJK_CHAR_REGEX.test(prev) && CJK_CHAR_REGEX.test(next) && !next.includes(' ');
  if (isCjk) {
    return deduplicateCjk(prev, next);
  }

  const prevWords = prev.split(/\s+/).filter(Boolean);
  const nextWords = next.split(/\s+/).filter(Boolean);
  const normPrev = prevWords.map(normalizeToken);
  const normNext = nextWords.map(normalizeToken);

  const normPrevClean = normPrev.filter(Boolean);
  const normNextClean = normNext.filter(Boolean);

  // Full duplicate check (next completely contained at the end of previous)
  if (
    normNextClean.length > 0 &&
    normNextClean.length <= normPrevClean.length &&
    normPrevClean.slice(normPrevClean.length - normNextClean.length).join(' ') ===
      normNextClean.join(' ')
  ) {
    return '';
  }

  const maxOverlap = Math.min(6, prevWords.length, nextWords.length);
  for (let k = maxOverlap; k >= 1; k--) {
    let matched = true;
    for (let i = 0; i < k; i++) {
      const a = normPrev[prevWords.length - k + i];
      const b = normNext[i];
      if (!a || !b || a !== b) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const remainder = stripLeadingSeparators(nextWords.slice(k).join(' '));
      return remainder ? capitalizeFirst(remainder) : '';
    }
  }

  return next;
}

function deduplicateCjk(prev: string, next: string): string {
  const stripPunct = (s: string) => s.replace(/[\s。、！？「」『』.,!?…—–-]+/g, '');
  const cleanPrev = stripPunct(prev);
  const cleanNext = stripPunct(next);

  if (!cleanNext) return '';
  if (cleanPrev.endsWith(cleanNext)) return '';

  const maxLen = Math.min(12, cleanPrev.length, cleanNext.length);
  for (let len = maxLen; len >= 2; len--) {
    const suffix = cleanPrev.slice(cleanPrev.length - len);
    if (cleanNext.startsWith(suffix)) {
      // Map clean prefix length back to raw next string index
      let consumedClean = 0;
      let rawIdx = 0;
      while (rawIdx < next.length && consumedClean < len) {
        if (stripPunct(next[rawIdx]).length > 0) {
          consumedClean++;
        }
        rawIdx++;
      }
      return stripLeadingSeparators(next.slice(rawIdx));
    }
  }

  return next;
}
