// The text of a PDF, in JavaScript, for a machine with no PDF reader of its
// own (Windows, and Linux without pdftotext). It reads the objects (object
// streams too), inflates Flate streams, follows the page tree, and decodes
// the strings of each page's text operators through their font's ToUnicode
// map, or as Latin-1 for a simple font. Images, other filters and encryption
// give no text. fileText.ts runs it as a process of its own, the PDF on
// stdin, with a time limit: the file came by email.

import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

type Obj = { dict: string; stream?: Buffer };
type CMap = { width: number; map: Map<number, string> };

const MAX_INFLATE = 64 * 1024 * 1024;

function inflate(data: Buffer): Buffer | null {
  try {
    return inflateSync(data, { maxOutputLength: MAX_INFLATE });
  } catch {
    try {
      // A stream cut short or with junk after it still gives what it has.
      return inflateSync(data, { maxOutputLength: MAX_INFLATE, finishFlush: 2 });
    } catch {
      return null;
    }
  }
}

function decoded(o: Obj): Buffer | null {
  if (!o.stream) return null;
  const filter = o.dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)?.[1] ?? "";
  const filters = filter.match(/\/\w+/g) ?? [];
  let data: Buffer | null = o.stream;
  for (const f of filters) {
    if (f === "/FlateDecode" || f === "/Fl") data = data && inflate(data);
    else return null;
  }
  return data;
}

// Every "n g obj ... endobj", and the objects packed in object streams.
function objects(pdf: Buffer): Map<number, Obj> {
  const s = pdf.toString("latin1");
  const out = new Map<number, Obj>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf("endobj", start);
    if (end < 0) break;
    const body = s.slice(start, end);
    const at = body.search(/stream\r?\n/);
    let obj: Obj = { dict: body };
    if (at >= 0 && !/^\s*\[/.test(body)) {
      const from = start + at + body.slice(at).indexOf("\n") + 1;
      const direct = body.slice(0, at).match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/)?.[1];
      let to = direct ? from + Number(direct) : s.indexOf("endstream", from);
      if (to < from || to > s.length) to = s.indexOf("endstream", from);
      obj = { dict: body.slice(0, at), stream: pdf.subarray(from, to) };
    }
    out.set(Number(m[1]), obj);
    re.lastIndex = end;
  }
  for (const o of [...out.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict)) continue;
    const data = decoded(o)?.toString("latin1");
    const first = Number(o.dict.match(/\/First\s+(\d+)/)?.[1]);
    if (!data || !first) continue;
    const head = data.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < head.length; i += 2) {
      const from = first + head[i + 1];
      const to = i + 3 < head.length ? first + head[i + 3] : data.length;
      if (!out.has(head[i])) out.set(head[i], { dict: data.slice(from, to) });
    }
  }
  return out;
}

const refs = (s: string) => [...s.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));

function hexBytes(hex: string): number[] {
  const h = hex.replace(/[^0-9a-fA-F]/g, "");
  const out: number[] = [];
  for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2).padEnd(2, "0"), 16));
  return out;
}

const utf16 = (hex: string) => {
  const b = hexBytes(hex);
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
};

function cmapOf(text: string): CMap {
  const map = new Map<number, string>();
  let width = 0;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, src, dst] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      width ||= src.length / 2;
      map.set(parseInt(src, 16), utf16(dst));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, lo, hi, dst] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      width ||= lo.length / 2;
      const a = parseInt(lo, 16);
      const b = Math.min(parseInt(hi, 16), a + 65535);
      if (dst.startsWith("[")) {
        [...dst.matchAll(/<([0-9a-fA-F]*)>/g)].forEach((d, i) => a + i <= b && map.set(a + i, utf16(d[1])));
      } else {
        const base = utf16(dst.slice(1, -1));
        const last = base.charCodeAt(base.length - 1);
        for (let c = a; c <= b; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - a)));
      }
    }
  }
  return { width: width || 2, map };
}

// Windows-1252's printable characters in 0x80 to 0x9f, which simple fonts use.
const WIN1252: Record<number, string> = { 0x80: "€", 0x85: "…", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x99: "™" };

function decode(bytes: number[], cmap: CMap | undefined): string {
  if (!cmap) return bytes.map((b) => WIN1252[b] ?? String.fromCharCode(b)).join("");
  let s = "";
  for (let i = 0; i < bytes.length; i += cmap.width) {
    let code = 0;
    for (let j = 0; j < cmap.width; j++) code = (code << 8) | (bytes[i + j] ?? 0);
    s += cmap.map.get(code) ?? (cmap.width === 1 ? String.fromCharCode(code) : "");
  }
  return s;
}

// A literal string's bytes, from just after its "(".
function literal(s: string, i: number): [number[], number] {
  const out: number[] = [];
  let depth = 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      const n = s[++i];
      const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
      if (n in esc) out.push(esc[n]);
      else if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(s[i + 1])) oct += s[++i];
        out.push(parseInt(oct, 8) & 255);
      } else if (n === "\r" && s[i + 1] === "\n") i++;
      else if (n !== "\n" && n !== "\r") out.push(n.charCodeAt(0));
      continue;
    }
    if (c === "(") depth++;
    if (c === ")" && --depth === 0) return [out, i + 1];
    out.push(c.charCodeAt(0) & 255);
  }
  return [out, i];
}

// The text of one content stream, in the order it is drawn.
function pageText(content: string, fonts: Map<string, CMap>): string {
  let out = "";
  let font: CMap | undefined;
  let stack: (number | string | number[] | (number | number[])[])[] = [];
  let array: (number | number[])[] | null = null;
  let lastY: number | null = null;
  const show = (b: number[]) => (out += decode(b, font));
  for (let i = 0; i < content.length; ) {
    const c = content[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === "%") {
      while (i < content.length && content[i] !== "\n" && content[i] !== "\r") i++;
    } else if (c === "(") {
      const [b, next] = literal(content, i + 1);
      (array ?? stack).push(b);
      i = next;
    } else if (c === "<" && content[i + 1] !== "<") {
      const end = content.indexOf(">", i);
      (array ?? stack).push(hexBytes(content.slice(i + 1, end)));
      i = end + 1;
    } else if (c === "<" || c === ">") {
      i += 2;
    } else if (c === "[") {
      array = [];
      i++;
    } else if (c === "]") {
      stack.push(array ?? []);
      array = null;
      i++;
    } else if (c === "/") {
      const m = content.slice(i).match(/^\/[^\s/<>[\]()%{}]*/)![0];
      stack.push(m);
      i += m.length;
    } else if (/[-+.\d]/.test(c)) {
      const m = content.slice(i).match(/^[-+]?\d*\.?\d*/)![0] || c;
      (array ?? stack).push(Number(m) || 0);
      i += m.length;
    } else {
      const op = content.slice(i).match(/^[^\s/<>[\]()%{}]+/)?.[0] ?? c;
      i += op.length;
      if (op === "BI") {
        const end = content.indexOf("EI", i);
        i = end < 0 ? content.length : end + 2;
      } else if (op === "Tf") {
        font = fonts.get(String(stack[stack.length - 2]).slice(1));
      } else if (op === "Tj" || op === "'" || op === '"') {
        if (op !== "Tj") out += "\n";
        const b = stack[stack.length - 1];
        if (Array.isArray(b)) show(b as number[]);
      } else if (op === "TJ") {
        for (const part of (stack[stack.length - 1] as (number | number[])[]) ?? []) {
          if (Array.isArray(part)) show(part);
          else if (part < -200 && !out.endsWith(" ")) out += " ";
        }
      } else if (op === "Td" || op === "TD" || op === "Tm") {
        const y = Number(stack[stack.length - 1]);
        const moved = op === "Tm" ? lastY !== null && Math.abs(y - lastY) > 1 : Math.abs(y) > 1;
        if (moved && !out.endsWith("\n")) out += "\n";
        else if (!moved && out && !/\s$/.test(out)) out += " ";
        if (op === "Tm") lastY = y;
      } else if (op === "T*") {
        out += "\n";
      } else if (op === "ET") {
        if (!out.endsWith("\n")) out += "\n";
      }
      stack = [];
    }
  }
  return out;
}

export function pdfText(pdf: Buffer): string {
  if (!pdf.subarray(0, 1024).toString("latin1").includes("%PDF")) return "";
  const objs = objects(pdf);
  if ([...objs.values()].some((o) => /\/Encrypt\b/.test(o.dict) && !/\/Type\s*\/(Page|Font)/.test(o.dict))) return "";
  const resolve = (s: string, key: string): string => {
    const v = s.match(new RegExp(`/${key}\\s*(<<(?:[^<>]|<<[^<>]*>>)*>>|\\d+\\s+\\d+\\s+R)`))?.[1] ?? "";
    return v.startsWith("<<") ? v : (objs.get(refs(v)[0])?.dict ?? "");
  };
  // Font names to their ToUnicode maps, first seen first.
  const cmaps = new Map<number, CMap>();
  const fonts = new Map<string, CMap>();
  for (const o of objs.values()) {
    const fontDict = resolve(o.dict, "Font");
    for (const [, name, num] of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      if (fonts.has(name)) continue;
      const font = objs.get(Number(num));
      const to = font && refs(font.dict.match(/\/ToUnicode\s+\d+\s+\d+\s+R/)?.[0] ?? "")[0];
      if (!to) continue;
      if (!cmaps.has(to)) {
        const data = decoded(objs.get(to) ?? { dict: "" });
        if (data) cmaps.set(to, cmapOf(data.toString("latin1")));
      }
      const cmap = cmaps.get(to);
      if (cmap) fonts.set(name, cmap);
    }
  }
  // Pages in order, through the page tree from the catalog.
  const pages: Obj[] = [];
  const seen = new Set<number>();
  const walk = (n: number) => {
    const o = objs.get(n);
    if (!o || seen.has(n) || seen.size > 10_000) return;
    seen.add(n);
    if (/\/Type\s*\/Pages\b/.test(o.dict)) refs(o.dict.match(/\/Kids\s*\[([^\]]*)\]/)?.[1] ?? "").forEach(walk);
    else if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push(o);
  };
  const catalog = [...objs.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o.dict));
  if (catalog) walk(refs(catalog.dict.match(/\/Pages\s+\d+\s+\d+\s+R/)?.[0] ?? "")[0]);
  if (!pages.length) pages.push(...[...objs.values()].filter((o) => /\/Type\s*\/Page\b/.test(o.dict)));
  const text: string[] = [];
  for (const page of pages) {
    const contents = page.dict.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/)?.[1] ?? "";
    const streams = refs(contents).map((n) => objs.get(n)).flatMap((o) => (o ? [decoded(o)] : []));
    const content = streams.map((b) => b?.toString("latin1") ?? "").join("\n");
    text.push(pageText(content, fonts));
  }
  return text.join("\n\n");
}

// Run as a process: the PDF on stdin, its text on stdout.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  process.stdout.write(pdfText(Buffer.concat(chunks)));
}
