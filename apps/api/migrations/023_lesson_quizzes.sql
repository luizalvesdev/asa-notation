-- Histórico dos quizzes de aula: perguntas, respostas e avaliação de cada tentativa concluída.
-- O Tutor usa isso para retomar o que o usuário errou. Em `lessons` continua só o resultado do último.
create table lesson_quizzes (
  id       bigint generated always as identity primary key,
  page_id  uuid not null,
  ref      text not null,
  taken_at timestamptz not null default now(),
  passed   boolean not null,
  summary  text not null,
  turns    jsonb not null,
  foreign key (page_id, ref) references lessons(page_id, ref) on delete cascade
);
create index lesson_quizzes_lesson_idx on lesson_quizzes (page_id, ref, id);
