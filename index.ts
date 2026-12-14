import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { label, listen } from "./src/listen.ts";

export default function piAudio(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "listen",
		label: "Listen",
		description:
			"Listen to 1-4 audio files with an audio-capable model and answer a question about how they sound: " +
			"groove, feel, timbre, mix balance, artefacts, or how one compares with a reference. Files are labelled A, B, C, D in the order given. " +
			"Returns timestamped notes that separate what was heard from what was inferred. Short clips work best (15-90 s each; prefer MP3 or M4A for longer " +
			"ones). A call takes 20 seconds to two minutes. Exact pitch, tempo and levels are approximate; confirm them with analysis tools.",
		promptSnippet: "Hear audio files and get timestamped listening notes",
		promptGuidelines: [
			"Use listen when a question is about how audio sounds, instead of guessing from waveform or loudness numbers.",
			"For listen comparisons, pass short, level-matched excerpts and say in the question which file is the reference.",
			"Treat listen results as one listener's opinion, and confirm exact pitch, tempo or level with analysis tools.",
		],
		parameters: Type.Object({
			question: Type.String({ description: "What to listen for. Name the reference file when comparing." }),
			files: Type.Array(Type.String({ description: "Audio file path, absolute or relative to the working directory" }), {
				minItems: 1,
				maxItems: 4,
			}),
			effort: Type.Optional(StringEnum(["low", "medium", "high"] as const, { description: "Reasoning effort, default medium" })),
		}),
		async execute(_id, params, signal, onUpdate, ctx) {
			const files = params.files.map((f) => resolve(ctx.cwd, f.replace(/^@/, "").replace(/^~(?=\/)/, homedir())));
			onUpdate?.({ content: [{ type: "text", text: `Listening to ${files.length} file(s)…` }], details: {} });
			const { text, backend } = await listen({ question: params.question, files, effort: params.effort, signal });
			const legend = files.map((f, i) => `${label(i)} = ${f}`).join("\n");
			return { content: [{ type: "text", text: `${legend}\n\n${text}` }], details: { files, backend } };
		},
	});
}
