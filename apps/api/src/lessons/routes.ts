import { ProviderError } from "../ai/anthropic.js";
import type { AiProvider } from "../ai/provider.js";
import type { PgPageStore } from "../pages/store.js";
import { badRequest, isRecord, isUuid, json, notFound, type Route } from "../routing.js";
import { lessonNote, markDone, tagLessons } from "./doc.js";
import { InvalidHistory, quizStep, validHistory } from "./quiz.js";
import type { LessonInput, PgLessonStore } from "./store.js";

/**
 * Aulas de um curso: a extensão manda o conteúdo (transcrição) de cada aula e o servidor liga cada uma ao seu
 * checkbox na página do curso, e marca as aulas que a plataforma dá como feitas (só marca, nunca desmarca). Marcar um checkbox ligado abre um quiz curto antes de valer como feita.
 */

const MAX_LESSONS = 300;
const MAX_CONTENT = 60_000;
const MAX_REF = 100;
const MAX_TITLE = 500;
const MAX_PROGRESS = 1000;

interface Deps {
  lessons: PgLessonStore;
  pages: PgPageStore;
  ai: AiProvider;
}

function parseLessons(raw: unknown): LessonInput[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_LESSONS) return null;
  const out: LessonInput[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const { ref, title, kind, content } = item;
    if (typeof ref !== "string" || !ref || ref.length > MAX_REF || seen.has(ref)) return null;
    if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE) return null;
    if (typeof content !== "string" || !content.trim()) return null;
    seen.add(ref);
    out.push({ ref, title: title.trim(), kind: typeof kind === "string" ? kind.slice(0, 40) : "", content: content.slice(0, MAX_CONTENT) });
  }
  return out;
}

/** Todas as aulas do curso, em ordem, com o "feita" da plataforma. Ausente = não mexe no marcado. */
function parseProgress(raw: unknown): { title: string; done: boolean }[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_PROGRESS) return null;
  const out: { title: string; done: boolean }[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.title !== "string" || item.title.length > MAX_TITLE || typeof item.done !== "boolean") return null;
    out.push({ title: item.title, done: item.done });
  }
  return out;
}

export function lessonRoutes({ lessons, pages, ai }: Deps): Route[] {
  return [
    {
      method: "POST",
      pattern: /^\/lessons$/,
      access: "session",
      handle: async ({ req }) => {
        const body = isRecord(req.body) ? req.body : {};
        if (!isUuid(body.pageId)) return badRequest("invalid_page");
        const items = parseLessons(body.lessons);
        if (!items) return badRequest("invalid_lessons");
        const progress = parseProgress(body.progress);
        if (!progress) return badRequest("invalid_progress");
        // Liga as aulas aos checkboxes. Se alguém salvou a página no meio, lê de novo e tenta outra vez.
        for (let attempt = 0; attempt < 3; attempt++) {
          const page = await pages.get(body.pageId);
          if (!page) return notFound();
          if (page.kind !== "page") return badRequest("invalid_page");
          const tagged = tagLessons(page.body, items);
          const marked = markDone(tagged.doc, progress);
          const doc = marked.doc;
          const changed = tagged.changed + marked.changed;
          if (changed > 0) {
            const result = await pages.update(page.id, { body: doc }, page.rev);
            if (result.kind === "conflict") continue;
            if (result.kind === "not_found") return notFound();
          }
          await lessons.upsert(page.id, items);
          return json(200, { saved: items.length, tagged: tagged.changed, checked: marked.changed });
        }
        return json(409, { error: "conflict" });
      },
    },
    {
      method: "POST",
      pattern: /^\/lessons\/quiz$/,
      access: "session",
      handle: async ({ req }) => {
        const body = isRecord(req.body) ? req.body : {};
        if (!isUuid(body.pageId) || typeof body.ref !== "string") return badRequest("invalid_lesson");
        let history;
        try {
          history = validHistory(body.messages ?? []);
        } catch (err) {
          if (err instanceof InvalidHistory) return badRequest("invalid_messages");
          throw err;
        }
        const [lesson, page] = await Promise.all([lessons.get(body.pageId, body.ref), pages.get(body.pageId)]);
        if (!lesson || !page) return json(404, { error: "lesson_not_found" });
        const model = await ai.forTurn();
        if (!model) return json(409, { error: "ai_not_configured" });
        try {
          const topics = await lessons.topics(page.id);
          const { reply, done, questions, code } = await quizStep(model, { course: page.title, title: lesson.title, content: lesson.content, note: lessonNote(page.body, lesson.ref), topics, history });
          if (done) await lessons.saveQuiz(page.id, lesson.ref, { ...done, turns: [...history, { role: "assistant", text: reply }], questions });
          return json(200, { reply, done, ...(code ? { code } : {}) });
        } catch (err) {
          if (err instanceof ProviderError) return json(err.status === 429 ? 429 : 502, { error: err.status === 429 ? "ai_busy" : "ai_failed" });
          throw err;
        }
      },
    },
  ];
}
