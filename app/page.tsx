"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";

interface Citation {
  fileName: string;
  fileUrl: string;
  chunkIndex: number;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  accessDenied?: boolean;
}

const SUGGESTED_QUESTIONS = [
  "¿Cuáles son las tarifas de servicios legales?",
  "¿Qué establece la política de conflicto de intereses?",
  "¿Procedimientos para iniciar un litigio?",
  "¿Obligaciones de la LFPDPPP?",
];

function FileIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function TypingIndicator() {
  return (
    <div className="flex items-center gap-1.5 px-4 py-3">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-1.5 h-1.5 rounded-full animate-bounce"
          style={{ background: "#93B4F8", animationDelay: `${i * 0.15}s`, animationDuration: "0.9s" }}
        />
      ))}
    </div>
  );
}

function CitationCard({ citation }: { citation: Citation }) {
  const name = citation.fileName.replace(/^\d+_/, "").replace(/_/g, " ").replace(".docx", "");
  return (
    <a
      href={citation.fileUrl}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.3rem",
        padding: "0.22rem 0.6rem",
        border: "1px solid #D6E4FD",
        background: "#F0F6FF",
        borderRadius: "6px",
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: "0.65rem",
        color: "#4A7CF3",
        textDecoration: "none",
        transition: "all 0.15s",
      }}
    >
      <FileIcon />
      <span style={{ textTransform: "capitalize" }}>{name}</span>
    </a>
  );
}

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [userRole, setUserRole] = useState<"pasante" | "socio">("pasante");
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  async function sendMessage(content: string) {
    if (!content.trim() || loading) return;

    const userMessage: Message = { role: "user", content: content.trim() };
    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);
    setInput("");
    setLoading(true);

    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.NEXT_PUBLIC_API_KEY ?? ""}`,
          "x-user-role": userRole,
        },
        body: JSON.stringify({ messages: updatedMessages }),
      });

      if (!res.ok) {
        const data = await res.json();
        if (data.accessDenied) {
          setMessages([...updatedMessages, {
            role: "assistant",
            content: data.error,
            accessDenied: true,
          }]);
        } else {
          throw new Error(data.error ?? "Error del servidor");
        }
        return;
      }

      // Insertar mensaje vacío para que la burbuja aparezca de inmediato
      setMessages(prev => [...prev, { role: "assistant", content: "" }]);

      if (!res.body) throw new Error("La respuesta no contiene cuerpo.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const snapshot = buffer;

        const delimIdx = snapshot.indexOf("\n__CITATIONS__\n");
        if (delimIdx !== -1) {
          const payloadRaw = snapshot.slice(delimIdx + "\n__CITATIONS__\n".length);
          let payload: { answer: string; citations: Citation[] } | null = null;
          try { payload = JSON.parse(payloadRaw); } catch { /* payload not yet complete */ }
          if (payload) {
            setMessages(prev => {
              const next = [...prev];
              next[next.length - 1] = {
                role: "assistant",
                content: payload!.answer,
                citations: payload!.citations,
              };
              return next;
            });
            break;
          }
        }

        // Actualizar el placeholder con el texto acumulado en cada chunk
        setMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = { role: "assistant", content: snapshot };
          return next;
        });
      }
    } catch {
      setMessages([...updatedMessages, {
        role: "assistant",
        content: "Ocurrió un error al procesar tu consulta. Por favor intenta de nuevo.",
      }]);
    } finally {
      setLoading(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  }

  function handleTextareaChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 160) + "px";
  }

  const isEmpty = messages.length === 0;

  return (
    <>
      <style>{`
  @import url('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,700&family=DM+Sans:wght@300;400;500&family=JetBrains+Mono:wght@400&display=swap');

  *, *::before, *::after { box-sizing: border-box; }

  html, body {
    height: 100%;
    margin: 0;
    background: #F5F6F8;
    color: #1A1A1A;
    font-family: 'DM Sans', sans-serif;
  }

  .font-hero { font-family: 'Bricolage Grotesque', sans-serif; }

  .message-enter {
    animation: fadeUp 0.28s cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }
  @keyframes fadeUp {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }

  .chip-btn {
    font-family: 'DM Sans', sans-serif;
    font-size: 0.78rem;
    color: #555;
    border: 1px solid #E2E4E8;
    border-radius: 20px;
    padding: 0.45rem 1rem;
    background: white;
    cursor: pointer;
    transition: all 0.16s;
    line-height: 1.4;
    box-shadow: 0 1px 3px rgba(0,0,0,0.05);
  }
  .chip-btn:hover {
    background: #EEF4FF;
    border-color: #93B4F8;
    color: #3A6FE8;
    box-shadow: 0 3px 10px rgba(74,124,243,0.12);
  }

  .send-btn:hover:not(:disabled) {
    background: #3A6FE8 !important;
    box-shadow: 0 4px 14px rgba(74,124,243,0.4) !important;
  }
  .send-btn:disabled { opacity: 0.28; cursor: not-allowed; }

  textarea:focus { outline: none; }
  textarea::placeholder { color: #BCBFC6; }

  .input-shell { transition: box-shadow 0.2s, border-color 0.2s; }
  .input-shell:focus-within {
    border-color: #93B4F8 !important;
    box-shadow: 0 0 0 4px rgba(74,124,243,0.1) !important;
  }

  .prose-legal h3 {
    font-family: 'DM Sans', sans-serif;
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #4A7CF3;
    margin: 1.1em 0 0.4em;
  }
  .prose-legal strong { color: #1A1A1A; font-weight: 600; }
  .prose-legal ul { padding-left: 1.2em; margin: 0.4em 0; }
  .prose-legal li { margin: 0.25em 0; color: #555; }
  .prose-legal p { margin: 0.4em 0; color: #555; line-height: 1.75; }

  .scroll-area::-webkit-scrollbar { width: 4px; }
  .scroll-area::-webkit-scrollbar-track { background: transparent; }
  .scroll-area::-webkit-scrollbar-thumb { background: #DCE0E8; border-radius: 4px; }
`}</style>

      <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>

        {/* ── Header ── */}
        <header style={{
          flexShrink: 0,
          padding: "0.875rem 1.75rem",
          borderBottom: "1px solid #E8EAED",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          background: "rgba(255,255,255,0.92)",
          backdropFilter: "blur(16px)",
          position: "sticky",
          top: 0,
          zIndex: 10,
        }}>
          <span style={{
            fontFamily: "'Bricolage Grotesque', sans-serif",
            fontSize: "0.95rem",
            fontWeight: 700,
            letterSpacing: "0.2em",
            textTransform: "uppercase",
            color: "#1A1A1A",
          }}>
            CIP<span style={{ color: "#4A7CF3" }}>S</span>O
          </span>

          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span style={{
                width: "6px", height: "6px", borderRadius: "50%",
                background: "#34D399", boxShadow: "0 0 6px #34D399",
                display: "inline-block",
              }} />
              <span style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "0.6rem",
                color: "#AAAAAA",
                letterSpacing: "0.04em",
              }}>
                sharepoint · azure · gpt-4o
              </span>
            </div>

            <select
              value={userRole}
              onChange={(e) => setUserRole(e.target.value as "pasante" | "socio")}
              style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "0.6rem",
                color: userRole === "socio" ? "#4A7CF3" : "#888",
                background: "transparent",
                border: "1px solid #E2E4E8",
                borderRadius: "6px",
                padding: "0.2rem 0.4rem",
                cursor: "pointer",
                letterSpacing: "0.04em",
              }}
            >
              <option value="pasante">pasante</option>
              <option value="socio">socio</option>
            </select>
          </div>
        </header>

        {/* ── Content ── */}
        <main className="scroll-area" style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column" }}>
          {isEmpty ? (
            <div style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              padding: "3rem 2rem 1rem",
              textAlign: "center",
            }}>
              {/* Badge */}
              <div style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.4rem",
                background: "#EEF4FF",
                border: "1px solid #D6E4FD",
                borderRadius: "24px",
                padding: "0.35rem 0.9rem",
                marginBottom: "2rem",
              }}>
                <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: "#4A7CF3", display: "inline-block" }} />
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "0.58rem", color: "#4A7CF3", letterSpacing: "0.1em" }}>
                  LEGAL INTELLIGENCE
                </span>
              </div>

              {/* Headline */}
              <h1 className="font-hero" style={{
                fontSize: "clamp(2.4rem, 5.5vw, 3.8rem)",
                fontWeight: 700,
                color: "#1A1A1A",
                letterSpacing: "-0.04em",
                lineHeight: 1.08,
                margin: "0 0 1.5rem",
              }}>
                Todo el conocimiento
                <br />
                del despacho,
                <br />
                <span style={{ color: "#4A7CF3" }}>en una consulta</span>
              </h1>

              {/* Subtitle */}
              <p style={{
                fontSize: "0.95rem",
                color: "#888",
                lineHeight: 1.75,
                maxWidth: "380px",
                margin: 0,
              }}>
                Contratos, regulaciones, procedimientos y políticas
                con referencias exactas a los documentos fuente.
              </p>
            </div>
          ) : (
            <div style={{
              maxWidth: "720px",
              width: "100%",
              margin: "0 auto",
              padding: "2rem 1.5rem",
              display: "flex",
              flexDirection: "column",
              gap: "1.5rem",
            }}>
              {messages.map((msg, i) => (
                <div key={i} className="message-enter" style={{
                  display: "flex",
                  justifyContent: msg.role === "user" ? "flex-end" : "flex-start",
                }}>
                  {msg.role === "user" ? (
                    <div style={{
                      maxWidth: "70%",
                      background: "linear-gradient(135deg, #4A7CF3 0%, #6A9DF8 100%)",
                      borderRadius: "18px 18px 4px 18px",
                      padding: "0.875rem 1.125rem",
                      color: "white",
                      fontSize: "0.875rem",
                      lineHeight: 1.55,
                      boxShadow: "0 4px 14px rgba(74,124,243,0.22)",
                    }}>
                      {msg.content}
                    </div>
                  ) : msg.accessDenied ? (
                    <div style={{ maxWidth: "86%" }}>
                      <div style={{
                        background: "#FFF8F8",
                        border: "1px solid #FCCACA",
                        borderRadius: "4px 18px 18px 18px",
                        padding: "1rem 1.25rem",
                        fontSize: "0.875rem",
                        lineHeight: 1.75,
                        boxShadow: "0 2px 8px rgba(0,0,0,0.05)",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.6rem",
                        color: "#C0392B",
                      }}>
                        <LockIcon />
                        <span>{msg.content}</span>
                      </div>
                    </div>
                  ) : (
                    <div style={{ maxWidth: "86%", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                      <div style={{
                        background: "white",
                        border: "1px solid #E8EAED",
                        borderRadius: "4px 18px 18px 18px",
                        padding: "1rem 1.25rem",
                        fontSize: "0.875rem",
                        lineHeight: 1.75,
                        boxShadow: "0 2px 8px rgba(0,0,0,0.05)",
                      }}>
                        <div className="prose-legal">
                          <ReactMarkdown>{msg.content}</ReactMarkdown>
                        </div>
                      </div>
                      {msg.citations && msg.citations.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem", paddingLeft: "0.25rem" }}>
                          {msg.citations.map((c, ci) => <CitationCard key={ci} citation={c} />)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {loading && (messages.length === 0 || messages[messages.length - 1].role === "user") && (
                <div className="message-enter" style={{ display: "flex" }}>
                  <div style={{
                    background: "white",
                    border: "1px solid #E8EAED",
                    borderRadius: "4px 18px 18px 18px",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.05)",
                  }}>
                    <TypingIndicator />
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          )}
        </main>

        {/* ── Footer ── */}
        <footer style={{
          flexShrink: 0,
          background: "rgba(245,246,248,0.97)",
          backdropFilter: "blur(20px)",
          borderTop: "1px solid #E8EAED",
          padding: "0.875rem 1.5rem 1.125rem",
        }}>
          <div style={{ maxWidth: "720px", margin: "0 auto" }}>

            {isEmpty && (
              <div style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "0.5rem",
                marginBottom: "0.875rem",
                justifyContent: "center",
              }}>
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button key={q} className="chip-btn" onClick={() => sendMessage(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}

            <div className="input-shell" style={{
              display: "flex",
              alignItems: "flex-end",
              gap: "0.625rem",
              background: "white",
              border: "1.5px solid #E2E4E8",
              borderRadius: "16px",
              padding: "0.625rem 0.625rem 0.625rem 1.125rem",
              boxShadow: "0 1px 6px rgba(0,0,0,0.06)",
            }}>
              <textarea
                ref={textareaRef}
                value={input}
                onChange={handleTextareaChange}
                onKeyDown={handleKeyDown}
                placeholder="Escribe tu consulta legal..."
                rows={1}
                style={{
                  flex: 1,
                  background: "transparent",
                  border: "none",
                  color: "#1A1A1A",
                  fontSize: "0.9rem",
                  lineHeight: 1.6,
                  resize: "none",
                  fontFamily: "'DM Sans', sans-serif",
                  maxHeight: "160px",
                  overflowY: "auto",
                }}
              />
              <button
                className="send-btn"
                onClick={() => sendMessage(input)}
                disabled={!input.trim() || loading}
                style={{
                  background: "#4A7CF3",
                  border: "none",
                  borderRadius: "10px",
                  width: "36px",
                  height: "36px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "white",
                  cursor: "pointer",
                  transition: "all 0.18s",
                  flexShrink: 0,
                  boxShadow: "0 2px 8px rgba(74,124,243,0.3)",
                }}
              >
                <SendIcon />
              </button>
            </div>

            <p style={{
              textAlign: "center",
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "0.56rem",
              color: "#CCCCCC",
              marginTop: "0.5rem",
              letterSpacing: "0.04em",
            }}>
              Enter para enviar · Shift+Enter para nueva línea
            </p>
          </div>
        </footer>
      </div>
    </>
  );
}
