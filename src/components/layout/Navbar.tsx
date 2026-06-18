import { useState, useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, Library, BookMarked, Languages, Settings, X, Eye, EyeOff, Moon, Sun, BookOpen } from 'lucide-react';
import { clsx } from 'clsx';
import { useTheme } from '../../context/ThemeContext';
import { useApp } from '../../context/AppContext';
import { useLanguage } from '../../context/LanguageContext';
import { DEEPSEEK_MODELS } from '../../types';

function SettingsModal({ onClose }: { onClose: () => void }) {
  const { t, language, setLanguage } = useLanguage();
  const [hasDeepseekKey, setHasDeepseekKey] = useState(false);
  const [deepseekModel, setDeepseekModel] = useState(DEEPSEEK_MODELS.FLASH);
  const [newDeepseekKey, setNewDeepseekKey] = useState('');
  const [showDeepseekKey, setShowDeepseekKey] = useState(false);
  const originalModel = useRef(DEEPSEEK_MODELS.FLASH);
  const [hasAzureSpeechKey, setHasAzureSpeechKey] = useState(false);
  const [newAzureKey, setNewAzureKey] = useState('');
  const [showAzureKey, setShowAzureKey] = useState(false);
  const [newAzureRegion, setNewAzureRegion] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d: { hasDeepseekKey?: boolean; deepseekModel?: string; hasAzureSpeechKey?: boolean; azureSpeechRegion?: string }) => {
        setHasDeepseekKey(Boolean(d.hasDeepseekKey));
        if (d.deepseekModel) {
          setDeepseekModel(d.deepseekModel);
          originalModel.current = d.deepseekModel;
        }
        setHasAzureSpeechKey(Boolean(d.hasAzureSpeechKey));
        if (d.azureSpeechRegion) setNewAzureRegion(d.azureSpeechRegion);
      })
      .catch(() => {});
  }, []);

  const handleSave = async () => {
    if (!newDeepseekKey.trim() && !newAzureKey.trim() && !newAzureRegion.trim() && deepseekModel === originalModel.current) return;
    setIsSaving(true);
    setSaveMsg('');
    try {
      const body: Record<string, string> = {};
      if (newDeepseekKey.trim()) body.deepseekKey = newDeepseekKey.trim();
      body.deepseekModel = deepseekModel;
      if (newAzureKey.trim()) body.azureSpeechKey = newAzureKey.trim();
      if (newAzureRegion.trim()) body.azureSpeechRegion = newAzureRegion.trim();

      const r = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error('Failed to save');
      const data = await r.json() as { hasDeepseekKey?: boolean; deepseekModel?: string; hasAzureSpeechKey?: boolean };
      if (newDeepseekKey.trim()) {
        setHasDeepseekKey(Boolean(data.hasDeepseekKey));
        setNewDeepseekKey('');
      }
      if (data.deepseekModel) {
        originalModel.current = data.deepseekModel;
      }
      if (newAzureKey.trim()) {
        setHasAzureSpeechKey(Boolean(data.hasAzureSpeechKey));
        setNewAzureKey('');
      }
      setSaveError(false);
      setSaveMsg(t('settings.savedOk'));
    } catch {
      setSaveError(true);
      setSaveMsg(t('settings.saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-surface rounded-3xl border border-border shadow-2xl w-full max-w-md p-8">
        <div className="flex items-center justify-between mb-8">
          <h2 className="font-serif font-bold text-2xl text-text-primary">{t('settings.title')}</h2>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary transition-colors">
            <X size={20} />
          </button>
        </div>

        <div className="space-y-5">
          <div>
            <label className="text-xs font-bold uppercase tracking-[0.18em] text-text-muted mb-3 block">
              {t('settings.language')}
            </label>
            <div className="flex items-center gap-1 p-1 bg-bg rounded-xl border border-border">
              <button
                onClick={() => setLanguage('en')}
                className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${language === 'en' ? 'bg-accent text-white shadow-sm' : 'text-text-muted hover:text-text-secondary'}`}
              >
                {t('settings.english')}
              </button>
              <button
                onClick={() => setLanguage('zh')}
                className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${language === 'zh' ? 'bg-accent text-white shadow-sm' : 'text-text-muted hover:text-text-secondary'}`}
              >
                {t('settings.chinese')}
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-[0.18em] text-text-muted mb-3 block">
              {t('settings.deepseekKey')}
            </label>
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-border bg-bg mb-3">
              <span className={`w-2 h-2 rounded-full flex-shrink-0 ${hasDeepseekKey ? 'bg-green-500' : 'bg-red-400'}`} />
              <span className="text-xs text-text-secondary font-medium">
                {hasDeepseekKey ? t('settings.keyConfigured') : t('settings.noKey')}
              </span>
            </div>
            <div className="relative mb-3">
              <input
                type={showDeepseekKey ? 'text' : 'password'}
                value={newDeepseekKey}
                onChange={(e) => setNewDeepseekKey(e.target.value)}
                placeholder={hasDeepseekKey ? t('settings.enterNewKey') : 'sk-…'}
                className="w-full px-4 py-3 pr-10 bg-bg border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-mono"
              />
              <button
                type="button"
                onClick={() => setShowDeepseekKey((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary transition-colors"
              >
                {showDeepseekKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            <div>
              <label className="text-[11px] font-bold uppercase tracking-[0.15em] text-text-muted mb-2 block">
                {t('settings.deepseekModel')}
              </label>
              <select
                value={deepseekModel}
                onChange={(e) => setDeepseekModel(e.target.value)}
                className="w-full px-4 py-3 bg-bg border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all"
              >
                <option value={DEEPSEEK_MODELS.FLASH}>{t('settings.modelFlash')}</option>
                <option value={DEEPSEEK_MODELS.PRO}>{t('settings.modelPro')}</option>
              </select>
            </div>
          </div>

          <div className="border-t border-border/40 pt-5">
            <label className="text-xs font-bold uppercase tracking-[0.18em] text-text-muted mb-3 block">
              {t('settings.azureSpeech')}
            </label>
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-border bg-bg mb-3">
              <span className={`w-2 h-2 rounded-full flex-shrink-0 ${hasAzureSpeechKey ? 'bg-green-500' : 'bg-red-400'}`} />
              <span className="text-xs text-text-secondary font-medium">
                {hasAzureSpeechKey ? t('settings.azureConfigured') : t('settings.azureNotConfigured')}
              </span>
            </div>
            <div className="relative mb-3">
              <input
                type={showAzureKey ? 'text' : 'password'}
                value={newAzureKey}
                onChange={(e) => setNewAzureKey(e.target.value)}
                placeholder={hasAzureSpeechKey ? t('settings.enterNewKey') : t('settings.azureKeyPlaceholder')}
                className="w-full px-4 py-3 pr-10 bg-bg border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-mono"
              />
              <button
                type="button"
                onClick={() => setShowAzureKey((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary transition-colors"
              >
                {showAzureKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            <div>
              <input
                type="text"
                value={newAzureRegion}
                onChange={(e) => setNewAzureRegion(e.target.value)}
                placeholder={t('settings.azurePlaceholder')}
                className="w-full px-4 py-3 bg-bg border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all"
              />
            </div>
          </div>

          <button
            onClick={handleSave}
            disabled={(!newDeepseekKey.trim() && !newAzureKey.trim() && !newAzureRegion.trim() && deepseekModel === originalModel.current) || isSaving}
            className="w-full bg-accent text-white py-3 rounded-full text-sm font-bold disabled:opacity-40 hover:bg-opacity-90 transition-all"
          >
            {isSaving ? t('settings.saving') : t('settings.save')}
          </button>

          {saveMsg && (
            <p className={`text-xs text-center font-medium ${saveError ? 'text-red-500' : 'text-green-600'}`}>
              {saveMsg}
            </p>
          )}

          <p className="text-[11px] text-text-muted leading-relaxed border-t border-border/40 pt-4">
            {t('settings.keysLocal')}{' '}
            <span className="font-semibold text-accent">portal.azure.com</span>.
          </p>
        </div>
      </div>
    </div>
  );
}

export const Navbar = () => {
  const location = useLocation();
  const [showSettings, setShowSettings] = useState(false);
  const { isDark, toggleTheme } = useTheme();
  const { reviewStats } = useApp();
  const { t, toggleLanguage, language } = useLanguage();

  const navItems = [
    { name: t('nav.dashboard'), path: '/', icon: Home },
    { name: t('nav.bookshelf'), path: '/books', icon: Library },
    { name: t('nav.vocabulary'), path: '/vocab', icon: BookMarked },
    { name: t('nav.translations'), path: '/translations', icon: Languages },
    { name: t('nav.notebook'), path: '/notes', icon: BookOpen },
  ];

  return (
    <>
      <nav className="fixed bottom-0 left-0 right-0 md:top-0 md:bottom-auto md:left-0 md:w-20 md:h-screen bg-[var(--color-surface-overlay)] backdrop-blur-sm border-t md:border-t-0 md:border-r border-border z-50 flex md:flex-col items-center justify-around md:justify-center md:gap-8 px-4 py-3 md:px-0">
        <Link to="/" className="hidden md:flex mb-8 group transition-transform hover:scale-105">
          <div className="w-10 h-12 bg-accent rounded-sm flex items-center justify-center text-white font-serif italic text-xl shadow-sm">
            L
          </div>
        </Link>
        {navItems.map((item) => {
          const isActive = location.pathname === item.path;
          const Icon = item.icon;
          return (
            <Link
              key={item.path}
              to={item.path}
              className={clsx(
                "relative flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200",
                isActive ? "text-accent bg-accent-light" : "text-text-muted hover:text-text-secondary hover:bg-bg"
              )}
            >
              <Icon size={24} />
              {item.name === t('nav.vocabulary') && reviewStats && reviewStats.todayDue > 0 && (
                <span className="absolute top-0 right-0 md:top-0.5 md:right-1 bg-red-500 text-white text-[9px] font-bold rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 leading-none">
                  {reviewStats.todayDue}
                </span>
              )}
              <span className="text-[10px] md:hidden font-medium">{item.name}</span>
            </Link>
          );
        })}
        <button
          onClick={toggleTheme}
          className="flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200 text-text-muted hover:text-text-secondary hover:bg-bg md:mt-auto"
          title={isDark ? t('nav.switchLight') : t('nav.switchDark')}
        >
          {isDark ? <Sun size={24} /> : <Moon size={24} />}
          <span className="text-[10px] md:hidden font-medium">{isDark ? t('nav.light') : t('nav.dark')}</span>
        </button>
        <button
          onClick={toggleLanguage}
          className="flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200 text-text-muted hover:text-text-secondary hover:bg-bg"
          title={t('nav.switchLang')}
        >
          <span className="font-bold text-base">
            {t('nav.en')}
          </span>
          <span className="text-[10px] md:hidden font-medium">{t('nav.mobileEn')}</span>
        </button>
        <button
          onClick={() => setShowSettings(true)}
          className="flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200 text-text-muted hover:text-text-secondary hover:bg-bg md:mb-6"
          title={t('nav.settings')}
        >
          <Settings size={24} />
          <span className="text-[10px] md:hidden font-medium">{t('nav.settings')}</span>
        </button>
      </nav>
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </>
  );
};
