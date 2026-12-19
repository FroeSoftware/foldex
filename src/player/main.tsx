import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { LanguageCode, PlayerPayload } from '../types';
import { LocaleProvider, languageDir } from '../i18n';
import { PlayerApp } from './PlayerApp';
import '../styles/themes.css';
import '../styles/app.css';

const PlayerRoot: React.FC = () => {
  const [payload, setPayload] = useState<PlayerPayload | null>(null);
  const [language, setLanguage] = useState<LanguageCode>('en');

  useEffect(() => {
    let active = true;
    void window.nassauPlayer?.getPlayerPayload().then((p) => {
      if (!active || !p) return;
      setPayload(p);
      setLanguage(p.language);
    });
    const offLoad = window.nassauPlayer?.onPlayerLoad((p) => {
      setPayload(p);
      setLanguage(p.language);
    });
    const offLang = window.nassauPlayer?.onPlayerLanguage((lang) => setLanguage(lang));
    return () => {
      active = false;
      offLoad?.();
      offLang?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = languageDir(language);
  }, [language]);

  if (!payload) return null;
  return (
    <LocaleProvider language={language}>
      <PlayerApp payload={payload} />
    </LocaleProvider>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PlayerRoot />
  </React.StrictMode>
);
