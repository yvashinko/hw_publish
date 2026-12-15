import { z } from "zod";
import template from "./template.generated.js";
import { checkSource, downloadImage } from "./image-probe";

const text = (max: number) => z.string().trim().min(1).max(max);
const question = z.strictObject({
  cue: text(160)
    .optional()
    .describe(
      "Word or expression the learner must use, without brackets. Do not repeat it in text. For a two-sentence gap_fill put the original sentence on the first line and the sentence with ___ on the next line.",
    ),
  text: text(400).describe(
    "Use exactly one ___ for gap_fill. For correction and transformation supply the original sentence.",
  ),
  options: z
    .array(text(160))
    .min(2)
    .max(6)
    .optional()
    .describe("Only for multiple_choice"),
  answer: z
    .union([text(400), z.array(text(400)).min(1).max(8)])
    .describe(
      "Correct text or accepted alternatives. Use True or False for true_false.",
    ),
  explanation: text(500).optional(),
});
const exercise = z.strictObject({
  type: z.enum([
    "multiple_choice",
    "gap_fill",
    "true_false",
    "sentence_transformation",
    "error_correction",
  ]),
  instruction: text(1000).describe(
    "Full instructions, without numbering. Keep instructions out of question text.",
  ),
  wordBank: z
    .array(text(100))
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Supply words or phrases for this exercise here, never in the first question. Preserve the intended display order.",
    ),
  questions: z.array(question).min(1).max(30),
});
const reference = z.object({ file_id: text(256), download_url: text(8192) });
export const homework = z.strictObject({
  title: text(120),
  level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]),
  topic: text(100).optional(),
  subtitle: text(64)
    .optional()
    .describe(
      "Optional short heading. Omit when unnecessary. Do not invent lesson numbers.",
    ),
  grammar: text(100),
  estimatedMinutes: z.number().int().min(1).max(240),
  exercises: z.array(exercise).min(1).max(12),
  image: reference.optional().catch(undefined),
});
type Lesson = z.infer<typeof homework>;
const normalize = (v: string) =>
  v
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[’‘ʼ]/g, "'")
    .replace(/[.]$/, "");
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const fits = (html: string) =>
  new TextEncoder().encode(html).length <= 512 * 1024;

// Remove only a matching ordinal followed by punctuation and whitespace.
// Years, decimal numbers and numbers within a sentence remain part of the task.
function unnumber(value: string, ordinal: number) {
  const match = value.match(/^(\d{1,3})[.)]\s+(?=\S)/);
  return match && Number(match[1]) === ordinal
    ? value.slice(match[0].length)
    : value;
}

function prepare(lesson: Lesson) {
  let count = 0;
  const groups = lesson.exercises.map(
    ({ type, instruction, wordBank, questions }, i) => ({
      type,
      instruction: unnumber(instruction, i + 1),
      wordBank,
      questions: questions.map(({ answer, ...q }, j) => {
        const answers = Array.isArray(answer) ? answer : [answer];
        const options = type === "true_false" ? ["True", "False"] : q.options;
        const choices = options?.map(normalize);
        if (
          ++count > 100 ||
          (type === "multiple_choice") !== Boolean(q.options) ||
          (type === "gap_fill" && q.text.split("___").length !== 2) ||
          choices?.includes("") ||
          (choices && new Set(choices).size !== choices.length) ||
          answers.some(
            (a) =>
              !normalize(a) || (choices && !choices.includes(normalize(a))),
          ) ||
          (choices && new Set(answers.map(normalize)).size === choices.length)
        )
          throw Error("Invalid questions");
        return { ...q, text: unnumber(q.text, j + 1), answers };
      }),
    }),
  );
  const fields: Record<string, string> = {
    title: escape(lesson.title),
    level: lesson.level,
    grammar: escape(lesson.grammar),
    subtitle: lesson.subtitle
      ? "<aside>" + escape(lesson.subtitle) + "</aside>"
      : "",
    questions: JSON.stringify(groups).replaceAll("<", "\\u003c"),
  };
  return (image: string) =>
    template.replace(/\{\{(\w+)\}\}|\/\*QUESTIONS\*\/\s*\[\]/g, (_, name) =>
      name === "image" ? image : fields[name ?? "questions"],
    );
}

async function thumbnail(
  image: NonNullable<Lesson["image"]>,
  images: ImagesBinding,
  signal: AbortSignal,
) {
  const url = checkSource(image.download_url);
  if (typeof url === "string") return "";
  const { bytes } = await downloadImage(url, signal);
  const output = await images
    .input(new Blob([bytes]).stream())
    .transform({ width: 768, height: 448, fit: "scale-down" })
    .output({ format: "image/webp", quality: 72, anim: false });
  const response = output.response();
  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("image/webp")
  )
    return "";
  const data = new Uint8Array(await response.arrayBuffer());
  if (!data.length || data.length > 120 * 1024) return "";
  let binary = "";
  for (let i = 0; i < data.length; i += 8192)
    binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return (
    '<img alt="" onerror="this.remove()" src="data:image/webp;base64,' +
    btoa(binary) +
    '">'
  );
}

export async function renderHomework(lesson: Lesson, images?: ImagesBinding) {
  const render = prepare(lesson);
  const plain = render("");
  if (!fits(plain)) throw Error("Too large");
  if (lesson.image && images) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const tag = await Promise.race([
        thumbnail(lesson.image, images, controller.signal),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve("");
          }, 5000);
        }),
      ]);
      if (tag) {
        const html = render(tag);
        if (fits(html)) return { html, imageIncluded: true };
      }
    } catch {
      // Image failures are local to the header. Storage failures must still propagate.
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return { html: plain, imageIncluded: false };
}
