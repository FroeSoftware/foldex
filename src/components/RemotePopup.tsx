import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import { TvRemoteStatus } from '../types';
import { useT } from '../i18n';

interface RemotePopupProps {
  status: TvRemoteStatus | null;
  onClose: () => void;
  onRefreshPairing: () => void;
  onRevokeDevice: (deviceId: string) => void;
  onTurnOff: () => void;
}

/**
 * Desktop phone-remote popup (top-bar Remote button): the same
 * connect flow as TV mode — QR, address, 4-digit code — plus the
 * paired-device list and turn-off. Pairing is open only while
 * this popup is (App drives tvRemoteSetPairingOpen).
 */
export const RemotePopup: React.FC<RemotePopupProps> = ({
  status,
  onClose,
  onRefreshPairing,
  onRevokeDevice,
  onTurnOff,
}) => {
  const t = useT();
  const devices = status?.devices ?? [];
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-card"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('tv.connectTitle')}
      >
        <div className="dialog-header">
          <h3>{t('tv.connectTitle')}</h3>
          <button
            type="button"
            className="close-x-btn"
            onClick={onClose}
            aria-label={t('common.close')}
            title={t('common.close')}
          >
            <X size={16} />
          </button>
        </div>

        {!status?.running ? (
          <p className="pref-desc">{t('tv.connectStarting')}</p>
        ) : (
          <>
            <div className="tvremote-pair-row">
              {status.qrDataUrl && (
                <img
                  className="tvremote-qr"
                  src={status.qrDataUrl}
                  alt={t('settings.tvRemoteQrAlt')}
                />
              )}
              <div className="tvremote-pair-copy">
                <div className="pref-title">{t('settings.tvRemotePairTitle')}</div>
                <div className="pref-desc">
                  {status.pairingLocked
                    ? t('tv.connectLocked')
                    : status.pairingExpired
                      ? t('tv.connectExpired')
                      : devices.length > 0
                        ? t('tv.connectAlreadyPaired')
                        : t('settings.tvRemotePairDesc')}
                </div>
                <div className="tvremote-code" aria-label={t('settings.tvRemoteCodeLabel')}>
                  {status.pairingCode}
                </div>
                <div className="pref-desc tvremote-url">{status.url}</div>
                <button type="button" className="ubuntu-btn" onClick={onRefreshPairing}>
                  <RefreshCw size={14} />
                  <span>{t('settings.tvRemoteRefresh')}</span>
                </button>
              </div>
            </div>

            <div className="pref-group-label">{t('settings.tvRemoteDevicesGroup')}</div>
            {devices.length === 0 ? (
              <p className="pref-desc">{t('settings.tvRemoteNoDevices')}</p>
            ) : (
              devices.map((device) => (
                <div className="pref-row" key={device.id}>
                  <div>
                    <div className="pref-title">{device.name}</div>
                    <div className="pref-desc">
                      {t('settings.tvRemotePairedOn', {
                        date: new Date(device.createdAt).toLocaleDateString(),
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ubuntu-btn"
                    onClick={() => onRevokeDevice(device.id)}
                  >
                    {t('settings.tvRemoteRevoke')}
                  </button>
                </div>
              ))
            )}
          </>
        )}

        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onTurnOff}>
            {t('remote.turnOff')}
          </button>
          <button type="button" className="ubuntu-btn primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
