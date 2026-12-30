/**
 * 实时轮询增量读游戏日志。日志只往后追加：大小与修改时间都没变就沿用上次的对象；
 * 变长了只读末个换行之后的新字节，接到旧文本后面。结果与整份 `file.text()` 一致。
 *
 * `output.log` 例外：战局里这份 Unity 日志会涨到几百 MB，而解析只用其中的
 * `GameStopping()` 行。整份留在字符串里会把房间页撑到 Out of Memory，所以按块
 * 扫过去，文本里只留这些行。
 */

/** 末个换行前留多少字节做比对；对不上说明文件被改写，整份重读。 */
const PROBE_BYTES = 256;
const NEWLINE = 0x0a;
/** 和 tarkovGameLogs 的 output.log 判定一致。放这里是为了不和解析模块循环引用。 */
const OUTPUT_LOG_RE = /(?:^|[\\/ ])output(?:_\d+)?\.log$/i;
const OUTPUT_MARKER = "GameStopping()";
const OUTPUT_MARKER_BYTES = new TextEncoder().encode(OUTPUT_MARKER);
/** 超长命中行在保留时间戳前缀 + 标记上下文后的上限。 */
const OUTPUT_SAMPLE_MAX = 2048;
/** 保留足够长的前置窗口以保住 `EFT.NetworkGame\`1:` + `GameStopping()`。 */
const OUTPUT_MARKER_CONTEXT_BEFORE = 128;
const OUTPUT_MARKER_CONTEXT_AFTER = 128;
/** 没有换行的超长行只留标记可能跨过的尾巴，避免一条垃圾行就把整份文件留在内存里。 */
const OUTPUT_LINE_KEEP = 8192;
const OUTPUT_TRIM_KEEP = Math.max(
  OUTPUT_MARKER_BYTES.length + OUTPUT_MARKER_CONTEXT_BEFORE,
  PROBE_BYTES,
);
const OUTPUT_CHUNK = 256 * 1024;
const OUTPUT_TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}(?:\s*[+-]\d{2}:\d{2})?\|/;

function isOutputLogName(name: string): boolean {
  return OUTPUT_LOG_RE.test((name || "").trim());
}

export type TarkovLogText = {
  name: string;
  text: string;
  lastModified: number;
  size: number;
};

export type TarkovLogTextEntry = {
  /** 文件没变时原样复用，下游可以按引用记住解析结果。 */
  read: TarkovLogText;
  /** 末个换行之后的字节位置。换行字节不会落在多字节字符中间，从这里切开解码与整份解码一致。 */
  lineEnd: number;
  /** read.text 里 lineEnd 之后那半行的字符数，续读时连同新字节一起重新解码。 */
  tailChars: number;
  /** lineEnd 之前最多 PROBE_BYTES 个字节。 */
  probe: Uint8Array;
  /** 文件开头最多 PROBE_BYTES 个字节，用于识别改头增长与同名替换。 */
  headProbe: Uint8Array;
  /** 文件末尾最多 PROBE_BYTES 个字节，用于复核无换行尾部的原地覆写。 */
  tailEdge: Uint8Array;
};

export type ReadTarkovLogTextOptions = {
  /** 即使 size 与 lastModified 相同，也用有界首尾探针复核文件未被原地替换。 */
  revalidate?: boolean;
};

/** 续读出来的新对象 → 它接着的那份旧对象。解析缓存按对象记，靠这条链接着上次的扫描状态续扫。 */
const grownFrom = new WeakMap<object, TarkovLogText>();

/** 这份文本是不是从某个旧对象往后追加出来的（是就回旧对象）；整份重读或没变过时为空。 */
export function logTextGrownFrom(read: object): TarkovLogText | undefined {
  return grownFrom.get(read);
}

/** 续读不是从文件开头解码，文件中途的 BOM 要原样保留；`file.text()` 只去掉开头那个。 */
function decodeFrom(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function headProbeMatches(file: File, prev: TarkovLogTextEntry): Promise<boolean> {
  if (!prev.headProbe.length) return true;
  if (file.size < prev.headProbe.length) return false;
  const bytes = new Uint8Array(await file.slice(0, prev.headProbe.length).arrayBuffer());
  return bytesEqual(bytes, prev.headProbe);
}

async function tailEdgeMatches(file: File, prev: TarkovLogTextEntry): Promise<boolean> {
  if (!prev.tailEdge.length) return true;
  const from = file.size - prev.tailEdge.length;
  if (from < 0) return false;
  const bytes = new Uint8Array(await file.slice(from, file.size).arrayBuffer());
  return bytesEqual(bytes, prev.tailEdge);
}

async function readWhole(name: string, file: File): Promise<TarkovLogTextEntry> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  const lineEnd = bytes.lastIndexOf(NEWLINE) + 1;
  return {
    read: { name, text, lastModified: file.lastModified, size: file.size },
    lineEnd,
    tailChars: lineEnd > 0 ? decodeFrom(bytes.subarray(lineEnd)).length : text.length,
    probe: bytes.slice(Math.max(0, lineEnd - PROBE_BYTES), lineEnd),
    headProbe: bytes.slice(0, Math.min(PROBE_BYTES, bytes.length)),
    tailEdge: bytes.slice(Math.max(0, bytes.length - PROBE_BYTES), bytes.length),
  };
}

async function readAppended(
  name: string,
  file: File,
  prev: TarkovLogTextEntry,
): Promise<TarkovLogTextEntry | null> {
  if (!(await headProbeMatches(file, prev))) return null;
  const from = prev.lineEnd - prev.probe.length;
  const bytes = new Uint8Array(await file.slice(from).arrayBuffer());
  for (let i = 0; i < prev.probe.length; i += 1) {
    if (bytes[i] !== prev.probe[i]) return null;
  }
  const fresh = bytes.subarray(prev.probe.length);
  const cut = fresh.lastIndexOf(NEWLINE) + 1;
  const tail = decodeFrom(fresh.subarray(cut));
  const head = prev.read.text.slice(0, prev.read.text.length - prev.tailChars);
  const text = cut > 0 ? head + decodeFrom(fresh.subarray(0, cut)) + tail : head + tail;
  const lineEnd = prev.lineEnd + cut;
  const read = { name, text, lastModified: file.lastModified, size: file.size };
  grownFrom.delete(prev.read);
  grownFrom.set(read, prev.read);
  return {
    read,
    lineEnd,
    tailChars: tail.length,
    probe: bytes.slice(Math.max(0, lineEnd - PROBE_BYTES) - from, lineEnd - from),
    headProbe: prev.headProbe,
    tailEdge: bytes.slice(Math.max(0, bytes.length - PROBE_BYTES), bytes.length),
  };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  if (!b.length) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function rollProbe(probe: Uint8Array, bytes: Uint8Array): Uint8Array {
  if (!bytes.length) return probe;
  const source =
    bytes.length >= PROBE_BYTES
      ? bytes.subarray(bytes.length - PROBE_BYTES)
      : concatBytes(probe, bytes);
  const tail = source.length > PROBE_BYTES ? source.subarray(source.length - PROBE_BYTES) : source;
  const out = new Uint8Array(tail.length);
  out.set(tail);
  return out;
}

function findMarkerIndex(line: Uint8Array): number {
  const needle = OUTPUT_MARKER_BYTES;
  if (line.length < needle.length) return -1;
  const last = line.length - needle.length;
  for (let i = 0; i <= last; i += 1) {
    let found = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (line[i + j] !== needle[j]) {
        found = false;
        break;
      }
    }
    if (found) return i;
  }
  return -1;
}

function utf8SequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if ((lead & 0xe0) === 0xc0) return 2;
  if ((lead & 0xf0) === 0xe0) return 3;
  if ((lead & 0xf8) === 0xf0) return 4;
  return 0;
}

/** 按字节上限截断，避免切在多字节 UTF-8 字符中间产出乱码 U+FFFD。 */
function sliceUtf8Prefix(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.length <= maxBytes) return bytes;
  let end = maxBytes;
  const minLead = Math.max(0, maxBytes - 3);
  for (let i = maxBytes - 1; i >= minLead; i -= 1) {
    const b = bytes[i];
    if ((b & 0xc0) === 0x80) continue;
    const seqLen = utf8SequenceLength(b);
    if (seqLen > 1 && i + seqLen > maxBytes) {
      end = i;
    }
    break;
  }
  return bytes.subarray(0, end);
}

/** 从 start..end 切 UTF-8 安全区间，不切开多字节字符。 */
function sliceUtf8Range(bytes: Uint8Array, start: number, end: number): Uint8Array {
  let lo = Math.max(0, start);
  const hi = Math.min(bytes.length, end);
  while (lo < hi && (bytes[lo]! & 0xc0) === 0x80) {
    lo += 1;
  }
  return sliceUtf8Prefix(bytes.subarray(lo, hi), hi - lo);
}

function extractTimestampPrefix(line: Uint8Array): string {
  const sample = decodeFrom(sliceUtf8Prefix(line, 64));
  const match = OUTPUT_TS_PREFIX_RE.exec(sample);
  return match ? match[0] : "";
}

/**
 * 超长命中行保留时间戳前缀（若存在）与标记上下文（含 `EFT.NetworkGame\`1:GameStopping()`），
 * 避免 2048 字节截断或 8192 字节滚动丢掉退出标记或时间戳。
 */
function formatOutputMarkerLine(
  line: Uint8Array,
  markerIndex: number,
  savedTsPrefix: string,
): string {
  if (!savedTsPrefix && line.length <= OUTPUT_SAMPLE_MAX) {
    return decodeFrom(line);
  }
  const tsPrefix = savedTsPrefix || extractTimestampPrefix(line);
  const markerEnd = markerIndex + OUTPUT_MARKER_BYTES.length;
  if (!savedTsPrefix && markerEnd <= OUTPUT_SAMPLE_MAX) {
    return decodeFrom(sliceUtf8Prefix(line, OUTPUT_SAMPLE_MAX));
  }
  const winStart = Math.max(0, markerIndex - OUTPUT_MARKER_CONTEXT_BEFORE);
  const winEnd = Math.min(line.length, markerEnd + OUTPUT_MARKER_CONTEXT_AFTER);
  const context = decodeFrom(sliceUtf8Range(line, winStart, winEnd));
  if (!tsPrefix) {
    return decodeFrom(sliceUtf8Prefix(new TextEncoder().encode(context), OUTPUT_SAMPLE_MAX));
  }
  // 确保 tsPrefix 与 context 之间不含多余空白破坏 TS_RE，且总长受控。
  if (context.startsWith(tsPrefix)) return context;
  return `${tsPrefix}...${context}`;
}

/**
 * 从 start 扫到文件末尾。完整行里没有 GameStopping 的直接丢掉；
 * 没写完的最后一行留到下次，不放进文本。
 */
async function scanOutputLog(
  file: File,
  start: number,
  initialProbe: Uint8Array = new Uint8Array(0),
): Promise<{
  lines: string[];
  lineEnd: number;
  probe: Uint8Array;
  headProbe: Uint8Array;
  tailEdge: Uint8Array;
}> {
  let offset = start;
  let pending = new Uint8Array(0);
  let consumed = 0;
  let probe = initialProbe;
  let headProbe = new Uint8Array(0);
  let tailEdge = new Uint8Array(0);
  let pendingTsPrefix = "";
  let pendingMatchedLine = "";
  let pendingTrimmed = false;
  const lines: string[] = [];
  const takeLine = (line: Uint8Array, newline: boolean) => {
    if (pendingMatchedLine) {
      lines.push(pendingMatchedLine);
    } else {
      const markerIdx = findMarkerIndex(line);
      if (markerIdx >= 0) {
        lines.push(formatOutputMarkerLine(line, markerIdx, pendingTsPrefix));
      }
    }
    const tailLen = Math.min(line.length, PROBE_BYTES);
    const tail = line.subarray(line.length - tailLen);
    probe = new Uint8Array(
      rollProbe(probe, newline ? concatBytes(tail, Uint8Array.of(NEWLINE)) : tail),
    );
    consumed += line.length + (newline ? 1 : 0);
    pendingTsPrefix = "";
    pendingMatchedLine = "";
    pendingTrimmed = false;
  };
  while (offset < file.size) {
    const end = Math.min(file.size, offset + OUTPUT_CHUNK);
    const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    if (start === 0 && offset === 0) {
      headProbe = chunk.slice(0, Math.min(PROBE_BYTES, chunk.length));
    }
    tailEdge = new Uint8Array(rollProbe(tailEdge, chunk));
    offset = end;
    const data = pending.length ? concatBytes(pending, chunk) : chunk;
    let lineStart = 0;
    for (let i = 0; i < data.length; i += 1) {
      if (data[i] !== NEWLINE) continue;
      takeLine(data.subarray(lineStart, i), true);
      lineStart = i + 1;
    }
    pending = data.slice(lineStart);
    if (pending.length > OUTPUT_LINE_KEEP) {
      if (!pendingTrimmed) {
        pendingTsPrefix = extractTimestampPrefix(pending);
        pendingTrimmed = true;
      }
      const markerIdx = findMarkerIndex(pending);
      if (markerIdx >= 0 && !pendingMatchedLine) {
        // 若标记紧贴缓冲尾部，等下一块补全后置上下文再落定。
        if (
          markerIdx + OUTPUT_MARKER_BYTES.length + OUTPUT_MARKER_CONTEXT_AFTER <=
          pending.length
        ) {
          pendingMatchedLine = formatOutputMarkerLine(pending, markerIdx, pendingTsPrefix);
        } else {
          continue;
        }
      }
      const drop = pending.length - OUTPUT_TRIM_KEEP;
      probe = new Uint8Array(rollProbe(probe, pending.subarray(0, drop)));
      consumed += drop;
      pending = pending.slice(drop);
    }
  }
  return { lines, lineEnd: start + consumed, probe, headProbe, tailEdge };
}

function outputEntry(
  name: string,
  file: File,
  text: string,
  lineEnd: number,
  probe: Uint8Array,
  headProbe: Uint8Array,
  tailEdge: Uint8Array,
  prev: TarkovLogText | null,
): TarkovLogTextEntry {
  const read = { name, text, lastModified: file.lastModified, size: file.size };
  if (prev) {
    grownFrom.delete(prev);
    grownFrom.set(read, prev);
  }
  return { read, lineEnd, tailChars: 0, probe, headProbe, tailEdge };
}

async function outputProbeMatches(file: File, prev: TarkovLogTextEntry): Promise<boolean> {
  if (!(await headProbeMatches(file, prev))) return false;
  const from = prev.lineEnd - prev.probe.length;
  if (from < 0) return false;
  const bytes = new Uint8Array(await file.slice(from, prev.lineEnd).arrayBuffer());
  return bytesEqual(bytes, prev.probe);
}

async function readOutputLog(
  name: string,
  file: File,
  prev?: TarkovLogTextEntry | null,
): Promise<TarkovLogTextEntry> {
  if (
    prev &&
    prev.lineEnd > 0 &&
    file.size > prev.read.size &&
    (await outputProbeMatches(file, prev))
  ) {
    const scanned = await scanOutputLog(file, prev.lineEnd, prev.probe);
    const text = scanned.lines.length
      ? `${prev.read.text}${scanned.lines.join("\n")}\n`
      : prev.read.text;
    return outputEntry(
      name,
      file,
      text,
      scanned.lineEnd,
      scanned.probe,
      prev.headProbe,
      scanned.tailEdge,
      prev.read,
    );
  }
  const scanned = await scanOutputLog(file, 0);
  const text = scanned.lines.length ? `${scanned.lines.join("\n")}\n` : "";
  return outputEntry(
    name,
    file,
    text,
    scanned.lineEnd,
    scanned.probe,
    scanned.headProbe,
    scanned.tailEdge,
    null,
  );
}

async function probesMatchUnchanged(file: File, prev: TarkovLogTextEntry): Promise<boolean> {
  if (!(await headProbeMatches(file, prev))) return false;
  const from = prev.lineEnd - prev.probe.length;
  if (from < 0) return false;
  if (prev.probe.length) {
    const bytes = new Uint8Array(await file.slice(from, prev.lineEnd).arrayBuffer());
    if (!bytesEqual(bytes, prev.probe)) return false;
  }
  return tailEdgeMatches(file, prev);
}

/** prev 是同一个文件上次读到的结果；截短、原地改写或首尾探针对不上时整份重读。 */
export async function readTarkovLogText(
  name: string,
  file: File,
  prev?: TarkovLogTextEntry | null,
  opts?: ReadTarkovLogTextOptions,
): Promise<TarkovLogTextEntry> {
  if (prev && prev.read.size === file.size && prev.read.lastModified === file.lastModified) {
    if (!opts?.revalidate || (await probesMatchUnchanged(file, prev))) return prev;
  } else if (prev && prev.lineEnd > 0 && file.size > prev.read.size) {
    if (isOutputLogName(name)) return readOutputLog(name, file, prev);
    const appended = await readAppended(name, file, prev);
    if (appended) return appended;
  }
  if (isOutputLogName(name)) return readOutputLog(name, file, null);
  return readWhole(name, file);
}
