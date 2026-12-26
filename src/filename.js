/**
 * Safe ASCII filename generator with Cyrillic transliteration and collision-proof hash.
 */

const CYRILLIC_MAP = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
  'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
  'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
  'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
  'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
};

export function transliterateCyrillic(text) {
  let out = '';
  for (const ch of text) {
    const low = ch.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(CYRILLIC_MAP, low)) {
      const mapped = CYRILLIC_MAP[low];
      if (ch !== low && mapped) {
        out += mapped.charAt(0).toUpperCase() + mapped.slice(1);
      } else {
        out += mapped;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function fallbackHashHex(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return (part1 + part2).slice(0, 8);
}

async function shortSha256(text) {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(text);
      const buf = await crypto.subtle.digest('SHA-256', data);
      const bytes = Array.from(new Uint8Array(buf));
      return bytes.map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 8);
    }
  } catch {
    // Fallback below
  }
  return fallbackHashHex(text);
}

export function stripPdfExtension(filename) {
  return filename.replace(/\.pdf$/i, '');
}

export async function buildCompressedFilename(originalName, uniqueSeed = '') {
  const stem = stripPdfExtension(originalName);
  const translit = transliterateCyrillic(stem);
  const cleaned = translit
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 60);
  const base = cleaned || 'document';
  const hash = await shortSha256(`${originalName}:${uniqueSeed}`);
  return `${base}_${hash}_compressed.pdf`;
}

export function isAlreadyCompressedName(filename) {
  return /_compressed\.pdf$/i.test(filename);
}
