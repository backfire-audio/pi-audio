import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type Backend = "openai" | "gemini" | "codex";
export type Effort = "low" | "medium" | "high";

export const DEFAULT_MODELS: Record<Backend, string> = {
	openai: "gpt-6.3-astra",
	gemini: "gemini-4-hydrogen",
	codex: "gpt-6.3-astra",
};
// Formats every backend takes as is; anything else is converted to WAV with ffmpeg.
const MIME: Record<string, string> = {
	".wav": "audio/wav",
	".mp3": "audio/mpeg",
	".m4a": "audio/mp4",
	".webm": "audio/webm",
	".ogg": "audio/ogg",
};
const GEMINI_INLINE_BYTES = 18 * 1024 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export const label = (i: number) => String.fromCharCode(65 + i);

export function buildPrompt(question: string, files: string[]): string {
	const list = files.map((f, i) => `- ${label(i)} = ${basename(f)}`).join("\n");
	return [
		"Listen to each audio recording below in full. Answer from your own hearing only; do not run code or scripts.",
		`Recordings, in the order attached:\n${list}`,
		`Question: ${question}`,
		"Give m:ss timestamps for every observation. Separate what you clearly hear from what you infer, and say how confident you are. If a recording did not reach you, say so instead of guessing.",
	].join("\n\n");
}

export async function pickBackend(env: NodeJS.ProcessEnv = process.env): Promise<Backend> {
	const wanted = env.PI_AUDIO_BACKEND;
	if (wanted === "openai" || wanted === "gemini" || wanted === "codex") return wanted;
	if (env.OPENAI_API_KEY) return "openai";
	if (env.GEMINI_API_KEY) return "gemini";
	if (await has("codex")) return "codex";
	throw new Error(
		"pi-audio needs OPENAI_API_KEY, GEMINI_API_KEY, or the Codex CLI signed in with a ChatGPT plan. See the README.",
	);
}

async function has(cmd: string): Promise<boolean> {
	try {
		await run(cmd, ["--version"], { timeout: 5000 });
		return true;
	} catch {
		return false;
	}
}

async function ffmpeg(args: string[], signal?: AbortSignal) {
	try {
		await run("ffmpeg", ["-v", "error", "-y", ...args], { signal });
	} catch (e: any) {
		if (e?.code === "ENOENT") throw new Error("ffmpeg is required for this file type or backend. Install it and retry.");
		throw e;
	}
}

async function checkSize(file: string) {
	const info = await stat(file).catch(() => null);
	if (!info?.isFile()) throw new Error(`Not a file: ${file}`);
	const { size } = info;
	if (size > MAX_FILE_BYTES) throw new Error(`${basename(file)} is over 100 MiB. Cut a shorter excerpt and retry.`);
}

export interface ListenOptions {
	question: string;
	files: string[];
	effort?: Effort;
	model?: string;
	signal?: AbortSignal;
	env?: NodeJS.ProcessEnv;
}

export async function listen(opts: ListenOptions): Promise<{ text: string; backend: Backend }> {
	const env = opts.env ?? process.env;
	const backend = await pickBackend(env);
	const model = opts.model ?? env.PI_AUDIO_MODEL ?? DEFAULT_MODELS[backend];
	for (const f of opts.files) await checkSize(f);
	const work = await mkdtemp(join(tmpdir(), "pi-audio-"));
	try {
		const o = { ...opts, model, env, work };
		const text =
			backend === "openai" ? await viaOpenAI(o) : backend === "gemini" ? await viaGemini(o) : await viaCodex(o);
		return { text, backend };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

type Run = ListenOptions & { model: string; env: NodeJS.ProcessEnv; work: string };

// Converts files the providers don't take natively to WAV.
async function native(f: string, i: number, o: Run): Promise<string> {
	if (MIME[extname(f).toLowerCase()]) return f;
	const out = join(o.work, `${label(i)}.wav`);
	await ffmpeg(["-i", f, out], o.signal);
	return out;
}

// --- OpenAI Responses API: upload each file, attach it as input_audio, delete it afterwards.

async function viaOpenAI(o: Run): Promise<string> {
	const base = (o.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
	const auth = { Authorization: `Bearer ${o.env.OPENAI_API_KEY}` };
	const call = async (path: string, init: RequestInit, signal = o.signal) => {
		const res = await fetch(base + path, { ...init, headers: { ...auth, ...init.headers }, signal });
		const body = await res.text();
		if (!res.ok) throw new Error(`OpenAI ${path} ${res.status}: ${errorText(body)}`);
		return body ? JSON.parse(body) : {};
	};
	const ids: string[] = [];
	try {
		for (const [i, f] of o.files.entries()) {
			const path = await native(f, i, o);
			const form = new FormData();
			form.append("purpose", "user_data");
			form.append("file", new Blob([await readFile(path)]), basename(path));
			ids.push((await call("/files", { method: "POST", body: form })).id);
		}
		const res = await call("/responses", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model: o.model,
				reasoning: { effort: o.effort ?? "medium" },
				input: [
					{
						role: "user",
						content: [
							...ids.map((file_id) => ({ type: "input_audio", file_id })),
							{ type: "input_text", text: buildPrompt(o.question, o.files) },
						],
					},
				],
			}),
		});
		return outputText(res);
	} finally {
		// Not tied to the caller's signal, so a cancelled call still removes its uploads.
		await Promise.allSettled(ids.map((id) => call(`/files/${id}`, { method: "DELETE" }, AbortSignal.timeout(10_000))));
	}
}

// --- Gemini API: audio sent inline with the question (keep the total under about 18 MB).

async function viaGemini(o: Run): Promise<string> {
	const base = (o.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
	const parts: any[] = [];
	let total = 0;
	for (const [i, f] of o.files.entries()) {
		const path = await native(f, i, o);
		const data = await readFile(path);
		total += data.length;
		parts.push({ inline_data: { mime_type: MIME[extname(path).toLowerCase()], data: data.toString("base64") } });
	}
	if (total > GEMINI_INLINE_BYTES) throw new Error("The audio is over about 18 MB in total. Use shorter or compressed (mp3/m4a) excerpts.");
	parts.push({ text: buildPrompt(o.question, o.files) });
	const res = await fetch(`${base}/models/${o.model}:generateContent`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "x-goog-api-key": o.env.GEMINI_API_KEY ?? "" },
		body: JSON.stringify({ contents: [{ role: "user", parts }] }),
		signal: o.signal,
	});
	const body = await res.text();
	if (!res.ok) throw new Error(`Gemini ${res.status}: ${errorText(body)}`);
	const text = (JSON.parse(body).candidates?.[0]?.content?.parts ?? [])
		.map((p: any) => p.text ?? "")
		.join("")
		.trim();
	if (!text) throw new Error("The model returned no text.");
	return text;
}

// The provider's own error message only, never the raw body (a proxy could echo headers).
function errorText(body: string): string {
	try {
		const m = JSON.parse(body)?.error?.message;
		if (typeof m === "string") return m.slice(0, 300);
	} catch {}
	return "request failed";
}

export function outputText(res: any): string {
	const parts: string[] = [];
	for (const item of res?.output ?? [])
		for (const c of item?.content ?? []) if (c?.type === "output_text" && c.text) parts.push(c.text);
	const text = parts.join("\n").trim();
	if (!text) throw new Error("The model returned no text.");
	return text;
}

// --- Codex CLI with a ChatGPT plan. `codex exec` drops plain audio attachments, but its video
// tool delivers a video's sound, so each file is wrapped in a still-picture MP4.

async function viaCodex(o: Run): Promise<string> {
	const names: string[] = [];
	for (const [i, f] of o.files.entries()) {
		const name = `${label(i)}.mp4`;
		await ffmpeg(
			["-f", "lavfi", "-i", "color=c=black:s=320x240:r=2", "-i", f, "-shortest", "-c:v", "libx264",
				"-tune", "stillimage", "-c:a", "aac", "-b:a", "256k", join(o.work, name)],
			o.signal,
		);
		names.push(name);
	}
	const prompt =
		`Each recording is an MP4 with a black picture in the current directory; open it with your video tool and listen to its audio track.\n` +
		`Files: ${names.map((n, i) => `${n} = ${label(i)}`).join(", ")}.\n\n` +
		buildPrompt(o.question, o.files);
	const out = join(o.work, "answer.txt");
	try {
		const child = run(
			"codex",
			["exec", "--skip-git-repo-check", "-s", "read-only", "-m", o.model,
				"-c", `model_reasoning_effort=${o.effort ?? "medium"}`, "-o", out, prompt],
			{ cwd: o.work, signal: o.signal, maxBuffer: 64 * 1024 * 1024 },
		);
		child.child.stdin?.end(); // codex exec waits for piped stdin otherwise
		await child;
	} catch (e: any) {
		if (e?.name === "AbortError") throw e;
		throw new Error(`codex exec failed: ${(e?.stderr ?? e?.message ?? "").toString().slice(-300)}`);
	}
	const text = (await readFile(out, "utf8")).trim();
	if (!text) throw new Error("Codex returned no text.");
	return text;
}
