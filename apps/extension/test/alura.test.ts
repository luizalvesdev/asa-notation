import { describe, expect, it } from "vitest";
import { courseCode, courseMarkdown, fetchCourse, type AluraSection } from "../src/alura.js";

const long = (s: string) => `${s} ${"conteúdo da aula ".repeat(30)}`;

const sections: AluraSection[] = [
  {
    number: 1,
    sectionName: "Mundo da Computação",
    tasks: [
      { id: 1, title: "Apresentação", kind: "VIDEO", done: true, durationInMinutes: "04" },
      { id: 2, title: "Para saber mais", kind: "TEXT_CONTENT", done: true, durationInMinutes: "05" },
      { id: 3, title: "Faça como eu fiz", kind: "SINGLE_CHOICE", done: false, durationInMinutes: "60" },
    ],
  },
  { number: 2, sectionName: "Vazia", tasks: [] },
];

describe("curso da Alura pela API", () => {
  it("acha o código do curso no endereço do curso ou da aula", () => {
    expect(courseCode("https://cursos.alura.com.br/course/kafka-intro")).toBe("kafka-intro");
    expect(courseCode("https://cursos.alura.com.br/classpage/kafka-intro/task/12")).toBe("kafka-intro");
    expect(courseCode("https://cursos.alura.com.br/dashboard")).toBeNull();
  });

  it("monta seções com aulas marcadas uma a uma", () => {
    const { markdown, lessons } = courseMarkdown(sections);
    expect(lessons).toBe(3);
    expect(markdown).toBe("## Mundo da Computação\n\n3 aulas · 1h9min · 2 de 3 feitas na Alura\n\n- [x] Apresentação\n- [x] Para saber mais\n- [ ] Faça como eu fiz");
  });

  it("baixa o texto das aulas de vídeo e leitura, sem exercícios nem texto curto", async () => {
    const asked: string[] = [];
    const data: Record<string, unknown> = {
      "/classpage/api/v1/course/kafka": { course: { id: 7, name: "Kafka" } },
      "/classpage/api/v2/course/7/sections/progress": { sections },
      "/classpage/api/v1/course/7/task/1": { content: { text: long("Olá") } },
      "/classpage/api/v1/course/7/task/2": { content: { text: "curto" } },
    };
    const got = await fetchCourse("https://cursos.alura.com.br/course/kafka", async (path) => {
      asked.push(path);
      return { status: 200, redirectedAway: false, json: async () => data[path] ?? {} };
    });
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.title).toBe("Kafka");
    expect(got.contents.map((c) => [c.ref, c.title, c.kind])).toEqual([["alura:1", "Apresentação", "VIDEO"]]);
    expect(asked).not.toContain("/classpage/api/v1/course/7/task/3");
    expect(got.progress).toEqual([
      { title: "Apresentação", done: true },
      { title: "Para saber mais", done: true },
      { title: "Faça como eu fiz", done: false },
    ]);
  });

  it("sessão caída vira login", async () => {
    const got = await fetchCourse("https://cursos.alura.com.br/course/kafka", async () => ({ status: 200, redirectedAway: true, json: async () => ({}) }));
    expect(got).toEqual({ ok: false, reason: "login" });
  });
});
