import type { SqlClient } from "../sql.js";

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

  async saveQuiz(pageId: string, ref: string, passed: boolean, summary: string): Promise<void> {
    await this.sql.query(`update lessons set quiz_passed = $3, quiz_summary = $4, quiz_at = $5 where page_id = $1 and ref = $2`, [pageId, ref, passed, summary, this.nowIso()]);
  }
}
