import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect, useCallback, useRef } from 'react';
import { PageWrapper } from '../components/layout/PageWrapper';
import { ArrowLeft, Send, Sparkles, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { COACH_PERSONALITIES, type Book, type ReadingNote, type AiConversation, type CoachPersonality } from '../types';

export default function NotebookDetail() {
  const { bookId } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const { state } = useApp();
  const { t } = useLanguage();
  const book = state.books.find(b => b.id === bookId);

  const [notes, setNotes] = useState<ReadingNote[]>([]);
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [input, setInput] = useState('');
  const [personality, setPersonality] = useState<CoachPersonality>('mentor');
  const [selectedNoteIds, setSelectedNoteIds] = useState<Set<string>>(new Set());
  const [streaming, setStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingStatus, setStreamingStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadNotebook = useCallback(async (convId?: string) => {
    if (!bookId) return;
    try {
      const r = await fetch(`/api/books/${bookId}/notebook`);
      const data = await r.json();
      setNotes(data.notes ?? []);
      setConversations(data.conversations ?? []);
      const active = convId
        ? data.conversations?.find((c: AiConversation) => c.id === convId) ?? null
        : data.conversation ?? null;
      setConversation(active);
      if (active?.personality) setPersonality(active.personality);
      if (active?.selectedNoteIds?.length) {
        setSelectedNoteIds(new Set(active.selectedNoteIds));
      } else {
        setSelectedNoteIds(new Set((data.notes ?? []).map((n: ReadingNote) => n.id)));
      }
    } catch {
      // ignore
    }
  }, [bookId]);

  useEffect(() => {
    if (!bookId) return;
    loadNotebook().finally(() => setLoading(false));
  }, [bookId, loadNotebook]);

  const handleNewConversation = useCallback(async () => {
    if (!bookId) return;
    try {
      const r = await fetch(`/api/books/${bookId}/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personality }),
      });
      const data = await r.json();
      if (data.conversation) {
        setConversation(data.conversation);
        setConversations(prev => [data.conversation, ...prev]);
        setSelectedNoteIds(new Set(notes.map(n => n.id)));
        setInput('');
      }
    } catch { /* ignore */ }
  }, [bookId, personality]);

  const handleDeleteConversation = useCallback(async () => {
    if (!conversation) return;
    if (!window.confirm(t('notebookDetail.deleteConfirm'))) return;
    try {
      await fetch(`/api/conversations/${conversation.id}`, { method: 'DELETE' });
      const remaining = conversations.filter(c => c.id !== conversation.id);
      setConversations(remaining);
      if (remaining.length > 0) {
        setConversation(remaining[0]);
        if (remaining[0].personality) setPersonality(remaining[0].personality);
      } else {
        setConversation(null);
      }
    } catch { /* ignore */ }
  }, [conversation, conversations, t]);

  const handleSelectConversation = useCallback((convId: string) => {
    if (convId === conversation?.id) return;
    if (streaming) {
      abortRef.current?.abort();
      setStreaming(false);
      setStreamingContent('');
    }
    const conv = conversations.find(c => c.id === convId);
    if (conv) {
      setConversation(conv);
      if (conv.personality) setPersonality(conv.personality);
      if (conv.selectedNoteIds?.length) {
        setSelectedNoteIds(new Set(conv.selectedNoteIds));
      } else {
        setSelectedNoteIds(new Set(notes.map(n => n.id)));
      }
      setInput('');
    }
  }, [conversation, conversations, streaming, notes]);

  const toggleNoteSelected = useCallback((noteId: string) => {
    setSelectedNoteIds(prev => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId); else next.add(noteId);
      return next;
    });
  }, []);

  const selectAllNotes = useCallback(() => {
    setSelectedNoteIds(new Set(notes.map(n => n.id)));
  }, [notes]);

  const deselectAllNotes = useCallback(() => {
    setSelectedNoteIds(new Set());
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation?.messages, streamingContent]);

  const handleSend = useCallback(async (action: 'chat' | 'compile' = 'chat', overrideMessage?: string) => {
    const message = (overrideMessage ?? input).trim();
    if (!message && action === 'chat') return;
    if (!bookId) return;

    const controller = new AbortController();
    abortRef.current = controller;

    // Auto-create conversation if none exists
    let activeConvId = conversation?.id;
    if (!activeConvId) {
      try {
        const cr = await fetch(`/api/books/${bookId}/conversations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ personality }),
          signal: controller.signal,
        });
        const cd = await cr.json();
        activeConvId = cd.conversation?.id;
      } catch { /* ignore */ }
    }

    setStreaming(true);
    setStreamingContent('');
    setStreamingStatus('');
    setInput('');

    try {
      const r = await fetch(`/api/books/${bookId}/ai-coach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, action, personality, conversationId: activeConvId, selectedNoteIds: [...selectedNoteIds] }),
        signal: controller.signal,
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
            } else if (event.type === 'status') {
              setStreamingStatus(event.content);
            }
          } catch {
            // skip
          }
        }
      }

      // Reload conversation from server
      await loadNotebook(activeConvId);
    } catch (e: unknown) {
      if (e instanceof Error && e.name === 'AbortError') return;
      console.error('AI coach failed:', e);
    } finally {
      setStreaming(false);
      setStreamingContent('');
      abortRef.current = null;
    }
  }, [input, bookId, personality, conversation?.id, loadNotebook]);

  if (!book || loading) {
    return <PageWrapper>{t('notebook.loading')}</PageWrapper>;
  }

  // Group notes by date
  const groupedNotes = notes.reduce<Record<string, ReadingNote[]>>((acc, note) => {
    const date = new Date(note.createdAt).toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
    (acc[date] ??= []).push(note);
    return acc;
  }, {});

  const hasConversation = conversation !== null;
  const compiledNote = conversation?.compiledNote;

  return (
    <PageWrapper>
      <div className="mb-6">
        <button
          onClick={() => navigate('/notes')}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-all font-medium text-sm p-2 -ml-2 rounded-lg hover:bg-surface"
        >
          <ArrowLeft size={18} />
          {t('notebookDetail.backToNotebooks')}
        </button>
      </div>

      <div className="flex items-center gap-4 mb-8">
        <div
          className="w-12 h-16 rounded-md flex-shrink-0 shadow-sm"
          style={{ backgroundColor: book.coverColor }}
        />
        <div className="min-w-0">
          <h1 className="text-3xl font-serif font-bold text-text-primary break-words leading-tight">{book.title}</h1>
          <p className="text-text-muted text-sm mt-1">{book.author} · {notes.length} {t('notebook.notes')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_22rem] gap-8 items-start">
        {/* Left: Notes Timeline */}
        <div className="space-y-8">
          {notes.length > 0 && (
            <div className="flex items-center gap-3 bg-surface border border-border rounded-xl px-4 py-2">
              <span className="text-xs font-medium text-text-secondary">{t('notebookDetail.selected')}: <span className="text-accent">{selectedNoteIds.size}</span>/{notes.length}</span>
              <span className="w-px h-3 bg-border" />
              <button onClick={selectAllNotes} className="text-xs text-accent hover:underline font-medium">{t('notebookDetail.selectAll')}</button>
              <button onClick={deselectAllNotes} className="text-xs text-text-muted hover:underline">{t('notebookDetail.deselectAll')}</button>
            </div>
          )}
          {Object.entries(groupedNotes).map(([date, dateNotes]) => (
            <div key={date}>
              <p className="text-xs font-bold uppercase tracking-[0.15em] text-text-muted mb-4">{date}</p>
              <div className="space-y-4">
                {dateNotes.map(note => {
                  const isSelected = selectedNoteIds.has(note.id);
                  return (
                  <div key={note.id} className="relative pl-5 group">
                    <div className={`absolute left-0 top-2 bottom-0 w-0.5 rounded-full transition-colors ${isSelected ? 'bg-accent/60' : 'bg-border'}`} />
                    <div className={`rounded-2xl p-5 transition-all ${
                      isSelected
                        ? 'bg-surface border border-border shadow-sm'
                        : 'bg-surface/50 border border-border/50'
                    }`}>
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => toggleNoteSelected(note.id)}
                            className={`w-3.5 h-3.5 rounded border-2 flex items-center justify-center transition-all flex-shrink-0 ${
                              isSelected ? 'bg-accent border-accent' : 'border-border hover:border-accent/50'
                            }`}
                          >
                            {isSelected && <svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 5l2 2 4-4" stroke="white" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                          </button>
                          <a
                            href={`/books/${book.id}`}
                            className="text-[10px] font-bold uppercase tracking-widest text-accent hover:underline"
                          >
                            P.{note.pageNumber ?? '?'} ↗
                          </a>
                        </div>
                        <span className="text-[10px] text-text-muted/70">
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
                )})}
              </div>
            </div>
          ))}

          {notes.length === 0 && (
            <div className="py-16 text-center">
              <p className="text-text-muted text-sm">{t('notebookDetail.noReflectionsYet')}</p>
            </div>
          )}
        </div>

        {/* Right: AI Coach Panel */}
        <div className="bg-surface border border-border rounded-2xl overflow-hidden lg:sticky lg:top-6 flex flex-col" style={{ maxHeight: 'calc(100vh - 3rem)' }}>
          <div className="px-5 py-4 border-b border-border/60">
            <div className="flex items-center gap-2.5">
              <span className="text-lg leading-none">🤖</span>
              <div>
                <h3 className="font-serif font-bold text-text-primary text-sm leading-tight">{t('notebookDetail.aiCoach')}</h3>
                <p className="text-[11px] text-text-muted leading-tight mt-0.5">{t('notebookDetail.aiCoachDesc')}</p>
              </div>
            </div>
            <div className="flex gap-1.5 mt-3">
              {COACH_PERSONALITIES.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPersonality(p.id)}
                  disabled={streaming}
                  className={`flex-1 text-center py-2 px-1 rounded-lg text-xs font-medium transition-all duration-200 ${
                    personality === p.id
                      ? 'bg-accent text-white shadow-sm scale-[1.02]'
                      : 'bg-bg text-text-muted hover:text-text-secondary hover:bg-bg/80'
                  } disabled:opacity-50`}
                  title={p.descriptionEn}
                >
                  <span className="block text-base leading-none">{p.emoji}</span>
                  <span className="block mt-1 leading-tight">{p.label}</span>
                </button>
              ))}
            </div>
            {conversations.length > 0 && (
              <div className="flex items-center gap-2 mt-3 pt-3 border-t border-border/30">
                <select
                  value={conversation?.id ?? ''}
                  onChange={e => handleSelectConversation(e.target.value)}
                  disabled={streaming}
                  className="flex-1 min-w-0 bg-bg border border-border rounded-lg px-2.5 py-2 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all disabled:opacity-50"
                >
                  {conversations.map((c, i) => (
                    <option key={c.id} value={c.id}>
                      {c.title || `${t('notebookDetail.conversation')} ${i + 1}`} ({c.messages.length} msgs)
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleNewConversation}
                  disabled={streaming}
                  className="text-[10px] font-bold text-text-muted hover:text-accent px-2 py-2 rounded-lg hover:bg-bg transition-all disabled:opacity-50 flex-shrink-0 leading-none"
                  title={t('notebookDetail.newConversation')}
                >
                  ＋
                </button>
                <button
                  onClick={handleDeleteConversation}
                  disabled={streaming || conversations.length <= 1}
                  className="text-[10px] font-bold text-text-muted hover:text-red-500 px-2 py-2 rounded-lg hover:bg-bg transition-all disabled:opacity-30 flex-shrink-0 leading-none"
                  title={t('notebookDetail.deleteConversation')}
                >
                  🗑
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4 min-h-0">
            {!hasConversation && !streaming && (
              <div className="py-10 text-center">
                <p className="text-text-muted text-sm mb-5 leading-relaxed">
                  {notes.length === 0
                    ? t('notebookDetail.writeFirst')
                    : t('notebookDetail.readYourReflections', { count: notes.length })}
                </p>
                {notes.length > 0 && (
                  <button
                    onClick={() => handleSend('chat', 'Hi, help me look through my reading notes')}
                    className="bg-accent text-white px-5 py-2.5 rounded-full text-sm font-bold hover:bg-opacity-90 transition-all shadow-sm"
                  >
                    <Sparkles size={15} className="inline mr-2" />
                    {t('notebookDetail.startConversation')}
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

            {streaming && !streamingContent && !streamingStatus && (
              <div className="flex gap-2 items-center text-text-muted py-1">
                <Loader2 size={14} className="animate-spin" />
                <span className="text-xs">{t('notebookDetail.thinking')}</span>
              </div>
            )}

            {streamingStatus && !streamingContent && (
              <div className="flex gap-2 items-center text-accent text-xs py-1">
                <Loader2 size={12} className="animate-spin" />
                <span>{streamingStatus}</span>
              </div>
            )}

            {compiledNote && (
              <div className="bg-accent/5 border-2 border-accent/30 rounded-2xl p-4 mt-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-accent mb-2">
                  {t('notebookDetail.readingNote')}
                </p>
                <p className="text-sm text-text-primary leading-relaxed whitespace-pre-wrap">
                  {compiledNote}
                </p>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {hasConversation && (
            <div className="px-5 py-4 border-t border-border/60 bg-bg/40 space-y-2.5">
              <div className="flex gap-2">
                <input
                  value={input}
                  onChange={e => setInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !streaming) handleSend('chat'); }}
                  placeholder={t('notebookDetail.continue')}
                  disabled={streaming}
                  className="flex-1 bg-bg border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all disabled:opacity-50 placeholder:text-text-muted/50"
                />
                <button
                  onClick={() => handleSend('chat')}
                  disabled={streaming || !input.trim()}
                  className="bg-accent text-white p-2.5 rounded-xl hover:bg-opacity-90 transition-all disabled:opacity-30 flex-shrink-0"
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
                {t('notebookDetail.generateNote')}
              </button>
            </div>
          )}
        </div>
      </div>
    </PageWrapper>
  );
}
