import type { SqlClient } from "../sql.js";
import type { QuizTurn } from "./quiz.js";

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

const MAX_TERMS = 8;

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

  /** Guarda o resultado na aula e a conversa inteira no histórico, numa só instrução. */
  async saveQuiz(pageId: string, ref: string, passed: boolean, summary: string, turns: QuizTurn[]): Promise<void> {
    await this.sql.query(
      `with l as (
         update lessons set quiz_passed = $3, quiz_summary = $4, quiz_at = $5 where page_id = $1 and ref = $2
         returning page_id, ref
       )
       insert into lesson_quizzes (page_id, ref, taken_at, passed, summary, turns)
       select page_id, ref, $5, $3, $4, $6::jsonb from l`,
      [pageId, ref, passed, summary, this.nowIso(), JSON.stringify(turns)],
    );
  }

  /** Aulas de páginas fora da lixeira. Com `query`, só as que têm todas as palavras no curso, no título ou na transcrição. */
  async list(query = ""): Promise<LessonRef[]> {
    const terms = (query.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_TERMS).map((t) => `%${t}%`);
    const rows = await this.sql.query(
      `select l.page_id, p.title as course, l.ref, l.title, l.quiz_passed, l.quiz_summary
         from lessons l join pages p on p.id = l.page_id and p.deleted_at is null
        where (select coalesce(bool_and(p.title ilike t or l.title ilike t or l.content ilike t), true) from unnest($1::text[]) as t)
        order by p.title, l.page_id`,
      [terms],
    );
    return rows.map((r) => ({
      pageId: r.page_id as string,
      course: r.course as string,
      ref: r.ref as string,
      title: r.title as string,
      quizPassed: (r.quiz_passed as boolean | null) ?? null,
      quizSummary: (r.quiz_summary as string | null) ?? null,
    }));
  }

  /** Últimas tentativas de quiz da aula, da mais nova para a mais antiga. */
  async attempts(pageId: string, ref: string, limit: number): Promise<QuizAttempt[]> {
    const rows = await this.sql.query(`select taken_at, passed, summary, turns from lesson_quizzes where page_id = $1 and ref = $2 order by id desc limit $3`, [pageId, ref, limit]);
    return rows.map((r) => ({ takenAt: new Date(r.taken_at as string | Date).toISOString(), passed: r.passed as boolean, summary: r.summary as string, turns: r.turns as QuizTurn[] }));
  }
}
