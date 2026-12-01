-- Conteúdo das aulas de um curso (transcrição do vídeo), trazido pela extensão a partir da Alura.
-- Cada aula é um checkbox da página do curso, ligado pelo atributo `lesson` do item (o mesmo `ref` daqui).
-- Ao marcar a aula, a IA faz perguntas sobre esse conteúdo; o resultado do último quiz fica guardado.
create table lessons (
  page_id      uuid not null references pages(id) on delete cascade,
  ref          text not null check (char_length(ref) <= 100),
  title        text not null check (char_length(title) <= 500),
  kind         text not null check (char_length(kind) <= 40),
  content      text not null,
  updated_at   timestamptz not null default now(),
  quiz_passed  boolean,
  quiz_summary text,
  quiz_at      timestamptz,
  primary key (page_id, ref)
);
