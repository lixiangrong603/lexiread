import { useEffect, useState, useMemo, type FormEvent } from 'react';
import { useApp } from '../context/AppContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { Plus, X, Search, Upload, Loader2, Trash2, FolderOpen, Pencil, Check, Globe, FileUp, ArrowLeft, BookOpen, ChevronRight, Grid3X3, List } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { clsx } from 'clsx';
import { languageBadgeClass, languageDisplayName, type Book } from '../types';
import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';

const UNCATEGORIZED_FILTER = '__uncategorized__';

function inferContentType(fileName?: string): 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO' | 'TEXT' | undefined {
  if (!fileName) return undefined;
  const ext = fileName.toLowerCase().split('.').pop();
  if (!ext) return undefined;
  if (ext === 'pdf') return 'PDF';
  if (ext === 'epub') return 'EPUB';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(ext)) return 'AUDIO';
  if (['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)) return 'VIDEO';
  if (['txt', 'md', 'docx'].includes(ext)) return 'TEXT';
  return undefined;
}

type ViewMode = 'all' | 'collections';
type FilterLang = 'all' | 'EN' | 'FR' | 'ZH';
type FilterType = 'all' | 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO' | 'TEXT';
type SortBy = 'recent' | 'oldest' | 'title';

const FILTER_LANGS: { value: FilterLang; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'EN', label: 'EN' },
  { value: 'FR', label: 'FR' },
  { value: 'ZH', label: 'ZH' },
];

const FILTER_TYPES: { value: FilterType; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'PDF', label: 'PDF' },
  { value: 'EPUB', label: 'EPUB' },
  { value: 'AUDIO', label: 'Audio' },
  { value: 'VIDEO', label: 'Video' },
  { value: 'TEXT', label: 'Text' },
];

const SORT_OPTIONS: { value: SortBy; label: string }[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'title', label: 'A-Z' },
];

export default function Bookshelf() {
  const { state, dispatch } = useApp();
  const { t } = useLanguage();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [bookToDelete, setBookToDelete] = useState<Book | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [importError, setImportError] = useState('');
  const [isCollectionDialogOpen, setIsCollectionDialogOpen] = useState(false);
  const [editingCollection, setEditingCollection] = useState<string | null>(null);
  const [collectionName, setCollectionName] = useState('');
  const [collectionError, setCollectionError] = useState('');
  const [openCollectionMenu, setOpenCollectionMenu] = useState<string | null>(null);
  const [createdCollectionNames, setCreatedCollectionNames] = useState<string[]>([]);

  // View & filter state
  const [viewMode, setViewMode] = useState<ViewMode>('all');
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [filterLang, setFilterLang] = useState<FilterLang>('all');
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortBy>('recent');

  const [importForm, setImportForm] = useState({
    title: '',
    author: '',
    language: 'auto' as 'EN' | 'FR' | 'ZH' | 'auto',
    collection: '',
    file: null as File | null,
    srtFile: null as File | null,
  });

  const [importMode, setImportMode] = useState<'file' | 'media' | 'web'>('file');
  const [mediaUrl, setMediaUrl] = useState('');
  const [webUrl, setWebUrl] = useState('');

  const collections = useMemo(() => {
    const set = new Set<string>(createdCollectionNames);
    for (const book of state.books) {
      if (book.collection && book.collection.trim()) {
        set.add(book.collection.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [state.books, createdCollectionNames]);

  const filteredBooks = useMemo(() => {
    let books = state.books;

    // Collection scope (in collections drill-down or uncategorized)
    if (viewMode === 'collections' && selectedCollection) {
      if (selectedCollection === UNCATEGORIZED_FILTER) {
        books = books.filter(b => !b.collection || !b.collection.trim());
      } else {
        books = books.filter(b => b.collection === selectedCollection);
      }
    }

    // Search
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      books = books.filter(b =>
        b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q)
      );
    }

    // Language filter
    if (filterLang !== 'all') {
      books = books.filter(b => b.language === filterLang);
    }

    // Type filter — infer contentType from filename if missing (handles legacy data)
    if (filterType !== 'all') {
      books = books.filter(b => {
        const ct = b.contentType ?? inferContentType(b.sourceFileName);
        return ct?.toUpperCase() === filterType;
      });
    }

    // Sort
    books = [...books].sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      const da = new Date(a.createdAt).getTime();
      const db = new Date(b.createdAt).getTime();
      return sortBy === 'recent' ? db - da : da - db;
    });

    return books;
  }, [state.books, searchQuery, filterLang, filterType, sortBy, viewMode, selectedCollection]);

  const collectionGroups = useMemo(() => {
    // Uncategorized
    const uncategorized = state.books.filter(b => !b.collection || !b.collection.trim());
    const groups: { name: string; label: string; books: Book[] }[] = [];
    if (uncategorized.length > 0) {
      groups.push({ name: UNCATEGORIZED_FILTER, label: t('bookshelf.uncategorized'), books: uncategorized });
    }
    for (const col of collections) {
      const colBooks = state.books.filter(b => b.collection === col);
      groups.push({ name: col, label: col, books: colBooks });
    }
    return groups;
  }, [state.books, collections, t]);

  const handleImportBook = async (e: FormEvent) => {
    e.preventDefault();

    if (importMode === 'media') {
      if (!mediaUrl.trim()) {
        setImportError(t('import.pleaseEnterUrl'));
        return;
      }

      setIsImporting(true);
      setImportError('');

      try {
        const response = await fetch('/api/books/import-youtube', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: mediaUrl.trim(),
            language: importForm.language,
            title: importForm.title.trim() || undefined,
            author: importForm.author.trim() || undefined,
            collection: importForm.collection.trim() || undefined,
          }),
        });
        const payload = await response.json();

        if (!response.ok) {
          throw new Error(payload.error || t('import.mediaImportFailed'));
        }

        const bookWithCollection = importForm.collection.trim()
          ? { ...payload.book as Book, collection: importForm.collection.trim() }
          : (payload.book as Book);

        dispatch({ type: 'ADD_BOOK', payload: bookWithCollection });

        setIsModalOpen(false);
        setImportForm({ title: '', author: '', language: 'FR', collection: '', file: null, srtFile: null });
        setMediaUrl('');
      } catch (error) {
        setImportError(error instanceof Error ? error.message : t('import.mediaImportFailed'));
      } finally {
        setIsImporting(false);
      }
      return;
    }

    if (importMode === 'web') {
      if (!webUrl.trim()) {
        setImportError(t('import.pleaseEnterUrl'));
        return;
      }

      setIsImporting(true);
      setImportError('');

      try {
        const response = await fetch('/api/books/import-webpage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: webUrl.trim(),
            language: importForm.language,
            title: importForm.title.trim() || undefined,
            author: importForm.author.trim() || undefined,
            collection: importForm.collection.trim() || undefined,
          }),
        });
        const payload = await response.json();

        if (!response.ok) {
          throw new Error(payload.error || t('import.importFailed'));
        }

        const bookWithCollection = importForm.collection.trim()
          ? { ...payload.book as Book, collection: importForm.collection.trim() }
          : (payload.book as Book);

        dispatch({ type: 'ADD_BOOK', payload: bookWithCollection });

        setIsModalOpen(false);
        setImportForm({ title: '', author: '', language: 'FR', collection: '', file: null, srtFile: null });
        setWebUrl('');
      } catch (error) {
        setImportError(error instanceof Error ? error.message : t('import.importFailed'));
      } finally {
        setIsImporting(false);
      }
      return;
    }

    if (!importForm.file) {
      setImportError(t('import.pleaseChooseFile'));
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
        throw new Error(payload.error || t('import.importFailed'));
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
      setImportError(error instanceof Error ? error.message : t('import.importFailed'));
    } finally {
      setIsImporting(false);
    }
  };

  useEffect(() => {
    if (!bookToDelete) return;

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
    if (!bookToDelete) return;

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
      setCollectionError(t('collection.nameEmpty'));
      return;
    }
    if (!editingCollection && collections.includes(trimmed)) {
      setCollectionError(t('collection.alreadyExists'));
      return;
    }
    if (editingCollection && editingCollection !== trimmed && collections.includes(trimmed)) {
      setCollectionError(t('collection.alreadyExists'));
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
      if (selectedCollection === editingCollection) {
        setSelectedCollection(trimmed);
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
    if (selectedCollection === name) {
      setSelectedCollection(null);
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

  const navigateToCollection = (name: string) => {
    setSelectedCollection(name);
  };

  const backToCollections = () => {
    setSelectedCollection(null);
  };

  const collectionLabel = selectedCollection === UNCATEGORIZED_FILTER
    ? t('bookshelf.uncategorized')
    : selectedCollection || '';

  // ── Shared filter bar ──
  const FilterBar = ({ compact }: { compact?: boolean }) => (
    <div className={clsx('flex flex-wrap items-center gap-2', compact ? 'mb-0' : 'mb-4')}>
      {/* Language filter */}
      <div className="flex items-center gap-0.5 bg-bg rounded-xl border border-border p-0.5">
        {FILTER_LANGS.map((fl) => (
          <button
            key={fl.value}
            onClick={() => setFilterLang(fl.value)}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all',
              filterLang === fl.value
                ? 'bg-accent text-white shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            )}
          >
            {fl.label}
          </button>
        ))}
      </div>

      {/* Type filter */}
      <div className="flex items-center gap-0.5 bg-bg rounded-xl border border-border p-0.5">
        {FILTER_TYPES.map((ft) => (
          <button
            key={ft.value}
            onClick={() => setFilterType(ft.value)}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all',
              filterType === ft.value
                ? 'bg-accent text-white shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            )}
          >
            {ft.label}
          </button>
        ))}
      </div>

      {/* Sort */}
      <div className="flex items-center gap-0.5 bg-bg rounded-xl border border-border p-0.5 ml-auto">
        {SORT_OPTIONS.map((so) => (
          <button
            key={so.value}
            onClick={() => setSortBy(so.value)}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all',
              sortBy === so.value
                ? 'bg-accent text-white shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            )}
          >
            {so.label}
          </button>
        ))}
      </div>
    </div>
  );

  // ── Book list row (reused) ──
  const BookList = () => (
    <div className="space-y-2">
      {filteredBooks.map((book) => (
        <div key={book.id} className="group relative">
          <Link to={`/books/${book.id}`}>
            <motion.div
              whileHover={{ x: 2 }}
              className="flex items-center gap-4 p-3.5 bg-surface border border-border rounded-2xl transition-all group-hover:shadow-md group-hover:border-accent/20"
            >
              {/* Cover color strip */}
              <div
                className="w-10 h-14 rounded-lg flex-shrink-0 shadow-sm flex items-end justify-center p-1"
                style={{ backgroundColor: book.coverColor }}
              >
                {book.sourceType === 'imported' && (book.importStatus === 'processing' || book.importStatus === 'processing_subs') ? (
                  <Loader2 size={10} className="animate-spin text-amber-600" />
                ) : (
                  <span className="text-[7px] font-bold uppercase text-black/50">{book.contentType || inferContentType(book.sourceFileName)}</span>
                )}
              </div>

              {/* Book info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-0.5">
                  <h3 className="font-serif font-semibold text-sm text-text-primary truncate">
                    {book.title}
                  </h3>
                  <span className={clsx(
                    "px-1.5 py-0.5 rounded-full text-[8px] font-bold text-white flex-shrink-0",
                    languageBadgeClass(book.language)
                  )}>
                    {book.language}
                  </span>
                  {book.collection && (
                    <span className="text-[9px] text-text-muted flex-shrink-0 truncate max-w-[80px]">
                      {book.collection}
                    </span>
                  )}
                </div>
                <p className="text-xs text-text-muted truncate">{book.author}</p>
                <div className="flex items-center gap-3 mt-1.5">
                  <div className="flex-1 h-1 bg-bg rounded-full overflow-hidden max-w-[140px]">
                    <div
                      className="h-full bg-accent/60 rounded-full transition-all duration-700"
                      style={{ width: `${book.totalPages > 0 ? (book.currentPage / book.totalPages) * 100 : 0}%` }}
                    />
                  </div>
                  <span className="text-[10px] text-text-muted font-medium">
                    {book.totalPages > 0 ? Math.round((book.currentPage / book.totalPages) * 100) : 0}%
                  </span>
                </div>
              </div>

              <ChevronRight size={14} className="text-text-muted/30 group-hover:text-accent transition-colors flex-shrink-0" />
            </motion.div>
          </Link>

          {/* Actions */}
          <div className="absolute right-10 top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all z-10">
            <div data-collection-menu>
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpenCollectionMenu(openCollectionMenu === book.id ? null : book.id);
                }}
                className="w-7 h-7 rounded-full bg-surface border border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center transition-all shadow-sm"
                title={t('bookshelf.moveToCollection')}
              >
                <FolderOpen size={12} />
              </button>
              {openCollectionMenu === book.id && (
                <div className="absolute right-0 top-10 w-40 bg-surface border border-border rounded-2xl shadow-xl p-1.5 z-20">
                  <button
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      assignBookToCollection(book.id, null);
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-text-secondary hover:bg-bg transition-colors"
                  >
                    {t('bookshelf.noCollection')}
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
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDeleteError('');
                setBookToDelete(book);
              }}
              className="w-7 h-7 rounded-full bg-surface border border-border text-text-muted hover:text-red-500 hover:border-red-300 flex items-center justify-center transition-all shadow-sm"
              title={t('bookshelf.delete')}
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <PageWrapper title={t('bookshelf.title')} subtitle={t('bookshelf.subtitle')}>
      {/* ── View mode tabs ── */}
      <div className="flex items-center gap-1 p-1 bg-bg rounded-2xl border border-border mb-5 w-fit">
        <button
          onClick={() => { setViewMode('all'); setSelectedCollection(null); }}
          className={clsx(
            'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all',
            viewMode === 'all'
              ? 'bg-accent text-white shadow-sm'
              : 'text-text-muted hover:text-text-secondary'
          )}
        >
          <List size={15} />
          {t('bookshelf.allBooks')}
        </button>
        <button
          onClick={() => setViewMode('collections')}
          className={clsx(
            'flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all',
            viewMode === 'collections'
              ? 'bg-accent text-white shadow-sm'
              : 'text-text-muted hover:text-text-secondary'
          )}
        >
          <Grid3X3 size={15} />
          {t('bookshelf.collections')}
        </button>
      </div>

      {/* ── Top bar: search + add ── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
          <input
            type="text"
            placeholder={viewMode === 'collections' && !selectedCollection ? t('bookshelf.searchCollections') : t('bookshelf.findMasterpiece')}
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
          {t('bookshelf.addToCollection')}
        </button>
      </div>

      {/* ── Mode: All Books ── */}
      {viewMode === 'all' && (
        <>
          <FilterBar />
          <BookList />
          {filteredBooks.length === 0 && (
            <div className="py-20 text-center">
              <p className="text-text-muted text-sm font-medium">
                {state.books.length === 0
                  ? t('bookshelf.empty')
                  : t('bookshelf.noMatch')}
              </p>
            </div>
          )}
        </>
      )}

      {/* ── Mode: Collections ── */}
      {viewMode === 'collections' && (
        <>
          {selectedCollection ? (
            /* ── Collection detail: book list ── */
            <>
              <div className="flex items-center gap-3 mb-4">
                <button
                  onClick={backToCollections}
                  className="flex items-center gap-1.5 text-sm font-medium text-text-muted hover:text-accent transition-colors"
                >
                  <ArrowLeft size={16} />
                  {t('bookshelf.collections')}
                </button>
                <span className="text-text-muted/30">|</span>
                <h2 className="font-serif text-lg font-semibold text-text-primary flex items-center gap-2">
                  <FolderOpen size={16} className="text-accent" />
                  {collectionLabel}
                </h2>
                <span className="text-xs text-text-muted bg-bg px-2 py-0.5 rounded-full font-medium">
                  {filteredBooks.length} {filteredBooks.length === 1 ? t('bookshelf.book') : t('bookshelf.books')}
                </span>
              </div>
              <FilterBar />
              <BookList />
              {filteredBooks.length === 0 && (
                <div className="py-20 text-center">
                  <p className="text-text-muted text-sm font-medium">
                    {searchQuery || filterLang !== 'all' || filterType !== 'all'
                      ? t('bookshelf.noMatch')
                      : t('bookshelf.noBooksInCollection')}
                  </p>
                </div>
              )}
            </>
          ) : (
            /* ── Collections grid ── */
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-5">
                {collectionGroups
                  .filter(g => g.label.toLowerCase().includes(searchQuery.toLowerCase()))
                  .map((group) => {
                    const previewColors = group.books.slice(0, 4).map(b => b.coverColor);
                    const isUncategorized = group.name === UNCATEGORIZED_FILTER;

                    return (
                      <motion.button
                        key={group.name}
                        whileHover={{ y: -3 }}
                        onClick={() => navigateToCollection(group.name)}
                        className="text-left group h-full"
                      >
                        <div className="bg-surface border border-border rounded-2xl p-5 transition-all group-hover:shadow-lg group-hover:border-accent/30 flex flex-col gap-3 h-full">
                          {/* Cover preview */}
                          <div className="flex gap-1.5 flex-1">
                            {previewColors.length > 0 ? (
                              previewColors.map((color, i) => (
                                <div
                                  key={i}
                                  className="flex-1 rounded-md shadow-sm"
                                  style={{ backgroundColor: color }}
                                />
                              ))
                            ) : (
                              <div className="flex-1 rounded-md bg-bg border border-dashed border-border flex items-center justify-center">
                                <BookOpen size={20} className="text-text-muted/40" />
                              </div>
                            )}
                            {group.books.length > 4 && (
                              <div className="flex-1 rounded-md bg-bg border border-border flex items-center justify-center">
                                <span className="text-[10px] font-bold text-text-muted">+{group.books.length - 4}</span>
                              </div>
                            )}
                          </div>

                          {/* Collection info */}
                          <div className="flex items-center justify-between flex-shrink-0">
                            <div className="min-w-0 flex-1 mr-1">
                              <h3 className="font-serif font-semibold text-text-primary text-sm truncate">
                                {group.label}
                              </h3>
                              <p className="text-[11px] text-text-muted font-medium mt-0.5">
                                {group.books.length} {group.books.length === 1 ? t('bookshelf.book') : t('bookshelf.books')}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              {!isUncategorized && (
                                <>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openRenameCollection(group.name);
                                    }}
                                    className="w-6 h-6 rounded-full border border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
                                    title={t('bookshelf.rename')}
                                  >
                                    <Pencil size={10} />
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      deleteCollection(group.name);
                                    }}
                                    className="w-6 h-6 rounded-full border border-border text-text-muted hover:text-red-500 hover:border-red-300 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
                                    title={t('bookshelf.delete')}
                                  >
                                    <X size={10} />
                                  </button>
                                </>
                              )}
                              <ChevronRight size={16} className="text-text-muted/40 group-hover:text-accent transition-colors" />
                            </div>
                          </div>
                        </div>
                      </motion.button>
                    );
                  })}

                {/* New collection card */}
                <motion.button
                  whileHover={{ y: -3 }}
                  onClick={openCreateCollection}
                  className="text-left h-full"
                >
                  <div className="bg-bg border-2 border-dashed border-border rounded-2xl p-5 transition-all hover:border-accent/40 flex flex-col items-center justify-center gap-2 h-full">
                    <div className="w-10 h-10 rounded-full border-2 border-dashed border-border flex items-center justify-center text-text-muted hover:border-accent hover:text-accent transition-all">
                      <Plus size={20} />
                    </div>
                    <span className="text-xs font-semibold text-text-muted">{t('bookshelf.newCollection')}</span>
                  </div>
                </motion.button>
              </div>

              {collectionGroups.filter(g => g.label.toLowerCase().includes(searchQuery.toLowerCase())).length === 0 && (
                <div className="py-20 text-center">
                  <p className="text-text-muted text-sm font-medium">
                    {state.books.length === 0
                      ? t('bookshelf.empty')
                      : t('bookshelf.noCollectionsMatch')}
                  </p>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ── Import Modal ── */}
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
                <h2 className="text-2xl font-serif font-medium">{t('import.title')}</h2>
                <button onClick={() => setIsModalOpen(false)} className="text-text-muted hover:text-text-primary">
                  <X size={24} />
                </button>
              </div>

              <form onSubmit={handleImportBook} className="space-y-4">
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
                    {t('import.localFile')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setImportMode('media'); setImportError(''); }}
                    className={clsx(
                      'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-bold transition-all',
                      importMode === 'media'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-text-muted hover:text-text-primary'
                    )}
                  >
                    <Globe size={16} />
                    {t('import.mediaUrl')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setImportMode('web'); setImportError(''); }}
                    className={clsx(
                      'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-bold transition-all',
                      importMode === 'web'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-text-muted hover:text-text-primary'
                    )}
                  >
                    <BookOpen size={16} />
                    {t('import.webPage')}
                  </button>
                </div>

                {importMode === 'file' ? (
                  <>
                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.file')}</label>
                      <label className="w-full px-4 py-4 bg-bg border border-dashed border-border rounded-xl flex items-center gap-3 text-sm text-text-secondary cursor-pointer hover:border-accent/60 transition-colors">
                        <Upload size={18} className="text-accent" />
                        <span className="font-medium truncate">{importForm.file ? importForm.file.name : t('import.chooseFile')}</span>
                        <input
                          type="file"
                          accept=".pdf,.epub,.txt,.md,.docx,.mp3,.wav,.ogg,.m4a,.flac,.mp4,.webm,.mov"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0] ?? null;
                            setImportForm((prev) => ({ ...prev, file }));
                          }}
                        />
                      </label>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.subtitlesSrt')}</label>
                      <label className="w-full px-4 py-3 bg-bg border border-dashed border-border rounded-xl flex items-center gap-3 text-sm text-text-muted cursor-pointer hover:border-accent/60 transition-colors">
                        <Upload size={16} />
                        <span className="font-medium truncate text-xs">{importForm.srtFile ? importForm.srtFile.name : t('import.attachSrt')}</span>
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
                ) : importMode === 'media' ? (
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.mediaUrlLabel')}</label>
                    <div className="relative">
                      <Globe size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-accent" />
                      <input
                        type="url"
                        className="w-full pl-12 pr-4 py-3 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
                        placeholder={t('import.mediaUrlPlaceholder')}
                        value={mediaUrl}
                        onChange={(e) => { setMediaUrl(e.target.value); setImportError(''); }}
                      />
                    </div>
                    <p className="text-[10px] text-text-muted mt-1 ml-1">{t('import.autoDownload')}</p>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.webUrlLabel')}</label>
                    <div className="relative">
                      <Globe size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-accent" />
                      <input
                        type="url"
                        className="w-full pl-12 pr-4 py-3 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
                        placeholder={t('import.webUrlPlaceholder')}
                        value={webUrl}
                        onChange={(e) => { setWebUrl(e.target.value); setImportError(''); }}
                      />
                    </div>
                    <p className="text-[10px] text-text-muted mt-1 ml-1">{t('import.fetchingContent')}</p>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.titleOptional')}</label>
                  <input
                    type="text"
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    placeholder={t('import.titlePlaceholder')}
                    value={importForm.title}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, title: event.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.authorOptional')}</label>
                  <input
                    type="text"
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    placeholder={t('import.authorPlaceholder')}
                    value={importForm.author}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, author: event.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.language')}</label>
                  <select
                    className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                    value={importForm.language}
                    onChange={(event) => setImportForm((prev) => ({ ...prev, language: event.target.value as 'EN' | 'FR' | 'ZH' | 'auto' }))}
                  >
                    <option value="auto">{t('import.autoDetect')}</option>
                    <option value="FR">{t('import.french')}</option>
                    <option value="EN">{t('import.english')}</option>
                    <option value="ZH">{t('import.chinese')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">{t('import.collectionOptional')}</label>
                  <div className="flex items-center gap-2">
                    <select
                      className="flex-1 px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      value={importForm.collection}
                      onChange={(event) => setImportForm((prev) => ({ ...prev, collection: event.target.value }))}
                    >
                      <option value="">{t('import.noCollection')}</option>
                      {collections.map((col) => (
                        <option key={col} value={col}>{col}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={openCreateCollection}
                      className="w-9 h-9 rounded-full border border-dashed border-border text-text-muted hover:text-accent hover:border-accent flex items-center justify-center transition-all flex-shrink-0"
                      title={t('import.newCollection')}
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
                  {isImporting ? <Loader2 size={16} className="animate-spin" /> : (importMode === 'media' ? <Globe size={16} /> : importMode === 'web' ? <Globe size={16} /> : <Upload size={16} />)}
                  {isImporting ? (importMode === 'web' ? t('import.fetchingContent') : importMode === 'media' ? t('import.downloading') : t('import.importing')) : (importMode === 'web' ? t('import.importWebPage') : importMode === 'media' ? t('import.importMedia') : t('import.importToBookshelf'))}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Collection Create/Rename Dialog ── */}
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
                  {editingCollection ? t('collection.renameCollection') : t('collection.newCollection')}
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
                placeholder={t('collection.namePlaceholder')}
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
                  {t('collection.cancel')}
                </button>
                <button
                  type="button"
                  onClick={saveCollection}
                  className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent/90 inline-flex items-center justify-center gap-1.5"
                >
                  <Check size={15} />
                  {editingCollection ? t('collection.save') : t('collection.create')}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Delete Confirmation Dialog ── */}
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
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-red-500">{t('delete.permanentDelete')}</p>
                  <h2 className="mt-2 font-serif text-2xl font-bold text-text-primary">{t('delete.deleteThisBook')}</h2>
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
                <p className="mt-2">{t('delete.warningMessage')}</p>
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
                  {t('delete.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteBook()}
                  disabled={isDeleting}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-red-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-red-300"
                >
                  <Trash2 size={15} />
                  {isDeleting ? t('delete.deleting') : t('delete.deleteEverything')}
                </button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </PageWrapper>
  );
}
