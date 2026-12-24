import React, { useRef, useState } from 'react';
import { Copy, Download, KeyRound, RefreshCw, Server, Upload } from 'lucide-react';
import type {
  AudioQualityPref,
  BrowserIdentity,
  GameKeyboardBackendPref,
  GameMouseBackendPref,
  ServerConfig,
  ThemeMode,
} from '@/types';
import {
  detectBrowserLocale,
  type I18nKey,
  LOCALE_NATIVE_NAMES,
  type LocaleSetting,
  type SupportedLocale,
} from '@/i18n';
import {
  clearAllSavedPasswords,
  exportBrowserIdentityBundle,
  getSavedPasswordCount,
  importBrowserIdentityBundle,
  loadBrowserIdentity,
  regenerateBrowserIdentity,
  type WebClientPreferences,
} from '@/services/preferences';

interface SettingsViewProps {
  t: Record<I18nKey, string>;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
  localeSetting: LocaleSetting;
  onLocaleSettingChange: (next: LocaleSetting) => void;
  preferences: WebClientPreferences;
  onPreferencesChange: (next: WebClientPreferences) => void;
  serverConfig: ServerConfig;
  onOpenServerConfig: () => void;
}

const LOCALE_OPTIONS: SupportedLocale[] = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  t,
  theme,
  onThemeChange,
  localeSetting,
  onLocaleSettingChange,
  preferences,
  onPreferencesChange,
  serverConfig,
  onOpenServerConfig,
}) => {
  const detectedName = LOCALE_NATIVE_NAMES[detectBrowserLocale()];
  const [savedPwCount, setSavedPwCount] = useState<number>(() => getSavedPasswordCount());
  const [identity, setIdentity] = useState<BrowserIdentity>(() => loadBrowserIdentity());
  const [identityNotice, setIdentityNotice] = useState<string>('');
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const flashIdentityNotice = (msg: string) => {
    setIdentityNotice(msg);
    window.setTimeout(() => {
      setIdentityNotice((prev) => (prev === msg ? '' : prev));
    }, 3000);
  };

  const handleExportIdentity = () => {
    const json = exportBrowserIdentityBundle(true);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rustdesk-webclient-identity-${identity.id}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    flashIdentityNotice(t.identityExported);
  };

  const handleImportIdentityFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = importBrowserIdentityBundle(text);
      setIdentity(res.identity);
      if (res.preferences) {
        onPreferencesChange(res.preferences);
      }
      flashIdentityNotice(`${t.identityImported} (${res.identity.id})`);
    } catch (err: any) {
      flashIdentityNotice(`${t.identityImportFailed}: ${err?.message || err}`);
    }
  };

  return (
    <section style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header" style={{ marginBottom: 4 }}>
        <div className="page-title-group">
          <h2>{t.settingsTitle}</h2>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.languageLabel}</div>
          </div>
          <select
            value={localeSetting}
            onChange={(e) => onLocaleSettingChange(e.target.value as LocaleSetting)}
            style={{
              height: 38,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              fontSize: 14,
              outline: 'none',
            }}
          >
            <option value="auto">{`${t.languageAuto} (${detectedName})`}</option>
            {LOCALE_OPTIONS.map((code) => (
              <option key={code} value={code}>
                {`${LOCALE_NATIVE_NAMES[code]} (${code})`}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.themeLabel}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`gem-chip ${theme === 'dark' ? 'is-active' : ''}`}
              onClick={() => onThemeChange('dark')}
            >
              {t.themeDark}
            </button>
            <button
              type="button"
              className={`gem-chip ${theme === 'light' ? 'is-active' : ''}`}
              onClick={() => onThemeChange('light')}
            >
              {t.themeLight}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.workspaceStyleLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.workspaceStyleDesc}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gem-chip ${preferences.workspaceLayout === 'modern' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, workspaceLayout: 'modern' })}
            >
              {t.workspaceModern}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.workspaceLayout === 'classic-pc' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, workspaceLayout: 'classic-pc' })}
            >
              {t.workspacePc}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.workspaceLayout === 'classic-pc-full' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, workspaceLayout: 'classic-pc-full' })}
            >
              {t.workspacePcFull}
            </button>
          </div>
        </div>

        {(preferences.workspaceLayout === 'classic-pc' ||
          preferences.workspaceLayout === 'classic-pc-full') && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
              padding: '10px 14px',
              borderRadius: 14,
              background: 'var(--md-surface-container)',
              border: '1px solid var(--md-card-outline)',
            }}
          >
            <div>
              <div style={{ fontWeight: 500, fontSize: 13.5 }}>{t.pcMenuStyleLabel}</div>
              <div style={{ fontSize: 12, color: 'var(--md-text-2)', marginTop: 2 }}>
                {t.pcMenuStyleDesc}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`gem-chip ${preferences.pcSessionMenuStyle === 'pc-list' ? 'is-active' : ''}`}
                onClick={() =>
                  onPreferencesChange({ ...preferences, pcSessionMenuStyle: 'pc-list' })
                }
              >
                {t.pcMenuStyleList}
              </button>
              <button
                type="button"
                className={`gem-chip ${preferences.pcSessionMenuStyle === 'web-chips' ? 'is-active' : ''}`}
                onClick={() =>
                  onPreferencesChange({ ...preferences, pcSessionMenuStyle: 'web-chips' })
                }
              >
                {t.pcMenuStyleChips}
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.hudStyleLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.hudStyleDesc}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gem-chip ${preferences.hudStyle === 'glass' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, hudStyle: 'glass' })}
            >
              {t.hudStyleGlass}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.hudStyle === 'pc-passthrough' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, hudStyle: 'pc-passthrough' })}
            >
              {t.hudStylePassthrough}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.quickPillsLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.quickPillsDesc}
            </div>
          </div>
          <select
            value={preferences.recentHistoryLimit}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                recentHistoryLimit: Number(e.target.value),
              })
            }
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-text)',
              fontSize: 13.5,
              outline: 'none',
            }}
          >
            <option value={0}>{t.quickPillsHidden}</option>
            <option value={5}>{t.quickPillsDefault5}</option>
            {[6, 7, 8, 9, 10, 12, 14, 16, 18].map((n) => (
              <option key={n} value={n}>
                {`${t.quickPillsRecentPrefix}${n}${t.quickPillsRecentSuffix}`}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.browserIdentityLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.browserIdentityDesc}
            </div>
          </div>
          <div
            style={{
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: 16,
              fontWeight: 600,
              letterSpacing: '0.06em',
              padding: '6px 14px',
              borderRadius: 12,
              background: 'var(--md-surface-container-high)',
              border: '1px solid var(--md-card-outline)',
            }}
          >
            {identity.id}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-tonal"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(identity.id);
                flashIdentityNotice(t.identityCopied);
              } catch {
                flashIdentityNotice(identity.id);
              }
            }}
          >
            <Copy size={14} />
            <span>{t.copyId}</span>
          </button>
          <button
            type="button"
            className="btn-tonal"
            onClick={() => {
              const next = regenerateBrowserIdentity();
              setIdentity(next);
              flashIdentityNotice(`ID -> ${next.id}`);
            }}
          >
            <RefreshCw size={14} />
            <span>{t.regenerateIdentity}</span>
          </button>
          <button type="button" className="btn-tonal" onClick={handleExportIdentity}>
            <Download size={14} />
            <span>{t.exportIdentity}</span>
          </button>
          <button
            type="button"
            className="btn-tonal"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={14} />
            <span>{t.importIdentity}</span>
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={handleImportIdentityFile}
          />
          {identityNotice && (
            <span style={{ fontSize: 12.5, color: 'var(--md-primary)' }}>{identityNotice}</span>
          )}
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ fontWeight: 600, fontSize: 14.5 }}>{t.sessionDefaultsTitle}</div>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.defaultPreferI444Label}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.defaultPreferI444Desc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.defaultPreferI444}
            onChange={(e) =>
              onPreferencesChange({ ...preferences, defaultPreferI444: e.target.checked })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.defaultShowRemoteCursorLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.defaultShowRemoteCursorDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.defaultShowRemoteCursor}
            onChange={(e) =>
              onPreferencesChange({ ...preferences, defaultShowRemoteCursor: e.target.checked })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.defaultShowMyCursorLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.defaultShowMyCursorDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.defaultShowMyCursor}
            onChange={(e) =>
              onPreferencesChange({ ...preferences, defaultShowMyCursor: e.target.checked })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.defaultViewOnlyLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.defaultViewOnlyDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.defaultViewOnly}
            onChange={(e) =>
              onPreferencesChange({ ...preferences, defaultViewOnly: e.target.checked })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.defaultReverseWheelLabel}</div>
            <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
              {t.defaultReverseWheelDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.defaultReverseMouseWheel}
            onChange={(e) =>
              onPreferencesChange({ ...preferences, defaultReverseMouseWheel: e.target.checked })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.defaultAudioQualityLabel}</div>
          <select
            value={preferences.defaultAudioQuality}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                defaultAudioQuality: e.target.value as AudioQualityPref,
              })
            }
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-text)',
              fontSize: 13.5,
              outline: 'none',
            }}
          >
            <option value="follow">{t.audioFollowHost}</option>
            <option value="legacy">{t.audioLegacy}</option>
            <option value="opus-low">{t.audioOpusLow}</option>
            <option value="opus-medium">{t.audioOpusMedium}</option>
            <option value="opus-high">{t.audioOpusHigh}</option>
            <option value="opus-max">{t.audioOpusMax}</option>
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.defaultGameMouseBackendLabel}</div>
          <select
            value={preferences.defaultGameMouseBackend}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                defaultGameMouseBackend: e.target.value as GameMouseBackendPref,
              })
            }
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-text)',
              fontSize: 13.5,
              outline: 'none',
            }}
          >
            <option value="auto">{t.backendAuto}</option>
            <option value="zako">{t.backendZako}</option>
            <option value="gvinput">{t.backendGvInput}</option>
            <option value="uuycinput">{t.backendUuycInput}</option>
            <option value="sendinput">{t.backendSendInput}</option>
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.defaultGameKeyboardBackendLabel}</div>
          <select
            value={preferences.defaultGameKeyboardBackend}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                defaultGameKeyboardBackend: e.target.value as GameKeyboardBackendPref,
              })
            }
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-text)',
              fontSize: 13.5,
              outline: 'none',
            }}
          >
            <option value="auto">{t.backendAuto}</option>
            <option value="gvinput">{t.backendGvInput}</option>
            <option value="uuycinput">{t.backendUuycInput}</option>
            <option value="sendinput">{t.backendSendInput}</option>
          </select>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.usernameSuffixLabel}</div>
            <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 3 }}>
              {t.usernameSuffixDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.appendWebClientSuffix}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                appendWebClientSuffix: e.target.checked,
              })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.autoClipboardLabel}</div>
            <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 3 }}>
              {t.autoClipboardDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.autoClipboardSync}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                autoClipboardSync: e.target.checked,
              })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.touchModeLabel}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'direct' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'direct' })}
            >
              {t.touchDirect}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'native' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'native' })}
            >
              {t.touchNative}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'trackpad' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'trackpad' })}
            >
              {t.touchTrackpad}
            </button>
          </div>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t.toolbarPinsLabel}</div>
          <div style={{ fontSize: 12.5, color: 'var(--md-text-2)', marginTop: 2 }}>
            {t.toolbarPinsDesc}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10 }}>
          {(
            [
              ['fileTransfer', t.pinFileTransfer],
              ['terminal', t.pinTerminal],
              ['chat', t.pinChat],
              ['pointerLock', t.pinPointerLock],
              ['gameMouse', t.pinGameMouse],
              ['blockInput', t.pinBlockInput],
              ['refresh', t.pinRefresh],
              ['touchMode', t.pinTouchMode],
              ['keyboard', t.pinKeyboard],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13.5,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={preferences.toolbarPins[key]}
                onChange={(e) =>
                  onPreferencesChange({
                    ...preferences,
                    toolbarPins: {
                      ...preferences.toolbarPins,
                      [key]: e.target.checked,
                    },
                  })
                }
                style={{ width: 16, height: 16, accentColor: 'var(--md-primary)' }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t.savedPasswordsLabel}</div>
          <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 2 }}>
            {savedPwCount}
          </div>
        </div>
        <button
          type="button"
          className="btn-tonal"
          disabled={savedPwCount === 0}
          onClick={() => {
            clearAllSavedPasswords();
            setSavedPwCount(0);
          }}
        >
          <KeyRound size={15} />
          <span>{t.clearSavedPasswords}</span>
        </button>
      </div>

      <div className="gem-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t.serverSettings}</div>
          <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 2 }}>
            {serverConfig.idServer || '-'}
          </div>
        </div>
        <button type="button" className="btn-tonal" onClick={onOpenServerConfig}>
          <Server size={15} />
          <span>{t.serverSettings}</span>
        </button>
      </div>
    </section>
  );
};
