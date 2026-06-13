import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { TextReader } from '../components/reader/TextReader';
import { DocumentReader } from '../components/reader/DocumentReader';
import { PdfLayoutReader } from '../components/reader/PdfLayoutReader';
import { SavedVocabLookupPanel, getLookupPanelPosition } from '../components/reader/SavedVocabLookupPanel';
import { ArrowLeft, Trash2, Calendar, Pencil, X } from 'lucide-react';
import { clsx } from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { languageBadgeClass, languageDisplayName, type Book, type JumpTarget, type TranslatedSentence, type VocabEntry, type ReadingNote } from '../types';

export default function BookDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { state, dispatch } = useApp();
  const book = state.books.find(b => b.id === id);
  const bookVocab = state.vocab.filter(v => v.bookId === id);
  const [bookTranslations, setBookTranslations] = useState<TranslatedSentence[]>([]);
  const [bookNotes, setBookNotes] = useState<ReadingNote[]>([]);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [editError, setEditError] = useState('');
  const [activeTab, setActiveTab] = useState<'words' | 'translations' | 'notes'>('words');
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<string>>(new Set());
  const [jumpToVocabId, setJumpToVocabId] = useState<string | null>(null);
  const [jumpToTranslationId, setJumpToTranslationId] = useState<string | null>(null);
  const [jumpToNoteId, setJumpToNoteId] = useState<string | null>(null);
  const [hoveredCollectedWord, setHoveredCollectedWord] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const pageShellRef = useRef<HTMLDivElement>(null);
  const collectedWordHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collectedWordClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/books/${id}/translations`)
      .then(r => r.json())
      .then((data: TranslatedSentence[]) => setBookTranslations(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/books/${id}/notes`)
      .then(r => r.json())
      .then((data: ReadingNote[]) => setBookNotes(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    return () => {
      if (collectedWordHoverTimerRef.current) {
        clearTimeout(collectedWordHoverTimerRef.current);
      }
      if (collectedWordClickTimerRef.current) {
        clearTimeout(collectedWordClickTimerRef.current);
      }
    };
  }, []);

  const handleSaveTranslation = useCallback(async (entry: TranslatedSentence) => {
    const previous = bookTranslations;
    setBookTranslations(prev => [entry, ...prev.filter(t => t.id !== entry.id)]);
    try {
      const r = await fetch('/api/translations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
      if (!r.ok) throw new Error('Save failed');
    } catch {
      setBookTranslations(previous);
    }
  }, [bookTranslations]);

  const handleDeleteTranslation = useCallback(async (translationId: string) => {
    const previous = bookTranslations;
    setBookTranslations(prev => prev.filter(t => t.id !== translationId));
    try {
      const r = await fetch(`/api/translations/${translationId}`, { method: 'DELETE' });
      if (!r.ok) throw new Error('Delete failed');
    } catch {
      setBookTranslations(previous);
    }
  }, [bookTranslations]);

  const handleSaveReflection = useCallback(async (note: ReadingNote) => {
    setBookNotes(prev => [note, ...prev]);
  }, []);

  const handleDeleteNote = useCallback(async (noteId: string) => {
    const previous = bookNotes;
    setBookNotes(prev => prev.filter(n => n.id !== noteId));
    try {
      await fetch(`/api/notes/${noteId}`, { method: 'DELETE' });
    } catch {
      setBookNotes(previous);
    }
  }, [bookNotes]);

  const canJumpToCollectedWord = book?.sourceType === 'imported';
  const jumpTargetVocab: JumpTarget | null = useMemo(() => {
    if (jumpToVocabId) {
      return bookVocab.find((entry) => entry.id === jumpToVocabId) ?? null;
    }
    if (jumpToTranslationId) {
      const translation = bookTranslations.find(t => t.id === jumpToTranslationId);
      if (translation) {
        return { word: translation.text, pageNumber: translation.pageNumber };
      }
    }
    if (jumpToNoteId) {
      const note = bookNotes.find(n => n.id === jumpToNoteId);
      if (note?.quotedText) {
        return { word: note.quotedText, pageNumber: note.pageNumber };
      }
      if (note) {
        return { word: note.reflection.slice(0, 30), pageNumber: note.pageNumber };
      }
    }
    return null;
  }, [jumpToVocabId, jumpToTranslationId, jumpToNoteId, bookVocab, bookTranslations, bookNotes]);

  const openEditDialog = () => {
    if (!book) {
      return;
    }
    setEditTitle(book.title);
    setEditAuthor(book.author);
    setEditError('');
    setIsEditDialogOpen(true);
  };

  const handleCollectedWordHover = useCallback((entry: VocabEntry, target: HTMLElement) => {
    if (collectedWordHoverTimerRef.current) {
      clearTimeout(collectedWordHoverTimerRef.current);
    }
    if (collectedWordClickTimerRef.current) {
      clearTimeout(collectedWordClickTimerRef.current);
      collectedWordClickTimerRef.current = null;
    }

    const position = getLookupPanelPosition(
      target.getBoundingClientRect(),
      pageShellRef.current?.getBoundingClientRect(),
      'left',
    );

    setHoveredCollectedWord({ entry, panelTop: position.top, panelLeft: position.left });
  }, []);

  const handleCollectedWordLeave = useCallback(() => {
    collectedWordHoverTimerRef.current = setTimeout(() => setHoveredCollectedWord(null), 200);
  }, []);

  const handleCollectedWordClick = useCallback((entry: VocabEntry) => {
    if (!canJumpToCollectedWord || typeof entry.pageNumber !== 'number') {
      return;
    }

    if (collectedWordClickTimerRef.current) {
      clearTimeout(collectedWordClickTimerRef.current);
    }

    collectedWordClickTimerRef.current = setTimeout(() => {
      setHoveredCollectedWord(null);
      setJumpToVocabId(entry.id);
      collectedWordClickTimerRef.current = null;
    }, 220);
  }, [canJumpToCollectedWord]);

  if (!book) return <PageWrapper>Book not found</PageWrapper>;

  const saveBookDetails = () => {
    const nextTitle = editTitle.trim();
    const nextAuthor = editAuthor.trim();

    if (!nextTitle || !nextAuthor) {
      setEditError('Title and author are required.');
      return;
    }

    dispatch({
      type: 'UPDATE_BOOK',
      payload: {
        ...book,
        title: nextTitle,
        author: nextAuthor,
        updatedAt: new Date().toISOString(),
      },
    });

    if (nextTitle !== book.title) {
      dispatch({
        type: 'SET_VOCAB',
        payload: state.vocab.map((entry) => entry.bookId === book.id ? { ...entry, bookTitle: nextTitle } : entry),
      });
    }

    setIsEditDialogOpen(false);
    setEditError('');
  };

  return (
    <PageWrapper>
      <div ref={pageShellRef} className="relative">
      <div className="mb-8">
        <button 
          onClick={() => navigate('/books')}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-all font-medium text-sm p-2 -ml-2 rounded-lg hover:bg-surface"
        >
          <ArrowLeft size={18} />
          Back to Bookshelf
        </button>
      </div>

      <div className="flex flex-col md:flex-row gap-10 mb-10 items-start">
        <div className="w-48 flex-shrink-0">
          <div 
            className="aspect-[3/4] w-full rounded-xl shadow-inner flex flex-col items-center justify-end p-6 text-black text-center transform -rotate-1 hover:rotate-0 transition-transform duration-500"
            style={{ backgroundColor: book.coverColor }}
          >
             <p className="font-serif text-sm italic opacity-80 mb-1">{book.author}</p>
             <h1 className="font-serif font-bold text-xl leading-tight">{book.title}</h1>
          </div>
        </div>
        
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 mb-6">
            <button
              type="button"
              onClick={() => {
                const nextLang = book.language === 'EN' ? 'FR' as const : book.language === 'FR' ? 'ZH' as const : 'EN' as const;
                dispatch({
                  type: 'UPDATE_BOOK',
                  payload: { ...book, language: nextLang, updatedAt: new Date().toISOString() },
                });
              }}
              className={clsx(
                "px-3 py-1 rounded-full text-[10px] font-bold text-white uppercase tracking-widest shadow-sm hover:opacity-80 active:scale-95 transition-all cursor-pointer",
                languageBadgeClass(book.language)
              )}
              title="Click to switch language"
            >
              {languageDisplayName(book.language)}
            </button>
            <span className="text-text-muted text-[10px] font-bold uppercase tracking-widest flex items-center gap-1.5 bg-surface px-3 py-1 rounded-full border border-border">
              <Calendar size={12} />
              Book Added {new Date(book.createdAt).toLocaleDateString()}
            </span>
            <button
              type="button"
              onClick={openEditDialog}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-text-secondary transition-colors hover:text-text-primary hover:bg-bg"
            >
              <Pencil size={11} />
              Edit
            </button>
          </div>
          
          <h1 className="text-5xl font-serif font-bold text-text-primary tracking-tight mb-4">{book.title}</h1>
          <p className="text-xl font-serif italic text-text-secondary">by {book.author}</p>
          <div className="mt-6 flex flex-wrap items-center gap-4 text-xs font-bold uppercase tracking-[0.2em] text-text-muted">
            <span className="rounded-full bg-surface px-4 py-2 border border-border">{book.sourceType === 'imported' ? 'Interactive Reader' : 'Manual Reader'}</span>
            <span className="rounded-full bg-surface px-4 py-2 border border-border">{book.currentPage} / {book.totalPages} pages</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-stretch">
        <div className="min-w-0 space-y-6">
          {book.sourceType === 'imported' && book.contentType === 'PDF' ? (
            <PdfLayoutReader
              book={book}
              savedVocab={bookVocab}
              savedTranslations={bookTranslations}
              savedNotes={bookNotes}
              onSaveVocab={(entry) => dispatch({ type: 'ADD_VOCAB', payload: entry })}
              onSaveTranslation={handleSaveTranslation}
              onDeleteTranslation={handleDeleteTranslation}
              onSaveReflection={handleSaveReflection}
              onUpdateBook={(updatedBook: Book) => dispatch({ type: 'UPDATE_BOOK', payload: updatedBook })}
              jumpToVocab={jumpTargetVocab}
              onJumpToVocabHandled={() => {
                setJumpToVocabId(null);
                setJumpToTranslationId(null);
                setJumpToNoteId(null);
              }}
            />
          ) : book.sourceType === 'imported' ? (
            <DocumentReader
              book={book}
              savedVocab={bookVocab}
              savedTranslations={bookTranslations}
              savedNotes={bookNotes}
              onSaveVocab={(entry) => dispatch({ type: 'ADD_VOCAB', payload: entry })}
              onSaveTranslation={handleSaveTranslation}
              onDeleteTranslation={handleDeleteTranslation}
              onSaveReflection={handleSaveReflection}
              onUpdateBook={(updatedBook) => dispatch({ type: 'UPDATE_BOOK', payload: updatedBook })}
              jumpToVocab={jumpTargetVocab}
              onJumpToVocabHandled={() => {
                setJumpToVocabId(null);
                setJumpToTranslationId(null);
                setJumpToNoteId(null);
              }}
            />
          ) : (
            <TextReader
              book={book}
              onSaveVocab={(entry) => dispatch({ type: 'ADD_VOCAB', payload: entry })}
            />
          )}
        </div>

        <aside className="space-y-6 lg:self-stretch lg:h-full">
          <div className="bg-surface border border-border rounded-3xl overflow-hidden flex flex-col max-h-[75vh] lg:max-h-full lg:h-full shadow-sm">
            <div className="flex border-b border-bg">
              {([
                ['words', 'Words'],
                ['translations', 'Trans.'],
                ['notes', 'Notes'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setActiveTab(key)}
                  className={clsx(
                    'flex-1 px-1 py-4 text-[10px] font-bold uppercase tracking-[0.14em] transition-all relative',
                    activeTab === key ? 'text-accent' : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  {label}
                  {activeTab === key && (
                    <motion.div layoutId="detail-tab-line" className="absolute bottom-0 left-1 right-1 h-0.5 bg-accent rounded-full" />
                  )}
                </button>
              ))}
            </div>

            <div className="p-5 flex-1 min-h-0 flex flex-col overflow-y-auto">
              {activeTab === 'words' ? (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">Collected Words</h3>
                    <span className="bg-bg text-text-secondary px-2 py-0.5 rounded-full text-[10px] font-bold">{bookVocab.length}</span>
                  </div>

                  {bookVocab.length > 0 ? (
                    <div className="space-y-1.5">
                      {bookVocab.map((v) => (
                        <motion.div 
                          key={v.id}
                          initial={{ opacity: 0, x: 10 }}
                          animate={{ opacity: 1, x: 0 }}
                          onClick={() => handleCollectedWordClick(v)}
                          onDoubleClick={(event) => {
                            event.preventDefault();
                            handleCollectedWordHover(v, event.currentTarget);
                          }}
                          onKeyDown={canJumpToCollectedWord && typeof v.pageNumber === 'number'
                            ? (event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  setJumpToVocabId(v.id);
                                }
                              }
                            : undefined}
                          tabIndex={canJumpToCollectedWord && typeof v.pageNumber === 'number' ? 0 : undefined}
                          role={canJumpToCollectedWord && typeof v.pageNumber === 'number' ? 'button' : undefined}
                          className={clsx(
                            'group rounded-2xl border border-transparent bg-bg/75 px-3 py-2.5 transition-all',
                            canJumpToCollectedWord && typeof v.pageNumber === 'number'
                              ? 'cursor-pointer hover:border-border hover:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35'
                              : 'hover:border-border hover:bg-surface'
                          )}
                        >
                          <div className="flex items-center gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-serif text-sm font-bold text-accent">{v.word}</span>
                                {typeof v.pageNumber === 'number' ? (
                                  <span className="flex-shrink-0 rounded-full bg-surface px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted">
                                    P {v.pageNumber}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            <button 
                              onClick={(event) => {
                                event.stopPropagation();
                                dispatch({ type: 'DELETE_VOCAB', payload: v.id });
                              }}
                              className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-text-muted opacity-0 transition-all hover:bg-red-500/10 hover:text-red-500 group-hover:opacity-100"
                              aria-label={`Delete ${v.word}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:flex lg:flex-1 lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">No words collected yet.</p>
                    </div>
                  )}
                </>
              ) : activeTab === 'translations' ? (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">Translations</h3>
                    <span className="bg-bg text-text-secondary px-2 py-0.5 rounded-full text-[10px] font-bold">{bookTranslations.length}</span>
                  </div>

                  {bookTranslations.length > 0 ? (
                    <div className="space-y-3 ">
                      {bookTranslations.map((t) => (
                        <motion.div
                          key={t.id}
                          initial={{ opacity: 0, x: 10 }}
                          animate={{ opacity: 1, x: 0 }}
                          onClick={() => {
                            if (canJumpToCollectedWord) {
                              setJumpToTranslationId(t.id);
                            }
                          }}
                          className={clsx(
                            'group rounded-2xl border border-transparent bg-bg px-4 py-3.5 transition-all text-left',
                            canJumpToCollectedWord ? 'cursor-pointer hover:border-border hover:bg-surface' : ''
                          )}
                        >
                          <div className="flex items-start justify-between gap-3 mb-2">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">Page {t.pageNumber}</span>
                            <button
                              onClick={(event) => {
                                event.stopPropagation();
                                handleDeleteTranslation(t.id);
                              }}
                              className="text-text-muted opacity-0 group-hover:opacity-100 hover:text-red-500 transition-all"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                          <p className="text-sm font-serif leading-relaxed text-text-primary mb-2 line-clamp-3 italic">"{t.text}"</p>
                          <div className="h-px bg-border/40 w-full mb-2" />
                          <p className="text-xs text-accent font-medium leading-relaxed">{t.translation}</p>
                        </motion.div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:flex lg:flex-1 lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">No translations saved yet.</p>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">Notes</h3>
                    <span className="bg-bg text-text-secondary px-2 py-0.5 rounded-full text-[10px] font-bold">{bookNotes.length}</span>
                  </div>

                  {bookNotes.length > 0 ? (
                    <div className="space-y-3 ">
                      {bookNotes.map((note) => {
                        const linkedTranslation = note.translationId
                          ? bookTranslations.find(t => t.id === note.translationId)
                          : undefined;
                        return (
                          <motion.div
                            key={note.id}
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            onClick={() => {
                              if (canJumpToCollectedWord && note.pageNumber != null) {
                                setJumpToNoteId(note.id);
                              }
                            }}
                            className={clsx(
                              'group rounded-2xl border border-transparent bg-bg px-4 py-3.5 transition-all text-left',
                              canJumpToCollectedWord && note.pageNumber != null
                                ? 'cursor-pointer hover:border-border hover:bg-surface'
                                : ''
                            )}
                          >
                            <div className="flex items-start justify-between gap-3 mb-2">
                              <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                                Page {note.pageNumber ?? '?'}
                              </span>
                              <button
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleDeleteNote(note.id);
                                }}
                                className="text-text-muted opacity-0 group-hover:opacity-100 hover:text-red-500 transition-all"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                            {note.quotedText && (
                              expandedNoteIds.has(note.id) ? (
                                <div className="mb-2">
                                  <p className="text-sm font-serif leading-relaxed text-text-primary italic">"{note.quotedText}"</p>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedNoteIds(prev => { const next = new Set(prev); next.delete(note.id); return next; });
                                    }}
                                    className="text-[10px] text-text-muted hover:text-text-secondary mt-1"
                                  >
                                    Hide quoted text
                                  </button>
                                </div>
                              ) : (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedNoteIds(prev => { const next = new Set(prev); next.add(note.id); return next; });
                                  }}
                                  className="text-[10px] text-text-muted hover:text-accent mb-2 font-bold uppercase tracking-wider"
                                >
                                  + Show quoted text
                                </button>
                              )
                            )}
                            <p className="text-xs text-accent font-medium leading-relaxed">💭 {note.reflection}</p>
                            {linkedTranslation && (
                              <details className="mt-2">
                                <summary className="text-[10px] text-text-muted cursor-pointer hover:text-text-secondary">Translation</summary>
                                <p className="text-xs text-text-secondary mt-1 pl-2 border-l-2 border-border leading-relaxed">{linkedTranslation.translation}</p>
                              </details>
                            )}
                          </motion.div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:flex lg:flex-1 lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">No reflections yet.</p>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      </div>

      <AnimatePresence>
        {hoveredCollectedWord ? (
          <SavedVocabLookupPanel
            entry={hoveredCollectedWord.entry}
            language={book.language}
            position={{ top: hoveredCollectedWord.panelTop, left: hoveredCollectedWord.panelLeft }}
            contextLabel="Collected word"
            zIndexClassName="z-[199]"
            onClose={() => setHoveredCollectedWord(null)}
            onMouseEnter={() => {
              if (collectedWordHoverTimerRef.current) {
                clearTimeout(collectedWordHoverTimerRef.current);
              }
            }}
            onMouseLeave={handleCollectedWordLeave}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {isEditDialogOpen ? (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/20 backdrop-blur-sm"
              onClick={() => setIsEditDialogOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.96, opacity: 0, y: 8 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.96, opacity: 0, y: 8 }}
              className="relative z-10 w-full max-w-md rounded-3xl border border-border bg-surface p-8 shadow-xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-6 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">Book Details</p>
                  <h2 className="mt-2 text-2xl font-serif font-medium text-text-primary">Edit title and author</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setIsEditDialogOpen(false)}
                  className="text-text-muted transition-colors hover:text-text-primary"
                  aria-label="Close edit dialog"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 ml-1 block text-xs font-bold uppercase tracking-wider text-text-secondary">Book Title</label>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(event) => setEditTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        saveBookDetails();
                      }
                    }}
                    className="w-full rounded-xl border border-border bg-bg px-4 py-2.5 font-medium transition-all focus:outline-none focus:ring-2 focus:ring-accent/20"
                    placeholder="e.g. The Great Gatsby"
                  />
                </div>

                <div>
                  <label className="mb-1.5 ml-1 block text-xs font-bold uppercase tracking-wider text-text-secondary">Author</label>
                  <input
                    type="text"
                    value={editAuthor}
                    onChange={(event) => setEditAuthor(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        saveBookDetails();
                      }
                    }}
                    className="w-full rounded-xl border border-border bg-bg px-4 py-2.5 font-medium transition-all focus:outline-none focus:ring-2 focus:ring-accent/20"
                    placeholder="e.g. F. Scott Fitzgerald"
                  />
                </div>

                {editError ? (
                  <p className="text-xs font-medium text-red-500">{editError}</p>
                ) : null}
              </div>

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setIsEditDialogOpen(false)}
                  className="rounded-full border border-border bg-bg px-5 py-2.5 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveBookDetails}
                  className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent/90"
                >
                  Save Changes
                </button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
      </div>
    </PageWrapper>
  );
}
