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

-- Cada pergunta do quiz como registro próprio, com o assunto, para o Tutor achar o que o usuário errou.
create table lesson_questions (
  quiz_id  bigint not null references lesson_quizzes(id) on delete cascade,
  position int not null,
  topic    text not null check (char_length(topic) <= 80),
  question text not null check (char_length(question) <= 500),
  result   text not null check (result in ('certo', 'parcial', 'errado')),
  feedback text not null check (char_length(feedback) <= 500),
  primary key (quiz_id, position)
);

-- Busca textual em português das aulas (sem acento, com variações da palavra), com o título pesando mais.
alter table lessons add column search tsvector generated always as (
  setweight(to_tsvector('portuguese', asa_unaccent(title)), 'A') || setweight(to_tsvector('portuguese', asa_unaccent(content)), 'C')
) stored;
