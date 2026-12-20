import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { WebBookmark } from '../types';
import { useT } from '../i18n';

/**
 * Client-side mirror of the main-process bookmark URL rule
 * (electron/webBookmarks.ts): http/https only, real hostname, no
 * whitespace or control characters. The main process re-validates on
 * save and on open, so this only drives the inline error message.
 */
export function isValidBookmarkUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u0020\u007f]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

interface WebBookmarkModalProps {
  open: boolean;
  /** The bookmark being renamed/edited, or null when adding. */
  editing: WebBookmark | null;
  onClose: () => void;
  onSave: (data: { title: string; url: string }) => void;
}

/**
 * Add / rename popup for a web bookmark: a manual title field and a
 * paste-a-link field. Invalid links show an inline error instead of
 * saving.
 */
export const WebBookmarkModal: React.FC<WebBookmarkModalProps> = ({
  open,
  editing,
  onClose,
  onSave,
}) => {
  const t = useT();
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [titleError, setTitleError] = useState(false);
  const [urlError, setUrlError] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle(editing?.title ?? '');
      setUrl(editing?.url ?? '');
      setTitleError(false);
      setUrlError(false);
    }
  }, [open, editing]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    const cleanUrl = url.trim();
    const badTitle = cleanTitle.length === 0;
    const badUrl = !isValidBookmarkUrl(cleanUrl);
    setTitleError(badTitle);
    setUrlError(badUrl);
    if (badTitle || badUrl) return;
    onSave({ title: cleanTitle, url: new URL(cleanUrl).href });
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-card small"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="dialog-header">
          <h3>{editing ? t('web.editBookmarkTitle') : t('web.addBookmarkTitle')}</h3>
          <button type="button" className="close-x-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="form-field">
            <label htmlFor="web-bookmark-title">{t('web.bookmarkTitle')}</label>
            <input
              id="web-bookmark-title"
              type="text"
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleError(false);
              }}
              placeholder={t('web.bookmarkTitlePlaceholder')}
            />
            {titleError && <p className="form-error">{t('web.titleRequired')}</p>}
          </div>
          <div className="form-field">
            <label htmlFor="web-bookmark-url">{t('web.bookmarkUrl')}</label>
            <input
              id="web-bookmark-url"
              type="text"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setUrlError(false);
              }}
              placeholder={t('web.bookmarkUrlPlaceholder')}
            />
            {urlError && <p className="form-error">{t('web.invalidUrl')}</p>}
          </div>
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary">
              {editing ? t('common.saveChanges') : t('web.addBookmark')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
