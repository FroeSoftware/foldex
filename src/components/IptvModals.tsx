import React, { useEffect, useState } from 'react';
import { Antenna, ListVideo, X } from 'lucide-react';
import { LibraryEntry } from '../types';
import { useT } from '../i18n';
import { isSafeLogoUrl } from '../utils/urlSafety';

export interface ChannelFormData {
  name: string;
  streamUrl: string;
  logoUrl: string;
  countryCode: string;
}

interface ChannelModalProps {
  open: boolean;
  editing: LibraryEntry | null;
  onClose: () => void;
  onSave: (data: ChannelFormData) => void;
}

export const ChannelModal: React.FC<ChannelModalProps> = ({ open, editing, onClose, onSave }) => {
  const t = useT();
  const [name, setName] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [countryCode, setCountryCode] = useState('');

  useEffect(() => {
    if (open) {
      setName(editing?.title ?? '');
      setStreamUrl(editing?.streamUrl ?? '');
      setLogoUrl(editing?.logoUrl ?? '');
      setCountryCode(editing?.countryCode ?? '');
    }
  }, [open, editing]);

  if (!open) return null;
  const urlValid = /^https?:\/\/\S+$/i.test(streamUrl.trim());
  const logoValid = !logoUrl.trim() || isSafeLogoUrl(logoUrl);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card small" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <div className="dialog-title-row">
            <Antenna size={18} />
            <h3>{editing ? t('iptv.channelModalEditTitle') : t('iptv.channelModalAddTitle')}</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!urlValid || !logoValid) return;
            onSave({
              name: name.trim(),
              streamUrl: streamUrl.trim(),
              logoUrl: logoUrl.trim(),
              countryCode: countryCode.trim().toUpperCase(),
            });
            onClose();
          }}
        >
          <div className="form-field">
            <label>{t('iptv.streamUrl')}</label>
            <input
              type="text"
              autoFocus
              value={streamUrl}
              onChange={(e) => setStreamUrl(e.target.value)}
              placeholder={t('iptv.streamUrlPlaceholder')}
            />
          </div>
          <div className="form-field">
            <label>{t('iptv.channelName')}</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('iptv.channelNamePlaceholder')}
            />
          </div>
          <div className="form-grid-2">
            <div className="form-field">
              <label>{t('iptv.logoUrl')}</label>
              <input
                type="text"
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder={t('iptv.logoUrlPlaceholder')}
              />
            </div>
            <div className="form-field">
              <label>{t('iptv.country')}</label>
              <input
                type="text"
                value={countryCode}
                maxLength={2}
                onChange={(e) => setCountryCode(e.target.value)}
                placeholder={t('iptv.countryPlaceholder')}
              />
            </div>
          </div>
          {!logoValid && <p className="form-error">{t('iptv.logoUrlInvalid')}</p>}
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!urlValid || !logoValid}>
              {editing ? t('iptv.saveChannelButton') : t('iptv.addChannelButton')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface PlaylistModalProps {
  open: boolean;
  onClose: () => void;
  /** Resolves true when the playlist loaded (modal closes), false on failure. */
  onSubmit: (url: string) => Promise<boolean>;
}

export const PlaylistModal: React.FC<PlaylistModalProps> = ({ open, onClose, onSubmit }) => {
  const t = useT();
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (open) {
      setUrl('');
      setLoading(false);
      setFailed(false);
    }
  }, [open]);

  if (!open) return null;
  const urlValid = /^https?:\/\/\S+$/i.test(url.trim());

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card small" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <div className="dialog-title-row">
            <ListVideo size={18} />
            <h3>{t('iptv.playlistModalTitle')}</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!urlValid || loading) return;
            setLoading(true);
            setFailed(false);
            const ok = await onSubmit(url.trim());
            setLoading(false);
            if (ok) onClose();
            else setFailed(true);
          }}
        >
          <div className="form-field">
            <label>{t('iptv.playlistUrl')}</label>
            <input
              type="text"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('iptv.playlistUrlPlaceholder')}
            />
          </div>
          <p className="form-hint">{t('iptv.playlistHelp')}</p>
          {failed && <p className="form-error">{t('iptv.playlistFailed')}</p>}
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!urlValid || loading}>
              {loading ? t('iptv.playlistLoading') : t('iptv.addPlaylistButton')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
