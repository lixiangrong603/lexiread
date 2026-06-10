import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect, useCallback, useRef } from 'react';
import { PageWrapper } from '../components/layout/PageWrapper';
import { ArrowLeft, Send, Sparkles, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useApp } from '../context/AppContext';
import type { Book, ReadingNote, AiConversation } from '../types';

export default function NotebookDetail() {
  const { bookId } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const { state } = useApp();
  const book = state.books.find(b => b.id === bookId);

  const [notes, setNotes] = useState<ReadingNote[]>([]);
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [loading, setLoading] = useState(true);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bookId) return;
    async function load() {
      try {
        const r = await fetch(`/api/books/${bookId}/notebook`);
        const data = await r.json();
        setNotes(data.notes ?? []);
        setConversation(data.conversation ?? null);
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [bookId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation?.messages, streamingContent]);

  const handleSend = useCallback(async (action: 'chat' | 'compile' = 'chat', overrideMessage?: string) => {
    const message = (overrideMessage ?? input).trim();
    if (!message && action === 'chat') return;
    if (!bookId) return;

    setStreaming(true);
    setStreamingContent('');
    setInput('');

    try {
      const r = await fetch(`/api/books/${bookId}/ai-coach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, action }),
      });

      if (!r.ok) throw new Error('Failed');

      const reader = r.body?.getReader();
      if (!reader) throw new Error('No stream');

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'chunk') {
              setStreamingContent(prev => prev + event.content);
            } else if (event.type === 'compiled') {
              setConversation(prev => prev ? { ...prev, compiledNote: event.note } : null);
            } else if (event.type === 'error') {
              console.error('AI coach error:', event.content);
            }
          } catch {
            // skip
          }
        }
      }

      // Reload conversation from server
      const reloadR = await fetch(`/api/books/${bookId}/notebook`);
      const reloaded = await reloadR.json();
      setConversation(reloaded.conversation ?? null);
    } catch (e) {
      console.error('AI coach failed:', e);
    } finally {
      setStreaming(false);
      setStreamingContent('');
    }
  }, [input, bookId]);

  if (!book || loading) {
    return <PageWrapper>Loading...</PageWrapper>;
  }

  // Group notes by date
  const groupedNotes = notes.reduce<Record<string, ReadingNote[]>>((acc, note) => {
    const date = new Date(note.createdAt).toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
    (acc[date] ??= []).push(note);
    return acc;
  }, {});

  const hasConversation = conversation && conversation.messages.length > 0;
  const compiledNote = conversation?.compiledNote;

  return (
    <PageWrapper>
      <div className="mb-6">
        <button
          onClick={() => navigate('/notes')}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-all font-medium text-sm p-2 -ml-2 rounded-lg hover:bg-surface"
        >
          <ArrowLeft size={18} />
          Back to Notebooks
        </button>
      </div>

      <div className="flex items-center gap-4 mb-10">
        <div
          className="w-12 h-16 rounded-md flex-shrink-0 shadow-sm"
          style={{ backgroundColor: book.coverColor }}
        />
        <div>
          <h1 className="text-3xl font-serif font-bold text-text-primary">{book.title}</h1>
          <p className="text-text-muted text-sm italic">{book.author} · {notes.length} notes</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_24rem] gap-8 items-start">
        {/* Left: Notes Timeline */}
        <div className="space-y-8">
          {Object.entries(groupedNotes).map(([date, dateNotes]) => (
            <div key={date}>
              <p className="text-xs font-bold uppercase tracking-[0.15em] text-text-muted mb-4">{date}</p>
              <div className="space-y-4">
                {dateNotes.map(note => (
                  <div key={note.id} className="relative pl-5">
                    <div className="absolute left-0 top-2 bottom-0 w-0.5 bg-border rounded-full" />
                    <div className="bg-surface border border-border rounded-2xl p-5">
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <a
                          href={`/books/${book.id}`}
                          className="text-[10px] font-bold uppercase tracking-widest text-accent hover:underline"
                        >
                          P.{note.pageNumber ?? '?'} ↗
                        </a>
                        <span className="text-[10px] text-text-muted">
                          {new Date(note.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {note.quotedText && (
                        <p className="text-sm font-serif italic text-text-secondary leading-relaxed mb-3">
                          "{note.quotedText}"
                        </p>
                      )}
                      <p className="text-sm text-text-primary leading-relaxed">{note.reflection}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {notes.length === 0 && (
            <div className="py-16 text-center">
              <p className="text-text-muted text-sm">No reflections yet. Start reading and jot down your thoughts.</p>
            </div>
          )}
        </div>

        {/* Right: AI Coach Panel */}
        <div className="bg-surface border border-border rounded-2xl overflow-hidden lg:sticky lg:top-6">
          <div className="px-5 py-4 border-b border-bg bg-bg/60">
            <div className="flex items-center gap-2">
              <span className="text-lg">🤖</span>
              <h3 className="font-serif font-bold text-text-primary text-sm">AI Reading Coach</h3>
            </div>
            <p className="text-[11px] text-text-muted mt-1">Chat about your thoughts while reading. The AI will help weave them into a polished reading note.</p>
          </div>

          <div className="p-5 max-h-[500px] overflow-y-auto space-y-4">
            {!hasConversation && !streaming && (
              <div className="py-8 text-center">
                <p className="text-text-muted text-sm mb-4">
                  {notes.length === 0
                    ? 'Write some reflections while reading first, then come chat with me.'
                    : `I read your ${notes.length} reflections. Want to talk about them?`}
                </p>
                {notes.length > 0 && (
                  <button
                    onClick={() => handleSend('chat', 'Hi, help me look through my reading notes')}
                    className="bg-accent text-white px-5 py-2.5 rounded-full text-sm font-bold hover:bg-opacity-90 transition-all"
                  >
                    <Sparkles size={15} className="inline mr-2" />
                    Start Conversation
                  </button>
                )}
              </div>
            )}

            {conversation?.messages.map((msg, i) => (
              <div
                key={i}
                className={`flex gap-2 ${msg.role === 'user' ? 'justify-end' : ''}`}
              >
                {msg.role === 'assistant' && (
                  <span className="text-base flex-shrink-0 mt-1">🤖</span>
                )}
                <div
                  className={`rounded-2xl px-4 py-2.5 max-w-[85%] text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-accent text-white rounded-br-md'
                      : 'bg-bg text-text-primary rounded-bl-md border border-border'
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}

            {streaming && streamingContent && (
              <div className="flex gap-2">
                <span className="text-base flex-shrink-0 mt-1">🤖</span>
                <div className="bg-bg text-text-primary rounded-2xl rounded-bl-md px-4 py-2.5 max-w-[85%] text-sm leading-relaxed border border-border">
                  {streamingContent}
                </div>
              </div>
            )}

            {streaming && !streamingContent && (
              <div className="flex gap-2 items-center text-text-muted">
                <Loader2 size={14} className="animate-spin" />
                <span className="text-xs">Thinking...</span>
              </div>
            )}

            {compiledNote && (
              <div className="bg-bg border-2 border-accent/30 rounded-2xl p-4 mt-4">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-accent mb-2">
                  Reading Note
                </p>
                <p className="text-sm text-text-primary leading-relaxed whitespace-pre-wrap">
                  {compiledNote}
                </p>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {hasConversation && (
            <div className="px-5 py-4 border-t border-bg bg-bg/60 space-y-2">
              <div className="flex gap-2">
                <input
                  value={input}
                  onChange={e => setInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !streaming) handleSend('chat'); }}
                  placeholder="Continue..."
                  disabled={streaming}
                  className="flex-1 bg-bg border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all disabled:opacity-50"
                />
                <button
                  onClick={() => handleSend('chat')}
                  disabled={streaming || !input.trim()}
                  className="bg-accent text-white p-2.5 rounded-xl hover:bg-opacity-90 transition-all disabled:opacity-30"
                >
                  <Send size={16} />
                </button>
              </div>
              <button
                onClick={() => handleSend('compile')}
                disabled={streaming}
                className="w-full bg-bg border border-border text-text-secondary hover:text-accent hover:border-accent/30 transition-all py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Sparkles size={13} />
                Generate Reading Note
              </button>
            </div>
          )}
        </div>
      </div>
    </PageWrapper>
  );
}
