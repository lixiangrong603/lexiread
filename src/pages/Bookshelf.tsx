import { useEffect, useState, useMemo, type FormEvent } from 'react';
import { useApp } from '../context/AppContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { Plus, X, Search, Upload, Loader2, Trash2, FolderOpen, Pencil, Check, Youtube, FileUp, Clock } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { clsx } from 'clsx';
import { Book } from '../types';
import { Link } from 'react-router-dom';

const UNCATEGORIZED_FILTER = '__uncategorized__';

export default function Bookshelf() {
  const { state, dispatch } = useApp();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [bookToDelete, setBookToDelete] = useState<Book | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [importError, setImportError] = useState('');
  const [activeCollection, setActiveCollection] = useState<string | null>(null);
  const [isCollectionDialogOpen, setIsCollectionDialogOpen] = useState(false);
  const [editingCollection, setEditingCollection] = useState<string | null>(null);
  const [collectionName, setCollectionName] = useState('');
  const [collectionError, setCollectionError] = useState('');
  const [openCollectionMenu, setOpenCollectionMenu] = useState<string | null>(null);
  const [createdCollectionNames, setCreatedCollectionNames] = useState<string[]>([]);

  const [importForm, setImportForm] = useState({
    title: '',
    author: '',
    language: 'FR' as 'EN' | 'FR',
    collection: '',
    file: null as File | null,
    srtFile: null as File | null,
  });

  const [importMode, setImportMode] = useState<'file' | 'youtube'>('file');
  const [youtubeUrl, setYoutubeUrl] = useState('');

  const collections = useMemo(() => {
    const set = new Set<string>(createdCollectionNames);
    for (const book of state.books) {
      if (book.collection && book.collection.trim()) {
        set.add(book.collection.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [state.books, createdCollectionNames]);

  const handleImportBook = async (e: FormEvent) => {
    e.preventDefault();

    // YouTube import branch
    if (importMode === 'youtube') {
      if (!youtubeUrl.trim()) {
        setImportError('Please enter a YouTube URL.');
        return;
      }

      setIsImporting(true);
      setImportError('');

      try {
        const response = await fetch('/api/books/import-youtube', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: youtubeUrl.trim(),
            language: importForm.language,
            title: importForm.title.trim() || undefined,
            author: importForm.author.trim() || undefined,
            collection: importForm.collection.trim() || undefined,
          }),
        });
        const payload = await response.json();

        if (!response.ok) {
          throw new Error(payload.error || 'YouTube import failed.');
        }

        const bookWithCollection = importForm.collection.trim()
          ? { ...payload.book as Book, collection: importForm.collection.trim() }
          : (payload.book as Book);

        dispatch({ type: 'ADD_BOOK', payload: bookWithCollection });

        setIsModalOpen(false);
        setImportForm({ title: '', author: '', language: 'FR', collection: '', file: null, srtFile: null });
        setYoutubeUrl('');
      } catch (error) {
        setImportError(error instanceof Error ? error.message : 'YouTube import failed.');
      } finally {
        setIsImporting(false);
      }
      return;
    }

    // Local file import branch
    if (!importForm.file) {
      setImportError('Please choose a supported file first.');
      return;
    }

    setIsImporting(true);
    setImportError('');
    const formData = new FormData();
    formData.append('file', importForm.file);
    formData.append('language', importForm.language);
    if (importForm.title.trim()) {
      formData.append('title', importForm.title.trim());
    }
    if (importForm.author.trim()) {
      formData.append('author', importForm.author.trim());
    }
    if (importForm.collection.trim()) {
      formData.append('collection', importForm.collection.trim());
    }

    try {
      const response = await fetch('/api/books/import', {
        method: 'POST',
        body: formData,
      });
      const payload = await response.json();
      const bookWithCollection = importForm.collection.trim()
        ? { ...payload.book as Book, collection: importForm.collection.trim() }
        : (payload.book as Book);

      if (!response.ok) {
        if (payload.book) {
          dispatch({ type: 'ADD_BOOK', payload: bookWithCollection });
          setIsModalOpen(false);
          setImportForm({ title: '', author: '', language: 'FR', collection: '', file: null, srtFile: null });
        }
        throw new Error(payload.error || 'Import failed.');
      }

      dispatch({ type: 'ADD_BOOK', payload: bookWithCollection });

      const bookId = payload.book.id;
      const contentType = payload.book.contentType as string;
      if (importForm.srtFile && bookId && (contentType === 'AUDIO' || contentType === 'VIDEO')) {
        const srtData = new FormData();
        srtData.append('srt', importForm.srtFile);
        const srtRes = await fetch(`/api/books/${bookId}/srt`, { method: 'POST', body: srtData });
        const srtResult = await srtRes.json();
        if (srtRes.ok && srtResult.pageCount > 0) {
          dispatch({
            type: 'UPDATE_BOOK',
            payload: {
              ...bookWithCollection,
              totalPages: srtResult.pageCount,
              currentPage: 1,
              importStatus: 'ready',
              importError: undefined,
              updatedAt: new Date().toISOString(),
            },
          });
        }
      }

      setIsModalOpen(false);
      setImportForm({ title: '', author: '', language: 'FR', collection: '', file: null, srtFile: null });
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  const filteredBooks = useMemo(() => {
    let books = state.books;
    if (activeCollection !== null) {
      if (activeCollection === UNCATEGORIZED_FILTER) {
        books = books.filter(b => !b.collection || !b.collection.trim());
      } else {
        books = books.filter(b => b.collection === activeCollection);
      }
    }
    return books.filter(b =>
      b.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      b.author.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [state.books, searchQuery, activeCollection]);

  useEffect(() => {
    if (!bookToDelete) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDeleting) {
        setBookToDelete(null);
        setDeleteError('');
      }
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [bookToDelete, isDeleting]);

  useEffect(() => {
    if (!openCollectionMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-collection-menu]')) {
        setOpenCollectionMenu(null);
      }
    };
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [openCollectionMenu]);

  const handleDeleteBook = async () => {
    if (!bookToDelete) {
      return;
    }

    setDeleteError('');
    setIsDeleting(true);

    try {
      const response = await fetch(`/api/books/${bookToDelete.id}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => null) as { error?: string } | null;

      if (!response.ok) {
        throw new Error(payload?.error || 'Failed to delete this book.');
      }

      dispatch({ type: 'SET_BOOKS', payload: state.books.filter((entry) => entry.id !== bookToDelete.id) });
      dispatch({ type: 'SET_VOCAB', payload: state.vocab.filter((entry) => entry.bookId !== bookToDelete.id) });
      setBookToDelete(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Failed to delete this book.');
    } finally {
      setIsDeleting(false);
    }
  };

  const openCreateCollection = () => {
    setEditingCollection(null);
    setCollectionName('');
    setCollectionError('');
    setIsCollectionDialogOpen(true);
  };

  const openRenameCollection = (name: string) => {
    setEditingCollection(name);
    setCollectionName(name);
    setCollectionError('');
    setIsCollectionDialogOpen(true);
  };

  const saveCollection = () => {
    const trimmed = collectionName.trim();
    if (!trimmed) {
      setCollectionError('Collection name cannot be empty.');
      return;
    }
    if (!editingCollection && collections.includes(trimmed)) {
      setCollectionError('A collection with this name already exists.');
      return;
    }
    if (editingCollection && editingCollection !== trimmed && collections.includes(trimmed)) {
      setCollectionError('A collection with this name already exists.');
      return;
    }

    if (editingCollection) {
      const updatedBooks = state.books.map(b =>
        b.collection === editingCollection ? { ...b, collection: trimmed, updatedAt: new Date().toISOString() } : b
      );
      dispatch({ type: 'SET_BOOKS', payload: updatedBooks });
      setCreatedCollectionNames(prev =>
        prev.map(n => n === editingCollection ? trimmed : n)
      );
      if (activeCollection === editingCollection) {
        setActiveCollection(trimmed);
      }
    } else {
      setCreatedCollectionNames(prev => [...prev.filter(n => n !== trimmed), trimmed]);
    }

    setIsCollectionDialogOpen(false);
    setEditingCollection(null);
    setCollectionName('');
    setCollectionError('');
  };

  const deleteCollection = (name: string) => {
    const updatedBooks = state.books.map(b =>
      b.collection === name ? { ...b, collection: undefined, updatedAt: new Date().toISOString() } : b
    );
    dispatch({ type: 'SET_BOOKS', payload: updatedBooks });
    setCreatedCollectionNames(prev => prev.filter(n => n !== name));
    if (activeCollection === name) {
      setActiveCollection(null);
    }
  };

  const assignBookToCollection = (bookId: string, collection: string | null) => {
    const book = state.books.find(b => b.id === bookId);
    if (!book) return;
    const updatedBook = {
      ...book,
      collection: collection || undefined,
      updatedAt: new Date().toISOString(),
    };
    dispatch({ type: 'UPDATE_BOOK', payload: updatedBook });
    setOpenCollectionMenu(null);
  };

  return (
    <PageWrapper title="My Bookshelf" subtitle="Manage your reading list">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
          <input
            type="text"
            placeholder="Find a masterpiece..."
            className="w-full pl-12 pr-4 py-3 bg-surface border border-border rounded-2xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm shadow-sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <button
          onClick={() => setIsModalOpen(true)}
          className="bg-accent text-white px-8 py-3 rounded-full font-bold shadow-sm hover:bg-opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2"
        >
          <Plus size={20} />
          Add to Collection
        </button>
      </div>

      {/* Collection filter bar */}
      <div className="flex items-center gap-2 mb-6 overflow-x-auto pb-1 scrollbar-hide">
        <button
          onClick={() => setActiveCollection(null)}
          className={clsx(
            'flex-shrink-0 px-4 py-2 rounded-full text-xs font-bold transition-all border',
            activeCollection === null
              ? 'bg-accent text-white border-accent'
              : 'bg-surface text-text-secondary border-border hover:bg-bg'
          )}
        >
          All
        </button>
        <button
          onClick={() => setActiveCollection(UNCATEGORIZED_FILTER)}
          className={clsx(
            'flex-shrink-0 px-4 py-2 rounded-full text-xs font-bold transition-all border',
            activeCollection === UNCATEGORIZED_FILTER
              ? 'bg-accent text-white border-accent'
              : 'bg-surface text-text-secondary border-border hover:bg-bg'
          )}
        >
          Uncategorized
        </button>
        {collections.map((col) => (
          <div key={col} className="flex-shrink-0 relative group">
            <button
              onClick={() => setActiveCollection(col)}
              className={clsx(
                'px-4 py-2 rounded-full text-xs font-bold transition-all border flex items-center gap-1.5',
                activeCollection === col
                  ? 'bg-accent text-white border-accent'
                  : 'bg-surface text-text-secondary border-border hover:bg-bg'
              )}
            >
              <FolderOpen size={12} />
              {col}
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                openRenameCollection(col);
              }}
              className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-bg border border-border text-text-muted hover:text-accent hover:border-accent items-center justify-center hidden group-hover:flex transition-all"
              title="Rename collection"
            >
              <Pencil size={9} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                deleteCollection(col);
              }}
              className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-bg border border-border text-text-muted hover:text-red-500 hover:border-red-300 items-center justify-center hidden group-hover:flex transition-all"
              title="Delete collection"
            >
              <X size={9} />
            </button>
          </div>
        ))}
        <button
          onClick={openCreateCollection}
          className="flex-shrink-0 w-9 h-9 rounded-full border border-dashed border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center transition-all"
          title="New collection"
        >
          <Plus size={16} />
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
        {filteredBooks.map((book) => (
          <div key={book.id} className="group relative">
            <Link to={`/books/${book.id}`}>
              <motion.div
                whileHover={{ y: -5 }}
                className="flex flex-col h-full"
              >
                <div
                  className="aspect-[3/4] rounded-lg shadow-sm mb-2 relative overflow-hidden flex flex-col items-center justify-end p-3 sm:p-4 text-center transition-all group-hover:shadow-lg group-hover:-rotate-1"
                  style={{ backgroundColor: book.coverColor }}
                >
                  {book.sourceType === 'imported' ? (
                    book.importStatus === 'processing' ? (
                      <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-600 text-[8px] font-bold uppercase tracking-[0.14em] flex items-center gap-1">
                        <Loader2 size={9} className="animate-spin" />
                        Processing
                      </span>
                    ) : (
                      <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded-full bg-[var(--color-surface-overlay)] text-[8px] font-bold uppercase tracking-[0.14em] text-text-primary">
                        {book.contentType}
                      </span>
                    )
                  ) : null}
                  <div className="absolute top-0 right-0 flex items-center gap-1 p-2">
                    <span className={clsx(
                      "px-1.5 py-0.5 rounded-full text-[8px] font-bold text-white shadow-sm",
                      book.language === 'EN' ? "bg-en" : "bg-fr"
                    )}>
                      {book.language}
                    </span>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setDeleteError('');
                        setBookToDelete(book);
                      }}
                      className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-surface-overlay)] text-text-muted shadow-sm transition-colors hover:bg-red-500/10 hover:text-red-500"
                      aria-label={`Delete ${book.title}`}
                      title="Delete Book"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                  {book.collection ? (
                    <span className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded-full bg-[var(--color-surface-overlay)] text-[7px] font-bold uppercase tracking-[0.12em] text-text-secondary truncate max-w-[60%]">
                      {book.collection}
                    </span>
                  ) : null}
                  <p className="font-serif text-[9px] italic text-black/80 mb-1 truncate w-full">{book.author}</p>
                  <h3 className="font-serif font-bold text-black text-sm leading-tight line-clamp-3 mb-1.5">
                    {book.title}
                  </h3>
                  <div className="w-full bg-black/20 h-1 rounded-full overflow-hidden">
                    <div
                      className="bg-black/60 h-full transition-all duration-700"
                      style={{ width: `${(book.currentPage / book.totalPages) * 100}%` }}
                    />
                  </div>
                </div>
              </motion.div>
            </Link>
            {/* Collection assignment button */}
            <div className="absolute bottom-3 right-1 z-10" data-collection-menu>
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpenCollectionMenu(openCollectionMenu === book.id ? null : book.id);
                }}
                className="w-6 h-6 rounded-full bg-surface border border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all shadow-sm"
                title="Move to collection"
              >
                <FolderOpen size={10} />
              </button>
              {openCollectionMenu === book.id && (
                <div className="absolute bottom-8 right-0 w-40 bg-surface border border-border rounded-2xl shadow-xl p-1.5 z-20">
                  <button
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      assignBookToCollection(book.id, null);
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-text-secondary hover:bg-bg transition-colors"
                  >
                    No collection
                  </button>
                  {collections.map((col) => (
                    <button
                      key={col}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        assignBookToCollection(book.id, col);
                      }}
                      className={clsx(
                        'w-full text-left px-3 py-2 rounded-xl text-xs font-medium transition-colors',
                        book.collection === col ? 'text-accent bg-accent/5' : 'text-text-secondary hover:bg-bg'
                      )}
                    >
                      {col}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {filteredBooks.length === 0 && (
        <div className="py-20 text-center">
          <p className="text-text-muted text-sm font-medium">
            {activeCollection ? 'No books in this collection yet.' : 'Your bookshelf is empty. Import a book to get started.'}
          </p>
        </div>
      )}

      {/* Import Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/20 backdrop-blur-sm"
              onClick={() => setIsModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-surface w-full max-w-md rounded-3xl p-8 border border-border shadow-xl relative z-10"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-2xl font-serif font-medium">Add New Book</h2>
                <button onClick={() => setIsModalOpen(false)} className="text-text-muted hover:text-text-primary">
                  <X size={24} />
                </button>
              </div>

              <form onSubmit={handleImportBook} className="space-y-4">
                {/* Import mode toggle */}
                <div className="flex gap-1 p-1 bg-bg rounded-xl border border-border">
                  <button
                    type="button"
                    onClick={() => { setImportMode('file'); setImportError(''); }}
                    className={clsx(
                      'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-bold transition-all',
                      importMode === 'file'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-text-muted hover:text-text-primary'
                    )}
                  >
                    <FileUp size={16} />
                    Local File
                  </button>
                  <button
                    type="button"
                    onClick={() => { setImportMode('youtube'); setImportError(''); }}
                    className={clsx(
                      'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-bold transition-all',
                      importMode === 'youtube'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-text-muted hover:text-text-primary'
                    )}
                  >
                    <Youtube size={16} />
                    YouTube URL
                  </button>
                </div>

                {importMode === 'file' ? (
                  <>
                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">File</label>
                      <label className="w-full px-4 py-4 bg-bg border border-dashed border-border rounded-xl flex items-center gap-3 text-sm text-text-secondary cursor-pointer hover:border-accent/60 transition-colors">
                        <Upload size={18} className="text-accent" />
                        <span className="font-medium truncate">{importForm.file ? importForm.file.name : 'Choose a PDF, EPUB, audio or video file'}</span>
                        <input
                          type="file"
                          accept=".pdf,.epub,.mp3,.wav,.ogg,.m4a,.flac,.mp4,.webm,.mov"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0] ?? null;
                            setImportForm((prev) => ({ ...prev, file }));
                          }}
                        />
                      </label>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Subtitles / SRT (optional)</label>
                      <label className="w-full px-4 py-3 bg-bg border border-dashed border-border rounded-xl flex items-center gap-3 text-sm text-text-muted cursor-pointer hover:border-accent/60 transition-colors">
                        <Upload size={16} />
                        <span className="font-medium truncate text-xs">{importForm.srtFile ? importForm.srtFile.name : 'Attach .srt subtitle file'}</span>
                        <input
                          type="file"
                          accept=".srt"
                          className="hidden"
                          onChange={(event) => {
                            const srtFile = event.target.files?.[0] ?? null;
                            setImportForm((prev) => ({ ...prev, srtFile }));
                          }}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">YouTube URL</label>
                    <div className="relative">
                      <Youtube size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-red-500" />
                      <input
                        type="url"
                        className="w-full pl-12 pr-4 py-3 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
                        placeholder="https://www.youtube.com/watch?v=..."
                        value={youtubeUrl}
                        onChange={(e) => { setYoutubeUrl(e.target.value); setImportError(''); }}
                      />
                    </div>
                    <p className="text-[10px] text-text-muted mt-1 ml-1">Audio and subtitles will be downloaded automatically.</p>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Title (optional)</label>
                  <input
                    type="text"
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    placeholder="Use file metadata if empty"
                    value={importForm.title}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, title: event.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Author (optional)</label>
                  <input
                    type="text"
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    placeholder="Use file metadata if empty"
                    value={importForm.author}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, author: event.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Language</label>
                  <select
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    value={importForm.language}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, language: event.target.value as 'EN' | 'FR' }))}
                  >
                    <option value="FR">French</option>
                    <option value="EN">English</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Collection (optional)</label>
                  <div className="flex items-center gap-2">
                    <select
                      className="flex-1 px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      value={importForm.collection}
                      onChange={(event) => setImportForm((prev) => ({ ...prev, collection: event.target.value }))}
                    >
                      <option value="">No collection</option>
                      {collections.map((col) => (
                        <option key={col} value={col}>{col}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={openCreateCollection}
                      className="w-9 h-9 rounded-full border border-dashed border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center transition-all flex-shrink-0"
                      title="New collection"
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>

                {importError ? (
                  <p className="text-xs text-red-500 font-medium">{importError}</p>
                ) : null}

                <button
                  type="submit"
                  disabled={isImporting}
                  className="w-full bg-accent text-white py-3 rounded-xl font-bold shadow-sm hover:bg-opacity-90 transition-all mt-4 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isImporting ? <Loader2 size={16} className="animate-spin" /> : (importMode === 'youtube' ? <Youtube size={16} /> : <Upload size={16} />)}
                  {isImporting ? (importMode === 'youtube' ? 'Downloading from YouTube...' : 'Importing and Parsing...') : (importMode === 'youtube' ? 'Import from YouTube' : 'Import to Bookshelf')}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Collection Create/Rename Dialog */}
      <AnimatePresence>
        {isCollectionDialogOpen && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/20 backdrop-blur-sm"
              onClick={() => {
                setIsCollectionDialogOpen(false);
                setEditingCollection(null);
                setCollectionError('');
              }}
            />
            <motion.div
              initial={{ scale: 0.96, opacity: 0, y: 8 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.96, opacity: 0, y: 8 }}
              className="relative z-10 w-full max-w-sm rounded-3xl border border-border bg-surface p-7 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-5 flex items-center justify-between gap-4">
                <h2 className="font-serif text-xl font-bold text-text-primary">
                  {editingCollection ? 'Rename Collection' : 'New Collection'}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setIsCollectionDialogOpen(false);
                    setEditingCollection(null);
                    setCollectionError('');
                  }}
                  className="text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              <input
                type="text"
                value={collectionName}
                onChange={(e) => setCollectionName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') saveCollection(); }}
                className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
                placeholder="Collection name"
                autoFocus
              />

              {collectionError ? (
                <p className="mt-3 text-xs text-red-500 font-medium">{collectionError}</p>
              ) : null}

              <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setIsCollectionDialogOpen(false);
                    setEditingCollection(null);
                    setCollectionError('');
                  }}
                  className="rounded-full border border-border bg-bg px-5 py-2.5 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveCollection}
                  className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent/90 inline-flex items-center justify-center gap-1.5"
                >
                  <Check size={15} />
                  {editingCollection ? 'Save' : 'Create'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Dialog */}
      <AnimatePresence>
        {bookToDelete ? (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/25 backdrop-blur-sm"
              onClick={() => {
                if (!isDeleting) {
                  setBookToDelete(null);
                  setDeleteError('');
                }
              }}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              className="relative z-10 w-full max-w-md rounded-3xl border border-border bg-surface p-7 shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-5 flex items-start justify-between gap-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-red-500">Permanent Delete</p>
                  <h2 className="mt-2 font-serif text-2xl font-bold text-text-primary">Delete this book?</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBookToDelete(null);
                    setDeleteError('');
                  }}
                  disabled={isDeleting}
                  className="text-text-muted transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Close delete dialog"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm leading-relaxed text-text-secondary">
                <p className="font-medium text-text-primary">{bookToDelete.title}</p>
                <p className="mt-2">This will permanently remove the book and all associated words, translations, bookmarks, notes, and imported files.</p>
              </div>

              {deleteError ? (
                <p className="mt-4 text-sm leading-relaxed text-red-500">{deleteError}</p>
              ) : null}

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setBookToDelete(null);
                    setDeleteError('');
                  }}
                  disabled={isDeleting}
                  className="rounded-full border border-border bg-bg px-5 py-2.5 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteBook()}
                  disabled={isDeleting}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-red-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-red-300"
                >
                  <Trash2 size={15} />
                  {isDeleting ? 'Deleting...' : 'Delete Everything'}
                </button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </PageWrapper>
  );
}
