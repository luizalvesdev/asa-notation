import { useEffect, useRef, useState } from "react";
import type { Editor as TiptapEditor } from "@tiptap/react";
import { ApiError, lessonsApi, type QuizTurn } from "./api";
import { Presence } from "./Presence";

/**
 * Quiz da aula: ao marcar o checkbox de uma aula com texto guardado (transcrição), a IA faz 2 ou 3 perguntas.
 * Passou, a aula é marcada. Não passou, fica aberta, com o resumo do que rever. Dá para marcar sem o quiz.
 */

export interface QuizTarget {
  ref: string;
  title: string;
}

/** Marca (ou desmarca) o item ligado à aula. Procura pelo `ref` porque o documento pode ter mudado. */
export function setLessonChecked(editor: TiptapEditor, ref: string, checked: boolean): boolean {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at >= 0) return false;
    if (node.type.name === "taskItem" && node.attrs.lesson === ref) at = pos;
    return true;
  });
  if (at < 0) return false;
  const node = editor.state.doc.nodeAt(at)!;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, checked }));
  return true;
}

const codeFont = { fontFamily: "var(--mono)", fontSize: "calc(12.5px * var(--fs, 1))" } as const;

function Code({ text }: { text: string }) {
  return <pre style={{ ...codeFont, margin: "6px 0", padding: "8px 10px", borderRadius: 8, background: "var(--surface)", border: "1px solid var(--border)", overflowX: "auto", whiteSpace: "pre", lineHeight: 1.55 }}>{text}</pre>;
}

/** O pouco de Markdown que aparece aqui: blocos de código cercados, `código` na linha e **negrito**. */
function rich(text: string) {
  return text.split(/```[\w#+-]*\n?([\s\S]*?)```/g).map((chunk, i) =>
    i % 2 === 1 ? (
      <Code key={i} text={chunk.replace(/\n$/, "")} />
    ) : (
      chunk.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, j) => {
        if (/^\*\*[^*\n]+\*\*$/.test(part)) return <strong key={`${i}-${j}`}>{part.slice(2, -2)}</strong>;
        if (/^`[^`\n]+`$/.test(part)) return <code key={`${i}-${j}`} style={codeFont}>{part.slice(1, -1)}</code>;
        return part;
      })
    ),
  );
}

const INDENT = "    ";

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const code = (err.body as { error?: string } | null)?.error;
    if (code === "ai_not_configured") return "A IA não está configurada. Ponha a chave em Configurações › IA, ou marque sem o quiz.";
    if (code === "ai_busy") return "A IA está ocupada. Tente de novo em instantes.";
  }
  return "Não deu para falar com a IA. Tente de novo.";
}

export function LessonQuiz({ editor, pageId, target, onClose }: { editor: TiptapEditor; pageId: string; target: QuizTarget | null; onClose: () => void }) {
  const [turns, setTurns] = useState<QuizTurn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ passed: boolean; summary: string } | null>(null);
  // Resposta em código: letra monoespaçada, Enter quebra a linha e Tab recua. A pergunta liga sozinha; o botão troca.
  const [code, setCode] = useState(false);
  // Respostas dadas em código, pela posição na conversa, para continuarem com a mesma letra.
  const [coded, setCoded] = useState<ReadonlySet<number>>(new Set());
  const area = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Resposta que chega depois de fechar (ou de abrir outra aula) não vale.
  const session = useRef(0);

  const step = async (history: QuizTurn[]) => {
    if (!target) return;
    const mine = session.current;
    setBusy(true);
    setError(null);
    try {
      const res = await lessonsApi.quiz(pageId, target.ref, history);
      if (mine !== session.current) return;
      setTurns([...history, { role: "assistant", text: res.reply }]);
      setCode(res.code === true);
      if (res.done) {
        setDone(res.done);
        if (res.done.passed) setLessonChecked(editor, target.ref, true);
      }
    } catch (err) {
      if (mine !== session.current) return;
      // A aula perdeu o texto no servidor: sem quiz possível, marca como antes.
      if (err instanceof ApiError && err.status === 404) {
        setLessonChecked(editor, target.ref, true);
        onClose();
        return;
      }
      setError(errorText(err));
    } finally {
      if (mine === session.current) setBusy(false);
    }
  };

  useEffect(() => {
    session.current++;
    setTurns([]);
    setInput("");
    setDone(null);
    setError(null);
    setBusy(false);
    setCode(false);
    setCoded(new Set());
    if (target) void step([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.ref]);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
    if (!busy && !done) area.current?.focus();
  }, [turns, busy, done]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [target, onClose]);

  const answer = () => {
    const text = input.replace(/^(\s*\n)+/, "").trimEnd();
    if (!text || busy || done) return;
    if (code) setCoded((prev) => new Set(prev).add(turns.length));
    setInput("");
    void step([...turns, { role: "user", text }]);
  };

  const markAnyway = () => {
    if (target) setLessonChecked(editor, target.ref, true);
    onClose();
  };

  const retry = () => {
    session.current++;
    setTurns([]);
    setDone(null);
    setCode(false);
    setCoded(new Set());
    void step([]);
  };

  const onAnswerKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (code ? e.ctrlKey || e.metaKey : !e.shiftKey)) {
      e.preventDefault();
      answer();
      return;
    }
    if (!code) return;
    const field = e.currentTarget;
    const { selectionStart: from, selectionEnd: to, value } = field;
    // Enter repete o recuo da linha; Tab recua (Shift+Tab continua saindo do campo).
    const insert =
      e.key === "Tab" && !e.shiftKey ? INDENT : e.key === "Enter" ? `\n${/^[ \t]*/.exec(value.slice(value.lastIndexOf("\n", from - 1) + 1, from))![0]}` : null;
    if (insert === null) return;
    e.preventDefault();
    field.setRangeText(insert, from, to, "end");
    setInput(field.value);
  };

  const small = { fontSize: "calc(13px * var(--fs, 1))", color: "var(--text-2)" } as const;

  return (
    <Presence show={target !== null}>
      {target && (
        // Clique fora não joga fora uma resposta começada.
        <div className="checkin-scrim" onMouseDown={(e) => e.target === e.currentTarget && !input.trim() && onClose()}>
          <div className="checkin-box" role="dialog" aria-modal="true" aria-labelledby="quiz-title" style={{ maxWidth: code || coded.size > 0 ? 720 : 560, width: "100%", padding: "20px 22px 18px", display: "flex", flexDirection: "column", gap: 12, maxHeight: "min(680px, calc(100vh - 48px))" }}>
            <div>
              <h2 id="quiz-title" style={{ fontSize: "calc(18px * var(--fs, 1))", margin: 0 }}>Antes de marcar como feita</h2>
              <span style={{ ...small, overflowWrap: "anywhere" }}>{target.title} · umas perguntas rápidas sobre a aula</span>
            </div>
            <div ref={list} aria-live="polite" style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, minHeight: 120 }}>
              {turns.map((t, i) => (
                <div
                  key={i}
                  style={{
                    alignSelf: t.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "88%",
                    minWidth: 0,
                    flexShrink: 0,
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    lineHeight: 1.5,
                    padding: "8px 12px",
                    borderRadius: 12,
                    background: t.role === "user" ? "var(--accent-soft)" : "var(--bg-2)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {t.role === "assistant" ? rich(t.text) : coded.has(i) ? <Code text={t.text} /> : t.text}
                </div>
              ))}
              {busy && <span style={small}>{turns.length === 0 ? "Lendo a aula…" : "Avaliando…"}</span>}
              {error && <span style={{ ...small, color: "var(--danger)" }}>{error}</span>}
              {done && (
                <div style={{ padding: "10px 12px", borderRadius: 12, border: `1px solid ${done.passed ? "var(--success)" : "var(--border)"}` }}>
                  <strong>{done.passed ? "Aula marcada como feita." : "Ainda não. A aula fica aberta."}</strong>
                  {done.summary && <div style={{ ...small, marginTop: 4 }}>{done.summary}</div>}
                </div>
              )}
            </div>
            {!done && (
              <button className="btn btn-fan btn-sm" type="button" aria-pressed={code} onClick={() => { setCode(!code); area.current?.focus(); }} style={{ alignSelf: "flex-start", flexShrink: 0, marginBottom: -6, fontFamily: "var(--mono)" }} title={code ? "Voltar a responder em texto" : "Responder com código"}>
                {code ? "texto" : "</> código"}
              </button>
            )}
            {!done && (
              <textarea
                ref={area}
                className="add-task-input"
                rows={code ? 9 : 3}
                maxLength={4000}
                value={input}
                disabled={busy || turns.length === 0}
                placeholder={code ? "Escreva seu código… (vale dizer “não sei”)" : "Sua resposta… (vale dizer “não sei”)"}
                spellCheck={!code}
                autoCapitalize={code ? "off" : "sentences"}
                autoCorrect={code ? "off" : "on"}
                wrap={code ? "off" : "soft"}
                aria-label="Sua resposta"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onAnswerKey}
                style={{ resize: "vertical", height: "auto", flexShrink: 0, padding: "10px 12px", lineHeight: 1.5, ...(code ? { ...codeFont, tabSize: 4 } : {}) }}
              />
            )}
            <div className="row" style={{ gap: 8 }}>
              {!(done?.passed ?? false) && (
                <button className="btn btn-fan btn-sm" type="button" onClick={markAnyway}>
                  Marcar sem o quiz
                </button>
              )}
              <span className="grow1" />
              {done && !done.passed && (
                <button className="btn btn-fan" type="button" onClick={retry}>
                  Tentar de novo
                </button>
              )}
              <button className="btn btn-fan" type="button" onClick={onClose}>
                {done ? "Fechar" : "Cancelar"} <span className="kbd">esc</span>
              </button>
              {!done && (
                <button className="btn btn-pri" type="button" onClick={answer} disabled={busy || !input.trim()}>
                  Responder <span className="kbd">{code ? "ctrl ↵" : "↵"}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </Presence>
  );
}
