// A voice note as text, for Telegram: what the user said under a card is the
// reply in their own words, and a voice note on its own is Ask.
//
// Turned into text where the user's models already are. With local models it
// stays on the machine, through whisper.cpp (`whisper-cli`, with ffmpeg for
// Telegram's Ogg), whose model is fetched once into HOME/whisper. Otherwise the
// first cloud key kept here that can hear: OpenAI, Groq, then OpenRouter (which
// Tabellar+ is). Nothing is kept of the sound.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME, loadConfig, modelKeyName, secrets } from "./config.ts";

// At most this long, so one note is one short request.
export const MOST_SECONDS = 300;
const WHISPER_MODEL = "ggml-base.bin";
const WHISPER_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL}`;

// Swapped by `tabellar check`.
export const voiceWire = {
  fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(120_000), redirect: "error" }),
  run: (cmd: string, args: string[]) =>
    new Promise<string>((done, fail) => execFile(cmd, args, { timeout: 180_000, maxBuffer: 4_000_000 }, (e, out) => (e ? fail(e) : done(String(out))))),
};

const has = async (cmd: string) => voiceWire.run(process.platform === "win32" ? "where" : "which", [cmd]).then(() => true, () => false);

type Hearer = { name: string; hear: (audio: Buffer) => Promise<string> };

// The cloud services with a key here, in order.
function cloud(): Hearer[] {
  const out: Hearer[] = [];
  const openai = secrets.get(modelKeyName("openai"));
  if (openai) out.push({ name: "OpenAI", hear: (a) => form("https://api.openai.com/v1/audio/transcriptions", openai, "gpt-4o-mini-transcribe", a) });
  const groq = secrets.get(modelKeyName("groq"));
  if (groq) out.push({ name: "Groq", hear: (a) => form("https://api.groq.com/openai/v1/audio/transcriptions", groq, "whisper-large-v3-turbo", a) });
  for (const id of ["openrouter", "plus"]) {
    const key = secrets.get(modelKeyName(id));
    const config = loadConfig();
    const at = [config.model, config.fastModel].find((m) => m?.provider === id)?.baseUrl ?? "https://openrouter.ai/api/v1";
    if (key && at.startsWith("https://openrouter.ai/")) out.push({ name: "OpenRouter", hear: (a) => openRouter(key, a) });
  }
  return out;
}

async function form(url: string, key: string, model: string, audio: Buffer): Promise<string> {
  const body = new FormData();
  body.set("model", model);
  body.set("file", new Blob([new Uint8Array(audio)], { type: "audio/ogg" }), "voice.ogg");
  const r = await voiceWire.fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body });
  return textOf(r);
}

async function openRouter(key: string, audio: Buffer): Promise<string> {
  const r = await voiceWire.fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "openai/whisper-1", input_audio: { data: audio.toString("base64"), format: "ogg" } }),
  });
  return textOf(r);
}

async function textOf(r: Response): Promise<string> {
  const d = (await r.json().catch(() => ({}))) as { text?: string; error?: { message?: string } | string };
  if (!r.ok) throw new Error(typeof d.error === "string" ? d.error : d.error?.message || `The speech service answered ${r.status}.`);
  return String(d.text ?? "").trim();
}

// whisper.cpp on this machine, when it and ffmpeg are installed.
async function local(): Promise<Hearer | null> {
  const cli = (await has("whisper-cli")) ? "whisper-cli" : (await has("whisper-cpp")) ? "whisper-cpp" : null;
  if (!cli || !(await has("ffmpeg"))) return null;
  return {
    name: "whisper.cpp",
    hear: async (audio) => {
      const model = await whisperModel();
      const dir = mkdtempSync(join(tmpdir(), "tabellar-voice-"));
      try {
        writeFileSync(join(dir, "in.ogg"), audio);
        await voiceWire.run("ffmpeg", ["-v", "error", "-i", join(dir, "in.ogg"), "-ar", "16000", "-ac", "1", "-t", String(MOST_SECONDS), join(dir, "in.wav")]);
        const out = await voiceWire.run(cli, ["-m", model, "-f", join(dir, "in.wav"), "-l", "auto", "-nt", "-np"]);
        return out.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

// The speech model, 148 MB, fetched the first time it is needed.
async function whisperModel(): Promise<string> {
  const dir = join(HOME, "whisper");
  const path = join(dir, WHISPER_MODEL);
  if (existsSync(path)) return path;
  mkdirSync(dir, { recursive: true });
  const r = await fetch(WHISPER_URL, { signal: AbortSignal.timeout(600_000) });
  if (!r.ok) throw new Error(`The speech model could not be downloaded (${r.status}).`);
  writeFileSync(`${path}.part`, Buffer.from(await r.arrayBuffer()));
  renameSync(`${path}.part`, path);
  return path;
}

// Who will hear a note now: on the machine first when the models are local,
// the cloud first otherwise (it is quicker, and the mail goes there already).
async function hearers(): Promise<Hearer[]> {
  const config = loadConfig();
  const allLocal = !!config.model && [config.model, config.fastModel].every((m) => !m || m.format === "ollama");
  const here = await local();
  const away = cloud();
  return allLocal ? [...(here ? [here] : []), ...away] : [...away, ...(here ? [here] : [])];
}

export async function canHear(): Promise<boolean> {
  return (await hearers()).length > 0;
}

export const CANNOT_HEAR =
  "Voice notes need something to turn speech into text: an OpenAI or Groq key in Settings, Models, Tabellar+, or whisper.cpp and ffmpeg on this computer (on a Mac: brew install whisper-cpp ffmpeg). Write it for now.";

// The words of a voice note, from the first that can hear it.
export async function transcribe(audio: Buffer): Promise<string> {
  const list = await hearers();
  if (!list.length) throw new Error(CANNOT_HEAR);
  let last: Error | null = null;
  for (const h of list) {
    try {
      const text = await h.hear(audio);
      if (text) return text;
      last = new Error("Nothing could be heard in that voice note.");
    } catch (e) {
      console.error(`[voice] ${h.name}:`, (e as Error).message);
      last = e as Error;
    }
  }
  throw new Error(`That voice note could not be turned into text: ${last?.message ?? "no answer"}`);
}
