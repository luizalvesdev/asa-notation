import { beforeEach, describe, expect, it } from "vitest";
import type { BedrockInvoke } from "../src/ai/bedrock.js";
import { markdownToDoc } from "../src/chat/markdown.js";
import { tagLessons } from "../src/lessons/doc.js";
import { createTestApp, type TestApp } from "./helpers.js";

/** Aulas de um curso: a extensão manda a transcrição, o checkbox fica ligado e marcar a aula passa por um quiz. */

let app: TestApp;
let cookies: Record<string, string>;
let sent: { system: string; messages: { role: string; content: unknown }[] }[];
let replies: unknown[];

const invoke: BedrockInvoke = async ({ body }) => {
  const parsed = JSON.parse(body) as { system: unknown; messages: { role: string; content: unknown }[] };
  sent.push({ system: JSON.stringify(parsed.system), messages: parsed.messages });
  return { status: 200, json: replies.shift() ?? { content: [{ type: "text", text: "?" }], stop_reason: "end_turn" } };
};

const text = (t: string) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn" });
const finish = (t: string, passed: boolean, summary: string, questions: unknown[] = []) => ({
  content: [{ type: "text", text: t }, { type: "tool_use", id: "t1", name: "finish_quiz", input: { passed, summary, questions } }],
  stop_reason: "tool_use",
});

beforeEach(async () => {
  sent = [];
  replies = [];
  app = await createTestApp({ ai: { provider: "bedrock", modelId: "modelo", region: "us-east-1" }, bedrockInvoke: invoke });
  cookies = await app.owner();
});

async function coursePage(markdown: string) {
  const res = await app.call("POST", "/pages", { cookies, body: { title: "Curso de Kafka", body: markdownToDoc(markdown) } });
  return (res.body as { page: { id: string } }).page.id;
}

const items = async (id: string) => {
  const page = (await app.call("GET", `/pages/${id}`, { cookies })).body as { page: { body: unknown } };
  const out: { title: string; attrs: Record<string, unknown> }[] = [];
  const walk = (n: unknown) => {
    const node = n as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
    if (node.type === "taskItem") out.push({ title: JSON.stringify(node.content).match(/"text":"([^"]*)"/)?.[1] ?? "", attrs: node.attrs ?? {} });
    node.content?.forEach(walk);
  };
  walk(page.page.body);
  return out;
};

describe("tagLessons", () => {
  it("liga pelo título na ordem e respeita títulos repetidos", () => {
    const doc = markdownToDoc("## A\n\n- [ ] Apresentação\n- [ ] Para saber mais\n\n## B\n\n- [x] Producer\n- [ ] Para saber mais");
    const { doc: out, changed } = tagLessons(doc, [
      { ref: "alura:1", title: "Apresentação" },
      { ref: "alura:2", title: "Para saber  mais" },
      { ref: "alura:3", title: "producer" },
      { ref: "alura:4", title: "Para saber mais" },
      { ref: "alura:9", title: "Não existe" },
    ]);
    expect(changed).toBe(4);
    expect(JSON.stringify(out).match(/"lesson":"alura:\d"/g)).toEqual(['"lesson":"alura:1"', '"lesson":"alura:2"', '"lesson":"alura:3"', '"lesson":"alura:4"']);
    // Rodar de novo não muda nada.
    expect(tagLessons(out, [{ ref: "alura:1", title: "Apresentação" }]).changed).toBe(0);
  });
});

describe("POST /lessons", () => {
  it("guarda o conteúdo e liga os checkboxes, sem mexer no marcado nem na anotação", async () => {
    const id = await coursePage("## Seção\n\n- [x] Apresentação\n- [ ] Producer");
    const res = await app.call("POST", "/lessons", {
      cookies,
      body: { pageId: id, lessons: [{ ref: "alura:1", title: "Apresentação", kind: "VIDEO", content: "Olá" }, { ref: "alura:2", title: "Producer", kind: "VIDEO", content: "O producer manda mensagens." }] },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ saved: 2, tagged: 2, checked: 0 });
    const list = await items(id);
    expect(list.map((i) => [i.title, i.attrs.checked, i.attrs.lesson])).toEqual([
      ["Apresentação", true, "alura:1"],
      ["Producer", false, "alura:2"],
    ]);
    // Mandar de novo só atualiza o conteúdo.
    const again = await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [{ ref: "alura:2", title: "Producer", kind: "VIDEO", content: "Novo" }] } });
    expect(again.body).toEqual({ saved: 1, tagged: 0, checked: 0 });
  });

  it("marca as aulas feitas na plataforma, na posição certa entre títulos repetidos, e nunca desmarca", async () => {
    const id = await coursePage("## A\n\n- [x] Apresentação\n- [ ] Para saber mais\n\n## B\n\n- [ ] Producer\n- [ ] Para saber mais\n- [ ] Consumer");
    const res = await app.call("POST", "/lessons", {
      cookies,
      body: {
        pageId: id,
        lessons: [],
        progress: [
          { title: "Apresentação", done: false },
          { title: "Para saber mais", done: false },
          { title: "Producer", done: true },
          { title: "Para saber mais", done: true },
          { title: "Consumer", done: false },
        ],
      },
    });
    expect(res.body).toEqual({ saved: 0, tagged: 0, checked: 2 });
    expect((await items(id)).map((i) => [i.title, i.attrs.checked])).toEqual([
      ["Apresentação", true],
      ["Para saber mais", false],
      ["Producer", true],
      ["Para saber mais", true],
      ["Consumer", false],
    ]);
    const bad = await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [], progress: [{ title: "A", done: "sim" }] } });
    expect(bad.status).toBe(400);
  });

  it("recusa lista inválida e página que não existe", async () => {
    const id = await coursePage("- [ ] A");
    expect((await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [{ ref: "", title: "A", content: "x" }] } })).status).toBe(400);
    expect((await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [{ ref: "a", title: "A", content: "  " }] } })).status).toBe(400);
    expect((await app.call("POST", "/lessons", { cookies, body: { pageId: "00000000-0000-4000-8000-000000000000", lessons: [] } })).status).toBe(404);
  });
});

describe("POST /lessons/quiz", () => {
  async function setup() {
    const id = await coursePage("- [ ] Producer");
    await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [{ ref: "alura:2", title: "Producer", kind: "VIDEO", content: "O producer escolhe a partição pela chave." }] } });
    return id;
  }

  it("primeira pergunta leva a transcrição; o fim grava o resultado", async () => {
    const id = await setup();
    replies.push(text("Como o producer escolhe a partição?"));
    const first = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [] } });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ reply: "Como o producer escolhe a partição?", done: null });
    expect(JSON.stringify(sent[0]!.messages[0]!.content)).toContain("escolhe a partição pela chave");

    replies.push(finish("✅ Isso: pela chave.", true, "Entendeu partição por chave."));
    const end = await app.call("POST", "/lessons/quiz", {
      cookies,
      body: { pageId: id, ref: "alura:2", messages: [{ role: "assistant", text: "Como o producer escolhe a partição?" }, { role: "user", text: "Pela chave" }] },
    });
    expect(end.body).toEqual({ reply: "✅ Isso: pela chave.", done: { passed: true, summary: "Entendeu partição por chave." } });
    expect(sent[1]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("pergunta de código: avisa a tela, tira a marca e guarda o recuo da resposta", async () => {
    const id = await setup();
    replies.push(text("[código]\nEscreva o producer."));
    const first = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [] } });
    expect(first.body).toEqual({ reply: "Escreva o producer.", done: null, code: true });

    replies.push(finish("✅ Certo.", true, "ok"));
    await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [{ role: "assistant", text: "Escreva o producer." }, { role: "user", text: "\n    producer.Send(msg);\n}\n\n" }] } });
    expect(sent[1]!.messages[2]!.content).toEqual(expect.anything());
    expect(JSON.stringify(sent[1]!.messages[2]!.content)).toContain('"    producer.Send(msg);\\n}"');
  });

  it("marca em pergunta de conceito não liga o modo código", async () => {
    const id = await setup();
    replies.push(text("[codigo]\nPor que o algoritmo precisa de uma condição de parada? O que aconteceria sem ela?"));
    const res = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [] } });
    expect(res.body).toEqual({ reply: "Por que o algoritmo precisa de uma condição de parada? O que aconteceria sem ela?", done: null });
  });

  it("não encerra antes de qualquer resposta", async () => {
    const id = await setup();
    replies.push(finish("Pergunta 1?", true, "x"));
    const res = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [] } });
    expect((res.body as { done: unknown }).done).toBeNull();
  });

  it("recusa conversa fora de ordem e aula sem conteúdo", async () => {
    const id = await setup();
    const bad = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:2", messages: [{ role: "user", text: "oi" }] } });
    expect(bad.status).toBe(400);
    const missing = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:99", messages: [] } });
    expect(missing.status).toBe(404);
  });
});

describe("Tutor e as aulas", () => {
  const tool = (name: string, input: unknown, id: string) => ({ content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" });
  const result = (i: number) => {
    const last = sent[i]!.messages.at(-1)!.content as { content: string }[];
    return JSON.parse(last[0]!.content) as Record<string, unknown>;
  };

  it("acha a aula estudada pelo assunto e lê a transcrição com o quiz anterior", async () => {
    const id = await coursePage("- [ ] Producer\n- [ ] Consumer");
    await app.call("POST", "/lessons", {
      cookies,
      body: { pageId: id, lessons: [{ ref: "alura:1", title: "Producer", kind: "VIDEO", content: "O producer escolhe a partição pela chave." }, { ref: "alura:2", title: "Consumer", kind: "VIDEO", content: "O consumer lê a partição." }] },
    });
    replies.push(finish("❌ É pela chave.", false, "Rever partição por chave."));
    await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "alura:1", messages: [{ role: "assistant", text: "Como escolhe a partição?" }, { role: "user", text: "Sorteio" }] } });

    sent = [];
    replies.push(tool("list_lessons", { query: "partição" }, "a"), tool("read_lesson", { pageId: id, ref: "alura:1" }, "b"), text("Pergunta"));
    const res = await app.call("POST", "/chat/send", { cookies, body: { agent: "tutor", text: "Me pergunta sobre partição" } });
    expect(res.status).toBe(200);
    // A aula não marcada e sem quiz fica de fora.
    expect(result(1)).toMatchObject({ total: 1, aulas: [{ ref: "alura:1", feita: false, quiz: "não passou" }] });
    expect(result(2)).toMatchObject({
      aula: "Producer",
      transcricao: "O producer escolhe a partição pela chave.",
      quizzes: [{ passou: false, conversa: ["Quiz: Como escolhe a partição?", "Usuário: Sorteio", "Quiz: ❌ É pela chave."] }],
    });
  });

  it("busca sem acento e com variação da palavra, na anotação também, da mais relevante para a menos", async () => {
    const note = { type: "taskItem", attrs: { checked: true, note: "rever idempotência" }, content: [{ type: "paragraph", content: [{ type: "text", text: "Consumer" }] }] };
    const id = await coursePage("- [x] Producer\n- [x] Filas");
    const page = (await app.call("GET", `/pages/${id}`, { cookies })).body as { page: { body: { content: unknown[] }; rev: number } };
    const body = { ...page.page.body, content: [...page.page.body.content, { type: "taskList", content: [note] }] };
    await app.call("PATCH", `/pages/${id}`, { cookies, body: { body, rev: page.page.rev } });
    await app.call("POST", "/lessons", {
      cookies,
      body: {
        pageId: id,
        lessons: [
          { ref: "a:1", title: "Producer", kind: "VIDEO", content: "O producer escolhe a partição; a fila é citada de passagem." },
          { ref: "a:2", title: "Filas", kind: "VIDEO", content: "Uma fila guarda mensagens." },
          { ref: "a:3", title: "Consumer", kind: "VIDEO", content: "O consumer lê mensagens." },
        ],
      },
    });
    const search = async (query: string) => {
      sent = [];
      replies.push(tool("list_lessons", { query }, "a"), text("ok"));
      await app.call("POST", "/chat/send", { cookies, body: { agent: "tutor", text: "oi" } });
      return result(1) as { total: number; aulas: { ref: string; trecho?: string }[] };
    };
    expect((await search("particao")).aulas.map((a) => a.ref)).toEqual(["a:1"]);
    expect((await search("fila de")).aulas.map((a) => a.ref)).toEqual(["a:2", "a:1"]);
    expect((await search("idempotencia")).aulas.map((a) => a.ref)).toEqual(["a:3"]);
    // Sem aula com todas as palavras, vale qualquer uma.
    expect((await search("partição zookeeper")).aulas.map((a) => a.ref)).toEqual(["a:1"]);
    expect((await search("particao")).aulas[0]!.trecho).toBeDefined();
    expect((await search("zookeeper")).total).toBe(0);
  });

  it("guarda cada pergunta com o assunto, mostra os mais fracos e repete o nome no próximo quiz", async () => {
    const id = await coursePage("- [ ] Producer");
    await app.call("POST", "/lessons", { cookies, body: { pageId: id, lessons: [{ ref: "a:1", title: "Producer", kind: "VIDEO", content: "O producer escolhe a partição pela chave." }] } });
    replies.push(
      finish("fim", false, "Rever.", [
        { topic: "Acks", question: "O que são acks?", result: "certo", feedback: "Ok." },
        { topic: "Partição por chave", question: "Como escolhe a partição?", result: "errado", feedback: "Pela chave." },
        { topic: "", question: "incompleta", result: "errado", feedback: "" },
      ]),
    );
    const messages = [{ role: "assistant", text: "Como escolhe a partição?" }, { role: "user", text: "Sorteio" }];
    const end = await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "a:1", messages } });
    expect(end.body).toEqual({ reply: "fim", done: { passed: false, summary: "Rever." } });

    sent = [];
    replies.push(tool("list_questions", {}, "a"), text("ok"));
    await app.call("POST", "/chat/send", { cookies, body: { agent: "tutor", text: "o que errei?" } });
    expect(result(1)).toMatchObject({
      assuntos: [{ assunto: "partição por chave", errado: 1 }, { assunto: "acks", certo: 1 }],
      quizzes: [{ aula: "Producer", placar: { perguntas: 2, certas: 1, parciais: 0, erradas: 1 }, perguntas: [{ assunto: "partição por chave", resultado: "errado", faltou: "Pela chave." }] }],
    });

    sent = [];
    replies.push(text("Pergunta?"));
    await app.call("POST", "/lessons/quiz", { cookies, body: { pageId: id, ref: "a:1", messages: [] } });
    expect(JSON.stringify(sent[0]!.messages[0]!.content)).toContain("partição por chave");
  });
});
