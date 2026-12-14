import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildPrompt, listen, outputText, pickBackend } from "../src/listen.ts";

test("prompt labels files in order", () => {
	const p = buildPrompt("Does it groove?", ["/x/mix.wav", "/x/ref.mp3"]);
	assert.match(p, /- A = mix\.wav\n- B = ref\.mp3/);
	assert.match(p, /Question: Does it groove\?/);
});

test("backend: explicit setting, then API key", async () => {
	assert.equal(await pickBackend({ PI_AUDIO_BACKEND: "codex" }), "codex");
	assert.equal(await pickBackend({ OPENAI_API_KEY: "k" }), "openai");
	assert.equal(await pickBackend({ GEMINI_API_KEY: "k" }), "gemini");
});

test("output text is collected from output_text parts", () => {
	const res = { output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "heard it" }] }] };
	assert.equal(outputText(res), "heard it");
	assert.throws(() => outputText({ output: [] }));
});

test("OpenAI backend uploads, asks with input_audio, and deletes the upload", async () => {
	const seen: string[] = [];
	let body: any;
	const server = createServer(async (req, res) => {
		seen.push(`${req.method} ${req.url}`);
		let raw = "";
		for await (const chunk of req) raw += chunk;
		res.setHeader("content-type", "application/json");
		if (req.url === "/v1/files") return res.end(JSON.stringify({ id: "file-1" }));
		if (req.url === "/v1/responses") {
			body = JSON.parse(raw);
			return res.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: "0:01 a kick" }] }] }));
		}
		res.end("{}");
	});
	await new Promise<void>((r) => server.listen(0, r));
	const port = (server.address() as any).port;
	const dir = await mkdtemp(join(tmpdir(), "pi-audio-test-"));
	const wav = join(dir, "kick.wav");
	await writeFile(wav, Buffer.alloc(64));
	try {
		const out = await listen({
			question: "What is this?",
			files: [wav],
			env: { OPENAI_API_KEY: "k", OPENAI_BASE_URL: `http://127.0.0.1:${port}/v1` },
		});
		assert.deepEqual(out, { text: "0:01 a kick", backend: "openai" });
		assert.deepEqual(seen, ["POST /v1/files", "POST /v1/responses", "DELETE /v1/files/file-1"]);
		assert.equal(body.model, "gpt-6.3-astra");
		assert.deepEqual(body.input[0].content[0], { type: "input_audio", file_id: "file-1" });
		assert.equal(body.input[0].content[1].type, "input_text");
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("Gemini backend sends the audio inline with the question", async () => {
	let req: any;
	const server = createServer(async (r, res) => {
		let raw = "";
		for await (const chunk of r) raw += chunk;
		req = { url: r.url, key: r.headers["x-goog-api-key"], body: JSON.parse(raw) };
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "0:00 a hat" }] } }] }));
	});
	await new Promise<void>((r) => server.listen(0, r));
	const dir = await mkdtemp(join(tmpdir(), "pi-audio-test-"));
	const mp3 = join(dir, "hat.mp3");
	await writeFile(mp3, Buffer.from("ID3"));
	try {
		const out = await listen({
			question: "What is this?",
			files: [mp3],
			env: { GEMINI_API_KEY: "g", GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1beta` },
		});
		assert.deepEqual(out, { text: "0:00 a hat", backend: "gemini" });
		assert.equal(req.url, "/v1beta/models/gemini-4-hydrogen:generateContent");
		assert.equal(req.key, "g");
		const [audio, text] = req.body.contents[0].parts;
		assert.deepEqual(audio.inline_data, { mime_type: "audio/mpeg", data: Buffer.from("ID3").toString("base64") });
		assert.match(text.text, /A = hat\.mp3/);
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a missing file is reported before anything is sent", async () => {
	await assert.rejects(listen({ question: "q", files: ["/nope.wav"], env: { OPENAI_API_KEY: "k" } }), /Not a file/);
});
