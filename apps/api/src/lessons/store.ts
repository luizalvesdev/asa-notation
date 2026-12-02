import type { SqlClient } from "../sql.js";
import { searchQuery } from "../pages/store.js";
import type { QuizQuestion, QuizTurn } from "./quiz.js";

/** Conteúdo de uma aula (transcrição), guardado fora do corpo da página do curso. */
export interface LessonInput {
  ref: string;
  title: string;
  kind: string;
  content: string;
}

export interface Lesson extends LessonInput {
  quizPassed: boolean | null;
  quizSummary: string | null;
}

/** Uma aula com texto guardado, sem a transcrição. */
export interface LessonRef {
  pageId: string;
  course: string;
  ref: string;
  title: string;
  quizPassed: boolean | null;
  quizSummary: string | null;
}

export interface QuizAttempt {
  takenAt: string;
  passed: boolean;
  summary: string;
  turns: QuizTurn[];
}

/** Uma pergunta de quiz já respondida, com a aula de onde veio. */
export interface AskedQuestion extends QuizQuestion {
  quizId: string;
  pageId: string;
  course: string;
  ref: string;
  lesson: string;
  takenAt: string;
}

const MAX_QUESTIONS = 500;
const MAX_TOPICS = 40;
const MARKS = "\u0001\u0002";

/** Anotação de cada aula, tirada do checkbox na página do curso. */
const NOTES = `notes as (
  select p.id as page_id, n->'attrs'->>'lesson' as ref, string_agg(coalesce(n->'attrs'->>'note', ''), ' ') as note
    from pages p, jsonb_path_query(p.body, 'strict $.** ? (@.type == "taskItem")') as n
   where p.deleted_at is null and p.id in (select page_id from lessons)
   group by 1, 2
)`;

/** Assunto, pergunta e correção de todos os quizzes de cada aula. */
const ASKED = `asked as (
  select z.page_id, z.ref, string_agg(q.topic || ' ' || q.question || ' ' || q.feedback, ' ') as words
    from lesson_quizzes z join lesson_questions q on q.quiz_id = z.id
   group by 1, 2
)`;

const vector = (expr: string, weight: "A" | "B" | "C") => `setweight(to_tsvector('portuguese', asa_unaccent(${expr})), '${weight}')`;

/** Primeiro exige todas as palavras; sem nada, aceita qualquer uma. `null` quando não sobra palavra. */
function queries(raw: string): string[] {
  const all = searchQuery(raw);
  if (all === null) return [];
  return all.includes(" & ") ? [all, all.replaceAll(" & ", " | ")] : [all];
}

export class PgLessonStore {
  constructor(
    private readonly sql: SqlClient,
    private readonly now: () => number,
  ) {}

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  /** Grava ou atualiza o conteúdo das aulas. O resultado de quiz que já existia fica. */
  async upsert(pageId: string, items: LessonInput[]): Promise<void> {
    if (items.length === 0) return;
    await this.sql.query(
      `insert into lessons (page_id, ref, title, kind, content, updated_at)
       select $1, l.ref, l.title, l.kind, l.content, $6
         from unnest($2::text[], $3::text[], $4::text[], $5::text[]) as l(ref, title, kind, content)
       on conflict (page_id, ref) do update set title = excluded.title, kind = excluded.kind, content = excluded.content, updated_at = excluded.updated_at`,
      [pageId, items.map((i) => i.ref), items.map((i) => i.title), items.map((i) => i.kind), items.map((i) => i.content), this.nowIso()],
    );
  }

  async get(pageId: string, ref: string): Promise<Lesson | null> {
    const rows = await this.sql.query(`select ref, title, kind, content, quiz_passed, quiz_summary from lessons where page_id = $1 and ref = $2`, [pageId, ref]);
    const r = rows[0];
    if (!r) return null;
    return {
      ref: r.ref as string,
      title: r.title as string,
      kind: r.kind as string,
      content: r.content as string,
      quizPassed: (r.quiz_passed as boolean | null) ?? null,
      quizSummary: (r.quiz_summary as string | null) ?? null,
    };
  }

  /** Guarda o resultado na aula, a conversa no histórico e cada pergunta, numa só instrução. */
  async saveQuiz(pageId: string, ref: string, quiz: { passed: boolean; summary: string; turns: QuizTurn[]; questions: QuizQuestion[] }): Promise<void> {
    await this.sql.query(
      `with l as (
         update lessons set quiz_passed = $3, quiz_summary = $4, quiz_at = $5 where page_id = $1 and ref = $2
         returning page_id, ref
       ), z as (
         insert into lesson_quizzes (page_id, ref, taken_at, passed, summary, turns)
         select page_id, ref, $5, $3, $4, $6::jsonb from l
         returning id
       )
       insert into lesson_questions (quiz_id, position, topic, question, result, feedback)
       select z.id, q.position, q.value->>'topic', q.value->>'question', q.value->>'result', q.value->>'feedback'
         from z, jsonb_array_elements($7::jsonb) with ordinality as q(value, position)`,
      [pageId, ref, quiz.passed, quiz.summary, this.nowIso(), JSON.stringify(quiz.turns), JSON.stringify(quiz.questions)],
    );
  }

  /**
   * Aulas de páginas fora da lixeira. Com `query`, busca textual no curso, título, transcrição, anotação e
   * perguntas de quiz, da mais relevante para a menos.
   */
  async list(query = ""): Promise<LessonRef[]> {
    const columns = "l.page_id, p.title as course, l.ref, l.title, l.quiz_passed, l.quiz_summary";
    const from = "from lessons l join pages p on p.id = l.page_id and p.deleted_at is null";
    const toRef = (r: Record<string, unknown>): LessonRef => ({
      pageId: r.page_id as string,
      course: r.course as string,
      ref: r.ref as string,
      title: r.title as string,
      quizPassed: (r.quiz_passed as boolean | null) ?? null,
      quizSummary: (r.quiz_summary as string | null) ?? null,
    });
    if (query.trim() === "") return (await this.sql.query(`select ${columns} ${from} order by p.title, l.page_id`, [])).map(toRef);
    for (const q of queries(query)) {
      const rows = await this.sql.query(
        `with ${NOTES}, ${ASKED}
         select * from (
           select ${columns},
                  l.search || ${vector("p.title", "B")} || ${vector("coalesce(n.note, '')", "B")} || ${vector("coalesce(a.words, '')", "B")} as doc
             ${from}
             left join notes n on n.page_id = l.page_id and n.ref = l.ref
             left join asked a on a.page_id = l.page_id and a.ref = l.ref
         ) as found, to_tsquery('portuguese', asa_unaccent($1)) as q
         where doc @@ q
         order by ts_rank(doc, q) desc, course, ref`,
        [q],
      );
      if (rows.length > 0) return rows.map(toRef);
    }
    return [];
  }

  /** O trecho da transcrição que casou com a busca (sem acentos, como a busca), na ordem das aulas pedidas; "" quando casou fora dela. */
  async snippets(of: { pageId: string; ref: string }[], query: string): Promise<string[]> {
    const q = queries(query).at(-1);
    if (q === undefined || of.length === 0) return of.map(() => "");
    const rows = await this.sql.query(
      `select case when to_tsvector('portuguese', asa_unaccent(l.content)) @@ to_tsquery('portuguese', asa_unaccent($3))
                   then ts_headline('portuguese', asa_unaccent(l.content), to_tsquery('portuguese', asa_unaccent($3)), $4) else '' end as snippet
         from unnest($1::uuid[], $2::text[]) with ordinality as w(page_id, ref, position)
         left join lessons l on l.page_id = w.page_id and l.ref = w.ref
        order by w.position`,
      [of.map((l) => l.pageId), of.map((l) => l.ref), q, `StartSel=${MARKS[0]}, StopSel=${MARKS[1]}, MaxWords=25, MinWords=10, MaxFragments=1`],
    );
    return rows.map((r) => ((r.snippet as string | null) ?? "").replace(/[\u0001\u0002]/g, "").replace(/\s+/g, " ").trim());
  }

  /** Perguntas de quiz já respondidas, das mais novas para as mais antigas. */
  async questions(query = ""): Promise<AskedQuestion[]> {
    const select = `select z.id as quiz_id, q.topic, q.question, q.result, q.feedback, z.page_id, z.ref, z.taken_at, p.title as course, l.title as lesson
        from lesson_questions q
        join lesson_quizzes z on z.id = q.quiz_id
        join lessons l on l.page_id = z.page_id and l.ref = z.ref
        join pages p on p.id = z.page_id and p.deleted_at is null`;
    const order = `order by z.id desc, q.position limit ${MAX_QUESTIONS}`;
    const toQuestion = (r: Record<string, unknown>): AskedQuestion => ({
      quizId: String(r.quiz_id),
      topic: r.topic as string,
      question: r.question as string,
      result: r.result as QuizQuestion["result"],
      feedback: r.feedback as string,
      pageId: r.page_id as string,
      course: r.course as string,
      ref: r.ref as string,
      lesson: r.lesson as string,
      takenAt: new Date(r.taken_at as string | Date).toISOString(),
    });
    if (query.trim() === "") return (await this.sql.query(`${select} ${order}`, [])).map(toQuestion);
    for (const q of queries(query)) {
      const rows = await this.sql.query(
        `${select}
          where to_tsvector('portuguese', asa_unaccent(q.topic || ' ' || q.question || ' ' || q.feedback || ' ' || l.title || ' ' || p.title)) @@ to_tsquery('portuguese', asa_unaccent($1))
          ${order}`,
        [q],
      );
      if (rows.length > 0) return rows.map(toQuestion);
    }
    return [];
  }

  /** Assuntos já cobrados no curso, para o quiz repetir o mesmo nome em vez de inventar outro. */
  async topics(pageId: string): Promise<string[]> {
    const rows = await this.sql.query(
      `select q.topic from lesson_questions q join lesson_quizzes z on z.id = q.quiz_id
        where z.page_id = $1 group by q.topic order by max(z.id) desc limit ${MAX_TOPICS}`,
      [pageId],
    );
    return rows.map((r) => r.topic as string);
  }

  /** Últimas tentativas de quiz da aula, da mais nova para a mais antiga. */
  async attempts(pageId: string, ref: string, limit: number): Promise<QuizAttempt[]> {
    const rows = await this.sql.query(`select taken_at, passed, summary, turns from lesson_quizzes where page_id = $1 and ref = $2 order by id desc limit $3`, [pageId, ref, limit]);
    return rows.map((r) => ({ takenAt: new Date(r.taken_at as string | Date).toISOString(), passed: r.passed as boolean, summary: r.summary as string, turns: r.turns as QuizTurn[] }));
  }
}
