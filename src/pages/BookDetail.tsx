import { useParams } from 'react-router-dom';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { TextReader } from '../components/reader/TextReader';
import { DocumentReader } from '../components/reader/DocumentReader';
import { PdfLayoutReader } from '../components/reader/PdfLayoutReader';
import { SavedVocabLookupPanel, getLookupPanelPosition } from '../components/reader/SavedVocabLookupPanel';
import { Trash2, Calendar, Pencil, X } from 'lucide-react';
import { clsx } from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { languageBadgeClass, languageDisplayName, type Book, type JumpTarget, type TranslatedSentence, type VocabEntry, type ReadingNote } from '../types';

export default function BookDetail() {
  const { id } = useParams();
  const { state, dispatch } = useApp();
  const { t } = useLanguage();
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

  // ── Inline editing state ──
  const [editingTranslationId, setEditingTranslationId] = useState<string | null>(null);
  const [editTransTranslation, setEditTransTranslation] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteReflection, setEditNoteReflection] = useState('');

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

  const handleUpdateTranslation = useCallback(async (translationId: string) => {
    const existing = bookTranslations.find(t => t.id === translationId);
    if (!existing) return;
    const updated: TranslatedSentence = {
      ...existing,
      translation: editTransTranslation.trim(),
    };
    const previous = bookTranslations;
    setBookTranslations(prev => prev.map(t => t.id === translationId ? updated : t));
    setEditingTranslationId(null);
    try {
      const r = await fetch('/api/translations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      if (!r.ok) throw new Error('Update failed');
    } catch {
      setBookTranslations(previous);
    }
  }, [bookTranslations, editTransTranslation]);

  const handleUpdateNote = useCallback(async (noteId: string) => {
    const existing = bookNotes.find(n => n.id === noteId);
    if (!existing) return;
    const updated: ReadingNote = {
      ...existing,
      reflection: editNoteReflection.trim(),
    };
    const previous = bookNotes;
    setBookNotes(prev => prev.map(n => n.id === noteId ? updated : n));
    setEditingNoteId(null);
    try {
      const r = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      if (!r.ok) throw new Error('Update failed');
    } catch {
      setBookNotes(previous);
    }
  }, [bookNotes, editNoteReflection]);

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

  const sidebarTabs = useMemo(() => [
    ['words', t('book.words')],
    ['translations', t('book.trans')],
    ['notes', t('book.notes')],
  ] as const, [t]);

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

  if (!book) return <PageWrapper>{t('book.notFound')}</PageWrapper>;

  const saveBookDetails = () => {
    const nextTitle = editTitle.trim();
    const nextAuthor = editAuthor.trim();

    if (!nextTitle || !nextAuthor) {
      setEditError(t('book.titleAuthorRequired'));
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
      <div ref={pageShellRef} className="relative h-[calc(100vh-6rem)] flex flex-col overflow-hidden">
      <div className="mb-6 flex-shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-2xl font-serif font-bold text-text-primary">{book.title}</h1>
          <p className="text-lg font-serif italic text-text-secondary">{t('book.byAuthor', { author: book.author })}</p>
        </div>
        <div className="flex items-center gap-2.5 mt-2.5 flex-wrap">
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
              "px-2.5 py-0.5 rounded-full text-[10px] font-bold text-white uppercase tracking-widest shadow-sm hover:opacity-80 active:scale-95 transition-all cursor-pointer",
              languageBadgeClass(book.language)
            )}
            title={t('nav.switchLang')}
          >
            {languageDisplayName(book.language)}
          </button>
          <span className="text-text-muted text-[10px] font-bold uppercase tracking-widest flex items-center gap-1 bg-surface px-2.5 py-0.5 rounded-full border border-border">
            <Calendar size={11} />
            {new Date(book.createdAt).toLocaleDateString()}
          </span>
          <button
            type="button"
            onClick={openEditDialog}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest text-text-secondary transition-colors hover:text-text-primary hover:bg-bg"
          >
            <Pencil size={10} />
            {t('book.edit')}
          </button>
          <span className="rounded-full bg-surface px-2.5 py-0.5 border border-border text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted">
            {book.currentPage} / {book.totalPages} {t('book.pages')}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-stretch lg:flex-1 lg:min-h-0">
        <div className="min-w-0 lg:h-full lg:min-h-0">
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

        <aside className="lg:h-full lg:min-h-0">
          <div className="bg-surface border border-border rounded-3xl overflow-hidden flex flex-col h-full shadow-sm">
            <div className="flex border-b border-bg">
              {sidebarTabs.map(([key, label]) => (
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

            <div className="p-5 flex-1 min-h-0 overflow-y-auto">
              {activeTab === 'words' ? (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">{t('book.collectedWords')}</h3>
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
                              aria-label={t('book.deleteVocab', { word: v.word })}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:py-0 lg:min-h-[12rem] lg:flex lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">{t('book.noWordsYet')}</p>
                    </div>
                  )}
                </>
              ) : activeTab === 'translations' ? (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">{t('book.translations')}</h3>
                    <span className="bg-bg text-text-secondary px-2 py-0.5 rounded-full text-[10px] font-bold">{bookTranslations.length}</span>
                  </div>

                  {bookTranslations.length > 0 ? (
                    <div className="space-y-3 ">
                      {bookTranslations.map((trans) => {
                        const isEditing = editingTranslationId === trans.id;
                        return (
                        <motion.div
                          key={trans.id}
                          initial={{ opacity: 0, x: 10 }}
                          animate={{ opacity: 1, x: 0 }}
                          onClick={canJumpToCollectedWord ? () => setJumpToTranslationId(trans.id) : undefined}
                          className={clsx(
                            'group rounded-2xl border border-transparent bg-bg px-4 py-3.5 transition-all text-left',
                            isEditing ? 'border-accent/30' : '',
                            canJumpToCollectedWord ? 'cursor-pointer hover:border-border hover:bg-surface' : ''
                          )}
                        >
                          <div className="flex items-start justify-between gap-3 mb-2">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">{t('book.pageLabel', { page: String(trans.pageNumber) })}</span>
                            <div className="flex items-center gap-1">
                              <button
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (isEditing) {
                                    setEditingTranslationId(null);
                                  } else {
                                    setEditingTranslationId(trans.id);
                                    setEditTransTranslation(trans.translation);
                                  }
                                }}
                                className={clsx(
                                  'text-text-muted transition-all hover:text-accent',
                                  isEditing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                )}
                                aria-label={isEditing ? t('book.cancel') : t('book.edit')}
                              >
                                <Pencil size={12} />
                              </button>
                              <button
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleDeleteTranslation(trans.id);
                                }}
                                className={clsx(
                                  'text-text-muted hover:text-red-500 transition-all',
                                  isEditing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                )}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                          <p className="text-sm font-serif leading-relaxed text-text-primary mb-2 line-clamp-3 italic">"{trans.text}"</p>
                          <div className="h-px bg-border/40 w-full mb-2" />
                          <p className="text-xs text-accent font-medium leading-relaxed">{trans.translation}</p>
                          <AnimatePresence>
                            {isEditing ? (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                className="overflow-hidden"
                              >
                                <div className="pt-3 mt-3 border-t border-border/40" onClick={(e) => e.stopPropagation()}>
                                  <textarea
                                    value={editTransTranslation}
                                    onChange={(e) => setEditTransTranslation(e.target.value)}
                                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-accent/20"
                                    rows={5}
                                  />
                                  <div className="flex items-center gap-2 justify-end mt-2.5">
                                    <button
                                      onClick={() => setEditingTranslationId(null)}
                                      className="rounded-full border border-border bg-bg px-3 py-1 text-[10px] font-bold text-text-secondary hover:bg-surface transition-colors"
                                    >
                                      {t('book.cancel')}
                                    </button>
                                    <button
                                      onClick={() => handleUpdateTranslation(trans.id)}
                                      disabled={!editTransTranslation.trim()}
                                      className="rounded-full bg-accent px-3 py-1 text-[10px] font-bold text-white hover:bg-accent/90 disabled:opacity-40 transition-colors"
                                    >
                                      {t('book.save')}
                                    </button>
                                  </div>
                                </div>
                              </motion.div>
                            ) : null}
                          </AnimatePresence>
                        </motion.div>
                      );})}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:py-0 lg:min-h-[12rem] lg:flex lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">{t('book.noTranslationsYet')}</p>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <h3 className="font-serif font-medium text-sm text-text-secondary uppercase tracking-wider">{t('book.notes')}</h3>
                    <span className="bg-bg text-text-secondary px-2 py-0.5 rounded-full text-[10px] font-bold">{bookNotes.length}</span>
                  </div>

                  {bookNotes.length > 0 ? (
                    <div className="space-y-3 ">
                      {bookNotes.map((note) => {
                        const linkedTranslation = note.translationId
                          ? bookTranslations.find(t => t.id === note.translationId)
                          : undefined;
                        const isNoteEditing = editingNoteId === note.id;
                        return (
                          <motion.div
                            key={note.id}
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            onClick={canJumpToCollectedWord && note.pageNumber != null ? () => setJumpToNoteId(note.id) : undefined}
                            className={clsx(
                              'group rounded-2xl border border-transparent bg-bg px-4 py-3.5 transition-all text-left',
                              isNoteEditing ? 'border-accent/30' : '',
                              canJumpToCollectedWord && note.pageNumber != null
                                ? 'cursor-pointer hover:border-border hover:bg-surface'
                                : ''
                            )}
                          >
                            <div className="flex items-start justify-between gap-3 mb-2">
                              <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                                {t('book.pageLabel', { page: note.pageNumber ?? '?' })}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (isNoteEditing) {
                                      setEditingNoteId(null);
                                    } else {
                                      setEditingNoteId(note.id);
                                      setEditNoteReflection(note.reflection);
                                    }
                                  }}
                                  className={clsx(
                                    'text-text-muted transition-all hover:text-accent',
                                    isNoteEditing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                  )}
                                  aria-label={isNoteEditing ? t('book.cancel') : t('book.edit')}
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleDeleteNote(note.id);
                                  }}
                                  className={clsx(
                                    'text-text-muted hover:text-red-500 transition-all',
                                    isNoteEditing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                  )}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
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
                                    {t('book.hideQuotedText')}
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
                                  {t('book.showQuotedText')}
                                </button>
                              )
                            )}
                            <p className="text-xs text-accent font-medium leading-relaxed">💭 {note.reflection}</p>
                            {linkedTranslation && (
                              <details className="mt-2">
                                <summary className="text-[10px] text-text-muted cursor-pointer hover:text-text-secondary">{t('book.translation')}</summary>
                                <p className="text-xs text-text-secondary mt-1 pl-2 border-l-2 border-border leading-relaxed">{linkedTranslation.translation}</p>
                              </details>
                            )}
                            <AnimatePresence>
                              {isNoteEditing ? (
                                <motion.div
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: 'auto', opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  className="overflow-hidden"
                                >
                                  <div className="pt-3 mt-3 border-t border-border/40" onClick={(e) => e.stopPropagation()}>
                                    <textarea
                                      value={editNoteReflection}
                                      onChange={(e) => setEditNoteReflection(e.target.value)}
                                      className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-accent/20"
                                      rows={5}
                                    />
                                    <div className="flex items-center gap-2 justify-end mt-2.5">
                                      <button
                                        onClick={() => setEditingNoteId(null)}
                                        className="rounded-full border border-border bg-bg px-3 py-1 text-[10px] font-bold text-text-secondary hover:bg-surface transition-colors"
                                      >
                                        {t('book.cancel')}
                                      </button>
                                      <button
                                        onClick={() => handleUpdateNote(note.id)}
                                        disabled={!editNoteReflection.trim()}
                                        className="rounded-full bg-accent px-3 py-1 text-[10px] font-bold text-white hover:bg-accent/90 disabled:opacity-40 transition-colors"
                                      >
                                        {t('book.save')}
                                      </button>
                                    </div>
                                  </div>
                                </motion.div>
                              ) : null}
                            </AnimatePresence>
                          </motion.div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-12 text-center lg:py-0 lg:min-h-[12rem] lg:flex lg:items-center lg:justify-center">
                      <p className="text-xs text-text-muted font-medium">{t('book.noReflectionsYet')}</p>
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
            contextLabel={t('book.collectedWord')}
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
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">{t('book.bookDetails')}</p>
                  <h2 className="mt-2 text-2xl font-serif font-medium text-text-primary">{t('book.editTitleAuthor')}</h2>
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
                  <label className="mb-1.5 ml-1 block text-xs font-bold uppercase tracking-wider text-text-secondary">{t('book.bookTitle')}</label>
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
                    placeholder={t('book.titlePlaceholder')}
                  />
                </div>

                <div>
                  <label className="mb-1.5 ml-1 block text-xs font-bold uppercase tracking-wider text-text-secondary">{t('book.author')}</label>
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
                    placeholder={t('book.authorPlaceholder')}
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
                  {t('book.cancel')}
                </button>
                <button
                  type="button"
                  onClick={saveBookDetails}
                  className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent/90"
                >
                  {t('book.saveChanges')}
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
