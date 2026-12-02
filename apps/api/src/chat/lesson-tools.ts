import type { ToolSpec } from "../ai/anthropic.js";
import { lessonItems } from "../lessons/doc.js";
import type { AskedQuestion, LessonRef, PgLessonStore } from "../lessons/store.js";
import type { PgPageStore } from "../pages/store.js";
import { isUuid } from "../routing.js";
import type { ToolHandler } from "./agent.js";

/**
 * Ferramentas do Tutor sobre as aulas: o que o usuário já estudou, a transcrição de cada aula e os quizzes passados.
 * O resultado de uma ferramenta é cortado em 8000 caracteres, por isso a transcrição vem em partes.
 */

const MAX_COURSES = 60;
/** Folga abaixo do corte do resultado: a lista para antes de passar daqui, para o JSON chegar inteiro. */
const LIST_BUDGET = 7000;
const TOPICS_BUDGET = 2000;
const QUESTIONS_BUDGET = 5000;
const SNIPPETS = 12;
const PART = 4000;
const ATTEMPTS = 2;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

/** Placar por assunto, com os de mais erro primeiro. */
function byTopic(questions: AskedQuestion[]) {
  const topics = new Map<string, { assunto: string; certo: number; parcial: number; errado: number }>();
  for (const q of questions) {
    const score = topics.get(q.topic) ?? { assunto: q.topic, certo: 0, parcial: 0, errado: 0 };
    score[q.result]++;
    topics.set(q.topic, score);
  }
  const weight = (s: { parcial: number; errado: number }) => s.errado * 2 + s.parcial;
  return [...topics.values()].sort((a, b) => weight(b) - weight(a));
}

/** As perguntas juntadas por quiz, na ordem recebida. O placar conta todas; `wrong` esconde as certas da lista. */
function byQuiz(questions: AskedQuestion[], wrong: boolean) {
  const quizzes = new Map<string, AskedQuestion[]>();
  for (const q of questions) quizzes.set(q.quizId, [...(quizzes.get(q.quizId) ?? []), q]);
  return [...quizzes.values()].flatMap((list) => {
    const shown = list.filter((q) => !wrong || q.result !== "certo");
    if (shown.length === 0) return [];
    const { course, lesson, pageId, ref, takenAt } = list[0]!;
    const count = (result: AskedQuestion["result"]) => list.filter((q) => q.result === result).length;
    return [
      {
        curso: course,
        aula: clip(lesson, 100),
        pageId,
        ref,
        data: takenAt.slice(0, 10),
        placar: { perguntas: list.length, certas: count("certo"), parciais: count("parcial"), erradas: count("errado") },
        perguntas: shown.map((q) => ({ assunto: q.topic, pergunta: clip(q.question, 200), resultado: q.result, faltou: clip(q.feedback, 200) })),
      },
    ];
  });
}

/** Os primeiros itens que cabem no resultado. */
function fit<T>(items: T[], budget = LIST_BUDGET): T[] {
  let size = 0;
  const end = items.findIndex((item) => (size += JSON.stringify(item).length + 1) > budget);
  return end < 0 ? items : items.slice(0, end);
}

export const LESSON_SPECS: Record<string, ToolSpec> = {
  list_lessons: {
    name: "list_lessons",
    description:
      "Aulas que têm transcrição guardada. Sem argumentos: os cursos, com quantas aulas o usuário já estudou. Com `query` (assunto, ex.: \"cache\"; busca no curso, título, transcrição, anotação e perguntas de quiz, da mais relevante para a menos, com um trecho) ou `pageId` (um curso): as aulas estudadas (marcadas ou com quiz feito), com a anotação do usuário e o resultado do último quiz. `all` inclui as ainda não estudadas.",
    input_schema: { type: "object", properties: { query: { type: "string", description: "Palavras do assunto, opcional" }, pageId: { type: "string", description: "Id da página do curso, opcional" }, all: { type: "boolean", description: "Incluir aulas não estudadas" } } },
  },
  list_questions: {
    name: "list_questions",
    description: "Perguntas de quiz que o usuário já respondeu, agrupadas por quiz (um por aula, do mais novo para o mais antigo: o primeiro é o \"último quiz\"), com o placar de cada um, e o placar geral por assunto (os mais fracos primeiro). Sem `all`, lista só as erradas ou parciais; os placares contam todas. Ao relatar, diga de qual aula é cada pergunta. `query` filtra por assunto.",
    input_schema: { type: "object", properties: { query: { type: "string", description: "Assunto, opcional" }, all: { type: "boolean", description: "Incluir as que ele acertou" } } },
  },
  read_lesson: {
    name: "read_lesson",
    description: "Lê a transcrição de uma aula (pageId e ref vindos de list_lessons), a anotação do usuário e as perguntas e respostas dos quizzes que ele já fez dela. Aula longa vem em partes: peça `part` 2, 3... conforme `partes`.",
    input_schema: { type: "object", properties: { pageId: { type: "string", description: "Id da página do curso" }, ref: { type: "string", description: "ref da aula" }, part: { type: "integer", description: "Parte da transcrição, a partir de 1" } }, required: ["pageId", "ref"] },
  },
};

export function lessonHandlers({ lessons, pages }: { lessons: PgLessonStore; pages: PgPageStore }): Record<string, ToolHandler> {
  /** Junta o que está no banco com o checkbox de cada aula, na ordem da página. */
  async function withChecks(found: LessonRef[]) {
    const byPage = new Map<string, LessonRef[]>();
    for (const l of found) byPage.set(l.pageId, [...(byPage.get(l.pageId) ?? []), l]);
    const courses = [];
    for (const [pageId, list] of [...byPage].slice(0, MAX_COURSES)) {
      const page = await pages.get(pageId);
      if (!page) continue;
      const byRef = new Map(list.map((l) => [l.ref, l]));
      const items = lessonItems(page.body).flatMap((item) => {
        const lesson = byRef.get(item.ref);
        return lesson ? [{ ...lesson, checked: item.checked, note: item.note, studied: item.checked || lesson.quizPassed !== null }] : [];
      });
      courses.push({ pageId, course: page.title, items });
    }
    return courses;
  }

  return {
    async list_lessons(input) {
      const query = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
      const pageId = typeof input.pageId === "string" && input.pageId !== "" ? input.pageId : null;
      if (pageId !== null && !isUuid(pageId)) throw new Error("Id inválido.");
      const found = (await lessons.list(query)).filter((l) => pageId === null || l.pageId === pageId);
      const courses = await withChecks(found);
      if (query === "" && pageId === null) {
        return JSON.stringify({
          total: courses.length,
          cursos: fit(courses.map((c) => ({ pageId: c.pageId, curso: c.course, aulas: c.items.length, estudadas: c.items.filter((i) => i.studied).length, paraRever: c.items.filter((i) => i.quizPassed === false).length }))),
        });
      }
      const rank = new Map(found.map((l, i) => [`${l.pageId} ${l.ref}`, i]));
      const all = courses.flatMap((c) => c.items.filter((i) => input.all === true || i.studied));
      // Com busca, a relevância manda; sem busca, a ordem da página.
      if (query !== "") all.sort((a, b) => rank.get(`${a.pageId} ${a.ref}`)! - rank.get(`${b.pageId} ${b.ref}`)!);
      const snippets = await lessons.snippets(all.slice(0, SNIPPETS), query);
      return JSON.stringify({
        total: all.length,
        aulas: fit(all.map((l, i) => ({
          pageId: l.pageId,
          ref: l.ref,
          curso: l.course,
          aula: clip(l.title, 100),
          feita: l.checked,
          ...(snippets[i] ? { trecho: clip(snippets[i]!, 200) } : {}),
          ...(l.note ? { anotacao: clip(l.note, 120) } : {}),
          ...(l.quizPassed === null ? {} : { quiz: l.quizPassed ? "passou" : "não passou", resumoDoQuiz: clip(l.quizSummary ?? "", 120) }),
        }))),
      });
    },
    async list_questions(input) {
      const query = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
      const found = await lessons.questions(query);
      return JSON.stringify({
        assuntos: fit(byTopic(found), TOPICS_BUDGET),
        quizzes: fit(byQuiz(found, input.all !== true), QUESTIONS_BUDGET),
      });
    },
    async read_lesson(input) {
      if (!isUuid(input.pageId) || typeof input.ref !== "string") throw new Error("Informe pageId e ref de list_lessons.");
      const [lesson, page] = await Promise.all([lessons.get(input.pageId, input.ref), pages.get(input.pageId)]);
      if (!lesson || !page) throw new Error("Aula não encontrada.");
      const parts = Math.max(1, Math.ceil(lesson.content.length / PART));
      const part = typeof input.part === "number" && Number.isInteger(input.part) ? input.part : 1;
      if (part < 1 || part > parts) throw new Error(`A transcrição tem ${parts} parte(s).`);
      const item = lessonItems(page.body).find((i) => i.ref === lesson.ref);
      const attempts = part === 1 ? await lessons.attempts(page.id, lesson.ref, ATTEMPTS) : [];
      return JSON.stringify({
        curso: page.title,
        aula: lesson.title,
        feita: item?.checked ?? false,
        ...(item?.note ? { anotacao: clip(item.note, 600) } : {}),
        ...(attempts.length > 0
          ? { quizzes: attempts.map((a) => ({ data: a.takenAt.slice(0, 10), passou: a.passed, resumo: clip(a.summary, 300), conversa: a.turns.slice(0, 8).map((t) => `${t.role === "user" ? "Usuário" : "Quiz"}: ${clip(t.text, 200)}`) })) }
          : {}),
        parte: part,
        partes: parts,
        transcricao: lesson.content.slice((part - 1) * PART, part * PART),
      });
    },
  };
}
