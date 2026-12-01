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

/** Texto da IA com **negrito** (o único Markdown que ela costuma usar aqui). */
function withBold(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) => (/^\*\*[^*\n]+\*\*$/.test(part) ? <strong key={i}>{part.slice(2, -2)}</strong> : part));
}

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
    const text = input.trim();
    if (!text || busy || done) return;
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
    void step([]);
  };

  const small = { fontSize: "calc(13px * var(--fs, 1))", color: "var(--text-2)" } as const;

  return (
    <Presence show={target !== null}>
      {target && (
        <div className="checkin-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <div className="checkin-box" role="dialog" aria-modal="true" aria-labelledby="quiz-title" style={{ maxWidth: 560, width: "100%", padding: "20px 22px 18px", display: "flex", flexDirection: "column", gap: 12, maxHeight: "min(680px, calc(100vh - 48px))" }}>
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
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    lineHeight: 1.5,
                    padding: "8px 12px",
                    borderRadius: 12,
                    background: t.role === "user" ? "var(--accent-soft)" : "var(--bg-2)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {t.role === "assistant" ? withBold(t.text) : t.text}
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
              <textarea
                ref={area}
                className="add-task-input"
                rows={3}
                maxLength={2000}
                value={input}
                disabled={busy || turns.length === 0}
                placeholder="Sua resposta… (vale dizer “não sei”)"
                aria-label="Sua resposta"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    answer();
                  }
                }}
                style={{ resize: "vertical", height: "auto", padding: "10px 12px", lineHeight: 1.5 }}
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
                  Responder <span className="kbd">↵</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </Presence>
  );
}
