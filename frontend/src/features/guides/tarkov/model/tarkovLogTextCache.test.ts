import { describe, expect, it } from "vitest";
import { logTextGrownFrom, readTarkovLogText, type TarkovLogTextEntry } from "./tarkovLogTextCache";

const encoder = new TextEncoder();

function bytesOf(...parts: Array<string | number[]>): Uint8Array<ArrayBuffer> {
  const chunks = parts.map((part) =>
    typeof part === "string" ? encoder.encode(part) : Uint8Array.from(part),
  );
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** 记下每次从哪个字节开始读，用来确认续读没有回头读整份文件。 */
function trackedFile(bytes: Uint8Array<ArrayBuffer>, lastModified: number) {
  const file = new File([bytes], "application.log", { lastModified });
  const reads: number[] = [];
  const view = {
    name: file.name,
    size: file.size,
    lastModified,
    arrayBuffer: () => {
      reads.push(0);
      return file.arrayBuffer();
    },
    slice: (start?: number, end?: number) => {
      reads.push(start ?? 0);
      return file.slice(start, end);
    },
  } as unknown as File;
  return { file: view, reads, text: () => file.text() };
}

function trackedOutput(bytes: Uint8Array<ArrayBuffer>, lastModified: number) {
  const file = new File([bytes], "output.log", { lastModified });
  const reads: Array<[number, number]> = [];
  const view = {
    name: file.name,
    size: file.size,
    lastModified,
    arrayBuffer: () => {
      reads.push([0, file.size]);
      return file.arrayBuffer();
    },
    slice: (start?: number, end?: number) => {
      const from = start ?? 0;
      const to = end ?? file.size;
      reads.push([from, to]);
      return file.slice(from, to);
    },
  } as unknown as File;
  return { file: view, reads };
}

async function step(
  bytes: Uint8Array<ArrayBuffer>,
  lastModified: number,
  prev?: TarkovLogTextEntry | null,
) {
  const tracked = trackedFile(bytes, lastModified);
  const entry = await readTarkovLogText("application.log", tracked.file, prev);
  return { entry, reads: tracked.reads, expected: await tracked.text() };
}

describe("readTarkovLogText", () => {
  it("matches file.text() on a first read", async () => {
    for (const bytes of [
      bytesOf(""),
      bytesOf("no newline yet"),
      bytesOf("line one\nline two\n"),
      bytesOf([0xef, 0xbb, 0xbf], "带 BOM 的开头\r\n第二行"),
      bytesOf("emoji 🎯 and 中文\n", [0xe4, 0xb8]),
      bytesOf("bad byte ", [0xff], " here\n"),
    ]) {
      const { entry, expected } = await step(bytes, 1);
      expect(entry.read.text).toBe(expected);
      expect(entry.read.size).toBe(bytes.length);
    }
  });

  it("returns the previous entry untouched when size and mtime match", async () => {
    const first = await step(bytesOf("a\nb\n"), 10);
    const again = await step(bytesOf("a\nb\n"), 10, first.entry);
    expect(again.entry).toBe(first.entry);
    expect(again.reads).toEqual([]);
  });

  it("reads only the bytes after the last full line when the file grows", async () => {
    const prefix = Array.from({ length: 400 }, (_, i) => `2024-02-05 19:00:${i}|line ${i}\n`).join(
      "",
    );
    const first = await step(bytesOf(prefix, "partial"), 1);
    const grown = bytesOf(prefix, "partial line done\nnext");
    const second = await step(grown, 2, first.entry);
    expect(second.entry.read.text).toBe(second.expected);
    // RF-116: bounded head probe (at 0) + incremental tail read (after last full line - 256B).
    expect(second.reads).toHaveLength(2);
    expect(second.reads[0]).toBe(0);
    expect(second.reads[1]).toBeGreaterThan(encoder.encode(prefix).length - 300);
    expect(second.entry.read).not.toBe(first.entry.read);
    expect(logTextGrownFrom(second.entry.read)).toBe(first.entry.read);
    expect(logTextGrownFrom(first.entry.read)).toBeUndefined();
  });

  it("re-decodes a multibyte character split at the previous end", async () => {
    const emoji = encoder.encode("🎯");
    const first = await step(bytesOf("head\n", Array.from(emoji.subarray(0, 2))), 1);
    expect(first.entry.read.text).toBe(first.expected);
    expect(first.entry.read.text.endsWith("\uFFFD")).toBe(true);
    const second = await step(bytesOf("head\n", Array.from(emoji), " tail\n"), 2, first.entry);
    expect(second.entry.read.text).toBe("head\n🎯 tail\n");
    expect(second.entry.read.text).toBe(second.expected);
  });

  it("keeps a BOM that shows up mid-file but drops the leading one", async () => {
    const bom = [0xef, 0xbb, 0xbf];
    const first = await step(bytesOf(bom, "first\n"), 1);
    const second = await step(bytesOf(bom, "first\n", bom, "second\n"), 2, first.entry);
    expect(second.entry.read.text).toBe("first\n\uFEFFsecond\n");
    expect(second.entry.read.text).toBe(second.expected);
  });

  it("falls back to a full read when the file was truncated or rewritten", async () => {
    const long = Array.from({ length: 50 }, (_, i) => `row ${i}\n`).join("");
    const first = await step(bytesOf(long), 1);

    const truncated = await step(bytesOf("row 0\n"), 2, first.entry);
    expect(truncated.entry.read.text).toBe("row 0\n");
    expect(truncated.reads).toEqual([0]);
    expect(logTextGrownFrom(truncated.entry.read)).toBeUndefined();

    const rewritten = await step(
      bytesOf(long.replace("row 49", "ROW 49"), "more\n"),
      3,
      first.entry,
    );
    expect(rewritten.entry.read.text).toBe(rewritten.expected);
    expect(rewritten.reads[rewritten.reads.length - 1]).toBe(0);

    const sameSize = await step(bytesOf(long.replace("row 1\n", "row X\n")), 4, first.entry);
    expect(sameSize.entry.read.text).toBe(sameSize.expected);
    expect(sameSize.reads).toEqual([0]);
  });

  it("keeps only GameStopping lines from output.log and never slurps the whole file", async () => {
    const stop = (at: string) => `${at}|1|Info|application|EFT.NetworkGame\`1:GameStopping()`;
    const noise = "n".repeat(300 * 1024);
    const firstText = `${noise}\n${stop("2026-10-13 08:09:59.000 +01:00")}\n${noise}\n`;
    const firstBytes = encoder.encode(firstText);
    const firstFile = trackedOutput(firstBytes, 1);
    const first = await readTarkovLogText("output.log", firstFile.file);
    expect(first.read.text).toBe(`${stop("2026-10-13 08:09:59.000 +01:00")}\n`);
    expect(first.read.size).toBe(firstBytes.length);
    expect(first.read.text.length).toBeLessThan(200);
    expect(firstFile.reads.some(([from]) => from === 0)).toBe(true);
    for (const [from, to] of firstFile.reads) {
      expect(to - from).toBeLessThanOrEqual(256 * 1024);
    }

    const more = `${firstText}${noise}\n${stop("2026-10-13 08:40:00.000 +01:00")}\n`;
    const moreBytes = encoder.encode(more);
    const moreFile = trackedOutput(moreBytes, 2);
    const second = await readTarkovLogText("output.log", moreFile.file, first);
    expect(second.read.text).toBe(
      `${stop("2026-10-13 08:09:59.000 +01:00")}\n${stop("2026-10-13 08:40:00.000 +01:00")}\n`,
    );
    expect(logTextGrownFrom(second.read)).toBe(first.read);
    // RF-116: bounded head probe (<=256B) + incremental tail chunks only.
    const [headRead, ...tailReads] = moreFile.reads;
    expect(headRead).toEqual([0, 256]);
    expect(tailReads.length).toBeGreaterThan(0);
    expect(tailReads.every(([from]) => from > 0)).toBe(true);
    for (const [from, to] of moreFile.reads) {
      expect(to - from).toBeLessThanOrEqual(256 * 1024);
    }

    const rewritten = trackedOutput(
      encoder.encode(`${stop("2026-10-13 09:00:00.000 +01:00")}\n`),
      3,
    );
    const third = await readTarkovLogText("output_1.log", rewritten.file, second);
    expect(third.read.text).toBe(`${stop("2026-10-13 09:00:00.000 +01:00")}\n`);
    expect(logTextGrownFrom(third.read)).toBeUndefined();
    expect(rewritten.reads.some(([from]) => from === 0)).toBe(true);
  });

  it("stays identical to file.text() across random appends", async () => {
    let seed = 20260830;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pieces = [
      "2024-02-05 19:00:00.000|x|Info|application|GameStarted\r\n",
      "中文行\n",
      "🎯🎯",
      "\n",
      "plain ascii without newline ",
      "\uFEFF",
      'Got notification | ChatMessageReceived\n{ "type": 10 }\n',
    ];
    for (let round = 0; round < 20; round += 1) {
      const chunks: number[] = [];
      for (let i = 0; i < 40; i += 1) {
        if (random() < 0.08) chunks.push(0xff);
        chunks.push(...encoder.encode(pieces[Math.floor(random() * pieces.length)]));
      }
      let prev: TarkovLogTextEntry | null = null;
      let size = 0;
      let clock = 1;
      while (size < chunks.length) {
        size = Math.min(chunks.length, size + 1 + Math.floor(random() * 37));
        const result = await step(Uint8Array.from(chunks.slice(0, size)), clock, prev);
        expect(result.entry.read.text).toBe(result.expected);
        prev = result.entry;
        clock += 1;
      }
    }
  });

  it("carries probe across short incremental output.log appends and avoids splitting UTF-8 at 2048B", async () => {
    const stop = (at: string) => `${at}|1|Info|application|EFT.NetworkGame\`1:GameStopping()`;
    const head = `${"a".repeat(300)}\n${stop("2026-10-13 08:00:00.000 +01:00")}\n`;
    const firstFile = trackedOutput(encoder.encode(head), 1);
    const first = await readTarkovLogText("output.log", firstFile.file);
    expect(first.probe.length).toBe(256);

    // Append fewer than 256 bytes without a full line, then append another short complete line:
    // probe must stay intact so subsequent appends still do incremental scans without full re-read.
    const partial = `${head}tiny-partial`;
    const secondFile = trackedOutput(encoder.encode(partial), 2);
    const second = await readTarkovLogText("output.log", secondFile.file, first);
    expect(second.probe.length).toBe(256);
    expect(secondFile.reads[0]).toEqual([0, 256]);
    expect(secondFile.reads.slice(1).every(([from]) => from > 0)).toBe(true);

    const longUtf8 = `${stop("2026-10-13 08:05:00.000 +01:00")}|${"中".repeat(800)}`;
    const thirdText = `${partial}-done\n${longUtf8}\n`;
    const thirdFile = trackedOutput(encoder.encode(thirdText), 3);
    const third = await readTarkovLogText("output.log", thirdFile.file, second);
    expect(thirdFile.reads[0]).toEqual([0, 256]);
    expect(thirdFile.reads.slice(1).every(([from]) => from > 0)).toBe(true);
    expect(third.read.text).toContain(stop("2026-10-13 08:05:00.000 +01:00"));
    expect(third.read.text).not.toContain("\uFFFD");
  });

  it("RF-116: detects header rewrite even when tail probe matches and file grows", async () => {
    const sharedTail = Array.from({ length: 20 }, (_, i) => `tail-line-${i}-padding\n`).join("");
    const firstText = `HEADER_OLD_${"a".repeat(300)}\n${sharedTail}`;
    const first = await step(bytesOf(firstText), 1);
    const rewrittenText = `HEADER_NEW_${"b".repeat(300)}\n${sharedTail}appended\n`;
    const second = await step(bytesOf(rewrittenText), 2, first.entry);
    expect(second.entry.read.text).toBe(rewrittenText);
    expect(logTextGrownFrom(second.entry.read)).toBeUndefined();

    // Same for output.log
    const stop = (at: string) => `${at}|1|Info|application|EFT.NetworkGame\`1:GameStopping()`;
    const out1Text = `OUT_OLD_${"x".repeat(300)}\n${stop("2026-10-13 08:00:00.000 +01:00")}\n${sharedTail}`;
    const out1 = await readTarkovLogText(
      "output.log",
      trackedOutput(encoder.encode(out1Text), 1).file,
    );
    const out2Text = `OUT_NEW_${"y".repeat(300)}\n${stop("2026-10-13 08:01:00.000 +01:00")}\n${sharedTail}more\n`;
    const out2 = await readTarkovLogText(
      "output.log",
      trackedOutput(encoder.encode(out2Text), 2).file,
      out1,
    );
    expect(out2.read.text).toBe(`${stop("2026-10-13 08:01:00.000 +01:00")}\n`);
    expect(logTextGrownFrom(out2.read)).toBeUndefined();
  });

  it("RF-116: detects same-size same-mtime overwrite when revalidate is requested", async () => {
    const initial = bytesOf(`HEAD_1_${"a".repeat(300)}\nbody\n`);
    const replaced = bytesOf(`HEAD_2_${"a".repeat(300)}\nbody\n`);
    expect(replaced.length).toBe(initial.length);
    const first = await step(initial, 10);
    const reread = await (
      readTarkovLogText as (
        name: string,
        file: File,
        prev?: TarkovLogTextEntry | null,
        opts?: { revalidate?: boolean },
      ) => Promise<TarkovLogTextEntry>
    )("application.log", trackedFile(replaced, 10).file, first.entry, { revalidate: true });
    expect(reread.read.text).toBe(new TextDecoder().decode(replaced));
  });

  it("RF-117: preserves timestamp prefix and full GameStopping marker on ultra-long lines", async () => {
    const ts = "2026-10-13 08:09:59.123 +01:00";
    const marker = "EFT.NetworkGame`1:GameStopping()";
    // Marker beyond 2048 bytes
    const line2500 = `${ts}|1|Info|output|${"中".repeat(900)}${marker} trailing\n`;
    const entry2500 = await readTarkovLogText(
      "output.log",
      trackedOutput(encoder.encode(line2500), 1).file,
    );
    expect(entry2500.read.text).toContain(ts);
    expect(entry2500.read.text).toContain(marker);
    expect(entry2500.read.text).not.toContain("\uFFFD");

    // Marker straddling 2048 bytes
    const padStraddle = "p".repeat(2040 - ts.length - 16);
    const lineStraddle = `${ts}|1|Info|output|${padStraddle}${marker}\n`;
    const entryStraddle = await readTarkovLogText(
      "output.log",
      trackedOutput(encoder.encode(lineStraddle), 2).file,
    );
    expect(entryStraddle.read.text).toContain(ts);
    expect(entryStraddle.read.text).toContain(marker);

    // Marker crossing OUTPUT_LINE_KEEP (8192 bytes) and 256 KiB chunk boundary
    const huge = `${ts}|1|Info|output|${"z".repeat(262_200)}${marker} done\n`;
    const entryHuge = await readTarkovLogText(
      "output.log",
      trackedOutput(encoder.encode(huge), 3).file,
    );
    expect(entryHuge.read.text).toContain(ts);
    expect(entryHuge.read.text).toContain(marker);
    expect(entryHuge.read.text.length).toBeLessThan(2200);
  });

  it("RF-147: caps logTextGrownFrom reference chain depth at 1 across repeated appends", async () => {
    let prev: TarkovLogTextEntry | null = null;
    let text = "";
    for (let i = 0; i < 10; i += 1) {
      text += `2026-12-30 10:00:0${i}.000 +08:00|0.15.0|Info|application|line ${i}\n`;
      const result = await step(bytesOf(text), i + 1, prev);
      if (prev) {
        expect(logTextGrownFrom(result.entry.read)).toBe(prev.read);
        expect(logTextGrownFrom(prev.read)).toBeUndefined();
      }
      prev = result.entry;
    }
    const predecessor = logTextGrownFrom(prev!.read);
    expect(predecessor).toBeDefined();
    expect(logTextGrownFrom(predecessor!)).toBeUndefined();

    // Same depth-1 invariant for output.log
    const stop = (n: number) =>
      `2026-12-30 10:00:0${n}.000 +08:00|1|Info|application|EFT.NetworkGame\`1:GameStopping()\n`;
    let outPrev: TarkovLogTextEntry | null = null;
    let outText = "";
    for (let i = 0; i < 6; i += 1) {
      outText += `${"x".repeat(400)}\n${stop(i)}`;
      const file = trackedOutput(encoder.encode(outText), i + 1);
      const entry = await readTarkovLogText("output.log", file.file, outPrev);
      if (outPrev) {
        expect(logTextGrownFrom(entry.read)).toBe(outPrev.read);
        expect(logTextGrownFrom(outPrev.read)).toBeUndefined();
      }
      outPrev = entry;
    }
  });
});
