/**
 * Curso da Alura pela API interna da página de aula (classpage), com a sessão do usuário:
 * lista de aulas com "feita" aula por aula e o texto de cada uma (a transcrição, nos vídeos).
 * Roda dentro de uma aba da Alura (mesma origem), injetado pelo popup.
 */

export interface AluraTask {
  id: number;
  title: string;
  kind: string;
  done: boolean;
  durationInMinutes?: string | number | null;
}

export interface AluraSection {
  number: number;
  sectionName: string;
  tasks: AluraTask[];
}

/** Aula com o conteúdo para o quiz. `ref` é o mesmo que vai no checkbox. */
export interface LessonContent {
  ref: string;
  title: string;
  kind: string;
  content: string;
}

export type CourseResult =
  | { ok: true; title: string; markdown: string; lessons: number; contents: LessonContent[]; progress: { title: string; done: boolean }[] }
  | { ok: false; reason: string };

/** Exercícios já são uma checagem da própria Alura: não ganham quiz. */
const NO_QUIZ = /CHOICE|EXERCISE|QUIZ|EXAM|CHALLENGE/i;
/** Texto curto demais não sustenta pergunta nenhuma. */
export const MIN_CONTENT = 300;
const CONCURRENCY = 4;

export const lessonRef = (taskId: number) => `alura:${taskId}`;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function duration(minutes: number): string {
  if (minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${m > 0 ? `${m}min` : ""}` : `${m}min`;
}

/** Endereço de curso (ou de uma aula dele) para o código do curso: `/course/<code>` ou `/classpage/<code>`. */
export function courseCode(url: string): string | null {
  try {
    const m = /^\/(?:course|classpage)\/([^/?#]+)/.exec(new URL(url).pathname);
    return m ? decodeURIComponent(m[1]!) : null;
  } catch {
    return null;
  }
}

/** Seções viram títulos e aulas viram checkboxes, já marcados se a Alura diz que foram feitas. */
export function courseMarkdown(sections: AluraSection[]): { markdown: string; lessons: number } {
  const parts: string[] = [];
  let lessons = 0;
  for (const s of sections) {
    const tasks = s.tasks.filter((t) => clean(t.title));
    if (tasks.length === 0) continue;
    const minutes = tasks.reduce((sum, t) => sum + (Number(t.durationInMinutes) || 0), 0);
    const done = tasks.filter((t) => t.done).length;
    const info = [`${tasks.length} ${tasks.length === 1 ? "aula" : "aulas"}`, duration(minutes), done > 0 && done < tasks.length ? `${done} de ${tasks.length} feitas na Alura` : ""].filter(Boolean).join(" · ");
    parts.push(`## ${clean(s.sectionName) || "Seção"}\n\n${info}\n\n${tasks.map((t) => `- [${t.done ? "x" : " "}] ${clean(t.title)}`).join("\n")}`);
    lessons += tasks.length;
  }
  return { markdown: parts.join("\n\n"), lessons };
}

/** Aulas que ganham quiz (as que têm conteúdo para ler), na ordem do curso. */
export function quizTasks(sections: AluraSection[]): AluraTask[] {
  return sections.flatMap((s) => s.tasks).filter((t) => clean(t.title) && !NO_QUIZ.test(t.kind));
}

type Get = (path: string) => Promise<{ status: number; redirectedAway: boolean; json: () => Promise<unknown> }>;

/** Baixa o curso pela API. Sem login, devolve "login"; endereço que não é de curso, "no_lessons". */
export async function fetchCourse(url: string, get: Get): Promise<CourseResult> {
  const code = courseCode(url);
  if (!code) return { ok: false, reason: "no_lessons" };
  const read = async (path: string) => {
    const res = await get(path);
    if (res.redirectedAway || res.status === 401 || res.status === 403) throw new CourseError("login");
    if (res.status === 404) throw new CourseError("no_lessons");
    if (res.status !== 200) throw new CourseError(`http_${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };
  try {
    const info = await read(`/classpage/api/v1/course/${encodeURIComponent(code)}`);
    const course = info.course as { id?: number; name?: string } | undefined;
    if (!course?.id) return { ok: false, reason: "no_lessons" };
    const progress = await read(`/classpage/api/v2/course/${course.id}/sections/progress`);
    const sections = Array.isArray(progress.sections) ? (progress.sections as AluraSection[]) : [];
    const { markdown, lessons } = courseMarkdown(sections);
    if (lessons === 0) return { ok: false, reason: /\[\s*em breve\s*\]/i.test(course.name ?? "") ? "coming_soon" : "no_lessons" };

    // O texto de cada aula, de poucas em poucas. Uma aula que falha fica sem quiz; o resto segue.
    const tasks = quizTasks(sections);
    const contents: LessonContent[] = [];
    let next = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const task = tasks[next++]!;
        try {
          const data = await read(`/classpage/api/v1/course/${course.id}/task/${task.id}`);
          const text = (data.content as { text?: unknown } | undefined)?.text;
          if (typeof text === "string" && text.trim().length >= MIN_CONTENT) contents.push({ ref: lessonRef(task.id), title: clean(task.title), kind: task.kind, content: text.replace(/\r\n/g, "\n").trim() });
        } catch (err) {
          if (err instanceof CourseError && err.reason === "login") throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
    const order = new Map(tasks.map((t, i) => [lessonRef(t.id), i]));
    contents.sort((a, b) => order.get(a.ref)! - order.get(b.ref)!);
    // Todas as aulas em ordem, com o "feita" da Alura: o Asa marca no curso já salvo as que faltavam.
    const progressList = sections.flatMap((s) => s.tasks).filter((t) => clean(t.title)).map((t) => ({ title: clean(t.title), done: t.done === true }));
    return { ok: true, title: clean(course.name ?? ""), markdown, lessons, contents, progress: progressList };
  } catch (err) {
    if (err instanceof CourseError) return { ok: false, reason: err.reason };
    return { ok: false, reason: "network" };
  }
}

class CourseError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
